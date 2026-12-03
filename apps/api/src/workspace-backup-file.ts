import { createCipheriv, createDecipheriv, randomBytes, scrypt } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { open, readFile, stat } from 'node:fs/promises';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { ApiError } from './common.ts';

const magic = Buffer.from('560BAK01');
const saltLength = 16;
const nonceLength = 12;
const tagLength = 16;
const headerLength = magic.length + 1 + saltLength + nonceLength;
const metadataLimit = 32 * 1024 ** 2;
export const backupLimit = 1024 ** 3;
const kinds = { accounts: 1, projects: 2 } as const;

export type BackupObject = { size: number; open(): Promise<Readable> };
export type BackupReader = Awaited<ReturnType<typeof openBackup>>;
export type BackupKind = keyof typeof kinds;

export function invalidBackup() {
  return new ApiError(400, 'INVALID_BACKUP', '备份格式或内容无效');
}

function deriveKey(password: string, salt: Buffer): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    scrypt(password, salt, 32, { N: 32768, r: 8, p: 1, maxmem: 64 * 1024 ** 2 },
      (error, key) => error ? reject(error) : resolve(key));
  });
}

export async function writeBackup(path: string, password: string, kind: BackupKind, metadata: unknown, objects: readonly BackupObject[]) {
  const manifest = Buffer.from(JSON.stringify(metadata));
  const size = headerLength + tagLength + 4 + manifest.length + objects.reduce((total, object) => total + object.size, 0);
  if (manifest.length > metadataLimit || size > backupLimit || (kind === 'accounts' && objects.length)) {
    throw new ApiError(413, 'BACKUP_TOO_LARGE', '备份超过 1 GB 或记录数量上限，请按单个项目导出');
  }

  const salt = randomBytes(saltLength);
  const nonce = randomBytes(nonceLength);
  const scope = Buffer.concat([Buffer.from([kinds[kind]]), salt]);
  const header = Buffer.concat([magic, scope, nonce]);
  const cipher = createCipheriv('aes-256-gcm', await deriveKey(password, scope), nonce);
  cipher.setAAD(header);
  const length = Buffer.alloc(4);
  length.writeUInt32BE(manifest.length);

  async function* encrypted() {
    yield header;
    yield cipher.update(length);
    yield cipher.update(manifest);
    for (const object of objects) {
      let observed = 0;
      for await (const chunk of await object.open()) {
        observed += chunk.length;
        if (observed > object.size) throw invalidBackup();
        yield cipher.update(chunk);
      }
      if (observed !== object.size) throw invalidBackup();
    }
    yield cipher.final();
    yield cipher.getAuthTag();
  }

  await pipeline(Readable.from(encrypted()), createWriteStream(path, { flags: 'wx', mode: 0o600 }));
}

export async function openBackup(path: string, destination: string, password: string, kind: BackupKind) {
  const { size } = await stat(path);
  if (size <= headerLength + tagLength + 4 || size > backupLimit ||
    (kind === 'accounts' && size > metadataLimit + headerLength + tagLength + 4)) throw invalidBackup();
  const header = Buffer.alloc(headerLength);
  const tag = Buffer.alloc(tagLength);
  const file = await open(path, 'r');
  try {
    await file.read(header, 0, header.length, 0);
    await file.read(tag, 0, tag.length, size - tag.length);
  } finally {
    await file.close();
  }
  if (!header.subarray(0, magic.length).equals(magic) || header[magic.length] !== kinds[kind]) throw invalidBackup();

  const scope = header.subarray(magic.length, magic.length + 1 + saltLength);
  const nonce = header.subarray(magic.length + 1 + saltLength);
  const decipher = createDecipheriv('aes-256-gcm', await deriveKey(password, scope), nonce);
  decipher.setAAD(header);
  decipher.setAuthTag(tag);
  const plaintextSize = size - headerLength - tagLength;
  let memory: Buffer | undefined;
  try {
    if (kind === 'accounts') {
      const encrypted = await readFile(path);
      memory = Buffer.concat([decipher.update(encrypted.subarray(headerLength, size - tagLength)), decipher.final()]);
    } else {
      await pipeline(createReadStream(path, { start: headerLength, end: size - tagLength - 1 }), decipher,
        createWriteStream(destination, { flags: 'wx', mode: 0o600 }));
    }
  } catch (error) {
    if (error instanceof Error && /authenticate data/i.test(error.message)) {
      throw new ApiError(400, 'BACKUP_AUTH_FAILED', '备份口令错误，或文件已损坏');
    }
    throw error;
  }

  const plaintext = memory ? undefined : await open(destination, 'r');
  let metadata: unknown;
  let position: number;
  try {
    async function readBytes(buffer: Buffer, offset: number) {
      const read = memory ? memory.copy(buffer, 0, offset, offset + buffer.length) :
        (await plaintext!.read(buffer, 0, buffer.length, offset)).bytesRead;
      if (read !== buffer.length) throw invalidBackup();
    }
    const length = Buffer.alloc(4);
    await readBytes(length, 0);
    const bytes = length.readUInt32BE();
    position = 4 + bytes;
    if (bytes === 0 || bytes > metadataLimit || position > plaintextSize) throw invalidBackup();
    const json = Buffer.alloc(bytes);
    await readBytes(json, 4);
    try { metadata = JSON.parse(json.toString('utf8')); }
    catch { throw invalidBackup(); }
  } finally {
    await plaintext?.close();
    memory?.fill(0);
  }

  function advance(length: number) {
    if (!Number.isSafeInteger(length) || length < 0 || length > plaintextSize - position) throw invalidBackup();
    const start = position;
    position += length;
    return start;
  }
  return {
    metadata,
    remaining: plaintextSize - position,
    take(length: number) {
      if (kind !== 'projects') throw invalidBackup();
      const start = advance(length);
      return length ? createReadStream(destination, { start, end: position - 1 }) : Readable.from([]);
    },
    skip(length: number) { advance(length); },
    assertEnd() {
      if (position !== plaintextSize) throw invalidBackup();
    },
  };
}
