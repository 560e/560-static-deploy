import { Body, Controller, Get, HttpCode, Inject, Post, Put, Req, Res } from '@nestjs/common';
import type { Request, Response } from 'express';
import * as openid from 'openid-client';
import { z } from 'zod';
import { opaqueToken, passwordMatches, tokenHash, type Sealed } from '@560/security';
import type { Prisma } from '@560/database';
import { ApiError, loginInput, parse } from './common.ts';
import { APP, ApiContext, readCookie } from './context.ts';
import { ssoConfigContext, ssoConfigKey } from '../../../packages/security/src/sso-credential.ts';
import { lockLoginPolicy, passwordLoginEnabled, passwordLoginKey } from './login-policy.ts';
import { deploymentSsoSettings, discoverSso, ssoCallbackPath, ssoProviderPattern, ssoSettings, type SsoSettings } from './sso-oidc.ts';
import { finishWechatQr, startWechatQr, wechatQrStatus, type WechatQrFlow } from './sso-wechat-qr.ts';

export const ssoStartInput = z.discriminatedUnion('mode', [
  z.strictObject({ mode: z.literal('LOGIN') }),
  z.strictObject({ mode: z.literal('LINK'), password: z.string().min(1).max(128), returnTo: z.literal('/settings/wechat').optional() }),
]);

type Binding = { userId: string; sessionId: string };
type Flow = { verifier: string; nonce: string; binding?: Binding; revision?: string; returnTo?: '/settings/wechat' };
type QrFlow = Flow & { qr: WechatQrFlow; revision: string };
const flowTtl = 720;
const bindingTtl = 300;
const flowTokenPattern = /^[A-Za-z0-9_-]{43}$/;
const takeFlow = "local v = redis.call('GET', KEYS[1]); if v then redis.call('DEL', KEYS[1]) end; return v";
const flowKey = (state: string, browser: string) => 'deploy560:sso-flow:' + tokenHash(state + ':' + browser);
const qrKey = (state: string, browser: string) => 'deploy560:sso-qr:' + tokenHash(state + ':' + browser);
const qrStatusInput = z.strictObject({ state: z.string().regex(flowTokenPattern) });
const qrUnavailable = () => new ApiError(503, 'SSO_QR_UNAVAILABLE', '暂时无法获取微信二维码，请稍后重试');
const bindingKey = (revision: string, state: string, browser: string) => 'deploy560:sso-binding:' + tokenHash(revision + ':' + state + ':' + browser);
const enabledKey = 'auth.sso.enabled';
export const ssoToggleInput = z.strictObject({ enabled: z.boolean(), passwordLoginEnabled: z.boolean().optional() });
export const ssoBindInput = z.strictObject({ scan: z.string().regex(flowTokenPattern), credentials: loginInput });
export const ssoConfigInput = z.strictObject({
  issuer: z.string().trim().min(1).max(255), clientId: z.string().trim().min(1).max(160).regex(/^[A-Za-z0-9._~-]+$/),
  provider: z.string().trim().regex(ssoProviderPattern), clientSecret: z.string().min(1).max(512).regex(/^[^\s\p{Cc}]+$/u).optional(),
});
const savedConfig = ssoConfigInput.required();
type SettingsDatabase = Pick<Prisma.TransactionClient, 'systemSetting'>;

@Controller('auth/sso')
export class SsoController {
  private readonly fallback;
  private client?: { revision: string; pending: Promise<openid.Configuration> };

  constructor(@Inject(APP) private readonly ctx: ApiContext) {
    this.fallback = deploymentSsoSettings(ctx.publicOrigin);
  }

  private configuration(settings: SsoSettings) {
    const { revision } = settings;
    if (this.client?.revision !== revision) {
      const pending = discoverSso(settings).catch(() => {
        if (this.client?.revision === revision) this.client = undefined;
        throw new ApiError(503, 'SSO_UNAVAILABLE', '暂时无法连接五六零 SSO');
      });
      this.client = { revision, pending };
    }
    return this.client.pending;
  }

