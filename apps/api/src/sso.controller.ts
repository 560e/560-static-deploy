import { Body, Controller, Get, HttpCode, Inject, Post, Put, Req, Res } from '@nestjs/common';
import type { Request, Response } from 'express';
import * as openid from 'openid-client';
import { z } from 'zod';
import { opaqueToken, passwordMatches, tokenHash } from '@560/security';
import type { Prisma } from '@560/database';
import { ApiError, loginInput, parse } from './common.ts';
import { APP, ApiContext, readCookie } from './context.ts';
import { discoverSso, ssoCallbackPath, ssoSettings } from './sso-oidc.ts';

export const ssoStartInput = z.discriminatedUnion('mode', [
  z.strictObject({ mode: z.literal('LOGIN') }),
  z.strictObject({ mode: z.literal('LINK'), password: z.string().min(1).max(128) }),
]);

type Binding = { userId: string; sessionId: string };
type Flow = { verifier: string; nonce: string; binding?: Binding };
const flowTtl = 720;
const bindingTtl = 300;
const flowTokenPattern = /^[A-Za-z0-9_-]{43}$/;
const takeFlow = "local v = redis.call('GET', KEYS[1]); if v then redis.call('DEL', KEYS[1]) end; return v";
const flowKey = (state: string, browser: string) => 'deploy560:sso-flow:' + tokenHash(state + ':' + browser);
const bindingKey = (issuer: string, state: string, browser: string) => 'deploy560:sso-binding:' + tokenHash(issuer + ':' + state + ':' + browser);
const enabledKey = 'auth.sso.enabled';
export const ssoToggleInput = z.strictObject({ enabled: z.boolean() });
export const ssoBindInput = z.strictObject({ scan: z.string().regex(flowTokenPattern), credentials: loginInput });

@Controller('auth/sso')
export class SsoController {
  private readonly settings;
  private client?: Promise<openid.Configuration>;

  constructor(@Inject(APP) private readonly ctx: ApiContext) {
    this.settings = ssoSettings(ctx.publicOrigin);
  }

  private configuration() {
    if (!this.settings) throw new ApiError(503, 'SSO_UNAVAILABLE', '工作台尚未配置五六零 SSO');
    this.client ??= discoverSso(this.settings).catch(() => {
      this.client = undefined;
      throw new ApiError(503, 'SSO_UNAVAILABLE', '暂时无法连接五六零 SSO');
    });
    return this.client;
  }

  private flowCookie(state: string, binding = false) {
    const prefix = this.ctx.publicOrigin.protocol === 'https:' ? '__Host-' : '';
    return prefix + 'deploy560_sso_' + (binding ? 'bind_' : '') + state;
  }

  private get cookieOptions() {
    return { httpOnly: true, secure: this.ctx.publicOrigin.protocol === 'https:', sameSite: 'lax', path: '/' } as const;
  }

  private async available(db: Pick<Prisma.TransactionClient, 'systemSetting'> = this.ctx.db) {
    if (!this.settings) return;
    const setting = await db.systemSetting.findUnique({ where: { key: enabledKey }, select: { value: true } });
    if (setting?.value !== false) return this.settings;
  }

  private async requireAvailable(db?: Pick<Prisma.TransactionClient, 'systemSetting'>) {
    const settings = await this.available(db);
    if (!settings) throw new ApiError(503, 'SSO_UNAVAILABLE', '微信扫码登录尚未启用，请使用工作台密码登录');
    return settings;
  }

  private async requireAdministrator(request: Request) {
    const actor = await this.ctx.authenticate(request);
    if (!actor.sessionId || !actor.user.globalAdmin) throw new ApiError(403, 'FORBIDDEN', '仅平台管理员可设置微信扫码登录');
    return actor;
  }

  @Get('settings')
  async readSettings(@Req() request: Request) {
    await this.requireAdministrator(request);
    return { configured: Boolean(this.settings), enabled: Boolean(await this.available()) };
  }

  @Put('settings')
  async updateSettings(@Req() request: Request, @Body() body: unknown) {
    const actor = await this.requireAdministrator(request);
    const { enabled } = parse(ssoToggleInput, body);
    if (enabled && !this.settings) throw new ApiError(409, 'SSO_NOT_CONFIGURED', '请先配置五六零 SSO 客户端');
    await this.ctx.db.$transaction(async tx => {
      await tx.systemSetting.upsert({ where: { key: enabledKey }, create: { key: enabledKey, value: enabled }, update: { value: enabled } });
      await this.ctx.audit(actor, request, 'system.sso.update', enabledKey, tx);
    });
    return { configured: Boolean(this.settings), enabled };
  }

