import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { expect, test, vi } from 'vitest';
import { githubArchiveInput, stageArchiveFiles } from './github-archive.ts';

const input = { owner: 'Test-Org', ownerType: 'ORG', repository: 'Demo', confirmed: true,
  versionId: '2c99a987-4a6b-40f5-97ea-69e07f8a66d4', token: 'github_pat_synthetic_fixture' };

test('GitHub archival defaults to private and public archival requires the exact destination confirmation', () => {
  expect(githubArchiveInput.parse(input)).toMatchObject({ owner: 'test-org', repository: 'demo', visibility: 'PRIVATE' });
  expect(githubArchiveInput.safeParse({ ...input, visibility: 'PUBLIC' }).success).toBe(false);
  expect(githubArchiveInput.safeParse({ ...input, visibility: 'PUBLIC', confirmPublic: 'other/demo' }).success).toBe(false);
  expect(githubArchiveInput.safeParse({ ...input, visibility: 'PUBLIC', confirmPublic: 'test-org/demo' }).success).toBe(true);
  expect(githubArchiveInput.safeParse({ ...input, confirmed: false }).success).toBe(false);
});

test('GitHub archival stages the verified static manifest only and checks its checksums', async () => {
  const dir = await mkdtemp(join(tmpdir(), '560-archive-test-'));
  const html = Buffer.from('<!doctype html><title>Static snapshot</title>');
  const hash = createHash('sha256').update(html).digest('hex');
  const manifest = { schemaVersion: 1, entrypoint: 'index.html', totalBytes: html.length,
    files: [{ path: 'index.html', size: html.length, sha256: hash }] };
  const get = vi.fn(async () => Readable.from([html]));
  try {
    await stageArchiveFiles({ get }, 'private-content', manifest, join(dir, 'good'));
    expect(await readFile(join(dir, 'good', 'index.html'))).toEqual(html);
    expect(get).toHaveBeenCalledExactlyOnceWith('private-content/index.html');
    await expect(stageArchiveFiles({ get }, 'private-content', {
      ...manifest, files: [{ ...manifest.files[0], sha256: '0'.repeat(64) }],
    }, join(dir, 'bad'))).rejects.toMatchObject({ code: 'GITHUB_ARCHIVE_ARTIFACT_INVALID' });
    get.mockClear();
    await expect(stageArchiveFiles({ get }, 'private-content', {
      ...manifest, files: [manifest.files[0], { path: '.git/config', size: 0, sha256: '0'.repeat(64) }],
    }, join(dir, 'unsafe'))).rejects.toMatchObject({ code: 'GITHUB_ARCHIVE_ARTIFACT_INVALID' });
    expect(get).not.toHaveBeenCalled();
  } finally { await rm(dir, { recursive: true, force: true }); }
});