  private flowCookie(state: string, binding = false) {
    const prefix = this.ctx.publicOrigin.protocol === 'https:' ? '__Host-' : '';
    return prefix + 'deploy560_sso_' + (binding ? 'bind_' : '') + state;
  }

  private get cookieOptions() {
    return { httpOnly: true, secure: this.ctx.publicOrigin.protocol === 'https:', sameSite: 'lax', path: '/' } as const;
  }

  private async options(db: SettingsDatabase = this.ctx.db) {
    const rows = await db.systemSetting.findMany({ where: { key: { in: [enabledKey, ssoConfigKey, passwordLoginKey] } }, select: { key: true, value: true } });
    const stored = rows.find(row => row.key === ssoConfigKey);
    let settings = this.fallback;
    if (stored) {
      try {
        const value = savedConfig.parse(JSON.parse(this.ctx.cipher.open(stored.value as Sealed, ssoConfigContext)));
        settings = ssoSettings(this.ctx.publicOrigin, value);
      } catch { settings = undefined; }
    }
    return { settings, enabled: Boolean(settings) && rows.find(row => row.key === enabledKey)?.value !== false,
      passwordLoginEnabled: rows.find(row => row.key === passwordLoginKey)?.value !== false };
  }

  private async requireAvailable(db?: SettingsDatabase, revision?: string) {
    const { settings, enabled } = await this.options(db);
    if (!enabled || !settings) throw new ApiError(503, 'SSO_UNAVAILABLE', '微信扫码登录当前不可用');
    if (revision && settings.revision !== revision) throw new ApiError(409, 'SSO_CHANGED', '微信登录配置已更新，请重新扫码');
    return settings;
  }

  private async requireScanOnly(db?: SettingsDatabase, revision?: string) {
    const { settings, enabled, passwordLoginEnabled } = await this.options(db);
    if (!enabled || !settings) throw new ApiError(503, 'SSO_UNAVAILABLE', '微信扫码登录当前不可用');
    if (passwordLoginEnabled || (revision && settings.revision !== revision)) {
      throw new ApiError(409, 'SSO_CHANGED', '登录方式已更新，请刷新页面');
    }
    return settings;
  }

  private async authorization(settings: SsoSettings, state: string, flow: Flow) {
    return openid.buildAuthorizationUrl(await this.configuration(settings), {
      response_type: 'code', scope: 'openid', redirect_uri: settings.callback,
      provider_hint: settings.provider, state, nonce: flow.nonce,
      code_challenge: await openid.calculatePKCECodeChallenge(flow.verifier), code_challenge_method: 'S256',
      prompt: 'login',
    });
  }

  private async identityClaims(settings: SsoSettings, current: URL, state: string, flow: Flow) {
    const tokens = await openid.authorizationCodeGrant(await this.configuration(settings), current, {
      expectedState: state, expectedNonce: flow.nonce, pkceCodeVerifier: flow.verifier, idTokenExpected: true,
    });
    const claims = tokens.claims();
    if (claims?.iss !== settings.issuer.origin || !claims.sub || claims.sub.length > 255) {
      throw new Error('SSO did not return a usable identity');
    }
    return claims;
  }

  private async settingsResponse(ssoRevision?: string, db?: SettingsDatabase) {
    const { settings, enabled, passwordLoginEnabled } = await this.options(db);
    return { configured: Boolean(settings), enabled, passwordLoginEnabled,
      canDisablePasswordLogin: enabled && Boolean(settings && settings.revision === ssoRevision),
      secretConfigured: Boolean(settings),
      issuer: settings?.issuer.origin ?? (process.env.SSO_ISSUER || 'https://auth.560e.com'), clientId: settings?.clientId ?? '',
      provider: settings?.provider ?? (process.env.SSO_WECHAT_PROVIDER || 'wechat-identity-production'),
      callback: new URL(ssoCallbackPath, this.ctx.publicOrigin).href };
  }

  private async requireAdministrator(request: Request) {
    const actor = await this.ctx.authenticate(request);
    if (!actor.sessionId || !actor.user.globalAdmin) throw new ApiError(403, 'FORBIDDEN', '仅平台管理员可设置微信扫码登录');
    return actor;
  }

