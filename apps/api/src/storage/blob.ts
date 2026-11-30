// BlobEncryptedStorage: LocalEncryptedStorage with the encrypted files kept in a private Vercel Blob
// store instead of the instance disk (a Vercel function has no lasting disk). Encryption, signed
// URLs and the /v1/storage routes stay exactly the same; only where the bytes rest changes.
// Used when BLOB_READ_WRITE_TOKEN is set (Vercel adds it when a Blob store is connected).
import { BlobNotFoundError, del, get, head, put } from '@vercel/blob';
import { assertObjectKey, type StoredObjectInfo } from './adapter';
import { LocalEncryptedStorage, type LocalEncryptedStorageOptions } from './local';

const HEADER_BYTES = 4 + 12 + 16;

export class BlobEncryptedStorage extends LocalEncryptedStorage {
  constructor(options: Omit<LocalEncryptedStorageOptions, 'root'>) {
    super({ ...options, root: '/tmp/fieldline-objects' });
  }

  private pathname(key: string): string {
    assertObjectKey(key);
    return `${key}.enc`;
  }

  override async put(key: string, body: Buffer): Promise<void> {
    await put(this.pathname(key), this.encrypt(key, body), {
      access: 'private',
      addRandomSuffix: false,
      allowOverwrite: true,
      contentType: 'application/octet-stream',
    });
  }

  override async get(key: string): Promise<Buffer> {
    const result = await get(this.pathname(key), { access: 'private' });
    if (!result || result.statusCode !== 200 || !result.stream) {
      throw Object.assign(new Error('object not found'), { code: 'ENOENT' });
    }
    const chunks: Buffer[] = [];
    for await (const chunk of result.stream as unknown as AsyncIterable<Uint8Array>) {
      chunks.push(Buffer.from(chunk));
    }
    return this.decrypt(key, Buffer.concat(chunks));
  }

  override async head(key: string): Promise<StoredObjectInfo | null> {
    try {
      const info = await head(this.pathname(key));
      return { sizeBytes: Math.max(0, info.size - HEADER_BYTES) };
    } catch (error) {
      if (error instanceof BlobNotFoundError) return null;
      throw error;
    }
  }

  override async delete(key: string): Promise<void> {
    await del(this.pathname(key));
  }
}
