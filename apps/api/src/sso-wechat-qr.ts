import * as openid from 'openid-client';
import { parse } from 'parse5';
import type { DefaultTreeAdapterTypes } from 'parse5';
import { z } from 'zod';

const adapterPath = '/wechat-prod/oauth';
const callbackPath = '/callback';
const tokenPattern = /^[A-Za-z0-9_-]{43}$/;
const code = z.string().min(1).max(2048).regex(/^[^\s\p{Cc}]+$/u);
const app = z.object({
  name: z.string().regex(/^[A-Za-z0-9_-]{1,100}$/),
  isShared: z.boolean().optional(),
  forcedRedirectOrigin: z.string().optional(),
  providers: z.array(z.object({
    name: z.string(),
    canSignIn: z.boolean(),
    provider: z.unknown().optional(),
  })),
});
const adapterProvider = z.object({
  name: z.string(), type: z.literal('Custom'), clientId: code, scopes: z.enum(['profile', 'openid profile']),
  enablePkce: z.literal(true), customAuthUrl: z.string(),
});
export type WechatQrFlow = {
  tx: string; browser: string; state: string; verifier: string; application: string; provider: string;
  authorization: string;
};
export const wechatQrLifetime = 300;
const adapterCookie = (tx: string) => '__Host-wx_sso_prod_' + tx;

function request(url: URL, init?: RequestInit) {
  return fetch(url, { ...init, redirect: 'manual', signal: AbortSignal.timeout(8_000) });
}

function endpoint(issuer: URL, path: string, params?: URLSearchParams) {
  const url = new URL(path, issuer);
  if (params) url.search = params.toString();
  return url;
}

function query(authorization: URL) {
  const outer = authorization.searchParams;
  return new URLSearchParams({
    clientId: outer.get('client_id') ?? '', responseType: 'code', redirectUri: outer.get('redirect_uri') ?? '',
    type: 'code', scope: outer.get('scope') ?? '', state: outer.get('state') ?? '', nonce: outer.get('nonce') ?? '',
    code_challenge: outer.get('code_challenge') ?? '', code_challenge_method: 'S256',
  });
}

function redirect(response: Response, issuer: URL, path: string) {
  const location = response.headers.get('location');
  const url = location && URL.parse(location, issuer);
  if (response.status !== 303 || !url || url.origin !== issuer.origin || url.pathname !== path ||
    url.username || url.password || url.hash) throw new Error('Invalid WeChat OAuth redirect');
  return url;
}

function findQr(node: DefaultTreeAdapterTypes.Node): string | undefined {
  if ('tagName' in node && node.tagName === 'img' &&
    node.attrs.some(attr => attr.name === 'alt' && attr.value === '微信公众号登录二维码')) {
    return node.attrs.find(attr => attr.name === 'src')?.value;
  }
  if ('childNodes' in node) {
    for (const child of node.childNodes) {
      const qr = findQr(child);
      if (qr) return qr;
    }
  }
}