  @Get('settings')
  async readSettings(@Req() request: Request) {
    const actor = await this.requireAdministrator(request);
    return this.settingsResponse(actor.ssoRevision);
  }

  @Put('settings/config')
  async updateConfiguration(@Req() request: Request, @Body() body: unknown) {
    const actor = await this.requireAdministrator(request);
    const input = parse(ssoConfigInput, body);
    await this.ctx.throttle('sso-config:' + actor.user.id, 12, 300);
    return this.ctx.db.$transaction(async tx => {
      await lockLoginPolicy(tx);
      const { settings: current, passwordLoginEnabled } = await this.options(tx);
      const clientSecret = input.clientSecret ?? (input.clientId === current?.clientId ? current.clientSecret : undefined);
      if (!clientSecret) throw new ApiError(400, 'SSO_SECRET_REQUIRED', '请填写此客户端的密钥');
      const value = { ...input, clientSecret };
      const settings = ssoSettings(this.ctx.publicOrigin, value);
      if (!settings) throw new ApiError(400, 'SSO_ISSUER_INVALID', '请使用部署环境指定的五六零 SSO 地址');
      if (!passwordLoginEnabled && settings.revision !== current?.revision) {
        throw new ApiError(409, 'PASSWORD_LOGIN_REQUIRED', '请先恢复密码登录，再更新五六零 SSO 配置');
      }
      await this.configuration(settings);
      const sealed = this.ctx.cipher.seal(JSON.stringify(value), ssoConfigContext);
      await tx.systemSetting.upsert({ where: { key: ssoConfigKey }, create: { key: ssoConfigKey, value: sealed }, update: { value: sealed } });
      if (!current) await tx.systemSetting.createMany({ data: { key: enabledKey, value: false }, skipDuplicates: true });
      await this.ctx.audit(actor, request, 'system.sso.config.update', ssoConfigKey, tx);
      return this.settingsResponse(actor.ssoRevision, tx);
    }, { timeout: 15_000 });
  }

  @Put('settings')
  async updateSettings(@Req() request: Request, @Body() body: unknown) {
    const actor = await this.requireAdministrator(request);
    const input = parse(ssoToggleInput, body);
    const { enabled } = input;
    return this.ctx.db.$transaction(async tx => {
      await lockLoginPolicy(tx);
      const { settings, passwordLoginEnabled: currentPasswordLogin } = await this.options(tx);
      const allowPassword = input.passwordLoginEnabled ?? currentPasswordLogin;
      if (enabled && !settings) throw new ApiError(409, 'SSO_NOT_CONFIGURED', '请先配置五六零 SSO 客户端');
      if (!enabled && !allowPassword) {
        throw new ApiError(409, 'LOGIN_METHOD_REQUIRED', '请先恢复密码登录，再关闭微信扫码登录');
      }
      if (currentPasswordLogin && !allowPassword) {
        const binding = settings && await tx.ssoIdentity.findUnique({
          where: { userId_issuer: { userId: actor.user.id, issuer: settings.issuer.origin } },
          select: { userId: true },
        });
        if (!settings || !binding || actor.ssoRevision !== settings.revision) {
          throw new ApiError(409, 'SSO_SESSION_REQUIRED', '请先绑定微信，并用微信扫码重新登录后再关闭密码登录');
        }
      }
      await tx.systemSetting.upsert({ where: { key: enabledKey }, create: { key: enabledKey, value: enabled }, update: { value: enabled } });
      await this.ctx.audit(actor, request, 'system.sso.update', enabledKey, tx);
      if (allowPassword !== currentPasswordLogin) {
        await tx.systemSetting.upsert({
          where: { key: passwordLoginKey }, create: { key: passwordLoginKey, value: allowPassword }, update: { value: allowPassword },
        });
        await this.ctx.audit(actor, request, 'system.password-login.update', passwordLoginKey, tx);
      }
      return this.settingsResponse(actor.ssoRevision, tx);
    });
  }

