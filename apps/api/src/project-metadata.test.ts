import type { Request } from 'express';
import { expect, test } from 'vitest';
import type { ApiContext } from './context.ts';
import { ProjectAccountsController } from './project-accounts.controller.ts';

const projectId = 'ea06d0aa-524e-4bd2-97fe-c8908c2c3b49';
const request = {} as Request;

function projectFixture() {
  let project = { id: projectId, name: '项目', slug: 'site', description: '', routing: 'STATIC', tags: [], categoryId: null, projectType: '产品文档', coverUrl: 'https://cdn.example.com/cover.png' };
  const tables = { project: {
    findFirst: async () => project,
    create: async ({ data }: { data: unknown }) => ({ id: projectId, ...data as object }),
    update: async ({ data }: { data: object }) => (project = { ...project, ...data }),
  } };
  return new ProjectAccountsController({
    identity: async () => ({ user: { id: 'test-user' }, workspaceId: 'test-workspace' }),
    audit: async () => undefined,
    db: { ...tables, $transaction: async (run: (tx: typeof tables) => unknown) => run(tables) },
  } as unknown as ApiContext);
}

test('project creation defaults the type for clients omitting metadata', async () => {
  await expect(projectFixture().createProject(request, { name: '旧客户端项目', slug: 'old-client' }))
    .resolves.toMatchObject({ projectType: '静态站点' });
});

test('project updates preserve omitted metadata, trim the type and clear the cover with an empty field', async () => {
  const controller = projectFixture();
  await expect(controller.updateProject(request, projectId, { name: '新名称' }))
    .resolves.toMatchObject({ projectType: '产品文档', coverUrl: 'https://cdn.example.com/cover.png' });
  await expect(controller.updateProject(request, projectId, { coverUrl: ' https://cdn.example.com/new.webp ' }))
    .resolves.toMatchObject({ coverUrl: 'https://cdn.example.com/new.webp' });
  await expect(controller.updateProject(request, projectId, { projectType: '  产品手册  ', coverUrl: ' ' }))
    .resolves.toMatchObject({ projectType: '产品手册', coverUrl: null });
});

test.each([
  'http://example.com/a.png', 'https://127.0.0.1/a.png', 'https://user:pw@example.com/a.png', 'https://intranet.local/a.png',
])('project cover rejects a non-public HTTPS address %s', async coverUrl => {
  await expect(projectFixture().updateProject(request, projectId, { coverUrl })).rejects.toMatchObject({ code: 'INVALID_INPUT' });
});

test('copy keeps project type and cover', async () => {
  await expect(projectFixture().copyProject(request, projectId, { name: '副本', slug: 'copy', includeVersions: false }))
    .resolves.toMatchObject({ projectType: '产品文档', coverUrl: 'https://cdn.example.com/cover.png' });
});
