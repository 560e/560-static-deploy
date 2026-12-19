import type { Request, Response } from 'express';
import { createDatabase, Prisma, type PrismaClient } from '@560/database';
import { loadCipher, tokenHash, passwordHash, passwordMatches, opaqueToken, hasPermission, type Role, type Scope } from '@560/security';
import { createStorage } from '@560/storage';
import { redisConnection } from '@560/deployments';
import { avatarPath } from '../../../packages/account-profile.ts';
import { ApiError, email, loginInput, missing, parse, safePassword, uuid } from './common.ts';
import { lockLoginPolicy, requirePasswordLogin } from './login-policy.ts';

export const APP = Symbol('api context');
const sessionCookie = 'deploy560_session';
const manualLoginCookie = 'deploy560_manual_login';
const sessionAgeMs = 12 * 60 * 60 * 1000;
const readMethods = new Set(['GET', 'HEAD', 'OPTIONS']);
const actorSelect = { id: true, email: true, name: true, globalAdmin: true, active: true } as const;
const tokenPattern = /^[A-Za-z0-9_-]{32,90}$/;

export type Actor = { id: string; email: string; name: string; active: boolean; globalAdmin: boolean };
type Session = { user: Actor; sessionId?: string; ssoRevision?: string; apiTokenId?: string; tokenWorkspace?: string; tokenScopes?: string[] };
type LoginCredential = { username: string | null; passwordHash: string };
export type Identity = Session & { workspaceId: string; role: Role };
type AuditDatabase = Pick<PrismaClient, 'auditLog'>;

export function readCookie(request: Request, name: string) {
  return request.headers.cookie?.split(';').map(part => part.trim()).find(part => part.startsWith(name + '='))?.slice(name.length + 1);
}

export function browserReuseSuppressed(request: Request) {
  return readCookie(request, manualLoginCookie) === '1';
}

export class ApiContext {
  readonly db = createDatabase();
  readonly cipher = loadCipher();
  readonly storage = createStorage();
  readonly redis = redisConnection();
  readonly publicOrigin = new URL(process.env.PUBLIC_ORIGIN || 'http://localhost:3000');
  private dummyDigest?: Promise<string>;

  constructor() {
    this.redis.on('error', () => undefined);
  }

  async init() {
    const { BOOTSTRAP_EMAIL, BOOTSTRAP_PASSWORD } = process.env;
    if (await this.db.user.count() || !BOOTSTRAP_EMAIL || !BOOTSTRAP_PASSWORD) return;
    const address = parse(email, BOOTSTRAP_EMAIL);
    const digest = await passwordHash(parse(safePassword, BOOTSTRAP_PASSWORD));
    await this.db.$transaction(async tx => {
      await tx.$executeRaw(Prisma.sql`SELECT pg_advisory_xact_lock(56001)`);
      if (await tx.user.count()) return;
      const user = await tx.user.create({
        data: { email: address, name: '平台管理员', passwordHash: digest, globalAdmin: true },
      });
      await tx.workspace.create({ data: { name: '默认工作空间', slug: 'default', members: { create: { userId: user.id, role: 'ADMIN' } } } });
    });
  }

  csrf(request: Request) {
    if (!readMethods.has(request.method) && request.get('origin') !== this.publicOrigin.origin) {
      throw new ApiError(403, 'ORIGIN_REJECTED', '请求来源无效');
    }
  }

  async throttle(key: string, limit: number, seconds: number) {
    const count = await this.redis.eval(
      "local n = redis.call('INCR', KEYS[1]); if n == 1 then redis.call('EXPIRE', KEYS[1], ARGV[1]) end; return n",
      1, 'deploy560:limit:' + tokenHash(key), seconds,
    );
    if (Number(count) > limit) throw new ApiError(429, 'RATE_LIMITED', '请求过于频繁，请稍后再试');
  }

  async signIn(request: Request, response: Response, body: unknown) {
    const user = await this.verifyLogin(request, body);
    await this.createSession(response, user.id, { password: user });
    return this.sessionPayload({ user });
  }

  async verifyLogin(request: Request, body: unknown) {
    this.csrf(request);
    await requirePasswordLogin(this.db);
    const data = parse(loginInput, body);
    const identifier = 'email' in data ? data.email : data.username;
    await this.throttle('login:' + (request.ip ?? 'unknown'), 120, 900);
    await this.throttle('login:' + (request.ip ?? 'unknown') + ':' + identifier, 8, 900);
    const user = await this.db.user.findFirst({
      where: 'email' in data ? { email: data.email, username: null } : { username: data.username },
    });
    this.dummyDigest ??= passwordHash(opaqueToken());
    const valid = await passwordMatches(user?.passwordHash ?? await this.dummyDigest, data.password);
    if (!user?.active || !valid) throw new ApiError(401, 'INVALID_LOGIN', '账号或密码错误');
    return user;
  }