  @Get()
  async status(@Req() request: Request) {
    const settings = await this.available();
    if (!settings) return { enabled: false, linked: false };
    try {
      const actor = await this.ctx.authenticate(request);
      if (actor.sessionId) {
        const linked = await this.ctx.db.ssoIdentity.findUnique({
          where: { userId_issuer: { userId: actor.user.id, issuer: settings.issuer.origin } }, select: { userId: true },
        });
        return { enabled: true, linked: Boolean(linked) };
      }
    } catch (error) {
      if (!(error instanceof ApiError) || error.code !== 'AUTH_REQUIRED') throw error;
    }
    return { enabled: true, linked: false };
  }

  @Post('start')
  @HttpCode(200)
  async start(@Req() request: Request, @Res({ passthrough: true }) response: Response, @Body() body: unknown) {
    this.ctx.csrf(request);
    const settings = await this.requireAvailable();
    const input = parse(ssoStartInput, body);
    await this.ctx.throttle('sso-start', 600, 60);
    const binding = input.mode === 'LINK' ? await this.authorizeBinding(request, input.password) : undefined;
    const configuration = await this.configuration();
    const state = openid.randomState();
    const browser = opaqueToken();
    const flow: Flow = { verifier: openid.randomPKCECodeVerifier(), nonce: openid.randomNonce(), binding };
    const authorization = openid.buildAuthorizationUrl(configuration, {
      response_type: 'code', scope: 'openid', redirect_uri: settings.callback,
      provider_hint: settings.provider, state, nonce: flow.nonce,
      code_challenge: await openid.calculatePKCECodeChallenge(flow.verifier), code_challenge_method: 'S256',
      prompt: 'login',
    });
    const key = flowKey(state, browser);
    const sealed = this.ctx.cipher.seal(JSON.stringify(flow), key);
    await this.ctx.redis.set(key, JSON.stringify(sealed), 'EX', flowTtl);
    response.cookie(this.flowCookie(state), browser, { ...this.cookieOptions, maxAge: flowTtl * 1000 });
    return { authorizationUrl: authorization.href };
  }

  @Get('callback')
  async callback(@Req() request: Request, @Res() response: Response) {
    const current = new URL(ssoCallbackPath, this.ctx.publicOrigin);
    const query = request.originalUrl.indexOf('?');
    if (query >= 0) current.search = request.originalUrl.slice(query);
    const states = current.searchParams.getAll('state');
    const state = states[0];
    if (!this.settings || current.search.length > 8192 || states.length !== 1 || !flowTokenPattern.test(state)) {
      response.redirect(303, '/?sso=failed');
      return;
    }
    const cookieName = this.flowCookie(state);
    const browser = readCookie(request, cookieName);
    if (!browser || !flowTokenPattern.test(browser)) {
      response.redirect(303, '/?sso=failed');
      return;
    }
    let destination = '/';
    try {
      const key = flowKey(state, browser);
      const saved = await this.ctx.redis.eval(takeFlow, 1, key);
      if (typeof saved !== 'string') {
        response.redirect(303, '/?sso=failed');
        return;
      }
      response.clearCookie(cookieName, this.cookieOptions);
      const flow = JSON.parse(this.ctx.cipher.open(JSON.parse(saved), key)) as Flow;
      if (flow.binding) destination = '/settings';
      await this.requireAvailable();
      if (current.searchParams.get('error') === 'access_denied') {
        response.redirect(303, destination + '?sso=cancelled');
        return;
      }
      const tokens = await openid.authorizationCodeGrant(await this.configuration(), current, {
        expectedState: state, expectedNonce: flow.nonce, pkceCodeVerifier: flow.verifier, idTokenExpected: true,
      });
      const claims = tokens.claims();
      if (claims?.iss !== this.settings.issuer.origin || !claims.sub || claims.sub.length > 255) {
        throw new Error('SSO did not return a usable identity');
      }
      await this.requireAvailable();
      const identityHash = tokenHash(claims.iss + '\0' + claims.sub);
      if (flow.binding) {
        const bound = await this.bind(request, flow.binding, claims.iss, identityHash);
        response.redirect(303, destination + '?sso=' + (bound ? 'linked' : 'conflict'));
        return;
      }
      const identity = await this.ctx.db.ssoIdentity.findUnique({
        where: { identityHash }, select: { user: { select: { id: true, active: true } } },
      });
      if (!identity) {
        const proof = opaqueToken();
        await this.ctx.redis.set(bindingKey(claims.iss, state, proof), identityHash, 'EX', bindingTtl);
        response.cookie(this.flowCookie(state, true), proof, { ...this.cookieOptions, maxAge: bindingTtl * 1000 });
        response.redirect(303, '/?sso=bind&scan=' + state);
        return;
      }
      if (!identity.user.active) {
        response.redirect(303, '/?sso=failed');
        return;
      }
      await this.ctx.createSession(response, identity.user.id);
      response.redirect(303, '/');
    } catch {
      response.redirect(303, destination + '?sso=failed');
    }
  }

