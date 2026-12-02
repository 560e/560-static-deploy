import { createHash, createHmac } from 'node:crypto';
import { afterEach, expect, test, vi } from 'vitest';
import { applyManagedDns, managedDnsZone, preflightPagesDns, publicManagedDnsZones, verifyDomainHttps } from './managed-dns.ts';

const zoneId = '0123456789abcdef0123456789abcdef';
const env = {
  DNS_MANAGED_ZONES: JSON.stringify([
    { id: 'cf', workspaceId: 'mine', provider: 'cloudflare', zone: 'example.com', zoneId, tokenEnv: 'DNS_CF_TOKEN_TEST' },
    { id: 'ali', workspaceId: 'mine', provider: 'aliyun', zone: 'example.net', accessKeyIdEnv: 'DNS_ALI_ID_TEST', accessKeySecretEnv: 'DNS_ALI_SECRET_TEST' },
    { id: 'other', workspaceId: 'other', provider: 'cloudflare', zone: 'example.org', zoneId, tokenEnv: 'DNS_OTHER_TOKEN_TEST' },
  ]),
  DNS_CF_TOKEN_TEST: 'fake-cloudflare-token',
  DNS_ALI_ID_TEST: 'fake-id',
  DNS_ALI_SECRET_TEST: 'fake-secret',
};
const cname = { name: 'www.example.com', type: 'CNAME', value: 'sites.vercel-dns.com' } as const;
const cloudflare = (result: unknown, result_info?: unknown) => Response.json({ success: true, result, result_info });
function writableZone(id: string, hostname: string) {
  const zone = managedDnsZone('mine', id, hostname, 'vercel', env);
  if (zone.provider === 'cloudflare-native') throw new Error('The test requires a writable DNS zone');
  return zone;
}

afterEach(() => vi.unstubAllGlobals());

test('managed DNS lists only public fields for the active workspace', () => {
  expect(publicManagedDnsZones('mine', env)).toEqual([
    { id: 'cf', provider: 'cloudflare', zone: 'example.com' },
    { id: 'ali', provider: 'aliyun', zone: 'example.net' },
  ]);
  expect(() => managedDnsZone('mine', 'other', 'example.org', 'vercel', env)).toThrow();
  expect(() => managedDnsZone('mine', 'cf', 'notexample.com', 'vercel', env)).toThrow();
  expect(() => managedDnsZone('mine', 'cf', 'example.com', 'cloudflare-pages', env)).toThrow();
  expect(() => managedDnsZone('mine', 'cf', cname.name, 'vercel', { ...env, DNS_CF_TOKEN_TEST: undefined })).toThrow();
  expect(managedDnsZone('mine', 'cf', cname.name, 'cloudflare-workers', { ...env, DNS_CF_TOKEN_TEST: undefined }))
    .toEqual({ provider: 'cloudflare-native', zoneId });
  expect(() => publicManagedDnsZones('mine', {
    DNS_MANAGED_ZONES: env.DNS_MANAGED_ZONES.replace('DNS_CF_TOKEN_TEST', 'DATABASE_URL'),
  })).toThrowError('托管 DNS 区域配置无效');
});

test('Cloudflare creates a DNS-only CNAME and reconciles an exact match on retry', async () => {
  const listed = { name: cname.name, type: cname.type, content: cname.value + '.' };
  const transport = vi.fn<typeof fetch>()
    .mockResolvedValueOnce(cloudflare({ id: zoneId, name: 'example.com' }))
    .mockResolvedValueOnce(cloudflare([]))
    .mockResolvedValueOnce(cloudflare({ id: 'record-id', ...listed }))
    .mockResolvedValueOnce(cloudflare({ id: zoneId, name: 'example.com' }))
    .mockResolvedValueOnce(cloudflare([listed]));
  vi.stubGlobal('fetch', transport);
  const zone = writableZone('cf', cname.name);
  await applyManagedDns(zone, cname.name, [cname]);
  await applyManagedDns(zone, cname.name, [cname]);
  expect(transport).toHaveBeenCalledTimes(5);
  const [url, request] = transport.mock.calls[2];
  expect(String(url)).toBe('https://api.cloudflare.com/client/v4/zones/' + zoneId + '/dns_records');
  expect(request).toMatchObject({
    method: 'POST', redirect: 'error', headers: { authorization: 'Bearer fake-cloudflare-token' },
  });
  expect(JSON.parse(request!.body as string)).toEqual({ ...listed, content: cname.value, ttl: 1, proxied: false });
});