  @Get()
  async status(@Req() request: Request) {
    const { settings, enabled, passwordLoginEnabled } = await this.options();
    if (!settings || !enabled) return { enabled: false, linked: false, passwordLoginEnabled };
    try {
      const actor = await this.ctx.authenticate(request);
      if (actor.sessionId) {
        const linked = await this.ctx.db.ssoIdentity.findUnique({
          where: { userId_issuer: { userId: actor.user.id, issuer: settings.issuer.origin } }, select: { userId: true },
        });
        return { enabled: true, linked: Boolean(linked), passwordLoginEnabled };
      }
    } catch (error) {
      if (!(error instanceof ApiError) || error.code !== 'AUTH_REQUIRED') throw error;
    }
    return { enabled: true, linked: false, passwordLoginEnabled };
  }

  @Post('start')
  @HttpCode(200)
  async start(@Req() request: Request, @Res({ passthrough: true }) response: Response, @Body() body: unknown) {
    this.ctx.csrf(request);
    const settings = await this.requireAvailable();
    const input = parse(ssoStartInput, body);
    await this.ctx.throttle('sso-start', 600, 60);
    const binding = input.mode === 'LINK' ? await this.authorizeBinding(request, input.password) : undefined;
    const state = openid.randomState();
    const browser = opaqueToken();
    const flow: Flow = { verifier: openid.randomPKCECodeVerifier(), nonce: openid.randomNonce(), binding,
      revision: settings.revision, ...(input.mode === 'LINK' && { returnTo: input.returnTo }) };
    const authorization = await this.authorization(settings, state, flow);
    const key = flowKey(state, browser);
    const sealed = this.ctx.cipher.seal(JSON.stringify(flow), key);
    await this.ctx.redis.set(key, JSON.stringify(sealed), 'EX', flowTtl);
    response.cookie(this.flowCookie(state), browser, { ...this.cookieOptions, maxAge: flowTtl * 1000 });
    return { authorizationUrl: authorization.href };
  }

  @Post('qr')
  @HttpCode(200)
  async createQr(@Req() request: Request, @Res({ passthrough: true }) response: Response) {
    this.ctx.csrf(request);
    response.setHeader('Cache-Control', 'no-store');
    const settings = await this.requireScanOnly();
    await this.ctx.throttle('sso-qr:' + (request.ip ?? 'unknown'), 24, 60);
    const state = openid.randomState();
    const browser = opaqueToken();
    const flow = { verifier: openid.randomPKCECodeVerifier(), nonce: openid.randomNonce(), revision: settings.revision };
    const authorization = await this.authorization(settings, state, flow);
    const { flow: qr, imageUrl, expiresIn } = await startWechatQr(settings.issuer, settings.provider, authorization).catch(() => {
      throw qrUnavailable();
    });
    const key = qrKey(state, browser);
    const sealed = this.ctx.cipher.seal(JSON.stringify({ ...flow, qr } satisfies QrFlow), key);
    await this.ctx.redis.set(key, JSON.stringify(sealed), 'EX', expiresIn);
    response.cookie(this.flowCookie(state), browser, { ...this.cookieOptions, maxAge: expiresIn * 1000 });
    return { state, imageUrl, expiresIn };
  }

  @Post('qr/status')
  @HttpCode(200)
  async pollQr(@Req() request: Request, @Res({ passthrough: true }) response: Response, @Body() body: unknown) {
    this.ctx.csrf(request);
    response.setHeader('Cache-Control', 'no-store');
    const { state } = parse(qrStatusInput, body);
    const cookieName = this.flowCookie(state);
    const browser = readCookie(request, cookieName);
    if (!browser || !flowTokenPattern.test(browser)) return { status: 'expired' };
    const key = qrKey(state, browser);
    const saved = await this.ctx.redis.get(key);
    if (!saved) return { status: 'expired' };
    const flow = JSON.parse(this.ctx.cipher.open(JSON.parse(saved), key)) as QrFlow;
    const settings = await this.requireScanOnly(undefined, flow.revision);
    await this.ctx.throttle(key, 40, 60);
    const status = await wechatQrStatus(settings.issuer, flow.qr).catch(() => {
      throw new ApiError(503, 'SSO_QR_STATUS_UNAVAILABLE', '暂时无法读取扫码状态，正在重试');
    });
    if (status !== 'scanned') return { status };
    if (typeof await this.ctx.redis.eval(takeFlow, 1, key) !== 'string') return { status: 'expired' };
    response.clearCookie(cookieName, this.cookieOptions);

    try {
      const code = await finishWechatQr(settings.issuer, flow.qr);
      const callback = new URL(settings.callback);
      callback.search = new URLSearchParams({ code, state, iss: settings.issuer.origin }).toString();
      const claims = await this.identityClaims(settings, callback, state, flow);
      const identityHash = tokenHash(claims.iss + '\0' + claims.sub);
      const identity = await this.ctx.db.ssoIdentity.findUnique({
        where: { identityHash }, select: { user: { select: { id: true, active: true } } },
      });
      if (!identity) return { status: 'unlinked' };
      if (!identity.user.active) return { status: 'failed' };
      await this.ctx.createSession(response, identity.user.id, {
        ssoRevision: settings.revision, beforeSession: async tx => {
          await this.requireScanOnly(tx, settings.revision);
        },
      });
      return { status: 'signed_in' };
    } catch {
      return { status: 'failed' };
    }
  }

