import { Body, Controller, Get, Inject, Param, Patch, Query, Req } from '@nestjs/common';
import type { Request } from 'express';
import { Prisma } from '@560/database';
import { z } from 'zod';
import { APP, ApiContext } from './context.ts';
import { ApiError, email, missing, page, pageQuery, paginated, parse, uuid } from './common.ts';

const userView = { id: true, email: true, name: true, active: true, globalAdmin: true, createdAt: true,
  _count: { select: { memberships: true } } } as const;
export const platformUserUpdate = z.strictObject({ active: z.boolean(), confirmEmail: email });

@Controller('platform')
export class PlatformOperationsController {
  constructor(@Inject(APP) private readonly ctx: ApiContext) {}

  private async admin(request: Request) {
    const actor = await this.ctx.authenticate(request);
    if (!actor.user.globalAdmin || !actor.sessionId) throw new ApiError(403, 'PLATFORM_ADMIN_REQUIRED', '仅平台管理员可以访问');
    return actor.user;
  }

  @Get('users')
  async users(@Req() request: Request, @Query() query: Request['query']) {
    await this.admin(request);
    const { search } = parse(z.object({ search: z.string().trim().max(120).optional() }), query);
    const rows = await this.ctx.db.user.findMany({ select: userView, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], ...pageQuery(query),
      ...(search ? { where: { OR: [{ email: { contains: search, mode: 'insensitive' } }, { name: { contains: search, mode: 'insensitive' } }] } } : {}),
    });
    return paginated(rows, page(query).limit);
  }

  @Patch('users/:id')
  async updateUser(@Req() request: Request, @Param('id') rawId: string, @Body() body: unknown) {
    const actor = await this.admin(request);
    const id = parse(uuid, rawId);
    const { active, confirmEmail } = parse(platformUserUpdate, body);
    return this.ctx.db.$transaction(async tx => {
      await tx.$queryRaw(Prisma.sql`SELECT id FROM users WHERE id = CAST(${id} AS uuid) FOR UPDATE`);
      const current = await tx.user.findUnique({ where: { id }, select: userView });
      if (!current) throw missing();
      if (current.email !== confirmEmail) throw new ApiError(400, 'EMAIL_CONFIRMATION_REQUIRED', '请输入该用户的完整邮箱');
      if (current.globalAdmin) throw new ApiError(409, 'PLATFORM_ADMIN_PROTECTED', '平台管理员账户受保护');
      if (current.active === active) return current;
      const saved = await tx.user.update({ where: { id, globalAdmin: false }, data: { active }, select: userView });
      if (!active) {
        const revokedAt = new Date();
        await tx.userSession.updateMany({ where: { userId: id, revokedAt: null }, data: { revokedAt } });
        await tx.apiToken.updateMany({ where: { userId: id, revokedAt: null }, data: { revokedAt } });
      }
      await tx.auditLog.create({ data: { userId: actor.id, action: active ? 'platform.user-enable' : 'platform.user-disable', resourceId: id,
        requestId: request.res?.getHeader('x-request-id')?.toString() } });
      return saved;
    });
  }

  @Get('tasks')
  async tasks(@Req() request: Request) {
    await this.admin(request);
    const [groups, recent] = await Promise.all([
      this.ctx.db.deployment.groupBy({ by: ['status'], _count: { _all: true } }),
      this.ctx.db.deployment.findMany({ orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], take: 25, select: {
        id: true, provider: true, status: true, mode: true, createdAt: true, finishedAt: true, errorCode: true,
        batch: { select: { project: { select: { name: true, workspace: { select: { name: true } } } } } },
      } }),
    ]);
    return { counts: groups.map(group => ({ status: group.status, count: group._count._all })),
      recent: recent.map(({ batch, ...task }) => ({ ...task, project: batch.project })) };
  }
}