test('an existing mismatched address blocks all changes for that hostname', async () => {
  const transport = vi.fn<typeof fetch>()
    .mockResolvedValueOnce(cloudflare({ id: zoneId, name: 'example.com' }))
    .mockResolvedValueOnce(cloudflare([{ name: cname.name, type: 'AAAA', content: '2001:db8::1' }]));
  vi.stubGlobal('fetch', transport);
  const zone = writableZone('cf', cname.name);
  await expect(applyManagedDns(zone, cname.name, [cname])).rejects.toMatchObject({ code: 'DNS_RECORD_CONFLICT' });
  expect(transport.mock.calls.every(([, request]) => request?.method !== 'POST')).toBe(true);
});

test('the pre-attachment Pages check refuses a conflicting Cloudflare CNAME', async () => {
  const transport = vi.fn<typeof fetch>()
    .mockResolvedValueOnce(cloudflare({ id: zoneId, name: 'example.com' }))
    .mockResolvedValueOnce(cloudflare([{ name: cname.name, type: 'CNAME', content: 'different.pages.dev.' }]));
  vi.stubGlobal('fetch', transport);
  const zone = writableZone('cf', cname.name);
  if (zone.provider !== 'cloudflare') throw new Error('The test requires a Cloudflare zone');
  await expect(preflightPagesDns(zone, cname.name, 'https://expected.pages.dev/')).rejects.toMatchObject({ code: 'DNS_RECORD_CONFLICT' });
  expect(transport.mock.calls.map(([, request]) => request?.method)).toEqual(['GET', 'GET']);
});

test('Cloudflare pre-reads all names before creating quoted provider verification TXT', async () => {
  const txt = { name: '_vercel.example.com', type: 'TXT', value: 'vc-domain-verify=www.example.com,example-token' } as const;
  const transport = vi.fn<typeof fetch>()
    .mockResolvedValueOnce(cloudflare({ id: zoneId, name: 'example.com' }))
    .mockResolvedValueOnce(cloudflare([{ name: cname.name, type: 'CNAME', content: cname.value }]))
    .mockResolvedValueOnce(cloudflare([]))
    .mockResolvedValueOnce(cloudflare({ id: 'verification-record', name: txt.name, type: 'TXT', content: '"' + txt.value + '"' }));
  vi.stubGlobal('fetch', transport);
  await applyManagedDns(writableZone('cf', cname.name), cname.name, [cname, txt]);
  expect(transport.mock.calls.map(([, request]) => request?.method)).toEqual(['GET', 'GET', 'GET', 'POST']);
  expect(JSON.parse(transport.mock.calls[3][1]!.body as string)).toEqual({
    name: txt.name, type: 'TXT', content: '"' + txt.value + '"', ttl: 1,
  });
});

test('a different Vercel challenge for the same hostname blocks the full DNS plan', async () => {
  const txt = { name: '_vercel.example.com', type: 'TXT', value: 'vc-domain-verify=www.example.com,new-token' } as const;
  const transport = vi.fn<typeof fetch>()
    .mockResolvedValueOnce(cloudflare({ id: zoneId, name: 'example.com' }))
    .mockResolvedValueOnce(cloudflare([]))
    .mockResolvedValueOnce(cloudflare([
      { name: txt.name, type: 'TXT', content: '"vc-domain-verify=WWW.EXAMPLE.COM.,existing-token"' },
    ]));
  vi.stubGlobal('fetch', transport);
  await expect(applyManagedDns(writableZone('cf', cname.name), cname.name, [cname, txt], { vercel: true }))
    .rejects.toMatchObject({ code: 'DNS_RECORD_CONFLICT' });
  expect(transport.mock.calls.map(([, request]) => request?.method)).toEqual(['GET', 'GET', 'GET']);
});

