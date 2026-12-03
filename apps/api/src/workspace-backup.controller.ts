import { createReadStream } from 'node:fs';
import { mkdtemp, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { Body, Controller, HttpCode, Inject, Post, Req, Res } from '@nestjs/common';
import type { Request, Response } from 'express';
import { copyBounded } from '@560/validation';
import { z } from 'zod';
import { APP, ApiContext } from './context.ts';
import { ApiError, parse, uuid } from './common.ts';
import { exportAccounts, importAccounts } from './workspace-backup-accounts.ts';
import { backupLimit, openBackup, writeBackup, type BackupKind } from './workspace-backup-file.ts';
import { exportProjects, importProjects } from './workspace-backup-projects.ts';

const passphrase = z.string().min(12).max(128).refine(value => Boolean(value.trim()));
const exportInput = z.strictObject({ passphrase });
const projectExportInput = exportInput.extend({ projectId: uuid.optional() });
const accountLimit = 33 * 1024 ** 2;

async function inTemporaryDirectory<T>(task: (directory: string) => Promise<T>) {
  const directory = await mkdtemp(join(tmpdir(), '560-backup-'));
  try { return await task(directory); }
  finally { await rm(directory, { recursive: true, force: true }); }
}

function uploadPassword(request: Request) {
  let value: string;
  try { value = decodeURIComponent(request.get('x-backup-passphrase') ?? ''); }
  catch { throw new ApiError(400, 'INVALID_PASSPHRASE', '请输入备份口令'); }
  return parse(passphrase, value);
}

@Controller('workspace-backups')
export class WorkspaceBackupsController {
  constructor(@Inject(APP) private readonly ctx: ApiContext) {}

  @Post('accounts/export')
  @HttpCode(200)
  async accountsExport(@Req() request: Request, @Res() response: Response, @Body() body: unknown) {
    return this.export(request, response, 'accounts', parse(exportInput, body).passphrase);
  }

  @Post('projects/export')
  @HttpCode(200)
  async projectsExport(@Req() request: Request, @Res() response: Response, @Body() body: unknown) {
    const input = parse(projectExportInput, body);
    return this.export(request, response, 'projects', input.passphrase, input.projectId);
  }

  @Post('accounts/import')
  @HttpCode(200)
  async accountsImport(@Req() request: Request) {
    return this.import(request, 'accounts');
  }

  @Post('projects/import')
  @HttpCode(200)
  async projectsImport(@Req() request: Request) {
    return this.import(request, 'projects');
  }

  private async export(request: Request, response: Response, kind: BackupKind, password: string, projectId?: string) {
    const actor = await this.ctx.identity(request, kind === 'accounts' ? 'accounts:write' : 'projects:read');
    if (!actor.sessionId || actor.role !== 'ADMIN') throw new ApiError(403, 'FORBIDDEN', '请使用工作空间管理员账号登录后操作');
    await this.ctx.throttle('backup:' + actor.workspaceId, 12, 60);

    return inTemporaryDirectory(async directory => {
      const path = join(directory, 'export.560backup');
      const contents = kind === 'accounts' ? { metadata: await exportAccounts(this.ctx, actor.workspaceId), objects: [] } :
        await exportProjects(this.ctx, actor.workspaceId, projectId);
      await writeBackup(path, password, kind, contents.metadata, contents.objects);
      await this.ctx.audit(actor, request, 'backup.' + kind + '.export', projectId ?? actor.workspaceId);
      const date = new Date().toISOString().slice(0, 10);
      response.attachment('560-' + (projectId ? 'project-' + projectId : kind) + '-' + date + '.560backup');
      response.setHeader('Content-Type', 'application/octet-stream');
      response.setHeader('Content-Length', (await stat(path)).size);
      await pipeline(createReadStream(path), response).catch(error => {
        if (!response.destroyed) throw error;
      });
    });
  }

  private async import(request: Request, kind: BackupKind) {
    const actor = await this.ctx.identity(request, kind === 'accounts' ? 'accounts:write' : 'projects:write');
    if (!actor.sessionId || actor.role !== 'ADMIN') throw new ApiError(403, 'FORBIDDEN', '请使用工作空间管理员账号登录后操作');
    await this.ctx.throttle('backup:' + actor.workspaceId, 12, 60);
    const password = uploadPassword(request);
    if (!request.is('application/octet-stream')) throw new ApiError(415, 'INVALID_BACKUP_TYPE', '请选择 560 备份文件');
    const maxSize = kind === 'accounts' ? accountLimit : backupLimit;
    const size = Number(request.get('content-length'));
    if (size > maxSize) throw new ApiError(413, 'BACKUP_TOO_LARGE', '备份超过允许大小');
    if (!Number.isSafeInteger(size) || size <= 0) throw new ApiError(411, 'BACKUP_LENGTH_REQUIRED', '缺少备份文件大小');

    return inTemporaryDirectory(async directory => {
      const encrypted = join(directory, 'upload');
      const { size: actual } = await copyBounded(request, encrypted, size);
      if (actual !== size) throw new ApiError(400, 'BACKUP_SIZE_MISMATCH', '没有收到完整的备份文件');
      const backup = await openBackup(encrypted, join(directory, 'contents'), password, kind);
      return kind === 'accounts' ? importAccounts(this.ctx, actor, request, backup) : importProjects(this.ctx, actor, request, backup, directory);
    });
  }
}
