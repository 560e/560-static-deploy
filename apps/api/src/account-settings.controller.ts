import { Body, Controller, Get, Inject, Patch, Req, Res } from '@nestjs/common';
import { Prisma } from '@560/database';
import { passwordHash, passwordMatches } from '@560/security';
import type { Request, Response } from 'express';
import { z } from 'zod';
import { loginNamePattern } from '../../../packages/security/src/login-name.ts';
import { ApiError, parse, safePassword } from './common.ts';
import { APP, ApiContext } from './context.ts';

export const accountUsernameInput = z.strictObject({ username: z.string().trim().regex(loginNamePattern).toLowerCase() });
export const accountPasswordInput = z.strictObject({ currentPassword: z.string().min(1).max(128), newPassword: safePassword });

@Controller('auth/account')
export class AccountSettingsController {
  constructor(@Inject(APP) private readonly ctx: ApiContext) {}

  private async currentAccount(request: Request) {
    const actor = await this.ctx.authenticate(request);
    if (!actor.sessionId || !actor.user.globalAdmin) throw new ApiError(403, 'FORBIDDEN', '请使用平台管理员账号登录后操作');
    const user = await this.ctx.db.user.findFirst({
      where: { id: actor.user.id, active: true, globalAdmin: true },
      select: { id: true, email: true, username: true, passwordHash: true },
    });
    if (!user) throw new ApiError(403, 'FORBIDDEN', '当前账号没有此操作权限');
    return { user, sessionId: actor.sessionId };
  }

  @Get()
  async read(@Req() request: Request) {
    const { user } = await this.currentAccount(request);
    return { email: user.email, username: user.username };
  }

  @Patch('username')
  async rename(@Req() request: Request, @Body() body: unknown) {
    const account = await this.currentAccount(request);
    const { username } = parse(accountUsernameInput, body);
    await this.ctx.throttle('account-change:' + account.user.id, 10, 900);
    if (account.user.username !== username) {
      try {
        await this.save(request, account, { username });
      } catch (error) {
        if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
          throw new ApiError(409, 'USERNAME_TAKEN', '该用户名已被占用');
        }
        throw error;
      }
    }
    return { email: account.user.email, username };
  }

  @Patch('password')
  async changePassword(@Req() request: Request, @Body() body: unknown, @Res({ passthrough: true }) response: Response) {
    const account = await this.currentAccount(request);
    const { currentPassword, newPassword } = parse(accountPasswordInput, body);
    await this.ctx.throttle('account-change:' + account.user.id, 10, 900);
    if (!await passwordMatches(account.user.passwordHash, currentPassword)) {
      throw new ApiError(400, 'CURRENT_PASSWORD_INVALID', '原密码不正确');
    }
    if (currentPassword === newPassword) throw new ApiError(400, 'PASSWORD_UNCHANGED', '新密码须与原密码不同');
    await this.save(request, account, { passwordHash: await passwordHash(newPassword) });
    this.ctx.clearSessionCookie(response);
    return { success: true };
  }

  private async save(request: Request, account: Awaited<ReturnType<AccountSettingsController['currentAccount']>>,
    data: { username: string } | { passwordHash: string }) {
    const { user, sessionId } = account;
    const passwordChanged = 'passwordHash' in data;
    return this.ctx.db.$transaction(async tx => {
      const now = new Date();
      const updated = await tx.user.updateMany({
        where: { id: user.id, globalAdmin: true, active: true, username: user.username, passwordHash: user.passwordHash,
          sessions: { some: { id: sessionId, revokedAt: null, expiresAt: { gt: now } } } },
        data,
      });
      if (!updated.count) throw new ApiError(409, 'ACCOUNT_CHANGED', '账号或会话状态已变化，请刷新后重试');
      if (passwordChanged) await tx.userSession.updateMany({ where: { userId: user.id, revokedAt: null }, data: { revokedAt: now } });
      const workspace = await tx.workspaceMember.findFirst({ where: { userId: user.id }, orderBy: { createdAt: 'asc' }, select: { workspaceId: true } });
      await this.ctx.audit({ user, workspaceId: workspace?.workspaceId }, request,
        passwordChanged ? 'account.password.change' : 'account.username.change', user.id, tx);
    });
  }
}
