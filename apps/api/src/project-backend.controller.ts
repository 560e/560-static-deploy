import { Body, Controller, Get, HttpCode, Inject, Param, Patch, Post, Put, Req } from '@nestjs/common';
import type { Request } from 'express';
import { randomUUID } from 'node:crypto';
import { BackendCheckStatus, BackendEnvironment, Prisma } from '@560/database';
import { publicHttps, publicUrl } from '@560/security';
import { z } from 'zod';
import { ApiError, hostname, missing, parse } from './common.ts';
import { APP, ApiContext } from './context.ts';
import { projectIn } from './project-accounts.controller.ts';

function backendUrl(value: string) {
  // Check the original delimiters too. The URL constructor normalizes some empty components.
  if (!/^https:\/\/[^/@?#\\\s]+(?:\/[^?#\\\s]*)?$/i.test(value) || /\p{Cc}/u.test(value)) throw new Error('Invalid backend URL');
  const url = publicUrl(value);
  const host = url.hostname.replace(/\.$/, '');
  if (!hostname.safeParse(host).success || /\.(localhost|local|internal|lan|home\.arpa|onion|test|invalid|example|alt)$/i.test(host)) {
    throw new Error('Invalid backend hostname');
  }
  url.hostname = host;
  if (url.href.length > 2048) throw new Error('Backend URL too long');
  return url;
}

const endpointUrl = z.string().trim().min(1).max(2048).transform((value, ctx) => {
  try { return backendUrl(value).href; }
  catch {
    ctx.addIssue({ code: 'custom', message: '请填写公网 HTTPS 地址，不含帐密、查询参数或片段' });
    return z.NEVER;
  }
}).nullable().describe('公网 HTTPS URL，允许自定义域名和路径，端口固定为 443。传 null 移除地址。');

export const projectBackendInput = z.strictObject({ previewUrl: endpointUrl, productionUrl: endpointUrl });
export const projectBackendPatchInput = projectBackendInput.partial()
  .refine(({ previewUrl, productionUrl }) => previewUrl !== undefined || productionUrl !== undefined)
  .meta({ minProperties: 1 });
export const projectBackendCheckInput = z.strictObject({ environment: z.enum(BackendEnvironment) });

const endpointResponse = z.object({
  url: z.url().nullable(),
  status: z.enum(BackendCheckStatus).nullable(),
  httpStatus: z.number().int().min(100).max(599).nullable(),
  checkedAt: z.iso.datetime().nullable(),
});
export const projectBackendResponse = z.object({
  provider: z.literal('cloudbase'), preview: endpointResponse, production: endpointResponse,
});

const endpointSelect = { environment: true, revision: true, url: true, status: true, httpStatus: true, checkedAt: true } as const;
type Endpoint = Prisma.ProjectBackendEndpointGetPayload<{ select: typeof endpointSelect }>;
type BackendProject = { workspaceId: string; projectId: string };
type ProbeResult = { status: BackendCheckStatus; httpStatus: number | null };

function endpointView(endpoint?: Endpoint) {
  return {
    url: endpoint?.url ?? null,
    status: endpoint?.status ?? null,
    httpStatus: endpoint?.httpStatus ?? null,
    checkedAt: endpoint?.checkedAt?.toISOString() ?? null,
  };
}

function backendView(endpoints: Endpoint[]): z.infer<typeof projectBackendResponse> {
  return {
    provider: 'cloudbase',
    preview: endpointView(endpoints.find(row => row.environment === BackendEnvironment.PREVIEW)),
    production: endpointView(endpoints.find(row => row.environment === BackendEnvironment.PRODUCTION)),
  };
}

function endpointsFor(db: Prisma.TransactionClient, project: BackendProject) {
  return db.projectBackendEndpoint.findMany({ where: { ...project, project: { deletedAt: null } }, select: endpointSelect });
}

async function lockProject(tx: Prisma.TransactionClient, { workspaceId, projectId }: BackendProject) {
  const [project] = await tx.$queryRaw<{ archivedAt: Date | null }[]>(Prisma.sql`
    SELECT "archivedAt" FROM projects WHERE id = CAST(${projectId} AS uuid) AND "workspaceId" = CAST(${workspaceId} AS uuid)
      AND "deletedAt" IS NULL FOR UPDATE`);
  if (!project) throw missing();
  requireActiveProject(project.archivedAt);
}

function requireActiveProject(archivedAt: Date | null) {
  if (archivedAt) throw new ApiError(409, 'PROJECT_ARCHIVED', '归档项目需恢复后才能修改或检查后端关联');
}

async function probe(value: string): Promise<ProbeResult> {
  try {
    const { status: httpStatus } = await publicHttps(backendUrl(value), { method: 'HEAD', maxBytes: 0 });
    if (httpStatus >= 200 && httpStatus < 300) return { status: 'REACHABLE', httpStatus };
    if (httpStatus === 401 || httpStatus === 403) return { status: 'AUTH_REQUIRED', httpStatus };
    if (httpStatus >= 100 && httpStatus <= 599) return { status: 'HTTP_ERROR', httpStatus };
  } catch { /* Errors from DNS, TLS and transport are exposed only as a safe status. */ }
  return { status: 'UNREACHABLE', httpStatus: null };
}

@Controller('projects/:id/backend')
export class ProjectBackendController {
  constructor(@Inject(APP) private readonly ctx: ApiContext) {}

  @Get()
  async get(@Req() request: Request, @Param('id') id: string) {
    const actor = await this.ctx.identity(request, 'projects:read');
    const project = await projectIn(this.ctx, actor, id);
    return backendView(await endpointsFor(this.ctx.db, { workspaceId: actor.workspaceId, projectId: project.id }));
  }

  @Put()
  save(@Req() request: Request, @Param('id') id: string, @Body() body: unknown) {
    return this.write(request, id, body, projectBackendInput);
  }

  @Patch()
  patch(@Req() request: Request, @Param('id') id: string, @Body() body: unknown) {
    return this.write(request, id, body, projectBackendPatchInput);
  }

  private async write(request: Request, id: string, body: unknown, schema: z.ZodType<z.infer<typeof projectBackendPatchInput>>) {
    const actor = await this.ctx.identity(request, 'projects:write');
    const project = await projectIn(this.ctx, actor, id);
    const input = parse(schema, body);
    const key = { workspaceId: actor.workspaceId, projectId: project.id };
    const changes = [[BackendEnvironment.PREVIEW, input.previewUrl], [BackendEnvironment.PRODUCTION, input.productionUrl]] as const;
    return this.ctx.db.$transaction(async tx => {
      await lockProject(tx, key);
      const current = await endpointsFor(tx, key);
      for (const [environment, url] of changes) {
        if (url === undefined || (current.find(row => row.environment === environment)?.url ?? null) === url) continue;
        const data = { ...key, environment };
        const where = { workspaceId_projectId_environment: data };
        if (url === null) await tx.projectBackendEndpoint.delete({ where });
        else await tx.projectBackendEndpoint.upsert({
          where,
          create: { ...data, url },
          update: { url, revision: randomUUID(), status: null, httpStatus: null, checkedAt: null },
        });
      }
      await this.ctx.audit(actor, request, 'project.backend.update', project.id, tx);
      return backendView(await endpointsFor(tx, key));
    });
  }

  @Post('check')
  @HttpCode(200)
  async check(@Req() request: Request, @Param('id') id: string, @Body() body: unknown) {
    const actor = await this.ctx.identity(request, 'projects:write');
    const project = await projectIn(this.ctx, actor, id);
    requireActiveProject(project.archivedAt);
    const { environment } = parse(projectBackendCheckInput, body);
    const key = { workspaceId: actor.workspaceId, projectId: project.id };
    const endpoint = (await endpointsFor(this.ctx.db, key)).find(row => row.environment === environment);
    if (!endpoint) throw new ApiError(400, 'BACKEND_ENDPOINT_NOT_CONFIGURED', '请先保存此环境的后端地址');
    await this.ctx.throttle('backend-check-workspace:' + actor.workspaceId, 30, 60);
    await this.ctx.throttle('backend-check-user:' + actor.user.id, 10, 60);
    const result = await probe(endpoint.url);
    const checkedAt = new Date();
    return this.ctx.db.$transaction(async tx => {
      await lockProject(tx, key);
      await tx.projectBackendEndpoint.updateMany({
        where: { ...key, environment, revision: endpoint.revision }, data: { ...result, checkedAt },
      });
      return backendView(await endpointsFor(tx, key));
    });
  }
}
