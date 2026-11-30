// Plan takeoff (Plan-to-Bid): measure directly on a PDF plan sheet.
//
// Upload a plan PDF → sheets with per-sheet scale calibration → trace areas,
// lengths and counts on the sheet → quantities with provenance → link to
// takeoff lines, apply material assemblies, export a marked-up plan.
//
// Two store implementations behind one interface (same pattern as the labor
// rate book): drizzle over the plan_takeoff_* tables (migration 0114), and
// in-memory for unit tests and as the graceful fallback before the migration
// is applied. PDF bytes live in object storage, never in Postgres.
//
// Honesty rules: an uncalibrated sheet produces no area/length quantities
// (quantity stays null — never an assumed scale); counts are
// scale-independent. AI proposals are stored as 'proposed' and never count
// toward a takeoff line until the contractor accepts each one. Prices are
// contractor-entered only; blank stays "Price missing".
import { createHash, randomUUID } from 'node:crypto';
import {
  PLAN_TAKEOFF_UNITS,
  PlanTakeoffApplyAssemblySchema,
  PlanTakeoffAssemblyCreateSchema,
  PlanTakeoffAssemblySchema,
  PlanTakeoffAssemblyUpdateSchema,
  PlanTakeoffAssembliesListSchema,
  PlanTakeoffCalibrationInputSchema,
  PlanTakeoffExportRequestSchema,
  PlanTakeoffExportResponseSchema,
  PlanTakeoffMeasurementCreateSchema,
  PlanTakeoffMeasurementSchema,
  PlanTakeoffMeasurementUpdateSchema,
  PlanTakeoffOkSchema,
  PlanTakeoffProjectCreateSchema,
  PlanTakeoffProjectDetailSchema,
  PlanTakeoffProjectsListSchema,
  PlanTakeoffProposalsResponseSchema,
  PlanTakeoffSheetSchema,
  applyAssembly,
  computeMeasurementQuantity,
  computeUnitsPerPoint,
  scaleLabelFor,
  type PlanTakeoffAssembly,
  type PlanTakeoffAssemblyCreate,
  type PlanTakeoffAssemblyLine,
  type PlanTakeoffAssemblyUpdate,
  type PlanTakeoffCalibrationInput,
  type PlanTakeoffKind,
  type PlanTakeoffMeasurement,
  type PlanTakeoffMeasurementCreate,
  type PlanTakeoffMeasurementUpdate,
  type PlanTakeoffPoint,
  type PlanTakeoffProject,
  type PlanTakeoffSheet,
  type PlanToBidTrade,
} from '@fieldline/contracts';
import { renderToBuffer, type TakeoffMarkupSnapshot } from '@fieldline/pdf';
import { and, asc, desc, eq, sql } from 'drizzle-orm';
import type { FastifyRequest } from 'fastify';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
// NOTE: the barrel import below must stay first (circular schema graph — see
// permitLeads/funnel/store.ts for why).
import '../../db/schema';
import {
  planTakeoffAssemblies,
  planTakeoffMeasurements,
  planTakeoffProjects,
  planTakeoffSheets,
} from '../../db/schema/planTakeoff';
import type { Tx } from '../../db/runtime';
import { requireOrg, tenantTx } from '../../http/context';
import { problem } from '../../http/problem';
import { createPlanCanvas, readPlanPdfSheets, withPlanDocument } from '../../services/plan-pdf';
import { renderTakeoffMarkupDrawing, type MarkupGeometry } from '../../services/takeoff-markup';
import { proposeMeasurementsWithAi } from './takeoff-ai';

const MAX_FILE_BYTES = 8 * 1024 * 1024;
const MIN_POINTS: Record<PlanTakeoffKind, number> = { area: 3, length: 2, count: 1 };

type TxRunner = <T>(fn: (tx: Tx) => Promise<T>) => Promise<T>;

// ---------------------------------------------------------------------------------------------
// Store
// ---------------------------------------------------------------------------------------------

export interface NewProject {
  name: string;
  fileName: string | null;
  storageKey: string;
  byteSize: number;
  sha256Hex: string;
  createdByUserId: string | null;
}

export interface NewSheet {
  pageNumber: number;
  pageLabel: string;
  widthPoints: number;
  heightPoints: number;
  rotation: 0 | 90 | 180 | 270;
}

export interface ProjectRecord extends PlanTakeoffProject {
  storageKey: string;
  byteSize: number;
  sha256Hex: string;
}

export type AssemblyResult =
  | { ok: true; assembly: PlanTakeoffAssembly }
  | { ok: false; reason: 'duplicate' | 'not_found' };

export interface PlanTakeoffStore {
  listProjects(orgId: string): Promise<PlanTakeoffProject[]>;
  createProject(orgId: string, input: NewProject, sheets: NewSheet[]): Promise<ProjectRecord>;
  getProject(orgId: string, projectId: string): Promise<ProjectRecord | null>;
  deleteProject(orgId: string, projectId: string): Promise<ProjectRecord | null>;
  listSheets(orgId: string, projectId: string): Promise<PlanTakeoffSheet[]>;
  getSheet(orgId: string, projectId: string, sheetId: string): Promise<PlanTakeoffSheet | null>;
  calibrateSheet(
    orgId: string,
    projectId: string,
    sheetId: string,
    calibration: PlanTakeoffCalibrationInput,
    userId: string | null,
  ): Promise<PlanTakeoffSheet | null>;
  listMeasurements(orgId: string, projectId: string): Promise<PlanTakeoffMeasurement[]>;
  createMeasurement(
    orgId: string,
    projectId: string,
    input: PlanTakeoffMeasurementCreate,
    userId: string | null,
    origin?: { status: 'active' | 'proposed'; method: 'manual' | 'agent' },
  ): Promise<PlanTakeoffMeasurement | null>;
  updateMeasurement(
    orgId: string,
    projectId: string,
    measurementId: string,
    patch: PlanTakeoffMeasurementUpdate,
  ): Promise<PlanTakeoffMeasurement | null>;
  deleteMeasurement(orgId: string, projectId: string, measurementId: string): Promise<boolean>;
  acceptMeasurement(
    orgId: string,
    projectId: string,
    measurementId: string,
    userId: string | null,
  ): Promise<PlanTakeoffMeasurement | null>;
  listAssemblies(orgId: string): Promise<PlanTakeoffAssembly[]>;
  createAssembly(orgId: string, input: PlanTakeoffAssemblyCreate): Promise<AssemblyResult>;
  updateAssembly(orgId: string, id: string, patch: PlanTakeoffAssemblyUpdate): Promise<AssemblyResult>;
  deleteAssembly(orgId: string, id: string): Promise<boolean>;
}

/** Recompute a measurement's quantity from its points at the sheet's current scale. */
function quantityFor(
  kind: PlanTakeoffKind,
  points: readonly PlanTakeoffPoint[],
  sheet: Pick<PlanTakeoffSheet, 'unitsPerPoint' | 'scaleMethod'> | null,
): { quantity: number | null; unit: string; scaleUnitsPerPoint: number | null; scaleMethod: PlanTakeoffSheet['scaleMethod'] } {
  const computed = computeMeasurementQuantity(kind, points, sheet?.unitsPerPoint ?? null);
  return {
    quantity: computed?.quantity ?? null,
    unit: computed?.unit ?? PLAN_TAKEOFF_UNITS[kind],
    scaleUnitsPerPoint: computed && kind !== 'count' ? (sheet?.unitsPerPoint ?? null) : null,
    scaleMethod: computed && kind !== 'count' ? (sheet?.scaleMethod ?? null) : null,
  };
}

