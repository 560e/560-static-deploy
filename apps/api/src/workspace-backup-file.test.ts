import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { expect, test } from 'vitest';
import { openBackup, writeBackup } from './workspace-backup-file.ts';

const password = '迁移专用口令-value-2026';

test('an encrypted bundle transfers metadata and binary objects across servers', async () => {
  const directory = await mkdtemp(join(tmpdir(), '560-backup-test-'));
  const source = Buffer.from('static file content');
  const output = join(directory, 'backup');
  try {
    await writeFile(join(directory, 'asset'), source);
    const metadata = { kind: 'projects', apiKey: 'migration-test-api-key' };
    await writeBackup(output, password, 'projects', metadata, [{ size: source.length, open: async () => Readable.from(source) }]);
    const encrypted = await readFile(output);
    expect(encrypted.includes(metadata.apiKey)).toBe(false);
    const backup = await openBackup(output, join(directory, 'contents'), password, 'projects');
    expect(backup.metadata).toEqual(metadata);
    const chunks: Buffer[] = [];
    for await (const chunk of backup.take(source.length)) chunks.push(chunk);
    backup.assertEnd();
    expect(createHash('sha256').update(Buffer.concat(chunks)).digest()).toEqual(createHash('sha256').update(source).digest());
    await expect(openBackup(output, join(directory, 'wrong'), 'wrong-password-2026', 'projects')).rejects.toMatchObject({ code: 'BACKUP_AUTH_FAILED' });
    encrypted[encrypted.length - 17] ^= 1;
    await writeFile(output, encrypted);
    await expect(openBackup(output, join(directory, 'changed'), password, 'projects')).rejects.toMatchObject({ code: 'BACKUP_AUTH_FAILED' });
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test('rejects framing that does not match the object lengths', async () => {
  const directory = await mkdtemp(join(tmpdir(), '560-backup-test-'));
  try {
    const output = join(directory, 'backup');
    await expect(writeBackup(output, password, 'projects', { kind: 'projects' }, [
      { size: 2, open: async () => Readable.from(Buffer.from('bad')) },
    ])).rejects.toThrow();
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
