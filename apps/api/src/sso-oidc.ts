import * as openid from 'openid-client';

export const ssoCallbackPath = '/api/v1/auth/sso/callback';

function allowedOrigin(url: URL, allowLoopback: boolean) {
  const loopback = ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname);
  return url.href === url.origin + '/' && url.origin.length <= 255 &&
    (url.protocol === 'https:' || (url.protocol === 'http:' && loopback && allowLoopback));
}

export function ssoSettings(publicOrigin: URL) {
  const { SSO_ISSUER, SSO_CLIENT_ID, SSO_CLIENT_SECRET, SSO_ALLOW_HTTP_LOOPBACK } = process.env;
  const provider = process.env.SSO_WECHAT_PROVIDER;
  if (!SSO_ISSUER || !SSO_CLIENT_ID || !SSO_CLIENT_SECRET || !provider || !/^[a-zA-Z0-9_-]{1,80}$/.test(provider)) return;
  const issuer = URL.parse(SSO_ISSUER);
  const allowLoopback = SSO_ALLOW_HTTP_LOOPBACK === 'true';
  if (!issuer || !allowedOrigin(issuer, allowLoopback) || !allowedOrigin(publicOrigin, allowLoopback)) return;
  return { issuer, clientId: SSO_CLIENT_ID, clientSecret: SSO_CLIENT_SECRET, provider,
    callback: new URL(ssoCallbackPath, publicOrigin).href };
}

export async function discoverSso(settings: NonNullable<ReturnType<typeof ssoSettings>>) {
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
