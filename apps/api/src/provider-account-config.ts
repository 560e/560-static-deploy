import { createHash, createPrivateKey, sign } from 'node:crypto';
import ssh2 from 'ssh2';
import { z } from 'zod';
import { ProviderError } from '@560/deployments';
import { maskedToken, publicHttps, publicUrl, resolvePublicAddress } from '@560/security';
import { accountFields, type ConnectionOnlyProvider } from '../../../packages/provider-account-settings.ts';

const json = (value: string): unknown => {
  try { return JSON.parse(value); } catch { return undefined; }
};
const jsonCredential = z.string().trim().min(8).max(24_000);
const firebaseKey = z.object({
  type: z.literal('service_account'),
  client_email: z.email(),
  private_key: z.string().startsWith('-----BEGIN PRIVATE KEY-----').max(12_000).refine(key => {
    try { return createPrivateKey(key).asymmetricKeyType === 'rsa'; } catch { return false; }
  }),
});
const sftpKey = z.strictObject({
  fingerprint: z.string().regex(/^SHA256:[A-Za-z0-9+/]{43}$/),
  privateKey: z.string().min(32).max(16_000).refine(key => {
    const parsed = ssh2.utils.parseKey(key);
    return !(parsed instanceof Error) && !Array.isArray(parsed) && parsed.isPrivateKey();
  }),
});
const parseSftpUrl = (value: string) => {
  const url = URL.parse(value);
  if (url?.protocol === 'sftp:' && !url.password && !url.search && !url.hash &&
      /^[A-Za-z0-9.-]+$/.test(url.hostname) && url.port !== '0' &&
      /^[A-Za-z0-9_.-]{1,64}$/.test(url.username) && /^\/(?:[A-Za-z0-9_.~-]+\/?)*$/.test(url.pathname || '/') &&
      !url.pathname.split('/').some(segment => segment === '.' || segment === '..')) {
    try { publicUrl('https://' + url.hostname); return url; } catch { return undefined; }
  }
};

export const apiToken = z.string().trim().min(8).max(4096).regex(/^[\u0021-\u007e]+$/);
export const additionalAccountIds = {
  netlify: z.string().trim().regex(/^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i).toLowerCase(),
  'github-pages': z.string().trim().regex(/^[A-Za-z0-9][A-Za-z0-9-]{0,38}\/[A-Za-z0-9_.-]{1,100}$/)
    .refine(value => !/\/(?:\.{1,2}|.*\.git)$/i.test(value)),
  render: z.string().trim().regex(/^srv-[A-Za-z0-9]{6,64}$/),
  'firebase-hosting': z.string().trim().regex(/^[a-z0-9](?:[a-z0-9-]{0,28}[a-z0-9])?$/),
  'sftp-hosting': z.string().trim().max(1024).refine(value => Boolean(parseSftpUrl(value))),
  'custom-provider': z.string().trim().max(1024).refine(value => {
    try { return !publicUrl(value).search; } catch { return false; }
  }),
} satisfies Record<ConnectionOnlyProvider, z.ZodType<string>>;

export const additionalAccountTokens = {
  netlify: apiToken,
  'github-pages': apiToken,
  render: apiToken,
  'firebase-hosting': jsonCredential.refine(value => firebaseKey.safeParse(json(value)).success),
  'sftp-hosting': jsonCredential.refine(value => sftpKey.safeParse(json(value)).success),
  'custom-provider': apiToken,
} satisfies Record<ConnectionOnlyProvider, z.ZodType<string>>;

export const additionalAccountLabel = (provider: ConnectionOnlyProvider) => accountFields[provider].label;

export function verifyAccountResponse(status: number) {
  if (status >= 200 && status < 300) return;
  if (status === 401 || status === 403) throw new ProviderError('AUTHORIZATION', 'Access denied');
  if (status === 404) throw new ProviderError('NOT_FOUND', 'Resource not found');
  if (status === 429) throw new ProviderError('RATE_LIMITED', 'Request limited');
  throw new ProviderError('UNAVAILABLE', 'Account service unavailable');
}

async function getHostedResource(url: string, token: string, accept = 'application/json') {
  const response = await fetch(url, {
    headers: { Authorization: 'Bearer ' + token, Accept: accept, 'User-Agent': '560-Static-Deploy/1.0' },
    redirect: 'manual', signal: AbortSignal.timeout(8_000),
  });
  return response;
}

