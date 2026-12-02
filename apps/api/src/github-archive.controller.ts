import { Body, Controller, Get, Inject, Param, Post, Req } from '@nestjs/common';
import type { Request } from 'express';
import { APP, ApiContext } from './context.ts';
import { parse, uuid } from './common.ts';
import { archiveActor, archiveGitHubVersion, githubArchiveInput, githubArchiveView } from './github-archive.ts';
import { projectIn } from './project-accounts.controller.ts';

@Controller('projects/:id/github-archive')
export class GitHubArchiveController {
  constructor(@Inject(APP) private readonly ctx: ApiContext) {}

  @Get()
  async archive(@Req() request: Request, @Param('id') id: string) {
    const actor = await this.ctx.identity(request, 'projects:read');
    const project = await projectIn(this.ctx, actor, id);
    const existing = await this.ctx.db.githubArchive.findUnique({
      where: { workspaceId_projectId: { workspaceId: actor.workspaceId, projectId: project.id } },
    });
    return { archive: githubArchiveView(existing) };
  }

  @Post()
  async write(@Req() request: Request, @Param('id') id: string, @Body() body: unknown) {
    const actor = await archiveActor(this.ctx, request);
    const archive = await archiveGitHubVersion(this.ctx, request, actor, parse(uuid, id), parse(githubArchiveInput, body));
    return { archive };
  }
}