test('Vercel preserves unrelated TXT and other hosts at a shared verification owner', async () => {
  const txt = { name: '_vercel.example.com', type: 'TXT', value: 'vc-domain-verify=www.example.com,new-token' } as const;
  const transport = vi.fn<typeof fetch>()
    .mockResolvedValueOnce(cloudflare({ id: zoneId, name: 'example.com' }))
    .mockResolvedValueOnce(cloudflare([{ name: cname.name, type: 'CNAME', content: cname.value, proxied: false }]))
    .mockResolvedValueOnce(cloudflare([
      { name: txt.name, type: 'TXT', content: '"vc-domain-verify=other.example.com,other-token"' },
      { name: txt.name, type: 'TXT', content: '"different-verification"' },
    ]))
    .mockResolvedValueOnce(cloudflare({ id: 'new-txt', name: txt.name, type: 'TXT', content: '"' + txt.value + '"' }));
  vi.stubGlobal('fetch', transport);
  await applyManagedDns(writableZone('cf', cname.name), cname.name, [cname, txt], { vercel: true });
  expect(transport.mock.calls.map(([, request]) => request?.method)).toEqual(['GET', 'GET', 'GET', 'POST']);
  expect(JSON.parse(transport.mock.calls[3][1]!.body as string)).toMatchObject({ name: txt.name, type: 'TXT' });
});

test.each([
  { vercel: true, proxied: true, expectedConflict: true },
  { vercel: true, proxied: undefined, expectedConflict: true },
  { vercel: true, proxied: false, expectedConflict: false },
  { vercel: false, proxied: true, expectedConflict: false },
])('Cloudflare exact-match address keeps proxy $proxied when Vercel=$vercel', async ({ vercel, proxied, expectedConflict }) => {
  const transport = vi.fn<typeof fetch>()
    .mockResolvedValueOnce(cloudflare({ id: zoneId, name: 'example.com' }))
    .mockResolvedValueOnce(cloudflare([{ name: cname.name, type: 'CNAME', content: cname.value, proxied }]));
  vi.stubGlobal('fetch', transport);
  const apply = applyManagedDns(writableZone('cf', cname.name), cname.name, [cname], { vercel });
  if (expectedConflict) await expect(apply).rejects.toMatchObject({ code: 'DNS_RECORD_CONFLICT' });
  else await expect(apply).resolves.toBeUndefined();
  expect(transport.mock.calls.map(([, request]) => request?.method)).toEqual(['GET', 'GET']);
});

test('DNS preflight rejects out-of-zone provider records and a Cloudflare zone ID mismatch', async () => {
  const transport = vi.fn<typeof fetch>().mockResolvedValueOnce(cloudflare({ id: zoneId, name: 'other.example.com' }));
  vi.stubGlobal('fetch', transport);
  const zone = writableZone('cf', cname.name);
  await expect(applyManagedDns(zone, cname.name, [cname, { name: '_vercel.example.org', type: 'TXT', value: 'token' }]))
    .rejects.toMatchObject({ code: 'DNS_RECORD_UNSAFE' });
  expect(transport).not.toHaveBeenCalled();
  await expect(applyManagedDns(zone, cname.name, [cname])).rejects.toMatchObject({ code: 'DNS_ZONE_MISMATCH' });
  expect(transport).toHaveBeenCalledOnce();
});

