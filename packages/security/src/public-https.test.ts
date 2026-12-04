import type { LookupAddress } from 'node:dns';
import { lookup } from 'node:dns/promises';
import type { ClientRequest, IncomingMessage } from 'node:http';
import { request, type RequestOptions } from 'node:https';
import { Readable, Writable } from 'node:stream';
import { beforeEach, expect, test, vi } from 'vitest';
import { publicHttps } from './public-https.ts';

vi.mock('node:dns/promises', () => ({ lookup: vi.fn() }));
vi.mock('node:https', () => ({ request: vi.fn() }));

const lookupAll = vi.mocked<(hostname: string, options: { all: true }) => Promise<LookupAddress[]>>(lookup);
const sendRequest = vi.mocked<(options: RequestOptions, reply: (response: IncomingMessage) => void) => ClientRequest>(request);

beforeEach(() => vi.resetAllMocks());

test('rejects every DNS answer set containing a private address before opening a connection', async () => {
  lookupAll.mockResolvedValue([{ address: '93.184.215.14', family: 4 }, { address: 'fd00::1', family: 6 }]);
  await expect(publicHttps(new URL('https://host.example.com/'))).rejects.toThrow('Unsafe DNS result');
  expect(request).not.toHaveBeenCalled();
});

test('a stalled lookup counts toward the deadline and a late answer does not open a connection', async () => {
  let finishLookup!: (addresses: LookupAddress[]) => void;
  lookupAll.mockImplementationOnce(() => new Promise(resolve => { finishLookup = resolve; }));
  await expect(publicHttps(new URL('https://host.example.com/'), { timeoutMs: 20 })).rejects.toMatchObject({ name: 'TimeoutError' });
  finishLookup([{ address: '93.184.215.14', family: 4 }]);
  await Promise.resolve();
  expect(request).not.toHaveBeenCalled();
});

test('connects to the vetted address using the original TLS hostname and returns a redirect without following it', async () => {
  lookupAll.mockResolvedValue([{ address: '93.184.215.14', family: 4 }]);
  sendRequest.mockImplementationOnce((_options, reply) => {
    reply(Object.assign(Readable.from([]), { statusCode: 302, headers: {
      location: 'https://other.example.com/', 'set-cookie': ['sample=value; Secure'],
    } }) as IncomingMessage);
    return new Writable({ write(_data, _encoding, done) { done(); } }) as unknown as ClientRequest;
  });
  await expect(publicHttps(new URL('https://host.example.com/saved'), { method: 'HEAD', maxBytes: 0 }))
    .resolves.toEqual({ status: 302, body: Buffer.alloc(0), location: 'https://other.example.com/', setCookies: ['sample=value; Secure'] });
  expect(request).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
    hostname: '93.184.215.14', port: 443, servername: 'host.example.com', path: '/saved', method: 'HEAD',
  }), expect.any(Function));
});
