import { readFile } from 'node:fs/promises';
import { createHash, randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import type { Request } from 'express';
import { createDatabase } from '@560/database';
import { expect, test, vi } from 'vitest';
import { archiveGitHubVersion, githubArchiveInput } from './github-archive.ts';
import { ensureArchiveRepository, pushArchiveVersion } from './github-archive-remote.ts';
import { ApiError } from './common.ts';
import type { ApiContext, Identity } from './context.ts';

vi.mock('./github-archive-remote.ts', () => ({
  ensureArchiveRepository: vi.fn(), pushArchiveVersion: vi.fn(), verifyArchiveGit: vi.fn(async () => undefined),
}));

test.skipIf(!process.env.TEST_DATABASE_URL)('archives a verified project into a private repo, recovers the exact unknown operation, and records history without its PAT', async () => {
  const db = createDatabase(process.env.TEST_DATABASE_URL);
  const fixture = randomUUID().slice(0, 8);
  const owner = 'archive-fixture';
  const repository = 'demo-' + fixture;
  const remote = { id: 12345678901, owner, repository, visibility: 'PRIVATE' as const, branch: 'main', url: `https://github.com/${owner}/${repository}` };
  const token = 'github_pat_synthetic_archive_fixture';
  const content = new Map<string, Buffer>();
  const firstCommit = 'a'.repeat(40);
  const nextCommit = 'b'.repeat(40);
  const request = {} as Request;
  try {
    const user = { id: randomUUID(), email: `archive-${fixture}@deploy.test`, name: 'Fixture', active: true, globalAdmin: false };
    const workspace = await db.workspace.create({ data: { name: 'Fixture', slug: 'archive-' + fixture } });
    const project = await db.project.create({ data: { name: 'Fixture', slug: 'archive-' + fixture, workspaceId: workspace.id, creatorId: user.id } });
    const actor: Identity = { workspaceId: workspace.id, user, role: 'ADMIN', sessionId: randomUUID() };
    const ctx = {
      db, identity: async () => actor, throttle: async () => undefined, audit: async () => undefined,
      storage: { get: async (key: string) => Readable.from([content.get(key)!]) },
    } as unknown as ApiContext;
    const version = async (number: number, html: string) => {
      const key = `${project.id}/${number}`;
      const bytes = Buffer.from(html);
      const sha256 = createHash('sha256').update(bytes).digest('hex');
      content.set(key + '/index.html', bytes);
      const upload = await db.upload.create({ data: { workspaceId: workspace.id, userId: user.id, filename: 'index.html', size: bytes.length,
        stagedKey: key + '/upload', expiresAt: new Date() } });
      const artifact = await db.artifact.create({ data: { workspaceId: workspace.id, uploadId: upload.id, filename: upload.filename,
        originalKey: key + '/original', contentKey: key, fileCount: 1, totalBytes: bytes.length, sha256,
        manifest: { schemaVersion: 1, entrypoint: 'index.html', totalBytes: bytes.length, files: [{ path: 'index.html', size: bytes.length, sha256 }] } } });
      return db.projectVersion.create({ data: { workspaceId: workspace.id, projectId: project.id, artifactId: artifact.id, uploaderId: user.id, number, routing: 'STATIC' } });
    };
    const v1 = await version(1, '<h1>First immutable version</h1>');
    const v2 = await version(2, '<h1>Second immutable version</h1>');
    const archive = (versionId: string) => archiveGitHubVersion(ctx, request, actor, project.id,
      githubArchiveInput.parse({ owner, repository, ownerType: 'USER', confirmed: true, token, versionId }));
    vi.mocked(ensureArchiveRepository).mockImplementation(async input => {
      if (!input.repositoryId) await input.beforeWrite?.();
      return remote;
    });
    let marker = '';
    vi.mocked(pushArchiveVersion).mockImplementationOnce(async input => {
      expect(await readFile(join(input.directory, 'index.html'), 'utf8')).toBe('<h1>First immutable version</h1>');
      marker = input.marker;
      await input.beforeWrite?.();
      throw new ApiError(502, 'GITHUB_ARCHIVE_PUSH_UNKNOWN', 'Fixture lost the response');
    }).mockImplementationOnce(async input => {
      expect(input.marker).toBe(marker);
      return firstCommit;
    }).mockImplementationOnce(async input => {
      expect(input.previousCommit).toBe(firstCommit);
      expect(await readFile(join(input.directory, 'index.html'), 'utf8')).toBe('<h1>Second immutable version</h1>');
      await input.beforeWrite?.();
      return nextCommit;
    });

    await expect(archive(v1.id)).rejects.toMatchObject({ code: 'GITHUB_ARCHIVE_PUSH_UNKNOWN' });
    expect(await db.githubArchive.findFirst({ where: { projectId: project.id } })).toMatchObject({
      status: 'UNKNOWN', pendingVersionId: v1.id, repositoryId: String(remote.id),
    });
    await expect(archive(v2.id)).rejects.toMatchObject({ code: 'GITHUB_ARCHIVE_RETRY_VERSION' });
    await expect(archive(v1.id)).resolves.toMatchObject({ visibility: 'PRIVATE', status: 'SUCCESS', commit: firstCommit });
    await expect(archive(v1.id)).resolves.toMatchObject({ commit: firstCommit });
    await expect(archive(v2.id)).resolves.toMatchObject({ visibility: 'PRIVATE', status: 'SUCCESS', commit: nextCommit, lastVersionId: v2.id });
    expect(pushArchiveVersion).toHaveBeenCalledTimes(3);
    expect(vi.mocked(ensureArchiveRepository).mock.calls.map(([input]) => input.repositoryId)).toEqual([undefined, remote.id, remote.id]);
    expect(JSON.stringify(await db.githubArchive.findFirst({ where: { projectId: project.id } }))).not.toContain(token);
  } finally { await db.$disconnect(); }
}, 16000);
