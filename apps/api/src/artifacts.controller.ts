import { Body, Controller, Delete, Get, Inject, Param, Post, Put, Query, Req, Res } from '@nestjs/common';
import type { Request, Response } from 'express';
import { randomUUID } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { Readable } from 'node:stream';
import { z } from 'zod';
import { Prisma } from '@560/database';
import type { Sealed } from '@560/security';
import { copyBounded, limits, prepareArtifact } from '@560/validation';
import { APP, ApiContext } from './context.ts';
import { ApiError, missing, page, pageQuery, paginated, parse, routing, uuid } from './common.ts';
import { projectIn } from './project-accounts.controller.ts';

const artifactView = { id: true, filename: true, fileCount: true, totalBytes: true, sha256: true, createdAt: true } as const;
const githubVersion = { where: { githubSourceKey: { not: null } }, select: { id: true }, take: 1 } as const;
const protectedOriginal = () => new ApiError(403, 'ORIGINAL_NOT_DOWNLOADABLE', 'GitHub 仓库原件只用于服务端审计');

function downloadableVersion<T extends { artifact: { versions: { id: string }[] } }>(version: T) {
  const { versions, ...artifact } = version.artifact;
  return { ...version, artifact, canDownload: versions.length === 0 };
}

@Controller()
export class ArtifactsController {
  constructor(@Inject(APP) private readonly ctx: ApiContext) {}

  @Post('uploads')
  async startUpload(@Req() request: Request, @Body() body: unknown) {
    const actor = await this.ctx.identity(request, 'artifacts:write');
    await this.ctx.throttle('upload:' + actor.workspaceId, 30, 60);
    const data = parse(z.object({
      // eslint-disable-next-line no-control-regex -- reject control bytes in upload names
      filename: z.string().min(1).max(180).regex(/^[^/\\\u0000-\u001f]+\.(?:html?|zip)$/i),
      size: z.number().int().positive().max(limits.upload),
    }), body);
    const id = randomUUID();
    const expiresAt = new Date(Date.now() + 3600000);
    await this.ctx.db.upload.create({
      data: { ...data, id, workspaceId: actor.workspaceId, userId: actor.user.id, stagedKey: 'staging/' + actor.workspaceId + '/' + id, expiresAt },
    });
    return { id, expiresAt, uploadUrl: '/api/v1/uploads/' + id + '/content' };
  }