function withMaterialLines(
  measurement: PlanTakeoffMeasurement,
  assemblies: ReadonlyMap<string, PlanTakeoffAssembly>,
): PlanTakeoffMeasurement {
  if (!measurement.assemblyId) return { ...measurement, materialLines: null };
  const assembly = assemblies.get(measurement.assemblyId);
  if (!assembly) return { ...measurement, materialLines: null };
  return { ...measurement, materialLines: applyAssembly(measurement.quantity, assembly.lines) };
}

const sortMeasurements = (rows: PlanTakeoffMeasurement[]): PlanTakeoffMeasurement[] =>
  [...rows].sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id));

// ---- memory store (unit tests + pre-migration fallback) ----

interface MemoryProject extends ProjectRecord {
  orgId: string;
}
interface MemorySheet extends PlanTakeoffSheet {
  orgId: string;
}
interface MemoryMeasurement extends PlanTakeoffMeasurement {
  orgId: string;
}
interface MemoryAssembly extends PlanTakeoffAssembly {
  orgId: string;
}

export function createMemoryPlanTakeoffStore(): PlanTakeoffStore {
  const projects = new Map<string, MemoryProject>();
  const sheets = new Map<string, MemorySheet>();
  const measurements = new Map<string, MemoryMeasurement>();
  const assemblies = new Map<string, MemoryAssembly>();
  const now = () => new Date().toISOString();
  const assemblyMap = (orgId: string) =>
    new Map([...assemblies.values()].filter((a) => a.orgId === orgId).map((a) => [a.id, a]));
  const sheetFor = (orgId: string, projectId: string, sheetId: string) => {
    const sheet = sheets.get(sheetId);
    return sheet && sheet.orgId === orgId && sheet.projectId === projectId ? sheet : null;
  };
  const recompute = (m: MemoryMeasurement): MemoryMeasurement => {
    const sheet = sheetFor(m.orgId, m.projectId, m.sheetId);
    const q = quantityFor(m.kind, m.points, sheet);
    return { ...m, ...q, updatedAt: now() };
  };

  return {
    async listProjects(orgId) {
      return [...projects.values()]
        .filter((p) => p.orgId === orgId)
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
        .map(({ orgId: _o, storageKey: _s, byteSize: _b, sha256Hex: _h, ...p }) => p);
    },
    async createProject(orgId, input, newSheets) {
      const project: MemoryProject = {
        id: randomUUID(),
        orgId,
        name: input.name,
        fileName: input.fileName,
        storageKey: input.storageKey,
        byteSize: input.byteSize,
        sha256Hex: input.sha256Hex,
        sheetCount: newSheets.length,
        createdAt: now(),
        updatedAt: now(),
      };
      projects.set(project.id, project);
      for (const s of newSheets) {
        const sheet: MemorySheet = {
          id: randomUUID(),
          orgId,
          projectId: project.id,
          pageNumber: s.pageNumber,
          pageLabel: s.pageLabel,
          widthPoints: s.widthPoints,
          heightPoints: s.heightPoints,
          rotation: s.rotation,
          unitsPerPoint: null,
          scaleMethod: null,
          scaleLabel: null,
          calibration: null,
          calibratedAt: null,
        };
        sheets.set(sheet.id, sheet);
      }
      return project;
    },
    async getProject(orgId, projectId) {
      const project = projects.get(projectId);
      return project && project.orgId === orgId ? project : null;
    },
    async deleteProject(orgId, projectId) {
      const project = projects.get(projectId);
      if (!project || project.orgId !== orgId) return null;
      projects.delete(projectId);
      for (const [id, s] of sheets) if (s.projectId === projectId) sheets.delete(id);
      for (const [id, m] of measurements) if (m.projectId === projectId) measurements.delete(id);
      return project;
    },
    async listSheets(orgId, projectId) {
      return [...sheets.values()]
        .filter((s) => s.orgId === orgId && s.projectId === projectId)
        .sort((a, b) => a.pageNumber - b.pageNumber)
        .map(({ orgId: _o, ...s }) => s);
    },
    async getSheet(orgId, projectId, sheetId) {
      const sheet = sheetFor(orgId, projectId, sheetId);
      if (!sheet) return null;
      const { orgId: _o, ...rest } = sheet;
      return rest;
    },
    async calibrateSheet(orgId, projectId, sheetId, calibration) {
      const sheet = sheetFor(orgId, projectId, sheetId);
      if (!sheet) return null;
      const updated: MemorySheet = {
        ...sheet,
        unitsPerPoint: computeUnitsPerPoint(calibration),
        scaleMethod: calibration.method,
        scaleLabel: scaleLabelFor(calibration),
        calibration,
        calibratedAt: now(),
      };
      sheets.set(sheetId, updated);
      // Quantities on this sheet follow the new scale.
      for (const [id, m] of measurements) {
        if (m.sheetId === sheetId) measurements.set(id, recompute(m));
      }
      const { orgId: _o, ...rest } = updated;
      return rest;
    },
    async listMeasurements(orgId, projectId) {
      const map = assemblyMap(orgId);
      return sortMeasurements(
        [...measurements.values()]
          .filter((m) => m.orgId === orgId && m.projectId === projectId)
          .map(({ orgId: _o, ...m }) => withMaterialLines(m, map)),
      );
    },
    async createMeasurement(orgId, projectId, input, _userId, origin) {
      const sheet = sheetFor(orgId, projectId, input.sheetId);
      if (!sheet) return null;
      const q = quantityFor(input.kind, input.points, sheet);
      const measurement: MemoryMeasurement = {
        id: randomUUID(),
        orgId,
        projectId,
        sheetId: input.sheetId,
        kind: input.kind,
        status: origin?.status ?? 'active',
        method: origin?.method ?? 'manual',
        label: input.label,
        trade: input.trade ?? null,
        points: [...input.points],
        ...q,
        assemblyId: null,
        materialLines: null,
        linkedLineKey: null,
        linkedLineLabel: null,
        createdAt: now(),
        updatedAt: now(),
      };
      measurements.set(measurement.id, measurement);
      const { orgId: _o, ...rest } = measurement;
      return rest;
    },
    async updateMeasurement(orgId, projectId, measurementId, patch) {
      const found = measurements.get(measurementId);
      if (!found || found.orgId !== orgId || found.projectId !== projectId) return null;
      let next: MemoryMeasurement = {
        ...found,
        label: patch.label ?? found.label,
        trade: patch.trade !== undefined ? patch.trade : found.trade,
        points: patch.points ? [...patch.points] : found.points,
        assemblyId: patch.assemblyId !== undefined ? patch.assemblyId : found.assemblyId,
        linkedLineKey: patch.linkedLineKey !== undefined ? patch.linkedLineKey : found.linkedLineKey,
        linkedLineLabel:
          patch.linkedLineLabel !== undefined ? patch.linkedLineLabel : found.linkedLineLabel,
      };
      next = recompute(next);
      measurements.set(measurementId, next);
      const { orgId: _o, ...rest } = next;
      return withMaterialLines(rest, assemblyMap(orgId));
    },
    async deleteMeasurement(orgId, projectId, measurementId) {
      const found = measurements.get(measurementId);
      if (!found || found.orgId !== orgId || found.projectId !== projectId) return false;
      measurements.delete(measurementId);
      return true;
    },
    async acceptMeasurement(orgId, projectId, measurementId) {
      const found = measurements.get(measurementId);
      if (!found || found.orgId !== orgId || found.projectId !== projectId) return null;
      if (found.status !== 'proposed') return null;
      const next = recompute({ ...found, status: 'active', method: 'agent-accepted' });
      measurements.set(measurementId, next);
      const { orgId: _o, ...rest } = next;
      return withMaterialLines(rest, assemblyMap(orgId));
    },
    async listAssemblies(orgId) {
      return [...assemblies.values()]
        .filter((a) => a.orgId === orgId)
        .sort((a, b) => a.trade.localeCompare(b.trade) || a.name.localeCompare(b.name))
        .map(({ orgId: _o, ...a }) => a);
    },
    async createAssembly(orgId, input) {
      const dup = [...assemblies.values()].some((a) => a.orgId === orgId && a.name === input.name);
      if (dup) return { ok: false, reason: 'duplicate' };
      const assembly: MemoryAssembly = {
        id: randomUUID(),
        orgId,
        name: input.name,
        trade: input.trade,
        unit: input.unit,
        lines: input.lines.map((l) => ({ ...l })),
        updatedAt: now(),
      };
      assemblies.set(assembly.id, assembly);
      const { orgId: _o, ...rest } = assembly;
      return { ok: true, assembly: rest };
    },
    async updateAssembly(orgId, id, patch) {
      const found = assemblies.get(id);
      if (!found || found.orgId !== orgId) return { ok: false, reason: 'not_found' };
      const next: MemoryAssembly = {
        ...found,
        name: patch.name ?? found.name,
        trade: patch.trade ?? found.trade,
        unit: patch.unit ?? found.unit,
        lines: patch.lines ? patch.lines.map((l) => ({ ...l })) : found.lines,
        updatedAt: now(),
      };
      const dup = [...assemblies.values()].some(
        (a) => a.orgId === orgId && a.name === next.name && a.id !== id,
      );
      if (dup) return { ok: false, reason: 'duplicate' };
      assemblies.set(id, next);
      const { orgId: _o, ...rest } = next;
      return { ok: true, assembly: rest };
    },
    async deleteAssembly(orgId, id) {
      const found = assemblies.get(id);
      if (!found || found.orgId !== orgId) return false;
      assemblies.delete(id);
      for (const [mid, m] of measurements) {
        if (m.assemblyId === id) measurements.set(mid, { ...m, assemblyId: null });
      }
      return true;
    },
  };
}