  @Post('bind')
  @HttpCode(200)
  async bindAfterScan(@Req() request: Request, @Res({ passthrough: true }) response: Response, @Body() body: unknown) {
    this.ctx.csrf(request);
    const { issuer } = await this.requireAvailable();
    const { scan, credentials } = parse(ssoBindInput, body);
    const cookieName = this.flowCookie(scan, true);
    const browser = readCookie(request, cookieName);
    const expired = () => new ApiError(410, 'SSO_BIND_EXPIRED', '本次扫码已失效，请重新扫码');
    if (!browser || !flowTokenPattern.test(browser)) throw expired();
    const key = bindingKey(issuer.origin, scan, browser);
    if (!await this.ctx.redis.exists(key)) throw expired();
    await this.ctx.throttle(key, 8, bindingTtl);
    const user = await this.ctx.verifyLogin(request, credentials);
    const identityHash = await this.ctx.redis.eval(takeFlow, 1, key);
    response.clearCookie(cookieName, this.cookieOptions);
    if (typeof identityHash !== 'string') throw expired();
    await this.ctx.createSession(response, user.id, {
      ...user, beforeSession: async tx => {
        await this.requireAvailable(tx);
        if (!await this.saveBinding(tx, request, user.id, issuer.origin, identityHash)) {
          throw new ApiError(409, 'SSO_BIND_CONFLICT', '绑定冲突。此工作台账号或微信账号已有绑定');
        }
      },
    });
    return this.ctx.sessionPayload({ user });
  }

  private async authorizeBinding(request: Request, password: string): Promise<Binding> {
    const actor = await this.ctx.authenticate(request);
    if (!actor.sessionId) throw new ApiError(401, 'AUTH_REQUIRED', '请先登录工作台');
    await this.ctx.throttle('sso-link:' + actor.user.id, 6, 300);
    const user = await this.ctx.db.user.findFirst({
      where: { id: actor.user.id, active: true }, select: { passwordHash: true },
    });
    if (!user || !await passwordMatches(user.passwordHash, password)) {
      throw new ApiError(401, 'INVALID_LOGIN', '当前账号密码错误');
    }
    return { userId: actor.user.id, sessionId: actor.sessionId };
  }

  private async bind(request: Request, binding: Binding, issuer: string, identityHash: string) {
    const actor = await this.ctx.authenticate(request);
    if (actor.sessionId !== binding.sessionId || actor.user.id !== binding.userId) {
      throw new ApiError(401, 'AUTH_REQUIRED', '请使用发起绑定的会话');
    }
    return this.ctx.db.$transaction(tx => this.saveBinding(tx, request, actor.user.id, issuer, identityHash));
  }

  private async saveBinding(tx: Prisma.TransactionClient, request: Request, userId: string, issuer: string, identityHash: string) {
    const { count } = await tx.ssoIdentity.createMany({ data: { identityHash, issuer, userId }, skipDuplicates: true });
    if (!count) {
      const existing = await tx.ssoIdentity.findUnique({ where: { identityHash }, select: { userId: true } });
      return existing?.userId === userId;
    }
    await this.ctx.audit({ user: { id: userId } }, request, 'user.sso.link', userId, tx);
    return true;
  }
}