  @Put('uploads/:id/content')
  async writeUpload(@Req() request: Request, @Param('id') rawId: string) {
    const actor = await this.ctx.identity(request, 'artifacts:write');
    const id = parse(uuid, rawId);
    const upload = await this.ctx.db.upload.findFirst({ where: { id, workspaceId: actor.workspaceId, userId: actor.user.id, expiresAt: { gt: new Date() } } });
    if (!upload) throw missing();
    if (upload.writtenAt) return { id, size: upload.size };
    if (request.get('content-type')?.split(';')[0].toLowerCase() !== 'application/octet-stream') {
      throw new ApiError(415, 'MEDIA_TYPE', '二进制上传要求 application/octet-stream');
    }
    const length = request.get('content-length');
    if (length !== undefined && Number(length) !== upload.size) throw new ApiError(400, 'SIZE_MISMATCH', '文件体积与上传声明不一致');
    const dir = await mkdtemp(join(tmpdir(), '560-upload-'));
    try {
      const path = join(dir, 'uploaded');
      const { size } = await copyBounded(request, path, upload.size);
      if (size !== upload.size) throw new ApiError(400, 'SIZE_MISMATCH', '文件体积与上传声明不一致');
      const key = upload.stagedKey + '/' + randomUUID();
      await this.ctx.storage.put(key, createReadStream(path), size);
      const result = await this.ctx.db.upload.updateMany({
        where: { id, writtenAt: null, expiresAt: { gt: new Date() } },
        data: { stagedKey: key, writtenAt: new Date() },
      });
      if (!result.count) {
        await this.ctx.storage.delete(key);
        const recorded = await this.ctx.db.upload.findFirst({ where: { id, writtenAt: { not: null } } });
        if (!recorded) throw new ApiError(409, 'EXPIRED_UPLOAD', '上传会话已过期');
      }
      return { id, size };
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }

  @Post('uploads/:id/complete')
  async completeUpload(@Req() request: Request, @Param('id') rawId: string, @Body() body: unknown) {
    const actor = await this.ctx.identity(request, 'artifacts:write');
    const id = parse(uuid, rawId);
    const { root } = parse(z.object({ root: z.string().min(1).max(220).optional() }), body ?? {});
    const upload = await this.ctx.db.upload.findFirst({ where: { id, workspaceId: actor.workspaceId, userId: actor.user.id } });
    if (!upload) throw missing();
    const existing = await this.ctx.db.artifact.findUnique({ where: { uploadId: id }, select: artifactView });
    if (existing) return existing;
    if (!upload.writtenAt || upload.expiresAt <= new Date()) throw new ApiError(409, 'UPLOAD_INCOMPLETE', '上传未完成或已过期');
    const dir = await mkdtemp(join(tmpdir(), '560-prepare-'));
    const artefactId = randomUUID();
    const prefix = ['workspaces', actor.workspaceId, 'artifacts', artefactId].join('/');
    const keys: string[] = [];
    let attemptedCommit = false;
    try {
      const original = join(dir, 'raw');
      const content = join(dir, 'content');
      await mkdir(content);
      const originalData = await copyBounded(await this.ctx.storage.get(upload.stagedKey), original, upload.size);
      if (originalData.size !== upload.size) throw new ApiError(409, 'SIZE_MISMATCH', '暂存文件体积与上传声明不一致');
      const manifest = await prepareArtifact(createReadStream(original), upload.filename, content, root);
      const put = async (key: string, data: Readable, size: number) => {
        keys.push(key);
        await this.ctx.storage.put(key, data, size);
      };
      await put(prefix + '/original', createReadStream(original), upload.size);
      for (const file of manifest.files) {
        await put(prefix + '/content/' + file.path, createReadStream(join(content, file.path)), file.size);
      }
      const encoded = Buffer.from(JSON.stringify(manifest));
      await put(prefix + '/manifest.json', Readable.from([encoded]), encoded.length);
      try {
        attemptedCommit = true;
        const artifact = await this.ctx.db.$transaction(async tx => {
          const result = await tx.artifact.create({
            data: {
              id: artefactId, uploadId: id, workspaceId: actor.workspaceId, filename: upload.filename, originalKey: prefix + '/original',
              contentKey: prefix + '/content', sha256: originalData.sha256, fileCount: manifest.files.length, totalBytes: manifest.totalBytes, manifest,
            },
            select: artifactView,
          });
          await this.ctx.audit(actor, request, 'upload.complete', result.id, tx);
          return result;
        });
        await this.ctx.storage.delete(upload.stagedKey).catch(() => undefined);
        return artifact;
      } catch (error) {
        const winner = await this.ctx.db.artifact.findUnique({ where: { uploadId: id }, select: artifactView }).catch(() => undefined);
        if (winner?.id === artefactId) return winner;
        if (winner) {
          await Promise.allSettled(keys.map(key => this.ctx.storage.delete(key)));
          return winner;
        }
        throw error;
      }
    } catch (error) {
      if (!attemptedCommit) {
        await Promise.allSettled(keys.map(key => this.ctx.storage.delete(key)));
        const concurrent = await this.ctx.db.artifact.findUnique({ where: { uploadId: id }, select: artifactView }).catch(() => undefined);
        if (concurrent) return concurrent;
      }
      throw error;
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }

  @Post('projects/:id/versions')
  async createVersion(@Req() request: Request, @Param('id') id: string, @Body() body: unknown) {
    const actor = await this.ctx.identity(request, 'artifacts:write');
    const project = await projectIn(this.ctx, actor, id);
    const { artifactId, message, routing: routeMode } = parse(z.object({
      artifactId: uuid, message: z.string().max(1000).default(''), routing: routing.optional(),
    }), body);
    if (!await this.ctx.db.artifact.findFirst({ where: { id: artifactId, workspaceId: actor.workspaceId, upload: { userId: actor.user.id } } })) throw missing();
    return this.ctx.db.$transaction(async tx => {
      const rows = await tx.$queryRaw<{ id: string }[]>(Prisma.sql`SELECT id FROM projects WHERE id = CAST(${id} AS uuid) AND "deletedAt" IS NULL FOR UPDATE`);
      if (!rows.length) throw missing();
      const existing = await tx.projectVersion.findUnique({ where: { projectId_artifactId: { projectId: id, artifactId } } });
      const selected = routeMode ?? project.routing;
      if (existing) {
        if (existing.deletedAt || existing.message !== message || existing.routing !== selected) {
          throw new ApiError(409, 'VERSION_CONFLICT', '此文件已用于同一项目的其他版本请求');
        }
        return existing;
      }
      const total = await tx.projectVersion.aggregate({ where: { projectId: id }, _max: { number: true } });
      const version = await tx.projectVersion.create({ data: {
        workspaceId: actor.workspaceId, projectId: id, artifactId, uploaderId: actor.user.id,
        number: (total._max.number ?? 0) + 1, message, routing: selected,
      }, include: { artifact: { select: artifactView } } });
      await this.ctx.audit(actor, request, 'version.create', version.id, tx);
      return version;
    });
  }

  @Get('projects/:id/versions')
  async versions(@Req() request: Request, @Param('id') id: string, @Query() query: Request['query']) {
    const actor = await this.ctx.identity(request, 'artifacts:read');
    await projectIn(this.ctx, actor, id);
    const versions = await this.ctx.db.projectVersion.findMany({
      where: { projectId: id, workspaceId: actor.workspaceId, deletedAt: null },
      orderBy: { number: 'desc' }, include: { artifact: { select: { ...artifactView, versions: githubVersion } } }, ...pageQuery(query),
    });
    return paginated(versions.map(downloadableVersion), page(query).limit);
  }

  @Get('versions/:id')
  async version(@Req() request: Request, @Param('id') id: string) {
    const actor = await this.ctx.identity(request, 'artifacts:read');
    const version = await this.ctx.db.projectVersion.findFirst({
      where: { id: parse(uuid, id), workspaceId: actor.workspaceId, deletedAt: null, project: { deletedAt: null } },
      include: { artifact: { select: { ...artifactView, manifest: true, versions: githubVersion } } },
    });
    if (!version) throw missing();
    return downloadableVersion(version);
  }

  @Post('versions/:id/download-link')
  async downloadLink(@Req() request: Request, @Param('id') id: string) {
    const actor = await this.ctx.identity(request, 'artifacts:read');
    const version = await this.version(request, id);
    if (!version.canDownload) throw protectedOriginal();
    const expiresAt = Date.now() + 120000;
    const ticket = this.ctx.cipher.seal(JSON.stringify({ id, workspaceId: version.workspaceId, userId: actor.user.id, expiresAt }), 'version-download');
    return { url: '/api/v1/versions/' + id + '/download?ticket=' + Buffer.from(JSON.stringify(ticket)).toString('base64url'), expiresAt: new Date(expiresAt) };
  }

  @Get('versions/:id/download')
  async download(@Req() request: Request, @Res() response: Response, @Param('id') id: string) {
    const ticket = request.query.ticket;
    let artifactId: string;
    if (typeof ticket === 'string' && ticket.length <= 1200) {
      let claim: { id: string; workspaceId: string; userId: string; expiresAt: number };
      try {
        const sealed = JSON.parse(Buffer.from(ticket, 'base64url').toString('utf8')) as Sealed;
        claim = JSON.parse(this.ctx.cipher.open(sealed, 'version-download'));
      } catch { throw missing(); }
      if (claim.id !== id || claim.expiresAt < Date.now()) throw missing();
      const membership = await this.ctx.db.workspaceMember.findFirst({ where: { workspaceId: claim.workspaceId, userId: claim.userId, user: { active: true } } });
      const version = membership ? await this.ctx.db.projectVersion.findFirst({ where: { id, workspaceId: claim.workspaceId, deletedAt: null, project: { deletedAt: null } } }) : null;
      if (!version) throw missing();
      artifactId = version.artifactId;
    } else {
      artifactId = (await this.version(request, id)).artifactId;
    }
    const artifact = await this.ctx.db.artifact.findUniqueOrThrow({
      where: { id: artifactId }, include: { versions: githubVersion },
    });
    if (artifact.versions.length) throw protectedOriginal();
    const body = await this.ctx.storage.get(artifact.originalKey);
    response.setHeader('Content-Type', 'application/octet-stream');
    response.setHeader('Content-Disposition', "attachment; filename*=UTF-8''" + encodeURIComponent(artifact.filename).replace(/['()*]/g, c => '%' + c.charCodeAt(0).toString(16)));
    response.setHeader('Cache-Control', 'private, no-store');
    await pipeline(body, response);
  }

  @Delete('versions/:id')
  async deleteVersion(@Req() request: Request, @Param('id') rawId: string) {
    const actor = await this.ctx.identity(request, 'artifacts:write');
    const id = parse(uuid, rawId);
    const version = await this.ctx.db.projectVersion.findFirst({ where: { id, workspaceId: actor.workspaceId, deletedAt: null } });
    if (!version) throw missing();
    return this.ctx.db.$transaction(async tx => {
      await tx.$queryRaw(Prisma.sql`SELECT id FROM project_versions WHERE id = CAST(${id} AS uuid) FOR UPDATE`);
      if (await tx.deploymentBatch.count({ where: { versionId: id } })) throw new ApiError(409, 'VERSION_IN_USE', '部署记录仍引用此版本');
      await tx.projectVersion.update({ where: { id }, data: { deletedAt: new Date() } });
      await this.ctx.audit(actor, request, 'version.delete', id, tx);
      return { success: true };
    });
  }
}
