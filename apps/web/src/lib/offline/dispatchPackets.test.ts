import { describe, expect, it } from 'vitest';
import { DispatchPacketCache, type DispatchPacket, type EncryptedPacket } from './dispatchPackets';
import { memoryStore } from './store';

const scope = {
  orgId: 'dc1bc5e7-57c7-4d56-a91b-62665084e9bf',
  userId: '51ce29e5-a11d-402c-88ee-b6def9e76d73',
};
const packet: DispatchPacket = {
  ...scope,
  date: '2026-12-17',
  expiresAt: '2026-12-17T10:00:00.000Z',
  items: [
    {
      reservationId: '25d3a2a9-074a-4a17-8a63-9c18db45892a',
      draftId: 'ff71449d-363d-4e86-9689-654f90346626',
      draftRevision: 1,
      crewName: 'Fixture crew',
      builderName: 'Fixture builder',
      projectName: 'Fixture project',
      tradeName: 'Fixtures',
      address: '123 Private Fixture Address',
      startsAt: '2026-12-17T07:00:00.000Z',
      endsAt: '2026-12-17T09:00:00.000Z',
      siteContact: { name: 'Fixture contact', phone: '+15555555555' },
      scope: 'Fixture scope',
      safetyInstructions: 'Fixture instructions',
    },
  ],
};

describe('assigned dispatch offline packets', () => {
  it('stores encrypted data and reads it only for the verified workspace and account', async () => {
    const store = memoryStore<EncryptedPacket>();
    const cache = new DispatchPacketCache(store, () => Date.parse('2026-12-17T06:00:00Z'));
    await cache.write(scope, packet);
    const [saved] = await store.entries();
    expect(saved?.[1].key.extractable).toBe(false);
    expect(new TextDecoder().decode(saved?.[1].ciphertext)).not.toContain(packet.items[0]!.address);
    expect(await cache.read({ ...scope, userId: crypto.randomUUID() })).toBeNull();
    expect(await cache.read({ ...scope, orgId: crypto.randomUUID() })).toBeNull();
    expect(await cache.read(scope)).toEqual(packet);
  });

  it('removes expired or malformed packets and clears a revoked scope', async () => {
    let now = Date.parse('2026-12-17T06:00:00Z');
    const store = memoryStore<EncryptedPacket>();
    const cache = new DispatchPacketCache(store, () => now);
    await cache.write(scope, packet);
    const [before] = await store.entries();
    const corrupted = new Uint8Array(before![1].ciphertext);
    corrupted[0] = (corrupted[0] ?? 0) ^ 1;
    await store.set(before![0], { ...before![1], ciphertext: corrupted.buffer });
    expect(await cache.read(scope)).toBeNull();
    expect(await store.entries()).toEqual([]);
    await cache.write(scope, packet);
    await cache.clear(scope);
    expect(await cache.read(scope)).toBeNull();
    await cache.write(scope, packet);
    now = Date.parse(packet.expiresAt);
    expect(await cache.read(scope)).toBeNull();
    expect(await store.entries()).toEqual([]);
  });
});
