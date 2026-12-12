import { createHash, generateKeyPairSync } from 'node:crypto';
import { once } from 'node:events';
import ssh2 from 'ssh2';
import { afterEach, expect, test, vi } from 'vitest';
import { publicHttps, resolvePublicAddress } from '@560/security';
import { additionalAccountIds, verifyAdditionalAccount } from './provider-account-config.ts';

vi.mock('@560/security', async importOriginal => ({
  ...await importOriginal<typeof import('@560/security')>(),
  publicHttps: vi.fn(),
  resolvePublicAddress: vi.fn(),
}));
afterEach(() => { vi.unstubAllGlobals(); vi.clearAllMocks(); });

const credential = 'fixture-token-value';

test.each([
  ['netlify', '00000000-0000-0000-0000-000000000123', 'https://api.netlify.com/api/v1/sites/00000000-0000-0000-0000-000000000123'],
  ['github-pages', 'Example/Project', 'https://api.github.com/repos/Example/Project/pages'],
  ['render', 'srv-fixture1', 'https://api.render.com/v1/services/srv-fixture1'],
] as const)('%s verifies the configured resource with the saved token', async (provider, id, url) => {
  const fetch = vi.fn().mockResolvedValueOnce(Response.json({ type: 'static_site' })).mockResolvedValueOnce(new Response(null, { status: 403 }));
  vi.stubGlobal('fetch', fetch);
  await verifyAdditionalAccount(provider, id, credential);
  expect(fetch).toHaveBeenCalledWith(url, expect.objectContaining({ redirect: 'manual',
    headers: expect.objectContaining({ Authorization: 'Bearer ' + credential }) }));
  await expect(verifyAdditionalAccount(provider, id, credential)).rejects.toMatchObject({ code: 'AUTHORIZATION' });
});

test('Firebase exchanges a service account assertion only at the official OAuth endpoint', async () => {
  const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const fetch = vi.fn().mockResolvedValueOnce(Response.json({ access_token: credential })).mockResolvedValueOnce(new Response());
  vi.stubGlobal('fetch', fetch);
  await verifyAdditionalAccount('firebase-hosting', 'fixture-hosting', JSON.stringify({
    type: 'service_account', client_email: 'fixture@example.test', private_key: privateKey.export({ type: 'pkcs8', format: 'pem' }),
    token_uri: 'https://untrusted.example.test/token',
  }));
  expect(fetch.mock.calls.map(([url]) => url)).toEqual([
    'https://oauth2.googleapis.com/token', 'https://firebasehosting.googleapis.com/v1beta1/projects/-/sites/fixture-hosting',
  ]);
  const assertion = fetch.mock.calls[0][1].body.get('assertion');
  expect(JSON.parse(Buffer.from(assertion.split('.')[1], 'base64url').toString())).toMatchObject({
    aud: 'https://oauth2.googleapis.com/token', scope: 'https://www.googleapis.com/auth/firebase.hosting.readonly',
  });
});

test('custom service verification uses public HTTPS, forbids inline credentials and rejects redirects', async () => {
  const request = vi.mocked(publicHttps).mockResolvedValue({ status: 302, body: Buffer.alloc(0), location: 'https://example.net' });
  expect(additionalAccountIds['custom-provider'].safeParse('https://user:secret@example.com/check').success).toBe(false);
  expect(additionalAccountIds['custom-provider'].safeParse('https://127.0.0.1/check').success).toBe(false);
  await expect(verifyAdditionalAccount('custom-provider', 'https://provider.example.com/check', credential))
    .rejects.toMatchObject({ code: 'UNAVAILABLE' });
  expect(request).toHaveBeenCalledTimes(1);
});

test('SFTP checks the pinned host and only reads the specified directory', async () => {
  const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const key = privateKey.export({ type: 'pkcs1', format: 'pem' }) as string;
  const parsed = ssh2.utils.parseKey(key);
  if (parsed instanceof Error || Array.isArray(parsed)) throw new Error('Fixture key could not be parsed');
  const fingerprint = 'SHA256:' + createHash('sha256').update(parsed.getPublicSSH()).digest('base64').replace(/=+$/, '');
  const paths: string[] = [];
  const server = new ssh2.Server({ hostKeys: [key] }, client => {
    client.on('error', () => undefined);
    client.on('authentication', context => {
      if (context.username === 'fixture' && context.method === 'publickey' && parsed.getPublicSSH().equals(context.key.data)) context.accept();
      else context.reject(['publickey']);
    });
    client.on('session', accept => accept().on('sftp', accept => {
      const channel = accept();
      channel.on('STAT', (id, path) => {
        paths.push(path);
        channel.attrs(id, { mode: 0o40700, uid: 0, gid: 0, size: 0, atime: 0, mtime: 0 });
      });
    }));
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Missing fixture address');
  vi.mocked(resolvePublicAddress).mockResolvedValue({ address: '127.0.0.1', family: 4 });
  const target = 'sftp://fixture@files.example.test:' + address.port + '/sites/Static';
  try {
    await expect(verifyAdditionalAccount('sftp-hosting', target, JSON.stringify({ privateKey: key, fingerprint }))).resolves.toBeUndefined();
    await expect(verifyAdditionalAccount('sftp-hosting', target, JSON.stringify({ privateKey: key, fingerprint: 'SHA256:' + 'A'.repeat(43) }))).rejects.toThrow();
    expect(paths).toEqual(['/sites/Static']);
  } finally { await new Promise<void>(resolve => server.close(() => resolve())); }
});
