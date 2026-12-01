// Drywall materials pure logic: estimator math, PO-line matching,
// inventory math, and delivery conflict flags. No I/O — stored rooms,
// measurements, PO lines, receipts and schedule tasks are passed in so
// everything stays testable without a database.
//
// Honesty rules: quantities come only from stored room geometry,
// stored takeoff quantities, and contractor-entered assumptions. A
// missing input yields a null quantity and a named missing input —
// never a default, never zero. Waste is applied only when entered.
import {
  DRYWALL_INPUT_LABELS,
  DRYWALL_MATERIAL_KEYWORDS,
  DRYWALL_MATERIAL_LABELS,
  type DrywallInputs,
  type DrywallInventoryLine,
  type DrywallMaterialKey,
  type DrywallMeasurementSource,
  type DrywallResultLine,
  type DrywallResults,
  type DrywallRoomSource,
  type DrywallUnmatchedPoLine,
  type StudioRoom,
} from '@fieldline/contracts';

const round2 = (n: number) => Math.round(n * 100) / 100;
const round4 = (n: number) => Math.round(n * 10000) / 10000;

/** Room sources from a stored House Studio spec. Wall area needs the entered height. */
export function roomSources(
  rooms: StudioRoom[],
  wallHeightFt: number | null,
  includeCeilings: boolean,
): DrywallRoomSource[] {
  return rooms.map((room) => {
    const perimeterFt = round2(2 * (room.w + room.h));
    const floorAreaSqFt = round2(room.w * room.h);
    return {
      roomId: room.id,
      name: room.name,
      kind: room.kind,
      level: room.level,
      widthFt: room.w,
      depthFt: room.h,
      perimeterFt,
      floorAreaSqFt,
      wallAreaSqFt: wallHeightFt === null ? null : round2(perimeterFt * wallHeightFt),
      ceilingAreaSqFt: includeCeilings ? floorAreaSqFt : null,
    };
  });
}

export interface EstimateComputation {
  results: DrywallResults;
  missingInputs: string[];
}

/**
 * Computes board / compound / framing quantities.
 *
 * Board area = room wall area + room ceiling area (when included) +
 * takeoff area measurements (kind 'area', unit SF). Wall length =
 * room perimeters + takeoff length measurements (kind 'length', unit LF).
 * Measurements with a null quantity (uncalibrated sheet) never count
 * and are named in the missing list by label.
 */
