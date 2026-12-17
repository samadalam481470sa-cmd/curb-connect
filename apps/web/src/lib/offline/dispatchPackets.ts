import { DispatchFieldToday } from '@fieldline/contracts';
import type { z } from 'zod';
import { browserStore, type KeyValueStore } from './store';

export type DispatchPacket = z.infer<typeof DispatchFieldToday>;
export type DispatchPacketScope = Pick<DispatchPacket, 'orgId' | 'userId'>;

export interface EncryptedPacket {
  expiresAt: string;
  key: CryptoKey;
  nonce: Uint8Array<ArrayBuffer>;
  ciphertext: ArrayBuffer;
}

function keyFor(scope: DispatchPacketScope) {
  return scope.orgId + ':' + scope.userId;
}

function associatedData(scope: DispatchPacketScope, expiresAt: string) {
  return new TextEncoder().encode(JSON.stringify([keyFor(scope), expiresAt]));
}

export class DispatchPacketCache {
  constructor(
    private readonly store: KeyValueStore<EncryptedPacket> = browserStore('dispatch-packets'),
    private readonly now: () => number = Date.now,
  ) {}

  async write(scope: DispatchPacketScope, packet: DispatchPacket) {
    if (packet.orgId !== scope.orgId || packet.userId !== scope.userId) return;
    if (!(Date.parse(packet.expiresAt) > this.now())) return;
    const nonce = crypto.getRandomValues(new Uint8Array(12));
    const key = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, [
      'encrypt',
      'decrypt',
    ]);
    const ciphertext = await crypto.subtle.encrypt(
      {
        name: 'AES-GCM',
        iv: nonce,
        additionalData: associatedData(scope, packet.expiresAt),
      },
      key,
      new TextEncoder().encode(JSON.stringify(packet)),
    );
    await this.store.set(keyFor(scope), { expiresAt: packet.expiresAt, key, nonce, ciphertext });
  }

  async read(scope: DispatchPacketScope): Promise<DispatchPacket | null> {
    const packet = await this.store.get(keyFor(scope));
    if (!packet) return null;
    if (Date.parse(packet.expiresAt) > this.now()) {
      try {
        const cleartext = await crypto.subtle.decrypt(
          {
            name: 'AES-GCM',
            iv: packet.nonce,
            additionalData: associatedData(scope, packet.expiresAt),
          },
          packet.key,
          packet.ciphertext,
        );
        const parsed = DispatchFieldToday.parse(JSON.parse(new TextDecoder().decode(cleartext)));
        if (
          parsed.orgId === scope.orgId &&
          parsed.userId === scope.userId &&
          parsed.expiresAt === packet.expiresAt
        )
          return parsed;
      } catch {
        // Expired or unreadable packets are removed below.
      }
    }
    await this.clear(scope);
    return null;
  }

  clear(scope: DispatchPacketScope): Promise<void> {
    return this.store.delete(keyFor(scope));
  }
}

let cache: DispatchPacketCache | undefined;

export function getDispatchPacketCache(): DispatchPacketCache {
  cache ??= new DispatchPacketCache();
  return cache;
}
