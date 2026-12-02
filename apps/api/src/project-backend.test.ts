import { randomUUID } from 'node:crypto';
import type { Request } from 'express';
import { createDatabase } from '@560/database';
import { hasPermission, publicHttps, type Scope } from '@560/security';
import { beforeEach, describe, expect, test, vi } from 'vitest';
import { ApiError } from './common.ts';
import type { ApiContext, Identity } from './context.ts';
import { ProjectBackendController, projectBackendInput } from './project-backend.controller.ts';

vi.mock('@560/security', async importOriginal => ({
  ...await importOriginal<typeof import('@560/security')>(),
  publicHttps: vi.fn(),
}));

const empty = { url: null, status: null, httpStatus: null, checkedAt: null };
const previewUrl = 'https://demo-123.service.tcloudbase.com/api';
const productionUrl = 'https://backend.example.com/api';
const request = {} as Request;

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(complete => { resolve = complete; });
  return { promise, resolve };
}

test.each([
  'http://backend.example.com/api', 'https://backend.example.com:8080/api', 'https://127.0.0.1/api',
  'https://[::1]/api', 'https://server.localhost/api', 'https://database.internal/api', 'https://host.home.arpa/api',
  'https://name:secret@backend.example.com/api', 'https://@backend.example.com/api',
  'https://backend.example.com/api?secret=1', 'https://backend.example.com/api?',
  'https://backend.example.com/api#part', 'https://backend.example.com/api#', 'https:///backend.example.com/api',
])('refuses to save an unsafe backend URL %s', url => {
  expect(projectBackendInput.safeParse({ previewUrl: url, productionUrl: null }).success).toBe(false);
});

test('accepts normalized CloudBase and custom domains and requires both fields', () => {
  expect(projectBackendInput.parse({ previewUrl: ` ${previewUrl} `, productionUrl: 'https://BACKEND.example.com:443/api' }))
    .toEqual({ previewUrl, productionUrl });
  expect(projectBackendInput.safeParse({ previewUrl }).success).toBe(false);
  expect(projectBackendInput.safeParse({ previewUrl, productionUrl, token: 'dummy-token' }).success).toBe(false);
});