const googleTokenEndpoint = 'https://oauth2.googleapis.com/token';
async function firebaseAccessToken(credential: string) {
  const key = firebaseKey.parse(json(credential));
  const now = Math.floor(Date.now() / 1000);
  const encode = (data: object) => Buffer.from(JSON.stringify(data)).toString('base64url');
  const unsigned = encode({ alg: 'RS256', typ: 'JWT' }) + '.' + encode({
    iss: key.client_email, aud: googleTokenEndpoint,
    scope: 'https://www.googleapis.com/auth/firebase.hosting.readonly', iat: now, exp: now + 300,
  });
  const assertion = unsigned + '.' + sign('RSA-SHA256', Buffer.from(unsigned), key.private_key).toString('base64url');
  const response = await fetch(googleTokenEndpoint, {
    method: 'POST', body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion }),
    redirect: 'manual', signal: AbortSignal.timeout(8_000),
  });
  if (response.status === 400) throw new ProviderError('AUTHORIZATION', 'Service account rejected');
  verifyAccountResponse(response.status);
  return apiToken.parse((await response.json()).access_token);
}

async function verifySftp(endpoint: URL, credential: string) {
  const key = sftpKey.parse(json(credential));
  const expected = Buffer.from(key.fingerprint.slice('SHA256:'.length), 'base64');
  const { address } = await resolvePublicAddress(endpoint.hostname, AbortSignal.timeout(4000));
  await new Promise<void>((resolve, reject) => {
    const client = new ssh2.Client();
    let trusted = false;
    let done = false;
    const timer = setTimeout(() => finish(new ProviderError('UNAVAILABLE', 'SFTP connection timed out')), 8000);
    function finish(error?: ProviderError) {
      if (done) return;
      done = true;
      clearTimeout(timer);
      client.destroy();
      if (error) reject(error);
      else resolve();
    }
    client.on('error', error => finish(trusted && error.level === 'client-authentication'
      ? new ProviderError('AUTHORIZATION', 'SSH authentication rejected')
      : new ProviderError('UNAVAILABLE', 'SFTP connection or host key verification failed')));
    client.once('close', () => finish(new ProviderError('UNAVAILABLE', 'SFTP connection closed')));
    client.once('ready', () => client.sftp((error, sftp) => {
      if (error) return finish(new ProviderError('UNAVAILABLE', 'SFTP subsystem unavailable'));
      sftp.stat(endpoint.pathname || '/', (error, stat) => {
        if (error || !stat.isDirectory()) return finish(new ProviderError('NOT_FOUND', 'SFTP directory unavailable'));
        finish();
      });
    }));
    client.connect({
      host: address, port: Number(endpoint.port || 22), username: endpoint.username, privateKey: key.privateKey,
      readyTimeout: 8000,
      hostVerifier: (rawKey: Buffer) => {
        trusted = createHash('sha256').update(rawKey).digest().equals(expected);
        return trusted;
      },
    });
  });
}

export async function verifyAdditionalAccount(provider: ConnectionOnlyProvider, accountId: string | null, credential: string) {
  const target = additionalAccountIds[provider].parse(accountId);
  switch (provider) {
    case 'sftp-hosting':
      return verifySftp(parseSftpUrl(target)!, credential);
    case 'custom-provider': {
      const result = await publicHttps(publicUrl(target), {
        headers: { Authorization: 'Bearer ' + credential, Accept: 'application/json' }, timeoutMs: 8000, maxBytes: 64 * 1024,
      });
      verifyAccountResponse(result.status);
      return;
    }
    case 'firebase-hosting': {
      const response = await getHostedResource('https://firebasehosting.googleapis.com/v1beta1/projects/-/sites/' + target, await firebaseAccessToken(credential));
      verifyAccountResponse(response.status);
      await response.body?.cancel();
      return;
    }
    case 'github-pages': {
      const response = await getHostedResource('https://api.github.com/repos/' + target + '/pages', credential, 'application/vnd.github+json');
      verifyAccountResponse(response.status);
      await response.body?.cancel();
      return;
    }
    case 'netlify': {
      const response = await getHostedResource('https://api.netlify.com/api/v1/sites/' + target, credential);
      verifyAccountResponse(response.status);
      await response.body?.cancel();
      return;
    }
    case 'render': {
      const response = await getHostedResource('https://api.render.com/v1/services/' + target, credential);
      verifyAccountResponse(response.status);
      const service = await response.json();
      if (service.type !== 'static_site') throw new ProviderError('INPUT_REJECTED', 'Service is not a static site');
    }
  }
}

export function accountCredentialMask(value: string) {
  return value.startsWith('{') ? '••••' : maskedToken(value);
}
