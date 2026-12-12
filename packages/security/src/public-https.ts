import { lookup } from 'node:dns/promises';
import { addAbortListener } from 'node:events';
import { request, type RequestOptions } from 'node:https';
import { BlockList, isIP } from 'node:net';
import { checkServerIdentity } from 'node:tls';

const excluded = new BlockList();
const networks = [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16],
  ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.0.2.0', 24], ['192.88.99.0', 24], ['192.168.0.0', 16],
  ['198.18.0.0', 15], ['198.51.100.0', 24], ['203.0.113.0', 24], ['224.0.0.0', 3],
] as const;
for (const [address, prefix] of networks) excluded.addSubnet(address, prefix, 'ipv4');
excluded.addSubnet('2001::', 23, 'ipv6');
excluded.addSubnet('2001:db8::', 32, 'ipv6');
excluded.addSubnet('2002::', 16, 'ipv6');
excluded.addSubnet('3fff::', 20, 'ipv6');
const globalV6 = new BlockList();
globalV6.addSubnet('2000::', 3, 'ipv6');

export function publicUrl(value: string) {
  const url = new URL(value);
  if (url.protocol !== 'https:' || url.port || url.username || url.password || url.hash || isIP(url.hostname) ||
    !url.hostname.includes('.') || !/^[a-z0-9.-]+$/i.test(url.hostname)) throw new Error('Invalid public HTTPS URL');
  return url;
}

export function publicAddress(address: string, family: number) {
  return family === 4 ? !excluded.check(address, 'ipv4') : family === 6 &&
    globalV6.check(address, 'ipv6') && !excluded.check(address, 'ipv6');
}

async function lookupBeforeDeadline(hostname: string, signal: AbortSignal) {
  let cancel!: (error: unknown) => void;
  const aborted = new Promise<never>((_resolve, reject) => { cancel = reject; });
  const listener = addAbortListener(signal, () => cancel(signal.reason));
  try {
    return await Promise.race([lookup(hostname, { all: true }), aborted]);
  } finally {
    listener[Symbol.dispose]();
  }
}

export async function resolvePublicAddress(hostname: string, signal: AbortSignal) {
  const addresses = await lookupBeforeDeadline(hostname, signal);
  signal.throwIfAborted();
  if (!addresses.length || addresses.some(row => !publicAddress(row.address, row.family))) throw new Error('Unsafe DNS result');
  return addresses[0];
}

export async function publicHttps(url: URL, options: {
  method?: string; body?: Buffer; headers?: RequestOptions['headers']; maxBytes?: number; timeoutMs?: number;
} = {}) {
  publicUrl(url.href);
  const signal = AbortSignal.timeout(options.timeoutMs ?? 12000);
  const { address, family } = await resolvePublicAddress(url.hostname, signal);
  return new Promise<{ status: number; body: Buffer; location?: string; setCookies?: string[] }>((resolve, reject) => {
    const req = request({
      hostname: address, family, port: 443, servername: url.hostname, path: url.pathname + url.search,
      agent: false, method: options.method ?? 'GET',
      headers: { 'User-Agent': '560-Static-Deploy/1.0', ...options.headers, Host: url.host },
      checkServerIdentity: (_host, certificate) => checkServerIdentity(url.hostname, certificate),
      signal,
    }, response => {
      const content: Buffer[] = [];
      let size = 0;
      response.on('data', (chunk: Buffer) => {
        size += chunk.length;
        if (size > (options.maxBytes ?? 1024 * 1024)) return response.destroy(new Error('Response exceeds limit'));
        content.push(chunk);
      });
      response.once('error', reject);
      response.once('end', () => resolve({
        status: response.statusCode ?? 0,
        body: Buffer.concat(content, size),
        ...(response.headers.location && { location: response.headers.location }),
        ...(response.headers['set-cookie'] && { setCookies: response.headers['set-cookie'] }),
      }));
    });
    req.once('error', reject);
    req.end(options.body);
  });
}
