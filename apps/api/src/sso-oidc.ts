import * as openid from 'openid-client';
import { tokenHash } from '@560/security';

export const ssoCallbackPath = '/api/v1/auth/sso/callback';

function allowedOrigin(url: URL, allowLoopback: boolean) {
  const loopback = ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname);
  return url.href === url.origin + '/' && url.origin.length <= 255 &&
    (url.protocol === 'https:' || (url.protocol === 'http:' && loopback && allowLoopback));
}

export const ssoProviderPattern = /^[a-zA-Z0-9_-]{1,80}$/;
type Credentials = { issuer: string; clientId: string; clientSecret: string; provider: string };

export function ssoSettings(publicOrigin: URL, credentials: Credentials) {
  const { issuer: issuerValue, clientId, clientSecret, provider } = credentials;
  const issuer = URL.parse(issuerValue);
  const trusted = URL.parse(process.env.SSO_ISSUER || 'https://auth.560e.com');
  const allowLoopback = process.env.SSO_ALLOW_HTTP_LOOPBACK === 'true';
  if (!issuer || !trusted || issuer.origin !== trusted.origin || !allowedOrigin(issuer, allowLoopback) ||
    !allowedOrigin(publicOrigin, allowLoopback) || !clientId || !clientSecret || !ssoProviderPattern.test(provider)) return;
  return { issuer, clientId, clientSecret, provider, callback: new URL(ssoCallbackPath, publicOrigin).href,
    revision: tokenHash(JSON.stringify([issuer.origin, clientId, clientSecret, provider])) };
}

export function deploymentSsoSettings(publicOrigin: URL) {
  return ssoSettings(publicOrigin, {
    issuer: process.env.SSO_ISSUER || 'https://auth.560e.com', clientId: process.env.SSO_CLIENT_ID || '',
    clientSecret: process.env.SSO_CLIENT_SECRET || '', provider: process.env.SSO_WECHAT_PROVIDER || '',
  });
}

export type SsoSettings = NonNullable<ReturnType<typeof ssoSettings>>;

export async function discoverSso(settings: SsoSettings) {
  const execute = [openid.enableNonRepudiationChecks];
  if (settings.issuer.protocol === 'http:') execute.push(openid.allowInsecureRequests);
  const client = await openid.discovery(settings.issuer, settings.clientId, settings.clientSecret,
    openid.ClientSecretPost(settings.clientSecret), {
      execute, timeout: 8,
      [openid.customFetch]: (input, { body, ...options }) => fetch(input, {
        ...options, body: body instanceof Uint8Array ? new Uint8Array(body) : body, redirect: 'error',
      }),
    });
  const metadata = client.serverMetadata();
  const endpoints = [metadata.authorization_endpoint, metadata.token_endpoint, metadata.jwks_uri];
  if (metadata.issuer !== settings.issuer.origin || !metadata.code_challenge_methods_supported?.includes('S256') ||
      endpoints.some(value => {
        const url = value && URL.parse(value);
        return !url || url.origin !== settings.issuer.origin || Boolean(url.username || url.password || url.hash);
      })) {
    throw new Error('SSO discovery does not match the configured issuer or PKCE requirements');
  }
  return client;
}
