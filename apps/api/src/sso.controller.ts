import { Body, Controller, Get, HttpCode, Inject, Post, Req, Res } from '@nestjs/common';
import type { Request, Response } from 'express';
import * as openid from 'openid-client';
import { z } from 'zod';
import { opaqueToken, passwordMatches, tokenHash } from '@560/security';
import { ApiError, parse } from './common.ts';
import { APP, ApiContext, readCookie } from './context.ts';
import { discoverSso, ssoCallbackPath, ssoSettings } from './sso-oidc.ts';

export const ssoStartInput = z.discriminatedUnion('mode', [
  z.strictObject({ mode: z.literal('LOGIN') }),
  z.strictObject({ mode: z.literal('LINK'), password: z.string().min(1).max(128) }),
]);

type Binding = { userId: string; sessionId: string };
type Flow = { verifier: string; nonce: string; binding?: Binding };
const flowTtl = 720;
const flowTokenPattern = /^[A-Za-z0-9_-]{43}$/;
const takeFlow = "local v = redis.call('GET', KEYS[1]); if v then redis.call('DEL', KEYS[1]) end; return v";
const flowKey = (state: string, browser: string) => 'deploy560:sso-flow:' + tokenHash(state + ':' + browser);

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

  private flowCookie(state: string) {
    const prefix = this.ctx.publicOrigin.protocol === 'https:' ? '__Host-' : '';
    return prefix + 'deploy560_sso_' + state;
  }

  private get cookieOptions() {
    return { httpOnly: true, secure: this.ctx.publicOrigin.protocol === 'https:', sameSite: 'lax', path: '/' } as const;
  }

  @Get()
  async status(@Req() request: Request) {
    if (!this.settings) return { enabled: false, linked: false };
    try {
      const actor = await this.ctx.authenticate(request);
      if (actor.sessionId) {
        const linked = await this.ctx.db.ssoIdentity.findUnique({
          where: { userId_issuer: { userId: actor.user.id, issuer: this.settings.issuer.origin } }, select: { userId: true },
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
    if (!this.settings) throw new ApiError(503, 'SSO_UNAVAILABLE', '工作台尚未配置五六零 SSO');
    const input = parse(ssoStartInput, body);
    await this.ctx.throttle('sso-start', 600, 60);
    const binding = input.mode === 'LINK' ? await this.authorizeBinding(request, input.password) : undefined;
    const configuration = await this.configuration();
    const state = openid.randomState();
    const browser = opaqueToken();
    const flow: Flow = { verifier: openid.randomPKCECodeVerifier(), nonce: openid.randomNonce(), binding };
    const authorization = openid.buildAuthorizationUrl(configuration, {
      response_type: 'code', scope: 'openid', redirect_uri: this.settings.callback,
      provider_hint: this.settings.provider, state, nonce: flow.nonce,
      code_challenge: await openid.calculatePKCECodeChallenge(flow.verifier), code_challenge_method: 'S256',
      ...(binding ? { prompt: 'login' } : {}),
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
      const identityHash = tokenHash(claims.iss + '\0' + claims.sub);
      if (flow.binding) {
        const bound = await this.bind(request, flow.binding, claims.iss, identityHash);
        response.redirect(303, destination + '?sso=' + (bound ? 'linked' : 'conflict'));
        return;
      }
      const identity = await this.ctx.db.ssoIdentity.findUnique({
        where: { identityHash }, select: { user: { select: { id: true, active: true } } },
      });
      if (!identity?.user.active) {
        response.redirect(303, identity ? '/?sso=failed' : '/?sso=unlinked');
        return;
      }
      await this.ctx.createSession(response, identity.user.id);
      response.redirect(303, '/');
    } catch {
      response.redirect(303, destination + '?sso=failed');
    }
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
    return this.ctx.db.$transaction(async tx => {
      const { count } = await tx.ssoIdentity.createMany({
        data: { identityHash, issuer, userId: actor.user.id }, skipDuplicates: true,
      });
      if (!count) {
        const existing = await tx.ssoIdentity.findUnique({ where: { identityHash }, select: { userId: true } });
        return existing?.userId === actor.user.id;
      }
      await tx.auditLog.create({
        data: { userId: actor.user.id, action: 'user.sso.link', resourceId: actor.user.id, requestId: request.res?.getHeader('x-request-id')?.toString() },
      });
      return true;
    });
  }
}