  @Get('callback')
  async callback(@Req() request: Request, @Res() response: Response) {
    const current = new URL(ssoCallbackPath, this.ctx.publicOrigin);
    const query = request.originalUrl.indexOf('?');
    if (query >= 0) current.search = request.originalUrl.slice(query);
    const states = current.searchParams.getAll('state');
    const state = states[0];
    if (current.search.length > 8192 || states.length !== 1 || !flowTokenPattern.test(state)) {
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
      if (flow.binding) destination = flow.returnTo === '/settings/wechat' ? flow.returnTo : '/settings';
      const settings = await this.requireAvailable(undefined, flow.revision);
      if (current.searchParams.get('error') === 'access_denied') {
        response.redirect(303, destination + '?sso=cancelled');
        return;
      }
      const claims = await this.identityClaims(settings, current, state, flow);
      await this.requireAvailable(undefined, settings.revision);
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
        if (!await passwordLoginEnabled(this.ctx.db)) {
          response.redirect(303, '/?sso=unlinked');
          return;
        }
        const proof = opaqueToken();
        await this.ctx.redis.set(bindingKey(settings.revision, state, proof), identityHash, 'EX', bindingTtl);
        response.cookie(this.flowCookie(state, true), proof, { ...this.cookieOptions, maxAge: bindingTtl * 1000 });
        response.redirect(303, '/?sso=bind&scan=' + state);
        return;
      }
      if (!identity.user.active) {
        response.redirect(303, '/?sso=failed');
        return;
      }
      await this.ctx.createSession(response, identity.user.id, {
        ssoRevision: settings.revision, beforeSession: async tx => {
          await this.requireAvailable(tx, settings.revision);
        },
      });
      response.redirect(303, '/');
    } catch {
      response.redirect(303, destination + '?sso=failed');
    }
  }

  @Post('bind')
  @HttpCode(200)
  async bindAfterScan(@Req() request: Request, @Res({ passthrough: true }) response: Response, @Body() body: unknown) {
    this.ctx.csrf(request);
    const { issuer, revision } = await this.requireAvailable();
    const { scan, credentials } = parse(ssoBindInput, body);
    const cookieName = this.flowCookie(scan, true);
    const browser = readCookie(request, cookieName);
    const expired = () => new ApiError(410, 'SSO_BIND_EXPIRED', '本次扫码已失效，请重新扫码');
    if (!browser || !flowTokenPattern.test(browser)) throw expired();
    const key = bindingKey(revision, scan, browser);
    if (!await this.ctx.redis.exists(key)) throw expired();
    await this.ctx.throttle(key, 8, bindingTtl);
    const user = await this.ctx.verifyLogin(request, credentials);
    const identityHash = await this.ctx.redis.eval(takeFlow, 1, key);
    response.clearCookie(cookieName, this.cookieOptions);
    if (typeof identityHash !== 'string') throw expired();
    await this.ctx.createSession(response, user.id, {
      password: user, beforeSession: async tx => {
        await this.requireAvailable(tx, revision);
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