test('AliDNS signs HTTPS RPCs and uses the configured root domain and apex RR', async () => {
  const transport = vi.fn<typeof fetch>()
    .mockResolvedValueOnce(Response.json({ TotalCount: 0, PageSize: 100, DomainRecords: { Record: [] } }))
    .mockResolvedValueOnce(Response.json({ RecordId: '100001' }))
    .mockResolvedValueOnce(Response.json({
      TotalCount: 1, PageSize: 100, DomainRecords: {
        Record: [{ DomainName: 'example.net', RR: '@', Type: 'A', Value: '93.184.216.34', Status: 'ENABLE', Line: 'default' }],
      },
    }));
  vi.stubGlobal('fetch', transport);
  const zone = writableZone('ali', 'example.net');
  const records = [{ name: 'example.net', type: 'A' as const, value: '93.184.216.34' }];
  await applyManagedDns(zone, 'example.net', records);
  await applyManagedDns(zone, 'example.net', records);
  expect(transport).toHaveBeenCalledTimes(3);
  const [listUrl, list] = transport.mock.calls[0];
  expect(new URL(String(listUrl)).searchParams.get('RRKeyWord')).toBe('@');
  expect(list?.headers).toMatchObject({ 'x-acs-action': 'DescribeDomainRecords' });
  const [createUrl, create] = transport.mock.calls[1];
  const url = new URL(String(createUrl));
  expect(url.origin).toBe('https://alidns.aliyuncs.com');
  expect(Object.fromEntries(url.searchParams)).toEqual({
    DomainName: 'example.net', RR: '@', Type: 'A', Value: '93.184.216.34', TTL: '600',
  });
  expect(create).toMatchObject({ method: 'POST', redirect: 'error', headers: {
    'x-acs-action': 'AddDomainRecord', 'x-acs-version': '2015-01-09',
  } });
  const headers = new Headers(create?.headers);
  const signed = [
    'host', 'x-acs-action', 'x-acs-content-sha256', 'x-acs-date', 'x-acs-signature-nonce', 'x-acs-version',
  ];
  const requestHash = createHash('sha256').update([
    'POST', '/', 'DomainName=example.net&RR=%40&TTL=600&Type=A&Value=93.184.216.34',
    signed.map(name => name + ':' + headers.get(name) + '\n').join(''), signed.join(';'),
    'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855',
  ].join('\n')).digest('hex');
  const signature = createHmac('sha256', 'fake-secret').update('ACS3-HMAC-SHA256\n' + requestHash).digest('hex');
  expect(headers.get('authorization')).toBe('ACS3-HMAC-SHA256 Credential=fake-id,SignedHeaders=' + signed.join(';') + ',Signature=' + signature);
  expect(JSON.stringify(transport.mock.calls)).not.toContain('fake-secret');
});

test('an ambiguous Cloudflare write returns a sanitized unknown result without replay', async () => {
  const transport = vi.fn<typeof fetch>()
    .mockResolvedValueOnce(cloudflare({ id: zoneId, name: 'example.com' }))
    .mockResolvedValueOnce(cloudflare([]))
    .mockRejectedValueOnce(new Error('provider network error fake-cloudflare-token'));
  vi.stubGlobal('fetch', transport);
  const zone = writableZone('cf', cname.name);
  const error = await applyManagedDns(zone, cname.name, [cname]).catch(error => error);
  expect(error).toMatchObject({ code: 'DNS_WRITE_UNKNOWN' });
  expect(String(error)).not.toContain('fake-cloudflare-token');
  expect(transport).toHaveBeenCalledTimes(3);
});

test.each([
  [200, 'hello', true],
  [200, 'wrong', false],
  [522, 'hello', false],
] as const)('HTTPS verification checks the production entry for status %s and body %s', async (status, body, expected) => {
  const probe = vi.fn().mockResolvedValue({ status, body: Buffer.from(body) });
  await expect(verifyDomainHttps(cname.name, {
    size: 5, sha256: '2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824',
  }, probe)).resolves.toBe(expected);
  expect(probe).toHaveBeenCalledWith(new URL('https://' + cname.name), { maxBytes: 5 });
});

test('imported domains require a successful HTTPS HEAD when no published artifact exists', async () => {
  const probe = vi.fn()
    .mockResolvedValueOnce({ status: 522, body: Buffer.alloc(0) })
    .mockResolvedValueOnce({ status: 204, body: Buffer.alloc(0) });
  await expect(verifyDomainHttps(cname.name, undefined, probe)).resolves.toBe(false);
  await expect(verifyDomainHttps(cname.name, undefined, probe)).resolves.toBe(true);
  expect(probe).toHaveBeenCalledWith(new URL('https://' + cname.name), { method: 'HEAD', maxBytes: 0 });
});