export function computeEstimate(
  inputs: DrywallInputs,
  rooms: DrywallRoomSource[],
  measurements: DrywallMeasurementSource[],
): EstimateComputation {
  const missing = new Set<string>();
  const hasRooms = rooms.length > 0;
  const hasMeasurements = measurements.length > 0;
  if (!hasRooms && !hasMeasurements) {
    missing.add(DRYWALL_INPUT_LABELS['rooms']!);
  }
  if (hasRooms && inputs.wallHeightFt === null) {
    missing.add(DRYWALL_INPUT_LABELS['wallHeightFt']!);
  }
  if (inputs.boardSheetSqFt === null) missing.add(DRYWALL_INPUT_LABELS['boardSheetSqFt']!);
  if (inputs.compoundCoverageSqFtPerUnit === null) {
    missing.add(DRYWALL_INPUT_LABELS['compoundCoverageSqFtPerUnit']!);
  }
  if (inputs.framingPieceLengthFt === null) {
    missing.add(DRYWALL_INPUT_LABELS['framingPieceLengthFt']!);
  }
  if (inputs.boardUnitPriceMinor === null) missing.add(DRYWALL_INPUT_LABELS['boardUnitPriceMinor']!);
  if (inputs.compoundUnitPriceMinor === null) {
    missing.add(DRYWALL_INPUT_LABELS['compoundUnitPriceMinor']!);
  }
  if (inputs.framingUnitPriceMinor === null) {
    missing.add(DRYWALL_INPUT_LABELS['framingUnitPriceMinor']!);
  }

  const wasteFactor = inputs.wastePercent === null ? 1 : 1 + inputs.wastePercent / 100;
  const wasteNote =
    inputs.wastePercent === null ? 'no waste added (waste percent not entered)' : `with ${inputs.wastePercent}% entered waste`;

  // Board area: known only when every room wall area is known (or there
  // are no rooms) and at least one source contributed area.
  let boardArea: number | null = null;
  let wallLength: number | null = null;
  if (hasRooms) {
    wallLength = round2(rooms.reduce((sum, r) => sum + r.perimeterFt, 0));
    if (rooms.every((r) => r.wallAreaSqFt !== null)) {
      boardArea = round2(
        rooms.reduce((sum, r) => sum + (r.wallAreaSqFt ?? 0) + (r.ceilingAreaSqFt ?? 0), 0),
      );
    }
  }
  for (const m of measurements) {
    if (m.quantity === null) {
      missing.add(`Quantity for measurement "${m.label}" (sheet not calibrated)`);
      continue;
    }
    if (m.kind === 'area') {
      boardArea = round2((boardArea ?? 0) + m.quantity);
    } else if (m.kind === 'length') {
      wallLength = round2((wallLength ?? 0) + m.quantity);
    }
  }

  const line = (
    materialKey: DrywallMaterialKey,
    unit: string,
    exact: number | null,
    basis: string,
    unitPriceMinor: number | null,
  ): DrywallResultLine => {
    const quantity = exact === null ? null : Math.ceil(exact);
    return {
      materialKey,
      label: DRYWALL_MATERIAL_LABELS[materialKey],
      unit,
      quantity,
      quantityExact: exact === null ? null : round4(exact),
      basis,
      unitPriceMinor,
      totalMinor:
        quantity === null || unitPriceMinor === null ? null : quantity * unitPriceMinor,
    };
  };

  const boardExact =
    boardArea === null || inputs.boardSheetSqFt === null
      ? null
      : (boardArea * wasteFactor) / inputs.boardSheetSqFt;
  const compoundExact =
    boardArea === null || inputs.compoundCoverageSqFtPerUnit === null
      ? null
      : (boardArea * wasteFactor) / inputs.compoundCoverageSqFtPerUnit;
  const framingExact =
    wallLength === null || inputs.framingPieceLengthFt === null
      ? null
      : (wallLength * wasteFactor) / inputs.framingPieceLengthFt;

  const lines = [
    line(
      'board',
      inputs.boardUnit,
      boardExact,
      `Board area ${boardArea === null ? 'unknown' : `${boardArea} sq ft`} ${wasteNote}, divided by entered sheet size`,
      inputs.boardUnitPriceMinor,
    ),
    line(
      'compound',
      inputs.compoundUnit,
      compoundExact,
      `Board area ${boardArea === null ? 'unknown' : `${boardArea} sq ft`} ${wasteNote}, divided by entered coverage`,
      inputs.compoundUnitPriceMinor,
    ),
    line(
      'framing',
      inputs.framingUnit,
      framingExact,
      `Wall length ${wallLength === null ? 'unknown' : `${wallLength} ft`} ${wasteNote}, divided by entered piece length${inputs.studSpacingIn === null ? '' : ` (entered spacing ${inputs.studSpacingIn} in recorded)`}`,
      inputs.framingUnitPriceMinor,
    ),
  ];

  const priced = lines.filter((l) => l.totalMinor !== null);
  const pricedTotalMinor = priced.length
    ? priced.reduce((sum, l) => sum + (l.totalMinor ?? 0), 0)
    : null;
  const fullyPriced = lines.every((l) => l.quantity === null || l.totalMinor !== null);

  return {
    results: {
      boardAreaSqFt: boardArea,
      wallLengthFt: wallLength,
      lines,
      pricedTotalMinor,
      fullyPriced,
    },
    missingInputs: [...missing],
  };
}

// ---------------------------------------------------------------- inventory

export interface PoLineLookup {
  supplierOrderId: string;
  supplierName: string;
  reference: string | null;
  label: string;
  quantity: number;
  unit: string;
}

/** Matches a stored PO line label to a drywall material by plain keywords. */
export function matchPoLineMaterial(label: string): DrywallMaterialKey | null {
  const lower = ` ${label.toLowerCase()} `;
  for (const key of ['board', 'compound', 'framing'] as DrywallMaterialKey[]) {
    if (DRYWALL_MATERIAL_KEYWORDS[key].some((word) => lower.includes(word))) return key;
  }
  return null;
}