  async createSession(response: Response, userId: string, options: {
    password?: LoginCredential;
    ssoRevision?: string;
    beforeSession?: (tx: Prisma.TransactionClient) => Promise<void>;
  }) {
    const token = opaqueToken('ds_');
    const data = { userId, digest: tokenHash(token), expiresAt: new Date(Date.now() + sessionAgeMs), ssoRevision: options.ssoRevision };
    await this.db.$transaction(async tx => {
      await lockLoginPolicy(tx);
      if (options.password) {
        await requirePasswordLogin(tx);
        // Serialize session creation with changes to the verified credentials.
        const { passwordHash, username } = options.password;
        const matches = await tx.$queryRaw<{ id: string }[]>(Prisma.sql`
          SELECT id FROM users WHERE id = CAST(${userId} AS uuid) AND active
            AND "passwordHash" = ${passwordHash} AND username IS NOT DISTINCT FROM ${username}
          FOR SHARE
        `);
        if (!matches.length) throw new ApiError(401, 'INVALID_LOGIN', '账号或密码错误');
      }
      await options.beforeSession?.(tx);
      await tx.userSession.create({ data });
    });
    response.cookie(sessionCookie, token, { httpOnly: true, secure: this.publicOrigin.protocol === 'https:', sameSite: 'lax', path: '/', maxAge: sessionAgeMs });
    if (process.env.SSO_BROWSER_REUSE_ENABLED === 'true') response.clearCookie(manualLoginCookie, { path: '/' });
  }

  async authenticate(request: Request): Promise<Session> {
    const bearer = request.get('authorization');
    if (bearer) {
      const value = /^Bearer ([A-Za-z0-9_-]{32,90})$/i.exec(bearer)?.[1];
      const token = value ? await this.db.apiToken.findFirst({
        where: { digest: tokenHash(value), revokedAt: null, expiresAt: { gt: new Date() }, user: { active: true } },
        include: { user: { select: actorSelect } },
      }) : null;
      if (token) return { user: token.user, apiTokenId: token.id, tokenWorkspace: token.workspaceId, tokenScopes: token.scopes };
    } else {
      this.csrf(request);
      const value = readCookie(request, sessionCookie);
      const session = value && tokenPattern.test(value) ? await this.db.userSession.findFirst({
        where: { digest: tokenHash(value), revokedAt: null, expiresAt: { gt: new Date() }, user: { active: true } },
        include: { user: { select: actorSelect } },
      }) : null;
      if (session) return { user: session.user, sessionId: session.id, ssoRevision: session.ssoRevision ?? undefined };
    }
    throw new ApiError(401, 'AUTH_REQUIRED', '请登录或提供有效 API Token');
  }

  async identity(request: Request, scope: Scope): Promise<Identity> {
    const actor = await this.authenticate(request);
    const selected = request.get('x-workspace-id') ?? actor.tokenWorkspace;
    if (actor.tokenWorkspace && selected !== actor.tokenWorkspace) throw missing();
    const member = await this.db.workspaceMember.findFirst({
      where: { userId: actor.user.id, ...(selected ? { workspaceId: parse(uuid, selected) } : {}) },
      orderBy: { createdAt: 'asc' },
    });
    if (!member) throw missing();
    if (!hasPermission(member.role, scope, actor.tokenScopes)) throw new ApiError(403, 'FORBIDDEN', '当前账号权限不足');
    await this.throttle('api:' + actor.user.id, 1200, 60);
    return { ...actor, workspaceId: member.workspaceId, role: member.role };
  }

  async sessionPayload(actor: Session) {
    const { id, email, name, globalAdmin } = actor.user;
    const [rows, avatar] = await Promise.all([
      this.db.workspaceMember.findMany({ where: { userId: id, ...(actor.tokenWorkspace ? { workspaceId: actor.tokenWorkspace } : {}) },
        include: { workspace: true }, orderBy: { createdAt: 'asc' } }),
      actor.apiTokenId ? null : this.db.userAvatar.findUnique({ where: { userId: id }, select: { revision: true } }),
    ]);
    return { user: { id, email, name, globalAdmin, ...(avatar && { avatarUrl: '/api/v1' + avatarPath + '?v=' + avatar.revision }) },
      workspaces: rows.map(row => ({ id: row.workspaceId, name: row.workspace.name, role: row.role })) };
  }

  async logout(request: Request, response: Response) {
    const actor = await this.authenticate(request);
    if (actor.sessionId) await this.db.userSession.updateMany({ where: { id: actor.sessionId }, data: { revokedAt: new Date() } });
    this.clearSessionCookie(response);
    return { success: true };
  }

  clearSessionCookie(response: Response) {
    response.clearCookie(sessionCookie, { path: '/' });
    if (process.env.SSO_BROWSER_REUSE_ENABLED === 'true') {
      response.cookie(manualLoginCookie, '1', { httpOnly: true, secure: this.publicOrigin.protocol === 'https:',
        sameSite: 'lax', path: '/', maxAge: 7 * 24 * 60 * 60 * 1000 });
    }
  }

  audit(actor: { user: Pick<Actor, 'id'>; workspaceId?: string }, request: Request | undefined, action: string, resourceId?: string, db: AuditDatabase = this.db) {
    return db.auditLog.create({
      data: { workspaceId: actor.workspaceId, userId: actor.user.id, action, resourceId, requestId: request?.res?.getHeader('x-request-id')?.toString() },
    });
  }

  async close() {
    this.redis.disconnect();
    await this.db.$disconnect();
  }
}