// ---- DB store ----

type ProjectRow = typeof planTakeoffProjects.$inferSelect;
type SheetRow = typeof planTakeoffSheets.$inferSelect;
type MeasurementRow = typeof planTakeoffMeasurements.$inferSelect;
type AssemblyRow = typeof planTakeoffAssemblies.$inferSelect;

export function rowToProject(row: ProjectRow): ProjectRecord {
  return {
    id: row.id,
    name: row.name,
    fileName: row.fileName,
    sheetCount: row.sheetCount,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
    storageKey: row.storageKey,
    byteSize: row.byteSize,
    sha256Hex: row.sha256Hex,
  };
}

export function rowToSheet(row: SheetRow): PlanTakeoffSheet {
  return {
    id: row.id,
    projectId: row.projectId,
    pageNumber: row.pageNumber,
    pageLabel: row.pageLabel,
    widthPoints: row.widthPoints,
    heightPoints: row.heightPoints,
    rotation: row.rotation,
    unitsPerPoint: row.unitsPerPoint,
    scaleMethod: row.scaleMethod,
    scaleLabel: row.scaleLabel,
    calibration: row.calibration,
    calibratedAt: row.calibratedAt ? row.calibratedAt.toISOString() : null,
  };
}

export function rowToMeasurement(row: MeasurementRow): PlanTakeoffMeasurement {
  return {
    id: row.id,
    projectId: row.projectId,
    sheetId: row.sheetId,
    kind: row.kind,
    status: row.status,
    method: row.method,
    label: row.label,
    trade: (row.trade as PlanToBidTrade | null) ?? null,
    points: row.points,
    quantity: row.quantity,
    unit: row.unit,
    scaleUnitsPerPoint: row.scaleUnitsPerPoint,
    scaleMethod: row.scaleMethod,
    assemblyId: row.assemblyId,
    materialLines: null,
    linkedLineKey: row.linkedLineKey,
    linkedLineLabel: row.linkedLineLabel,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

export function rowToAssembly(row: AssemblyRow): PlanTakeoffAssembly {
  return {
    id: row.id,
    name: row.name,
    trade: row.trade as PlanToBidTrade,
    unit: row.unit,
    lines: row.lines as PlanTakeoffAssemblyLine[],
    updatedAt: row.updatedAt.toISOString(),
  };
}

export function createDbPlanTakeoffStore(run: TxRunner): PlanTakeoffStore {
  const loadAssemblies = async (tx: Tx, orgId: string) => {
    const rows = await tx
      .select()
      .from(planTakeoffAssemblies)
      .where(eq(planTakeoffAssemblies.orgId, orgId));
    return new Map(rows.map((r) => [r.id, rowToAssembly(r)]));
  };
  const sheetRow = async (tx: Tx, orgId: string, projectId: string, sheetId: string) => {
    const [row] = await tx
      .select()
      .from(planTakeoffSheets)
      .where(
        and(
          eq(planTakeoffSheets.orgId, orgId),
          eq(planTakeoffSheets.projectId, projectId),
          eq(planTakeoffSheets.id, sheetId),
        ),
      )
      .limit(1);
    return row ?? null;
  };
  const recomputeRow = async (tx: Tx, row: MeasurementRow): Promise<MeasurementRow> => {
    const sheet = await sheetRow(tx, row.orgId, row.projectId, row.sheetId);
    const q = quantityFor(row.kind, row.points, sheet ? rowToSheet(sheet) : null);
    const [updated] = await tx
      .update(planTakeoffMeasurements)
      .set({ ...q, revision: sql`${planTakeoffMeasurements.revision} + 1`, updatedAt: new Date() })
      .where(and(eq(planTakeoffMeasurements.orgId, row.orgId), eq(planTakeoffMeasurements.id, row.id)))
      .returning();
    return updated ?? row;
  };

  return {
    async listProjects(orgId) {
      return run(async (tx) => {
        const rows = await tx
          .select()
          .from(planTakeoffProjects)
          .where(eq(planTakeoffProjects.orgId, orgId))
          .orderBy(desc(planTakeoffProjects.createdAt))
          .limit(100);
        return rows.map((r) => {
          const { storageKey: _s, byteSize: _b, sha256Hex: _h, ...p } = rowToProject(r);
          return p;
        });
      });
    },
    async createProject(orgId, input, newSheets) {
      return run(async (tx) => {
        const [row] = await tx
          .insert(planTakeoffProjects)
          .values({
            orgId,
            name: input.name,
            fileName: input.fileName,
            storageKey: input.storageKey,
            byteSize: input.byteSize,
            sha256Hex: input.sha256Hex,
            sheetCount: newSheets.length,
            createdByUserId: input.createdByUserId,
          })
          .returning();
        if (!row) throw new Error('takeoff project insert returned no row');
        if (newSheets.length > 0) {
          await tx.insert(planTakeoffSheets).values(
            newSheets.map((s) => ({
              orgId,
              projectId: row.id,
              pageNumber: s.pageNumber,
              pageLabel: s.pageLabel,
              widthPoints: s.widthPoints,
              heightPoints: s.heightPoints,
              rotation: s.rotation,
            })),
          );
        }
        return rowToProject(row);
      });
    },
    async getProject(orgId, projectId) {
      return run(async (tx) => {
        const [row] = await tx
          .select()
          .from(planTakeoffProjects)
          .where(and(eq(planTakeoffProjects.orgId, orgId), eq(planTakeoffProjects.id, projectId)))
          .limit(1);
        return row ? rowToProject(row) : null;
      });
    },
    async deleteProject(orgId, projectId) {
      return run(async (tx) => {
        const [row] = await tx
          .delete(planTakeoffProjects)
          .where(and(eq(planTakeoffProjects.orgId, orgId), eq(planTakeoffProjects.id, projectId)))
          .returning();
        return row ? rowToProject(row) : null;
      });
    },
    async listSheets(orgId, projectId) {
      return run(async (tx) => {
        const rows = await tx
          .select()
          .from(planTakeoffSheets)
          .where(
            and(eq(planTakeoffSheets.orgId, orgId), eq(planTakeoffSheets.projectId, projectId)),
          )
          .orderBy(asc(planTakeoffSheets.pageNumber));
        return rows.map(rowToSheet);
      });
    },
    async getSheet(orgId, projectId, sheetId) {
      return run(async (tx) => {
        const row = await sheetRow(tx, orgId, projectId, sheetId);
        return row ? rowToSheet(row) : null;
      });
    },
    async calibrateSheet(orgId, projectId, sheetId, calibration, userId) {
      return run(async (tx) => {
        const unitsPerPoint = computeUnitsPerPoint(calibration);
        const [row] = await tx
          .update(planTakeoffSheets)
          .set({
            unitsPerPoint,
            scaleMethod: calibration.method,
            scaleLabel: scaleLabelFor(calibration),
            calibration,
            calibratedByUserId: userId,
            calibratedAt: new Date(),
            revision: sql`${planTakeoffSheets.revision} + 1`,
            updatedAt: new Date(),
          })
          .where(
            and(
              eq(planTakeoffSheets.orgId, orgId),
              eq(planTakeoffSheets.projectId, projectId),
              eq(planTakeoffSheets.id, sheetId),
            ),
          )
          .returning();
        if (!row) return null;
        // Quantities on this sheet follow the new scale.
        const affected = await tx
          .select()
          .from(planTakeoffMeasurements)
          .where(
            and(
              eq(planTakeoffMeasurements.orgId, orgId),
              eq(planTakeoffMeasurements.sheetId, sheetId),
            ),
          );
        for (const m of affected) await recomputeRow(tx, m);
        return rowToSheet(row);
      });
    },
    async listMeasurements(orgId, projectId) {
      return run(async (tx) => {
        const rows = await tx
          .select()
          .from(planTakeoffMeasurements)
          .where(
            and(
              eq(planTakeoffMeasurements.orgId, orgId),
              eq(planTakeoffMeasurements.projectId, projectId),
            ),
          )
          .orderBy(asc(planTakeoffMeasurements.createdAt));
        const map = await loadAssemblies(tx, orgId);
        return sortMeasurements(rows.map((r) => withMaterialLines(rowToMeasurement(r), map)));
      });
    },
    async createMeasurement(orgId, projectId, input, userId, origin) {
      return run(async (tx) => {
        const sheet = await sheetRow(tx, orgId, projectId, input.sheetId);
        if (!sheet) return null;
        const q = quantityFor(input.kind, input.points, rowToSheet(sheet));
        const [row] = await tx
          .insert(planTakeoffMeasurements)
          .values({
            orgId,
            projectId,
            sheetId: input.sheetId,
            kind: input.kind,
            status: origin?.status ?? 'active',
            method: origin?.method ?? 'manual',
            label: input.label,
            trade: input.trade ?? null,
            points: [...input.points],
            ...q,
            createdByUserId: userId,
          })
          .returning();
        return row ? rowToMeasurement(row) : null;
      });
    },
    async updateMeasurement(orgId, projectId, measurementId, patch) {
      return run(async (tx) => {
        const [current] = await tx
          .select()
          .from(planTakeoffMeasurements)
          .where(
            and(
              eq(planTakeoffMeasurements.orgId, orgId),
              eq(planTakeoffMeasurements.projectId, projectId),
              eq(planTakeoffMeasurements.id, measurementId),
            ),
          )
          .limit(1);
        if (!current) return null;
        const [row] = await tx
          .update(planTakeoffMeasurements)
          .set({
            label: patch.label ?? current.label,
            trade: patch.trade !== undefined ? patch.trade : current.trade,
            points: patch.points ? [...patch.points] : current.points,
            assemblyId: patch.assemblyId !== undefined ? patch.assemblyId : current.assemblyId,
            linkedLineKey:
              patch.linkedLineKey !== undefined ? patch.linkedLineKey : current.linkedLineKey,
            linkedLineLabel:
              patch.linkedLineLabel !== undefined
                ? patch.linkedLineLabel
                : current.linkedLineLabel,
            revision: sql`${planTakeoffMeasurements.revision} + 1`,
            updatedAt: new Date(),
          })
          .where(
            and(eq(planTakeoffMeasurements.orgId, orgId), eq(planTakeoffMeasurements.id, measurementId)),
          )
          .returning();
        if (!row) return null;
        const recomputed = await recomputeRow(tx, row);
        const map = await loadAssemblies(tx, orgId);
        return withMaterialLines(rowToMeasurement(recomputed), map);
      });
    },
    async deleteMeasurement(orgId, projectId, measurementId) {
      return run(async (tx) => {
        const deleted = await tx
          .delete(planTakeoffMeasurements)
          .where(
            and(
              eq(planTakeoffMeasurements.orgId, orgId),
              eq(planTakeoffMeasurements.projectId, projectId),
              eq(planTakeoffMeasurements.id, measurementId),
            ),
          )
          .returning({ id: planTakeoffMeasurements.id });
        return deleted.length > 0;
      });
    },
    async acceptMeasurement(orgId, projectId, measurementId, userId) {
      return run(async (tx) => {
        const [row] = await tx
          .update(planTakeoffMeasurements)
          .set({
            status: 'active',
            method: 'agent-accepted',
            acceptedByUserId: userId,
            acceptedAt: new Date(),
            revision: sql`${planTakeoffMeasurements.revision} + 1`,
            updatedAt: new Date(),
          })
          .where(
            and(
              eq(planTakeoffMeasurements.orgId, orgId),
              eq(planTakeoffMeasurements.projectId, projectId),
              eq(planTakeoffMeasurements.id, measurementId),
              eq(planTakeoffMeasurements.status, 'proposed'),
            ),
          )
          .returning();
        if (!row) return null;
        const recomputed = await recomputeRow(tx, row);
        const map = await loadAssemblies(tx, orgId);
        return withMaterialLines(rowToMeasurement(recomputed), map);
      });
    },
    async listAssemblies(orgId) {
      return run(async (tx) => {
        const rows = await tx
          .select()
          .from(planTakeoffAssemblies)
          .where(eq(planTakeoffAssemblies.orgId, orgId))
          .orderBy(asc(planTakeoffAssemblies.trade), asc(planTakeoffAssemblies.name));
        return rows.map(rowToAssembly);
      });
    },
    async createAssembly(orgId, input) {
      return run(async (tx) => {
        const [existing] = await tx
          .select({ id: planTakeoffAssemblies.id })
          .from(planTakeoffAssemblies)
          .where(
            and(eq(planTakeoffAssemblies.orgId, orgId), eq(planTakeoffAssemblies.name, input.name)),
          )
          .limit(1);
        if (existing) return { ok: false as const, reason: 'duplicate' as const };
        const [row] = await tx
          .insert(planTakeoffAssemblies)
          .values({
            orgId,
            name: input.name,
            trade: input.trade,
            unit: input.unit,
            lines: input.lines.map((l) => ({ ...l })),
          })
          .returning();
        if (!row) throw new Error('assembly insert returned no row');
        return { ok: true as const, assembly: rowToAssembly(row) };
      });
    },
    async updateAssembly(orgId, id, patch) {
      return run(async (tx) => {
        const [current] = await tx
          .select()
          .from(planTakeoffAssemblies)
          .where(and(eq(planTakeoffAssemblies.orgId, orgId), eq(planTakeoffAssemblies.id, id)))
          .limit(1);
        if (!current) return { ok: false as const, reason: 'not_found' as const };
        const nextName = patch.name ?? current.name;
        if (nextName !== current.name) {
          const [clash] = await tx
            .select({ id: planTakeoffAssemblies.id })
            .from(planTakeoffAssemblies)
            .where(
              and(
                eq(planTakeoffAssemblies.orgId, orgId),
                eq(planTakeoffAssemblies.name, nextName),
              ),
            )
            .limit(1);
          if (clash && clash.id !== id) return { ok: false as const, reason: 'duplicate' as const };
        }
        const [row] = await tx
          .update(planTakeoffAssemblies)
          .set({
            name: nextName,
            trade: patch.trade ?? current.trade,
            unit: patch.unit ?? current.unit,
            lines: patch.lines ? patch.lines.map((l) => ({ ...l })) : current.lines,
            revision: sql`${planTakeoffAssemblies.revision} + 1`,
            updatedAt: new Date(),
          })
          .where(and(eq(planTakeoffAssemblies.orgId, orgId), eq(planTakeoffAssemblies.id, id)))
          .returning();
        if (!row) throw new Error('assembly update returned no row');
        return { ok: true as const, assembly: rowToAssembly(row) };
      });
    },
    async deleteAssembly(orgId, id) {
      return run(async (tx) => {
        // Measurements keep their quantities; the assembly link is cleared.
        await tx
          .update(planTakeoffMeasurements)
          .set({ assemblyId: null, updatedAt: new Date() })
          .where(
            and(
              eq(planTakeoffMeasurements.orgId, orgId),
              eq(planTakeoffMeasurements.assemblyId, id),
            ),
          );
        const deleted = await tx
          .delete(planTakeoffAssemblies)
          .where(and(eq(planTakeoffAssemblies.orgId, orgId), eq(planTakeoffAssemblies.id, id)))
          .returning({ id: planTakeoffAssemblies.id });
        return deleted.length > 0;
      });
    },
  };
}

/** DB store with in-memory fallback (migration 0114 not applied yet → process-lifetime state). */
export function createResilientPlanTakeoffStore(
  db: PlanTakeoffStore,
  memory: PlanTakeoffStore,
): PlanTakeoffStore {
  const wrap = <T>(fn: (s: PlanTakeoffStore) => Promise<T>): Promise<T> =>
    fn(db).catch(() => fn(memory));
  return {
    listProjects: (orgId) => wrap((s) => s.listProjects(orgId)),
    createProject: (orgId, input, sheets) => wrap((s) => s.createProject(orgId, input, sheets)),
    getProject: (orgId, id) => wrap((s) => s.getProject(orgId, id)),
    deleteProject: (orgId, id) => wrap((s) => s.deleteProject(orgId, id)),
    listSheets: (orgId, id) => wrap((s) => s.listSheets(orgId, id)),
    getSheet: (orgId, pid, sid) => wrap((s) => s.getSheet(orgId, pid, sid)),
    calibrateSheet: (orgId, pid, sid, cal, uid) => wrap((s) => s.calibrateSheet(orgId, pid, sid, cal, uid)),
    listMeasurements: (orgId, id) => wrap((s) => s.listMeasurements(orgId, id)),
    createMeasurement: (orgId, pid, input, uid, origin) =>
      wrap((s) => s.createMeasurement(orgId, pid, input, uid, origin)),
    updateMeasurement: (orgId, pid, mid, patch) => wrap((s) => s.updateMeasurement(orgId, pid, mid, patch)),
    deleteMeasurement: (orgId, pid, mid) => wrap((s) => s.deleteMeasurement(orgId, pid, mid)),
    acceptMeasurement: (orgId, pid, mid, uid) => wrap((s) => s.acceptMeasurement(orgId, pid, mid, uid)),
    listAssemblies: (orgId) => wrap((s) => s.listAssemblies(orgId)),
    createAssembly: (orgId, input) => wrap((s) => s.createAssembly(orgId, input)),
    updateAssembly: (orgId, id, patch) => wrap((s) => s.updateAssembly(orgId, id, patch)),
    deleteAssembly: (orgId, id) => wrap((s) => s.deleteAssembly(orgId, id)),
  };
}

// ---------------------------------------------------------------------------------------------
// Routes
// ---------------------------------------------------------------------------------------------

const ProjectParams = z.object({ projectId: z.string().uuid() });
const SheetParams = z.object({ projectId: z.string().uuid(), sheetId: z.string().uuid() });
const MeasurementParams = z.object({
  projectId: z.string().uuid(),
  measurementId: z.string().uuid(),
});
const IdParams = z.object({ id: z.string().uuid() });

const PROJECTS_NOTE =
  'Plan takeoff projects for this company. Quantities come only from measurements drawn on a calibrated sheet.';
const ASSEMBLIES_NOTE =
  'Your material assemblies. Prices are yours to enter — a blank price stays "Price missing".';

function validatePoints(
  kind: PlanTakeoffKind,
  points: readonly PlanTakeoffPoint[],
  sheet: PlanTakeoffSheet,
): void {
  if (points.length < MIN_POINTS[kind]) {
    throw problem(
      'validation_failed',
      kind === 'area'
        ? 'An area needs at least 3 points around the region.'
        : kind === 'length'
          ? 'A length needs at least 2 points along the run.'
          : 'A count needs at least 1 marker.',
    );
  }
  for (const point of points) {
    if (point.x < 0 || point.y < 0 || point.x > sheet.widthPoints || point.y > sheet.heightPoints) {
      throw problem('validation_failed', 'Measurement points must stay on the sheet.');
    }
  }
}

/** Render one sheet page to a PNG (for the AI proposals hook). */
export async function renderSheetPng(
  bytes: Buffer,
  sheet: { pageNumber: number; rotation: 0 | 90 | 180 | 270 },
): Promise<string> {
  return withPlanDocument(new Uint8Array(bytes), 20_000, true, async (document) => {
    const page = await document.getPage(sheet.pageNumber);
    const upright = page.getViewport({ scale: 1, rotation: sheet.rotation });
    const viewport = page.getViewport({
      scale: Math.min(2, 1600 / Math.max(upright.width, upright.height)),
      rotation: sheet.rotation,
    });
    const { canvas } = createPlanCanvas(document, Math.ceil(viewport.width), Math.ceil(viewport.height));
    await page.render({
      canvas: canvas as unknown as Parameters<typeof page.render>[0]['canvas'],
      viewport,
      background: '#ffffff',
      annotationMode: 0,
    }).promise;
    return canvas.toBuffer('image/png').toString('base64');
  });
}

/**
 * Shared in-memory fallback store (one per process). Hoisted to module scope so
 * the plan import routes (planImport.ts) read and write the same fallback state
 * as the takeoff routes when the DB store is unavailable.
 */
const sharedMemoryStore = createMemoryPlanTakeoffStore();

/** The takeoff store for one request: DB store with the shared memory fallback. */
export function planTakeoffStoreFor(request: FastifyRequest): PlanTakeoffStore {
  return createResilientPlanTakeoffStore(
    createDbPlanTakeoffStore((fn) => tenantTx(request, fn)),
    sharedMemoryStore,
  );
}

export function registerPlanTakeoffRoutes(app: Parameters<FastifyPluginAsyncZod>[0]): void {
  const storeFor = planTakeoffStoreFor;

  const requireProject = async (request: FastifyRequest, projectId: string) => {
    const { orgId, userId } = requireOrg(request);
    const project = await storeFor(request).getProject(orgId, projectId);
    if (!project) throw problem('not_found', 'That takeoff project does not exist.');
    return { orgId, userId, project };
  };

  app.get(
    '/plan-to-bid/takeoff/projects',
    {
      config: { permission: 'estimate:read', rateLimit: { max: 60, timeWindow: '1 minute' } },
      schema: {
        tags: ['plan-to-bid'],
        summary: 'List plan takeoff projects',
        response: { 200: PlanTakeoffProjectsListSchema },
      },
    },
    async (request) => {
      const { orgId } = requireOrg(request);
      const projects = await storeFor(request).listProjects(orgId);
      return { projects, note: PROJECTS_NOTE };
    },
  );

  app.post(
    '/plan-to-bid/takeoff/projects',
    {
      bodyLimit: 12 * 1024 * 1024,
      config: { permission: 'estimate:write', rateLimit: { max: 10, timeWindow: '1 minute' } },
      schema: {
        tags: ['plan-to-bid'],
        summary: 'Upload a plan PDF as a takeoff project (sheets are read from its pages)',
        body: PlanTakeoffProjectCreateSchema,
        response: { 200: PlanTakeoffProjectDetailSchema },
      },
    },
    async (request) => {
      const { orgId, userId } = requireOrg(request);
      const { name, file } = request.body;
      const bytes = Buffer.from(file.data, 'base64');
      if (bytes.length === 0 || bytes.length > MAX_FILE_BYTES) {
        throw problem('validation_failed', 'That plan file is larger than 8 MB. Export the plan pages alone, or a smaller file.');
      }
      if (bytes.length > request.server.config.storage.maxUploadBytes) {
        throw problem('validation_failed', 'That plan file is larger than this server accepts.');
      }
      let sheetMeta: NewSheet[];
      try {
        sheetMeta = await readPlanPdfSheets(new Uint8Array(bytes), 60);
      } catch (err) {
        request.log.info({ err: (err as Error).message }, 'plan takeoff pdf could not be read');
        throw problem('validation_failed', 'That PDF could not be opened as a plan set. Upload a PDF exported from CAD.');
      }
      if (sheetMeta.length === 0) {
        throw problem('validation_failed', 'That PDF has no readable sheets.');
      }
      const id = randomUUID();
      const storageKey = `orgs/${orgId}/plan-takeoff/${id}`;
      const sha256Hex = createHash('sha256').update(bytes).digest('hex');
      await request.server.storage.put(storageKey, bytes, 'application/pdf');
      const store = storeFor(request);
      let project: ProjectRecord;
      try {
        project = await store.createProject(
          orgId,
          {
            name,
            fileName: file.name ?? null,
            storageKey,
            byteSize: bytes.length,
            sha256Hex,
            createdByUserId: userId,
          },
          sheetMeta,
        );
      } catch (err) {
        await request.server.storage.delete(storageKey).catch(() => undefined);
        throw err;
      }
      const sheets = await store.listSheets(orgId, project.id);
      const { storageKey: _s, byteSize: _b, sha256Hex: _h, ...dto } = project;
      return { project: dto, sheets, measurements: [] };
    },
  );

  app.get(
    '/plan-to-bid/takeoff/projects/:projectId',
    {
      config: { permission: 'estimate:read', rateLimit: { max: 60, timeWindow: '1 minute' } },
      schema: {
        tags: ['plan-to-bid'],
        summary: 'One takeoff project with its sheets and measurements',
        params: ProjectParams,
        response: { 200: PlanTakeoffProjectDetailSchema },
      },
    },
    async (request) => {
      const { orgId, project } = await requireProject(request, request.params.projectId);
      const store = storeFor(request);
      const [sheets, measurements] = await Promise.all([
        store.listSheets(orgId, project.id),
        store.listMeasurements(orgId, project.id),
      ]);
      const { storageKey: _s, byteSize: _b, sha256Hex: _h, ...dto } = project;
      return { project: dto, sheets, measurements };
    },
  );

  app.delete(
    '/plan-to-bid/takeoff/projects/:projectId',
    {
      config: { permission: 'estimate:write', rateLimit: { max: 30, timeWindow: '1 minute' } },
      schema: {
        tags: ['plan-to-bid'],
        summary: 'Delete a takeoff project, its sheets, measurements and stored PDF',
        params: ProjectParams,
        response: { 200: PlanTakeoffOkSchema },
      },
    },
    async (request) => {
      const { orgId } = requireOrg(request);
      const deleted = await storeFor(request).deleteProject(orgId, request.params.projectId);
      if (!deleted) throw problem('not_found', 'That takeoff project does not exist.');
      await request.server.storage.delete(deleted.storageKey).catch(() => undefined);
      return { ok: true };
    },
  );

  app.get(
    '/plan-to-bid/takeoff/projects/:projectId/sheets/:sheetId/content',
    {
      config: { permission: 'estimate:read', rateLimit: { max: 120, timeWindow: '1 minute' } },
      schema: {
        tags: ['plan-to-bid'],
        summary: 'The stored plan PDF bytes (for the in-browser sheet viewer)',
        params: SheetParams,
      },
    },
    async (request, reply) => {
      const { project } = await requireProject(request, request.params.projectId);
      const bytes = await request.server.storage.get(project.storageKey).catch(() => null);
      if (!bytes || bytes.length !== project.byteSize) {
        throw problem('not_found', 'The stored plan file is unavailable.');
      }
      if (createHash('sha256').update(bytes).digest('hex') !== project.sha256Hex) {
        throw problem('conflict', 'The stored plan file does not match its record.');
      }
      return reply
        .type('application/pdf')
        .header('cache-control', 'private, no-store')
        .header('x-content-type-options', 'nosniff')
        .send(bytes);
    },
  );

  app.post(
    '/plan-to-bid/takeoff/projects/:projectId/sheets/:sheetId/calibration',
    {
      config: { permission: 'estimate:write', rateLimit: { max: 30, timeWindow: '1 minute' } },
      schema: {
        tags: ['plan-to-bid'],
        summary: 'Calibrate a sheet scale (two picked points on a known dimension, or a stated scale)',
        params: SheetParams,
        body: PlanTakeoffCalibrationInputSchema,
        response: { 200: PlanTakeoffSheetSchema },
      },
    },
    async (request) => {
      const { orgId, userId } = await requireProject(request, request.params.projectId);
      const store = storeFor(request);
      const sheet = await store.getSheet(orgId, request.params.projectId, request.params.sheetId);
      if (!sheet) throw problem('not_found', 'That sheet does not exist in this project.');
      const calibration = request.body;
      if (calibration.method === 'two_point') {
        for (const point of [calibration.pointA, calibration.pointB]) {
          if (point.x < 0 || point.y < 0 || point.x > sheet.widthPoints || point.y > sheet.heightPoints) {
            throw problem('validation_failed', 'Pick calibration points on the sheet.');
          }
        }
      }
      try {
        computeUnitsPerPoint(calibration);
      } catch (err) {
        throw problem('validation_failed', (err as Error).message);
      }
      const updated = await store.calibrateSheet(
        orgId,
        request.params.projectId,
        request.params.sheetId,
        calibration,
        userId,
      );
      if (!updated) throw problem('not_found', 'That sheet does not exist in this project.');
      return updated;
    },
  );

  app.post(
    '/plan-to-bid/takeoff/projects/:projectId/measurements',
    {
      config: { permission: 'estimate:write', rateLimit: { max: 60, timeWindow: '1 minute' } },
      schema: {
        tags: ['plan-to-bid'],
        summary: 'Save a measurement drawn on a sheet (quantity computed at the sheet scale)',
        params: ProjectParams,
        body: PlanTakeoffMeasurementCreateSchema,
        response: { 200: PlanTakeoffMeasurementSchema },
      },
    },
    async (request) => {
      const { orgId, userId } = await requireProject(request, request.params.projectId);
      const store = storeFor(request);
      const sheet = await store.getSheet(orgId, request.params.projectId, request.body.sheetId);
      if (!sheet) throw problem('not_found', 'That sheet does not exist in this project.');
      validatePoints(request.body.kind, request.body.points, sheet);
      const created = await store.createMeasurement(orgId, request.params.projectId, request.body, userId);
      if (!created) throw problem('not_found', 'That sheet does not exist in this project.');
      return created;
    },
  );

  app.patch(
    '/plan-to-bid/takeoff/projects/:projectId/measurements/:measurementId',
    {
      config: { permission: 'estimate:write', rateLimit: { max: 60, timeWindow: '1 minute' } },
      schema: {
        tags: ['plan-to-bid'],
        summary: 'Edit a measurement (label, trade, points, assembly, takeoff-line link)',
        params: MeasurementParams,
        body: PlanTakeoffMeasurementUpdateSchema,
        response: { 200: PlanTakeoffMeasurementSchema },
      },
    },
    async (request) => {
      const { orgId } = await requireProject(request, request.params.projectId);
      const store = storeFor(request);
      if (request.body.points) {
        const measurements = await store.listMeasurements(orgId, request.params.projectId);
        const current = measurements.find((m) => m.id === request.params.measurementId);
        if (!current) throw problem('not_found', 'That measurement does not exist.');
        const sheet = await store.getSheet(orgId, request.params.projectId, current.sheetId);
        if (!sheet) throw problem('not_found', 'That sheet does not exist in this project.');
        validatePoints(current.kind, request.body.points, sheet);
      }
      const updated = await store.updateMeasurement(
        orgId,
        request.params.projectId,
        request.params.measurementId,
        request.body,
      );
      if (!updated) throw problem('not_found', 'That measurement does not exist.');
      return updated;
    },
  );

  app.delete(
    '/plan-to-bid/takeoff/projects/:projectId/measurements/:measurementId',
    {
      config: { permission: 'estimate:write', rateLimit: { max: 60, timeWindow: '1 minute' } },
      schema: {
        tags: ['plan-to-bid'],
        summary: 'Delete a measurement (also how an AI proposal is rejected)',
        params: MeasurementParams,
        response: { 200: PlanTakeoffOkSchema },
      },
    },
    async (request) => {
      const { orgId } = await requireProject(request, request.params.projectId);
      const removed = await storeFor(request).deleteMeasurement(
        orgId,
        request.params.projectId,
        request.params.measurementId,
      );
      if (!removed) throw problem('not_found', 'That measurement does not exist.');
      return { ok: true };
    },
  );

  app.post(
    '/plan-to-bid/takeoff/projects/:projectId/measurements/:measurementId/accept',
    {
      config: { permission: 'estimate:write', rateLimit: { max: 60, timeWindow: '1 minute' } },
      schema: {
        tags: ['plan-to-bid'],
        summary: 'Accept an AI-proposed measurement (it becomes a normal measurement)',
        params: MeasurementParams,
        response: { 200: PlanTakeoffMeasurementSchema },
      },
    },
    async (request) => {
      const { orgId, userId } = await requireProject(request, request.params.projectId);
      const accepted = await storeFor(request).acceptMeasurement(
        orgId,
        request.params.projectId,
        request.params.measurementId,
        userId,
      );
      if (!accepted) throw problem('not_found', 'That proposal does not exist or was already reviewed.');
      return accepted;
    },
  );

  app.post(
    '/plan-to-bid/takeoff/projects/:projectId/measurements/:measurementId/assembly',
    {
      config: { permission: 'estimate:write', rateLimit: { max: 60, timeWindow: '1 minute' } },
      schema: {
        tags: ['plan-to-bid'],
        summary: 'Apply (or clear) a material assembly on a measurement',
        params: MeasurementParams,
        body: PlanTakeoffApplyAssemblySchema,
        response: { 200: PlanTakeoffMeasurementSchema },
      },
    },
    async (request) => {
      const { orgId } = await requireProject(request, request.params.projectId);
      const updated = await storeFor(request).updateMeasurement(
        orgId,
        request.params.projectId,
        request.params.measurementId,
        { assemblyId: request.body.assemblyId },
      );
      if (!updated) throw problem('not_found', 'That measurement does not exist.');
      return updated;
    },
  );

  app.get(
    '/plan-to-bid/takeoff/assemblies',
    {
      config: { permission: 'estimate:read', rateLimit: { max: 60, timeWindow: '1 minute' } },
      schema: {
        tags: ['plan-to-bid'],
        summary: 'List material assemblies for this company',
        response: { 200: PlanTakeoffAssembliesListSchema },
      },
    },
    async (request) => {
      const { orgId } = requireOrg(request);
      const assemblies = await storeFor(request).listAssemblies(orgId);
      return { assemblies, note: ASSEMBLIES_NOTE };
    },
  );

  app.post(
    '/plan-to-bid/takeoff/assemblies',
    {
      config: { permission: 'estimate:write', rateLimit: { max: 30, timeWindow: '1 minute' } },
      schema: {
        tags: ['plan-to-bid'],
        summary: 'Create a material assembly (contractor-entered quantities, waste and prices)',
        body: PlanTakeoffAssemblyCreateSchema,
        response: { 200: PlanTakeoffAssemblySchema },
      },
    },
    async (request) => {
      const { orgId } = requireOrg(request);
      const result = await storeFor(request).createAssembly(orgId, request.body);
      if (!result.ok) {
        throw problem('conflict', 'An assembly with that name already exists. Pick a different name or edit the saved assembly.');
      }
      return result.assembly;
    },
  );

  app.patch(
    '/plan-to-bid/takeoff/assemblies/:id',
    {
      config: { permission: 'estimate:write', rateLimit: { max: 30, timeWindow: '1 minute' } },
      schema: {
        tags: ['plan-to-bid'],
        summary: 'Edit a material assembly',
        params: IdParams,
        body: PlanTakeoffAssemblyUpdateSchema,
        response: { 200: PlanTakeoffAssemblySchema },
      },
    },
    async (request) => {
      const { orgId } = requireOrg(request);
      const result = await storeFor(request).updateAssembly(orgId, request.params.id, request.body);
      if (!result.ok) {
        if (result.reason === 'not_found') throw problem('not_found', 'That assembly does not exist.');
        throw problem('conflict', 'Another assembly with that name already exists. Pick a different name.');
      }
      return result.assembly;
    },
  );

  app.delete(
    '/plan-to-bid/takeoff/assemblies/:id',
    {
      config: { permission: 'estimate:write', rateLimit: { max: 30, timeWindow: '1 minute' } },
      schema: {
        tags: ['plan-to-bid'],
        summary: 'Delete a material assembly (measurements keep their quantities)',
        params: IdParams,
        response: { 200: PlanTakeoffOkSchema },
      },
    },
    async (request) => {
      const { orgId } = requireOrg(request);
      const removed = await storeFor(request).deleteAssembly(orgId, request.params.id);
      if (!removed) throw problem('not_found', 'That assembly does not exist.');
      return { ok: true };
    },
  );

  app.post(
    '/plan-to-bid/takeoff/projects/:projectId/export',
    {
      config: { permission: 'estimate:write', rateLimit: { max: 10, timeWindow: '1 minute' } },
      schema: {
        tags: ['plan-to-bid'],
        summary: 'Export a marked-up plan sheet + quantity report as a DRAFT PDF',
        params: ProjectParams,
        body: PlanTakeoffExportRequestSchema,
        response: { 200: PlanTakeoffExportResponseSchema },
      },
    },
    async (request) => {
      const { orgId, project } = await requireProject(request, request.params.projectId);
      const store = storeFor(request);
      const sheet = await store.getSheet(orgId, request.params.projectId, request.body.sheetId);
      if (!sheet) throw problem('not_found', 'That sheet does not exist in this project.');
      const all = await store.listMeasurements(orgId, request.params.projectId);
      const active = all.filter((m) => m.sheetId === sheet.id && m.status === 'active');
      const bytes = await request.server.storage.get(project.storageKey).catch(() => null);
      if (!bytes || bytes.length !== project.byteSize) {
        throw problem('not_found', 'The stored plan file is unavailable.');
      }
      const geometry: MarkupGeometry[] = active.map((m) =>
        m.kind === 'count'
          ? m.points.map((point, i) => ({
              kind: 'count' as const,
              id: `${m.id}-${i}`,
              point,
              symbol: 'circle' as const,
            }))
          : [{ kind: m.kind, id: m.id, rings: [m.points] }],
      ).flat();
      const drawing = await renderTakeoffMarkupDrawing(bytes, sheet, geometry);
      const totals = (['area', 'length', 'count'] as const)
        .map((kind) => {
          const rows = active.filter((m) => m.kind === kind && m.quantity !== null);
          if (rows.length === 0) return null;
          const quantity = rows.reduce((sum, m) => sum + (m.quantity ?? 0), 0);
          return {
            layer: kind,
            quantity: quantity.toLocaleString('en-US', { maximumFractionDigits: 2 }),
            unit: PLAN_TAKEOFF_UNITS[kind],
          };
        })
        .filter((t): t is NonNullable<typeof t> => t !== null);
      const now = new Date();
      const documentId = `TKO-${now.toISOString().slice(0, 10)}-${String(Math.floor(Math.random() * 9000) + 1000)}`;
      const snapshot: TakeoffMarkupSnapshot = {
        kind: 'takeoff_markup',
        meta: {
          documentId,
          revision: 1,
          issuedAt: now.toISOString(),
          organization: { name: request.body.organizationName },
          productName: 'Field Pro',
        },
        planTitle: project.name,
        sheetLabel: sheet.pageLabel,
        revisionLabel: '1',
        scaleLabel: sheet.scaleLabel ?? 'Not calibrated — quantities not measured',
        approvedCount: active.length,
        totals,
        drawing,
        report: {
          draftLabel: 'DRAFT — review before sending',
          scaleNote: sheet.scaleLabel
            ? `Scale: ${sheet.scaleLabel}. Quantities were computed from the drawn points at this scale.`
            : 'This sheet has no calibrated scale. Area and length quantities were not measured; counts only.',
          tradeTotals: tradeTotalsFor(active),
          measurements: active.map((m) => ({
            label: m.label,
            kind: m.kind,
            trade: m.trade,
            quantity: m.quantity,
            unit: m.unit,
            method: m.method,
            scaleLabel: m.scaleMethod
              ? m.scaleMethod === 'two_point'
                ? 'two-point calibration'
                : 'stated scale'
              : null,
            linkedLineLabel: m.linkedLineLabel,
          })),
        },
      };
      const rendered = await renderToBuffer(snapshot);
      return {
        filename: `${documentId}.pdf`,
        contentBase64: rendered.buffer.toString('base64'),
        sha256Hex: rendered.sha256,
        pages: rendered.pageCount,
        measurements: active.length,
      };
    },
  );

  app.post(
    '/plan-to-bid/takeoff/projects/:projectId/sheets/:sheetId/proposals',
    {
      config: { permission: 'estimate:write', rateLimit: { max: 10, timeWindow: '1 minute' } },
      schema: {
        tags: ['plan-to-bid'],
        summary:
          'Ask the connected AI for measurement proposals on a sheet (suggestions only — nothing counts until accepted)',
        params: SheetParams,
        response: { 200: PlanTakeoffProposalsResponseSchema },
      },
    },
    async (request) => {
      const { orgId, userId, project } = await requireProject(request, request.params.projectId);
      const { homeAi, openModel } = request.server.config;
      if (homeAi === null && openModel === null) {
        throw problem(
          'dependency_unavailable',
          'AI proposals need a connected AI model, and none is set up on this server. Measuring by hand still works.',
          { retryable: true },
        );
      }
      const store = storeFor(request);
      const sheet = await store.getSheet(orgId, request.params.projectId, request.params.sheetId);
      if (!sheet) throw problem('not_found', 'That sheet does not exist in this project.');
      const bytes = await request.server.storage.get(project.storageKey).catch(() => null);
      if (!bytes || bytes.length !== project.byteSize) {
        throw problem('not_found', 'The stored plan file is unavailable.');
      }
      const png = await renderSheetPng(bytes, sheet);
      const result = await proposeMeasurementsWithAi(
        { homeAi, openModel },
        png,
        sheet,
        fetch,
        (source, error) =>
          request.log.info({ err: error.message, source }, 'plan takeoff ai proposals failed'),
      );
      if (!result) {
        throw problem(
          'dependency_unavailable',
          'The AI did not return usable proposals. Measuring by hand still works.',
          { retryable: true },
        );
      }
      const proposals: PlanTakeoffMeasurement[] = [];
      for (const draft of result.proposals) {
        const created = await store.createMeasurement(
          orgId,
          request.params.projectId,
          {
            sheetId: sheet.id,
            kind: draft.kind,
            label: draft.label,
            trade: draft.trade,
            points: draft.points,
          },
          userId,
          { status: 'proposed', method: 'agent' },
        );
        if (created) proposals.push(created);
      }
      return {
        proposals,
        aiModel: result.model,
        aiSource: result.source,
        note:
          proposals.length === 0
            ? 'The AI did not suggest any measurements it could see on this sheet. Nothing was added.'
            : `${proposals.length} AI suggestion${proposals.length === 1 ? '' : 's'} added as proposals. They do not count toward any takeoff line until you accept each one.`,
      };
    },
  );
}

/** Per-trade quantity subtotals for the export report (active, measured rows only). */
function tradeTotalsFor(measurements: readonly PlanTakeoffMeasurement[]) {
  const byTrade = new Map<string, Map<string, number>>();
  for (const m of measurements) {
    if (m.quantity === null) continue;
    const trade = m.trade ?? 'unassigned';
    const units = byTrade.get(trade) ?? new Map<string, number>();
    units.set(m.unit, (units.get(m.unit) ?? 0) + m.quantity);
    byTrade.set(trade, units);
  }
  return [...byTrade.entries()].flatMap(([trade, units]) =>
    [...units.entries()].map(([unit, quantity]) => ({ trade, unit, quantity })),
  );
}