export async function startWechatQr(issuer: URL, providerName: string, authorization: URL) {
  const lookup = await request(endpoint(issuer, '/api/get-app-login', query(authorization)));
  if (!lookup.ok) throw new Error('WeChat application lookup failed');
  const { data } = z.object({ status: z.literal('ok'), data: app }).parse(await lookup.json());
  const provider = adapterProvider.parse(data.providers.find(entry => entry.name === providerName && entry.canSignIn)?.provider);
  const adapter = endpoint(issuer, adapterPath + '/authorize');
  if (provider.name !== providerName || provider.customAuthUrl !== adapter.href ||
      data.isShared || (data.forcedRedirectOrigin && data.forcedRedirectOrigin !== issuer.origin)) {
    throw new Error('Unsupported WeChat provider');
  }

  // Casdoor's provider callback carries the original authorization request in its state.
  const inner = new URLSearchParams(authorization.search);
  inner.set('application', data.name);
  inner.set('provider', provider.name);
  inner.set('method', 'signup');
  const state = Buffer.from('?' + inner.toString()).toString('base64');
  const verifier = openid.randomPKCECodeVerifier();
  adapter.search = new URLSearchParams({
    client_id: provider.clientId, response_type: 'code', redirect_uri: endpoint(issuer, callbackPath).href,
    scope: provider.scopes, state, code_challenge: await openid.calculatePKCECodeChallenge(verifier), code_challenge_method: 'S256',
  }).toString();
  const startedAt = Date.now();
  const started = await request(adapter);
  const login = redirect(started, issuer, adapterPath + '/login');
  const tx = login.searchParams.get('tx') ?? '';
  if (!tokenPattern.test(tx) || [...login.searchParams].length !== 1) throw new Error('Invalid WeChat transaction');
  const name = adapterCookie(tx);
  const browser = started.headers.getSetCookie().find(value => value.startsWith(name + '='))?.split(';', 1)[0].slice(name.length + 1);
  if (!browser || !tokenPattern.test(browser)) throw new Error('WeChat transaction cookie missing');

  const page = await request(login, { headers: { Cookie: name + '=' + browser } });
  if (!page.ok) throw new Error('WeChat QR page unavailable');
  const value = findQr(parse(await page.text()));
  const qr = value && URL.parse(value);
  if (!qr || qr.origin !== 'https://mp.weixin.qq.com' || qr.pathname !== '/cgi-bin/showqrcode' ||
    qr.username || qr.password || qr.hash || [...qr.searchParams].length !== 1 || !code.safeParse(qr.searchParams.get('ticket')).success) {
    throw new Error('Invalid WeChat QR image');
  }
  const flow: WechatQrFlow = { tx, browser, state, verifier, application: data.name,
    provider: provider.name, authorization: authorization.href };
  return { flow, imageUrl: qr.href, expiresIn: Math.max(1, wechatQrLifetime - Math.ceil((Date.now() - startedAt) / 1000)) };
}

function scanRequest(issuer: URL, flow: WechatQrFlow, action: 'status' | 'finish') {
  return request(endpoint(issuer, adapterPath + '/scan/' + action), {
    method: 'POST', headers: { Cookie: adapterCookie(flow.tx) + '=' + flow.browser, Origin: issuer.origin },
    body: new URLSearchParams({ tx: flow.tx }),
  });
}

export async function wechatQrStatus(issuer: URL, flow: WechatQrFlow) {
  const response = await scanRequest(issuer, flow, 'status');
  if (response.status === 404 || response.status === 410) return 'expired';
  if (!response.ok) throw new Error('WeChat scan status unavailable');
  const { status } = z.object({ status: z.enum(['waiting', 'awaiting_authorization', 'scanned']) }).parse(await response.json());
  return status;
}

export async function finishWechatQr(issuer: URL, flow: WechatQrFlow) {
  const upstream = redirect(await scanRequest(issuer, flow, 'finish'), issuer, callbackPath);
  if (upstream.searchParams.getAll('state').length !== 1 || upstream.searchParams.get('state') !== flow.state ||
    upstream.searchParams.getAll('code').length !== 1 || upstream.searchParams.has('error')) {
    throw new Error('Invalid WeChat callback');
  }
  const url = endpoint(issuer, '/api/login', query(new URL(flow.authorization)));
  const response = await request(url, {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'Accept-Language': 'zh-CN' },
    body: JSON.stringify({
      type: 'code', application: flow.application, provider: flow.provider, code: code.parse(upstream.searchParams.get('code')),
      state: flow.application, invitationCode: '', redirectUri: endpoint(issuer, callbackPath).href,
      method: 'signup', userCode: '', codeVerifier: flow.verifier, callbackState: flow.state,
    }),
  });
  if (!response.ok) throw new Error('SSO did not accept the WeChat callback');
  const result = z.object({ status: z.literal('ok'), data: code, data3: z.unknown().optional() }).parse(await response.json());
  if (result.data3 || ['RequiredMfa', 'NextMfa', 'SelectPlan', 'BuyPlanResult'].includes(result.data)) {
    throw new Error('SSO requires an interactive authorization step');
  }
  return result.data;
}