export interface InventoryComputation {
  lines: DrywallInventoryLine[];
  unmatchedPoLines: DrywallUnmatchedPoLine[];
  notes: string[];
}

/**
 * Inventory per material: needed (estimate), ordered (stored PO lines
 * matched by keyword AND unit), on-site (entered receipts in the same
 * unit), still needed (needed − on-site, null when needed is unknown).
 * Lines in a different unit are never silently converted — they are
 * listed as unmatched with a note.
 */
export function computeInventory(
  results: DrywallResults,
  poLines: PoLineLookup[],
  receipts: { materialKey: DrywallMaterialKey; quantity: number; unit: string }[],
): InventoryComputation {
  const notes: string[] = [];
  const unmatchedPoLines: DrywallUnmatchedPoLine[] = [];
  const orderedByKey = new Map<DrywallMaterialKey, number>();
  const unitByKey = new Map(results.lines.map((l) => [l.materialKey, l.unit]));

  for (const po of poLines) {
    const key = matchPoLineMaterial(po.label);
    if (key === null) {
      unmatchedPoLines.push(po);
      continue;
    }
    if (po.unit.trim().toLowerCase() !== (unitByKey.get(key) ?? '').trim().toLowerCase()) {
      unmatchedPoLines.push(po);
      notes.push(
        `PO line "${po.label}" is in ${po.unit}; the estimate uses ${unitByKey.get(key)}. Units are never converted automatically — align the unit to count it as ordered.`,
      );
      continue;
    }
    orderedByKey.set(key, round4((orderedByKey.get(key) ?? 0) + po.quantity));
  }

  const onSiteByKey = new Map<DrywallMaterialKey, number>();
  for (const receipt of receipts) {
    if (receipt.unit.trim().toLowerCase() !== (unitByKey.get(receipt.materialKey) ?? '').trim().toLowerCase()) {
      notes.push(
        `A ${DRYWALL_MATERIAL_LABELS[receipt.materialKey]} receipt of ${receipt.quantity} ${receipt.unit} does not match the estimate unit ${unitByKey.get(receipt.materialKey)} and was not counted on site.`,
      );
      continue;
    }
    onSiteByKey.set(receipt.materialKey, round4((onSiteByKey.get(receipt.materialKey) ?? 0) + receipt.quantity));
  }

  const lines = results.lines.map((l) => {
    const needed = l.quantity;
    const onSite = onSiteByKey.get(l.materialKey) ?? 0;
    return {
      materialKey: l.materialKey,
      label: l.label,
      unit: l.unit,
      needed,
      ordered: orderedByKey.get(l.materialKey) ?? 0,
      onSite,
      stillNeeded: needed === null ? null : Math.max(0, round4(needed - onSite)),
    };
  });
  return { lines, unmatchedPoLines, notes };
}

// ---------------------------------------------------------------- deliveries

export interface DeliveryTaskLookup {
  title: string;
  startsOn: string;
  endsOn: string;
  status: string;
}

/**
 * Plain conflict flags for one planned delivery. Dates are compared as
 * stored ISO dates; nothing is rescheduled here.
 */
export function deliveryFlags(
  plannedOn: string,
  task: DeliveryTaskLookup | null,
  status: string,
): string[] {
  const flags: string[] = [];
  if (status === 'cancelled') return flags;
  if (!task) {
    flags.push('No schedule task linked — link the crew task so timing can be checked.');
    return flags;
  }
  if (plannedOn < task.startsOn) {
    flags.push(
      `Planned ${plannedOn} is before "${task.title}" starts (${task.startsOn}). Material would arrive before the crew task begins.`,
    );
  }
  if (plannedOn > task.endsOn) {
    flags.push(
      `Planned ${plannedOn} is after "${task.title}" ends (${task.endsOn}). Material would arrive after the crew task window.`,
    );
  }
  if (task.status === 'completed' && status === 'planned') {
    flags.push(`"${task.title}" is already completed but this delivery is still planned.`);
  }
  return flags;
}
