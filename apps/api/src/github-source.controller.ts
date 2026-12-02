import { Body, Controller, Delete, Get, Inject, Param, Post, Put, Req } from '@nestjs/common';
import type { Request } from 'express';
import { hasPermission } from '@560/security';
import { APP, ApiContext } from './context.ts';
import { ApiError, parse, uuid } from './common.ts';
import { projectIn } from './project-accounts.controller.ts';
import { deleteGitHubSource, githubSourceInput, readGitHubSource, saveGitHubSource, syncGitHubSource } from './github-source.ts';

@Controller('projects/:id/github-source')
export class GitHubSourceController {
  constructor(@Inject(APP) private readonly ctx: ApiContext) {}

  private async writer(request: Request) {
    const actor = await this.ctx.identity(request, 'deployments:write');
    if (!hasPermission(actor.role, 'artifacts:write', actor.tokenScopes)) {
      throw new ApiError(403, 'GITHUB_SOURCE_FORBIDDEN', 'GitHub 同步需要当前工作空间的产物和发布写权限');
    }
    return actor;
  }

  @Get()
  async source(@Req() request: Request, @Param('id') id: string) {
    const actor = await this.ctx.identity(request, 'projects:read');
    const project = await projectIn(this.ctx, actor, id);
    return { source: await readGitHubSource(this.ctx, actor.workspaceId, project.id) };
  }

  @Put()
  async save(@Req() request: Request, @Param('id') id: string, @Body() body: unknown) {
    const actor = await this.writer(request);
    const input = parse(githubSourceInput, body);
    return { source: await saveGitHubSource(this.ctx, request, actor, parse(uuid, id), input) };
  }

  @Delete()
  async delete(@Req() request: Request, @Param('id') id: string) {
    return deleteGitHubSource(this.ctx, request, await this.writer(request), parse(uuid, id));
  }

  @Post('sync')
  async sync(@Req() request: Request, @Param('id') id: string) {
    return { source: await syncGitHubSource(this.ctx, request, await this.writer(request), parse(uuid, id)) };
  }
}
