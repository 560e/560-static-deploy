import { randomUUID } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { mkdir, rename, rm, stat } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { DeleteObjectCommand, GetObjectCommand, HeadObjectCommand, PutObjectCommand, S3Client } from '@aws-sdk/client-s3';

export interface StorageAdapter {
  put(key: string, body: Readable, size?: number): Promise<void>;
  get(key: string): Promise<Readable>;
  head(key: string): Promise<{ size: number }>;
  delete(key: string): Promise<void>;
}

function validateKey(key: string) {
  if (!key || key.split('/').some(part => Array.from(part).some(character => character.charCodeAt(0) < 32 || '<>:"/\\|?*'.includes(character)) || !part || part === '.' || part === '..' || part.endsWith('.') || part.endsWith(' '))) {
    throw new Error('Invalid storage object key');
  }
}

export class LocalStorage implements StorageAdapter {
  constructor(private readonly root: string) {}

  private path(key: string) {
    validateKey(key);
    return resolve(this.root, key);
  }

  async put(key: string, body: Readable) {
    const path = this.path(key);
    const temporary = path + '.' + randomUUID();
    await mkdir(dirname(path), { recursive: true });
    try {
      await pipeline(body, createWriteStream(temporary, { flags: 'wx', mode: 0o600 }));
      await rename(temporary, path);
    } finally {
      await rm(temporary, { force: true });
    }
  }

  async get(key: string) {
    const path = this.path(key);
    await stat(path);
    return createReadStream(path);
  }

  async head(key: string) {
    return { size: (await stat(this.path(key))).size };
  }

  async delete(key: string) {
    await rm(this.path(key), { force: true });
  }
}

export class S3Storage implements StorageAdapter {
  constructor(private readonly client: S3Client, private readonly bucket: string) {}

  private object(key: string) {
    validateKey(key);
    return { Bucket: this.bucket, Key: key };
  }

  async put(key: string, body: Readable, size?: number) {
    if (size === undefined) throw new Error('Private S3 writes require a known content length');
    await this.client.send(new PutObjectCommand({ ...this.object(key), Body: body, ContentLength: size, ContentType: 'application/octet-stream' }));
  }

  async get(key: string) {
    const result = await this.client.send(new GetObjectCommand(this.object(key)));
    if (!(result.Body instanceof Readable)) throw new Error('S3 returned no readable body');
    return result.Body;
  }

  async head(key: string) {
    const result = await this.client.send(new HeadObjectCommand(this.object(key)));
    if (result.ContentLength === undefined) throw new Error('S3 returned no content length');
    return { size: result.ContentLength };
  }

  async delete(key: string) {
    await this.client.send(new DeleteObjectCommand(this.object(key)));
  }
}

export function createStorage(): StorageAdapter {
  if (process.env.STORAGE_DRIVER !== 's3') return new LocalStorage(process.env.STORAGE_ROOT || '.storage');
  const { S3_BUCKET, S3_ENDPOINT, S3_REGION, S3_ACCESS_KEY_ID, S3_SECRET_ACCESS_KEY } = process.env;
  if (!S3_BUCKET || !S3_ENDPOINT || !S3_ACCESS_KEY_ID || !S3_SECRET_ACCESS_KEY) throw new Error('Incomplete S3 configuration');
  return new S3Storage(new S3Client({
    endpoint: S3_ENDPOINT, region: S3_REGION || 'auto', forcePathStyle: true,
    requestChecksumCalculation: 'WHEN_REQUIRED',
    responseChecksumValidation: 'WHEN_REQUIRED',
    credentials: { accessKeyId: S3_ACCESS_KEY_ID, secretAccessKey: S3_SECRET_ACCESS_KEY },
  }), S3_BUCKET);
}
