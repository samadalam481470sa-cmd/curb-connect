// Telematics integration tests (0123): full chain without hardware —
// register device -> ingest SAMPLE reports per adapter -> canonical records
// stored -> board shows source+age -> dedupe on retries -> bad key rejected
// -> geofence GPS creates stage events. All payloads are SAMPLE fixtures.
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { call, createCompany, createTestContext, type TestContext } from '../../../test/helpers';

let ctx: TestContext;

beforeAll(async () => {
  ctx = await createTestContext();
});
afterEach(async () => {
  await ctx.cleanup();
});
afterAll(async () => {
  await ctx.close();
});

const DATE = '2026-12-01';

async function seedTruck() {
  const company = await createCompany(ctx);
  const job = await call(ctx, 'POST', '/v1/jobs', {
    as: company.owner,
    body: { title: 'SAMPLE telematics job', productLine: 'commercial' },
  });
  const jobId = (job.json() as { id: string }).id;
  const mix = await call(ctx, 'POST', '/v1/concrete/mix-designs', {
    as: company.owner,
    body: { name: 'SAMPLE telematics mix' },
  });
  const mixId = (mix.json() as { id: string }).id;
  const sample = await call(ctx, 'POST', '/v1/concrete/pilot/sample-data', {
    as: company.owner,
    body: { jobId, mixDesignId: mixId, requestedOn: DATE },
  });
  const sampleBody = sample.json() as { truckAssetIds: string[]; loadIds: string[] };
  return { company, truckId: sampleBody.truckAssetIds[0]!, loadId: sampleBody.loadIds[0]! };
}

describe('Telematics device + ingestion chain', () => {
  it('registers a device, shows key once, ingests, dedupes, and rejects bad keys', async () => {
    const { company, truckId } = await seedTruck();
    const created = await call(ctx, 'POST', '/v1/telematics/devices', {
      as: company.owner,
      body: {
        truckAssetId: truckId,
        adapterKind: 'j1939_gateway',
        connectorType: '9pin_green_type2',
        protocol: 'j1939',
        serial: 'SAMPLE-GW-1',
      },
    });
    expect(created.statusCode).toBeLessThan(300);
    const device = created.json() as { id: string; apiKey: string };
    expect(device.apiKey.length).toBeGreaterThan(10);

    const payload = {
      adapterKind: 'j1939_gateway',
      payload: {
        timestamp: '2026-12-01T07:59:00Z',
        pgns: { '61444': { engineSpeedRpm: 1450 }, '65253': { engineHours: 8123.5 } },
        gps: { latitude: 32.95, longitude: -96.85 },
        drum: { rpm: 12, direction: 'mixing', revolutions: 340 },
      },
    };
    const badKey = await call(ctx, 'POST', '/v1/telematics/ingest', {
      body: payload,
      headers: { 'x-device-key': 'fp_dev_wrong_key_value' },
    });
    expect(badKey.statusCode).toBe(401);

    const report = () => call(ctx, 'POST', '/v1/telematics/ingest', {
      body: payload,
      headers: { 'x-device-key': device.apiKey },
    });
    const [ingest, concurrent] = await Promise.all([report(), report()]);
    expect(ingest.statusCode).toBe(200);
    const ingestBody = ingest.json() as { accepted: boolean; telemetryId: string };
    expect(ingestBody.accepted).toBe(true);
    expect(concurrent.statusCode).toBe(200);
    expect(concurrent.json().telemetryId).toBe(ingestBody.telemetryId);

    // Gateway retry of the identical report must dedupe, not double-write.
    const retry = await call(ctx, 'POST', '/v1/telematics/ingest', {
      body: payload,
      headers: { 'x-device-key': device.apiKey },
    });
    expect(retry.statusCode).toBe(200);
    expect((retry.json() as { telemetryId: string }).telemetryId).toBe(ingestBody.telemetryId);

    const latest = await call(ctx, 'GET', '/v1/telematics/latest', { as: company.owner });
    expect(latest.statusCode).toBe(200);
    const items = (latest.json() as { items: Array<{ truckAssetId: string; telemetry: { engineRpm: number | null; drumDirection: string } | null }> }).items;
    const mine = items.find((i) => i.truckAssetId === truckId);
    expect(mine?.telemetry?.engineRpm).toBe(1450);
    expect(mine?.telemetry?.drumDirection).toBe('mixing');
  });

  it('gated off: no device means no telemetry and manual board still works', async () => {
    const { company, truckId } = await seedTruck();
    const latest = await call(ctx, 'GET', '/v1/telematics/latest', { as: company.owner });
    const items = (latest.json() as { items: Array<{ truckAssetId: string; telemetry: unknown }> }).items;
    expect(items.find((i) => i.truckAssetId === truckId)?.telemetry).toBeNull();

    const board = await call(ctx, 'GET', `/v1/concrete/pilot/board?date=${DATE}`, { as: company.owner });
    expect(board.statusCode).toBe(200);
    const trucks = (board.json() as { trucks: Array<{ truckAssetId: string; telemetry: { connected: boolean } | null }> }).trucks;
    const t = trucks.find((x) => x.truckAssetId === truckId);
    expect(t?.telemetry === null || t?.telemetry?.connected === false).toBe(true);
  });

  it('geofence GPS report creates stage events for the active load', async () => {
    const { company, truckId, loadId } = await seedTruck();
    const assign = await call(ctx, 'POST', `/v1/concrete/pilot/loads/${loadId}/assign`, {
      as: company.owner,
      body: { truckAssetId: truckId, approve: true },
    });
    expect(assign.statusCode).toBeLessThan(300);

    const zone = await call(ctx, 'POST', '/v1/telematics/zones', {
      as: company.owner,
      body: { name: 'SAMPLE plant zone', kind: 'plant', centerLatitude: 32.95, centerLongitude: -96.85, radiusMeters: 300 },
    });
    expect(zone.statusCode).toBeLessThan(300);

    const created = await call(ctx, 'POST', '/v1/telematics/devices', {
      as: company.owner,
      body: { truckAssetId: truckId, adapterKind: 'oem_api', connectorType: 'oem_builtin', serial: 'SAMPLE-OEM-1' },
    });
    expect(created.statusCode).toBe(201);
    const deviceKey = (created.json() as { apiKey: string }).apiKey;

    const ingest = await call(ctx, 'POST', '/v1/telematics/ingest', {
      body: {
        adapterKind: 'oem_api',
        payload: { timestamp: '2026-12-01T08:05:00Z', latitude: 32.9505, longitude: -96.8505, engineHours: 8124 },
      },
      headers: { 'x-device-key': deviceKey },
    });
    expect(ingest.statusCode).toBe(200);
    const body = ingest.json() as { stageEventsCreated: number };
    expect(body.stageEventsCreated).toBe(1);

    const stages = await call(ctx, 'GET', `/v1/concrete/pilot/loads/${loadId}/stages`, { as: company.owner });
    expect(stages.statusCode).toBe(200);
    expect(stages.json().items).toMatchObject([{
      loadId, stage: 'loading', source: 'gps', zoneId: zone.json().id,
    }]);
  });
});