describe.skipIf(!process.env.TEST_DATABASE_URL)('project backend association with PostgreSQL', () => {
  beforeEach(() => vi.mocked(publicHttps).mockReset());

  async function withProject(run: (fixture: {
    controller: ProjectBackendController; id: string; actor: Identity; otherWorkspaceId: string; archive: () => Promise<unknown>;
  }) => Promise<void>) {
    const db = createDatabase(process.env.TEST_DATABASE_URL);
    const suffix = randomUUID().slice(0, 8);
    try {
      const workspace = await db.workspace.create({ data: { name: 'Backend fixture', slug: `backend-${suffix}` } });
      const other = await db.workspace.create({ data: { name: 'Other fixture', slug: `other-${suffix}` } });
      const user = { id: randomUUID(), email: `backend-${suffix}@deploy.test`, name: 'Fixture', active: true, globalAdmin: false };
      const project = await db.project.create({ data: { name: 'Backend fixture', slug: 'backend', workspaceId: workspace.id, creatorId: user.id } });
      const actor: Identity = { workspaceId: workspace.id, user, role: 'ADMIN', sessionId: randomUUID() };
      const controller = new ProjectBackendController({
        db,
        identity: async (_request: Request, scope: Scope) => {
          if (!hasPermission(actor.role, scope, actor.tokenScopes)) throw new ApiError(403, 'FORBIDDEN', 'Forbidden');
          return actor;
        },
        throttle: async () => undefined,
        audit: async () => undefined,
      } as unknown as ApiContext);
      await run({ controller, id: project.id, actor, otherWorkspaceId: other.id,
        archive: () => db.project.update({ where: { id: project.id }, data: { archivedAt: new Date() } }) });
    } finally {
      await db.$disconnect();
    }
  }

  test('enforces the selected workspace and read/write scopes', () => withProject(async ({ controller, id, actor, otherWorkspaceId }) => {
    await expect(controller.get(request, id)).resolves.toEqual({ provider: 'cloudbase', preview: empty, production: empty });
    await controller.save(request, id, { previewUrl, productionUrl });
    actor.tokenScopes = ['projects:read'];
    await expect(controller.get(request, id)).resolves.toMatchObject({ preview: { url: previewUrl } });
    await expect(controller.save(request, id, { previewUrl: null, productionUrl: null })).rejects.toMatchObject({ code: 'FORBIDDEN' });
    await expect(controller.check(request, id, { environment: 'PREVIEW' })).rejects.toMatchObject({ code: 'FORBIDDEN' });
    actor.tokenScopes = undefined;
    actor.role = 'VIEWER';
    await expect(controller.get(request, id)).resolves.toMatchObject({ production: { url: productionUrl } });
    await expect(controller.save(request, id, { previewUrl: null, productionUrl: null })).rejects.toMatchObject({ code: 'FORBIDDEN' });
    actor.role = 'ADMIN';
    actor.workspaceId = otherWorkspaceId;
    await expect(controller.get(request, id)).rejects.toMatchObject({ code: 'NOT_FOUND' });
    await expect(controller.save(request, id, { previewUrl, productionUrl })).rejects.toMatchObject({ code: 'NOT_FOUND' });
    await expect(controller.check(request, id, { environment: 'PREVIEW' })).rejects.toMatchObject({ code: 'NOT_FOUND' });
  }));

  test('classifies HTTP and transport results using only anonymous HEAD on the saved address', () => withProject(async ({ controller, id }) => {
    await expect(controller.check(request, id, { environment: 'PREVIEW' })).rejects.toMatchObject({ code: 'BACKEND_ENDPOINT_NOT_CONFIGURED' });
    await controller.save(request, id, { previewUrl, productionUrl });
    await expect(controller.check(request, id, { environment: 'PREVIEW', url: productionUrl })).rejects.toMatchObject({ code: 'INVALID_INPUT' });
    for (const [httpStatus, status] of [[204, 'REACHABLE'], [401, 'AUTH_REQUIRED'], [403, 'AUTH_REQUIRED'], [302, 'HTTP_ERROR'],
      [404, 'HTTP_ERROR'], [503, 'HTTP_ERROR'], [null, 'UNREACHABLE']] as const) {
      if (httpStatus === null) vi.mocked(publicHttps).mockRejectedValueOnce(new Error('unsafe DNS or failed TLS'));
      else vi.mocked(publicHttps).mockResolvedValueOnce({ status: httpStatus, body: Buffer.alloc(0) });
      await expect(controller.check(request, id, { environment: 'PREVIEW' })).resolves.toMatchObject({
        preview: { url: previewUrl, status, httpStatus, checkedAt: expect.any(String) }, production: { ...empty, url: productionUrl },
      });
    }
    expect(vi.mocked(publicHttps).mock.calls).toHaveLength(7);
    for (const [url, options] of vi.mocked(publicHttps).mock.calls) {
      expect(url.href).toBe(previewUrl);
      expect(options).toEqual({ method: 'HEAD', maxBytes: 0 });
    }
  }));

  test('keeps backend configuration readable on archived projects and rejects changes and probes', () => withProject(async ({ controller, id, archive }) => {
    const saved = await controller.save(request, id, { previewUrl, productionUrl });
    await archive();
    await expect(controller.get(request, id)).resolves.toEqual(saved);
    await expect(controller.save(request, id, { previewUrl: null, productionUrl })).rejects.toMatchObject({ code: 'PROJECT_ARCHIVED' });
    await expect(controller.check(request, id, { environment: 'PREVIEW' })).rejects.toMatchObject({ code: 'PROJECT_ARCHIVED' });
    expect(publicHttps).not.toHaveBeenCalled();
  }));

  test('keeps the unchanged check and rejects stale results even when an endpoint returns to the same URL', () => withProject(async ({ controller, id }) => {
    await controller.save(request, id, { previewUrl, productionUrl });
    vi.mocked(publicHttps).mockResolvedValueOnce({ status: 204, body: Buffer.alloc(0) });
    const { production } = await controller.check(request, id, { environment: 'PRODUCTION' });

    const started = deferred<void>();
    const response = deferred<Awaited<ReturnType<typeof publicHttps>>>();
    vi.mocked(publicHttps).mockImplementationOnce(() => {
      started.resolve();
      return response.promise;
    });
    const checking = controller.check(request, id, { environment: 'PREVIEW' });
    await Promise.race([started.promise, checking]);
    await controller.save(request, id, { previewUrl: null, productionUrl });
    await controller.save(request, id, { previewUrl, productionUrl });
    response.resolve({ status: 200, body: Buffer.alloc(0) });
    await expect(checking).resolves.toEqual({ provider: 'cloudbase', preview: { ...empty, url: previewUrl }, production });

    await expect(controller.save(request, id, { previewUrl, productionUrl: null }))
      .resolves.toEqual({ provider: 'cloudbase', preview: { ...empty, url: previewUrl }, production: empty });
  }));

  test('saves both endpoints together when two first-time writes overlap', () => withProject(async ({ controller, id }) => {
    const first = { previewUrl, productionUrl };
    const second = { previewUrl: `${previewUrl}/v2`, productionUrl: `${productionUrl}/v2` };
    const results = await Promise.all([controller.save(request, id, first), controller.save(request, id, second)]);
    expect(results.map(result => [result.preview.url, result.production.url]))
      .toEqual([[first.previewUrl, first.productionUrl], [second.previewUrl, second.productionUrl]]);
    const current = await controller.get(request, id);
    expect(results).toContainEqual(current);
  }));

  test('partially edits an endpoint without replacing the other address or result', () => withProject(async ({ controller, id }) => {
    await controller.save(request, id, { previewUrl, productionUrl });
    vi.mocked(publicHttps).mockResolvedValueOnce({ status: 403, body: Buffer.alloc(0) });
    const { production } = await controller.check(request, id, { environment: 'PRODUCTION' });
    const newPreview = `${previewUrl}/v2`;
    const newProduction = `${productionUrl}/v2`;
    await expect(controller.patch(request, id, { previewUrl: null }))
      .resolves.toEqual({ provider: 'cloudbase', preview: empty, production });
    await expect(controller.patch(request, id, {})).rejects.toMatchObject({ code: 'INVALID_INPUT' });
    await expect(controller.patch(request, id, { previewUrl, token: 'fixture' })).rejects.toMatchObject({ code: 'INVALID_INPUT' });

    await Promise.all([
      controller.patch(request, id, { previewUrl: newPreview }),
      controller.patch(request, id, { productionUrl: newProduction }),
    ]);
    await expect(controller.get(request, id)).resolves.toEqual({ provider: 'cloudbase',
      preview: { ...empty, url: newPreview }, production: { ...empty, url: newProduction },
    });
  }));
});
