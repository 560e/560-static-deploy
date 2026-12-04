import { createHash } from 'node:crypto';
import { expect, test, vi } from 'vitest';
import { verifyDeploymentEntry } from './entry-verification.ts';

const signed = new URL('https://fixture.zh-cn.edgeone.cool/?eo_token=sample-token&eo_time=12345');
const signInCookies = ['eo_token=sample-token; Secure; Path=/', 'eo_time=12345; Secure; Path=/', 'irrelevant=ignore'];
const injection = '<script defer src="https://cdnstatic.tencentcs.com/edgeone/pages/assets/unified.js" data-set=""></script>';
const entry = Buffer.from('<html><head><title>fixture</title></head><body>exact entry</body></html>');
const file = { size: entry.length, sha256: createHash('sha256').update(entry).digest('hex') };
const wrapped = Buffer.from(entry.toString().replace('</head>', injection + '</head>'));

test('follows the EdgeOne signed landing redirect and verifies the original entry through its HTML injection', async () => {
  const probe = vi.fn().mockResolvedValueOnce({ status: 302, body: Buffer.alloc(0), location: '/', setCookies: signInCookies })
    .mockResolvedValueOnce({ status: 200, body: wrapped });
  await expect(verifyDeploymentEntry('tencent-edgeone', signed, file, probe)).resolves.toBe(true);
  expect(probe).toHaveBeenCalledTimes(2);
  expect(probe.mock.calls[1]).toEqual([
    new URL(signed.origin), expect.objectContaining({ headers: { Cookie: 'eo_token=sample-token; eo_time=12345' } }),
  ]);
});

test.each(['https://other.edgeone.cool/', 'http://fixture.zh-cn.edgeone.cool/', '/other', '/?forward=1'])(
  'does not forward EdgeOne preview cookies to an unexpected redirect %s', async location => {
    const probe = vi.fn().mockResolvedValue({ status: 302, body: Buffer.alloc(0), location, setCookies: signInCookies });
    await expect(verifyDeploymentEntry('tencent-edgeone', signed, file, probe)).resolves.toBe(false);
    expect(probe).toHaveBeenCalledTimes(1);
  },
);

test('rejects missing preview credentials and checks at most one redirect', async () => {
  const redirect = { status: 302, body: Buffer.alloc(0), location: '/', setCookies: signInCookies };
  const missing = vi.fn().mockResolvedValue({ ...redirect, setCookies: signInCookies.slice(0, 1) });
  await expect(verifyDeploymentEntry('tencent-edgeone', signed, file, missing)).resolves.toBe(false);
  expect(missing).toHaveBeenCalledTimes(1);
  const repeated = vi.fn().mockResolvedValue(redirect);
  await expect(verifyDeploymentEntry('tencent-edgeone', signed, file, repeated)).resolves.toBe(false);
  expect(repeated).toHaveBeenCalledTimes(2);
});

test('still requires the original digest and limits the HTML exception to EdgeOne', async () => {
  const probe = vi.fn()
    .mockResolvedValueOnce({ status: 200, body: Buffer.from(wrapped.toString().replace('exact entry', 'other entry')) })
    .mockResolvedValueOnce({ status: 200, body: wrapped })
    .mockResolvedValueOnce({ status: 200, body: entry });
  await expect(verifyDeploymentEntry('tencent-edgeone', signed, file, probe)).resolves.toBe(false);
  const vercel = new URL('https://fixture.vercel.app/');
  await expect(verifyDeploymentEntry('vercel', vercel, file, probe)).resolves.toBe(false);
  await expect(verifyDeploymentEntry('vercel', vercel, file, probe)).resolves.toBe(true);
});
