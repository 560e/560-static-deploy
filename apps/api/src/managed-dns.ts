import { createHash, createHmac, randomUUID } from 'node:crypto';
import { isIP } from 'node:net';
import { z } from 'zod';
import { publicAddress, publicHttps, publicUrl } from '@560/security';
import { limits, type ManifestFile } from '@560/validation';
import { ApiError } from './common.ts';

const dnsHost = /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]{1,62}$/;
const dnsOwner = /^(?:[a-z0-9_](?:[a-z0-9_-]{0,61}[a-z0-9_])?\.)+[a-z][a-z0-9-]{1,62}$/;
const envName = z.string().regex(/^DNS_[A-Z0-9_]{1,124}$/);
export const dnsZoneKey = z.string().regex(/^[a-zA-Z0-9_-]{1,100}$/);
const zoneFields = {
  id: dnsZoneKey, workspaceId: z.string().min(1).max(100), zone: z.string().max(253).regex(dnsHost),
};
const registrySchema = z.array(z.discriminatedUnion('provider', [
  z.strictObject({ ...zoneFields, provider: z.literal('cloudflare'), zoneId: z.string().regex(/^[a-f0-9]{32}$/i), tokenEnv: envName.optional() }),
  z.strictObject({ ...zoneFields, provider: z.literal('aliyun'), accessKeyIdEnv: envName, accessKeySecretEnv: envName }),
]));
type RegisteredZone = z.infer<typeof registrySchema>[number];
type WritableZone = { provider: 'cloudflare'; zone: string; zoneId: string; token: string } |
  { provider: 'aliyun'; zone: string; accessKeyId: string; accessKeySecret: string };
type NativeZone = { provider: 'cloudflare-native'; zoneId: string };
type ManagedZone = WritableZone | NativeZone;
type RecommendedRecord = { name: string; type: 'A' | 'CNAME' | 'TXT'; value: string };
type ObservedRecord = { type: string; value: string; active: boolean; proxied?: boolean };
const addressTypes = new Set(['A', 'AAAA', 'CNAME', 'ALIAS', 'ANAME', 'HTTPS', 'SVCB', 'URL', 'REDIRECT_URL', 'FORWARD_URL']);
const pageSize = 100;

function registry(env: NodeJS.ProcessEnv): RegisteredZone[] {
  try {
    const zones = registrySchema.parse(JSON.parse(env.DNS_MANAGED_ZONES ?? '[]'));
    if (new Set(zones.map(zone => JSON.stringify([zone.workspaceId, zone.id]))).size === zones.length) return zones;
  } catch { /* Invalid operator configuration is reported without its contents. */ }
  throw new ApiError(503, 'DNS_CONFIGURATION', '托管 DNS 区域配置无效');
}

export function publicManagedDnsZones(workspaceId: string, env = process.env) {
  return registry(env).filter(zone => zone.workspaceId === workspaceId).map(({ id, provider, zone }) => ({ id, provider, zone }));
}

function inZone(hostname: string, zone: string) {
  return hostname === zone || hostname.endsWith('.' + zone);
}

function secret(env: NodeJS.ProcessEnv, name: string | undefined) {
  const value = name && name !== 'DNS_MANAGED_ZONES' && Object.hasOwn(env, name) ? env[name]?.trim() : undefined;
  if (!value || /\s/.test(value)) throw new ApiError(503, 'DNS_CONFIGURATION', '托管 DNS 区域缺少可用的凭证配置');
  return value;
}

export function managedDnsZone(workspaceId: string, zoneId: string, hostname: string, hosting: string, env = process.env): ManagedZone {
  const config = registry(env).find(zone => zone.workspaceId === workspaceId && zone.id === zoneId);
  if (!config) throw new ApiError(404, 'DNS_ZONE_NOT_FOUND', '当前工作空间没有该托管 DNS 区域');
  if (!inZone(hostname, config.zone)) throw new ApiError(400, 'DNS_ZONE_MISMATCH', '域名不属于所选托管 DNS 区域');
  if (hosting === 'cloudflare-workers' && config.provider === 'cloudflare') {
    return { provider: 'cloudflare-native', zoneId: config.zoneId };
  }
  if (hosting === 'cloudflare-pages' && hostname === config.zone) {
    throw new ApiError(409, 'DNS_AUTOMATION_UNSUPPORTED', 'Cloudflare Pages 的根域名需要在同一 Cloudflare 账户中配置');
  }
  if (hosting !== 'vercel' && hosting !== 'cloudflare-pages') {
    throw new ApiError(409, 'DNS_AUTOMATION_UNSUPPORTED', '该托管服务和 DNS 区域组合不支持自动配置');
  }
  return config.provider === 'cloudflare' ?
    { provider: 'cloudflare', zone: config.zone, zoneId: config.zoneId, token: secret(env, config.tokenEnv) } :
    { provider: 'aliyun', zone: config.zone, accessKeyId: secret(env, config.accessKeyIdEnv), accessKeySecret: secret(env, config.accessKeySecretEnv) };
}

function dnsError(writing: boolean) {
  return writing
    ? new ApiError(502, 'DNS_WRITE_UNKNOWN', 'DNS 写入未获确认，重新提交会先检查现有记录')
    : new ApiError(502, 'DNS_READ_FAILED', '无法确认现有 DNS 记录，请检查区域与凭证权限');
}

function recordConflict() {
  return new ApiError(409, 'DNS_RECORD_CONFLICT', '存在不同或未启用的 DNS 记录，请手动检查');
}

async function request(url: URL, options: RequestInit, writing: boolean): Promise<unknown> {
  try {
    const response = await fetch(url, { ...options, redirect: 'error', signal: AbortSignal.timeout(12000) });
    if (response.ok) return await response.json();
  } catch { /* Never return provider transport or response content to the caller. */ }
  throw dnsError(writing);
}

const cloudflareResponse = z.object({ success: z.literal(true), result: z.unknown(), result_info: z.object({
  total_pages: z.number().int().nonnegative().optional(),
}).optional() });
const cloudflareRecord = z.object({ name: z.string(), type: z.string(), content: z.string(), proxied: z.boolean().optional() });

async function cloudflareClient(zone: Extract<WritableZone, { provider: 'cloudflare' }>, requireDnsOnly = false) {
  const zoneUrl = new URL('https://api.cloudflare.com/client/v4/zones/' + zone.zoneId);
  const recordUrl = zoneUrl.href + '/dns_records';
  async function send(url: URL, body?: RecommendedRecord) {
    const writing = body !== undefined;
    const value = await request(url, {
      method: writing ? 'POST' : 'GET',
      headers: { authorization: 'Bearer ' + zone.token, ...(writing ? { 'content-type': 'application/json' } : {}) },
      body: writing ? JSON.stringify({
        name: body.name, type: body.type, content: body.type === 'TXT' ? JSON.stringify(body.value) : body.value,
        ttl: 1, ...(body.type !== 'TXT' ? { proxied: false } : {}),
      }) : undefined,
    }, writing);
    const parsed = cloudflareResponse.safeParse(value);
    if (!parsed.success) throw dnsError(writing);
    return parsed.data;
  }
  const response = await send(zoneUrl);
  const actual = z.object({ id: z.string(), name: z.string() }).safeParse(response.result);
  if (!actual.success) throw dnsError(false);
  if (actual.data.id.toLowerCase() !== zone.zoneId.toLowerCase() || canonicalName(actual.data.name) !== zone.zone) {
    throw new ApiError(409, 'DNS_ZONE_MISMATCH', 'Cloudflare 区域 ID 与配置的区域名称不匹配');
  }
  return {
    async list(name: string): Promise<ObservedRecord[]> {
      const records: ObservedRecord[] = [];
      for (let page = 1; page <= 100; page++) {
        const url = new URL(recordUrl);
        url.search = new URLSearchParams({ 'name.exact': name, page: String(page), per_page: String(pageSize) }).toString();
        const response = await send(url);
        const rows = z.array(cloudflareRecord).safeParse(response.result);
        if (!rows.success) throw dnsError(false);
        for (const row of rows.data) {
          if (canonicalName(row.name) === name) records.push({ type: row.type, value: row.content, active: true, proxied: row.proxied });
        }
        if (response.result_info?.total_pages !== undefined ?
          response.result_info.total_pages <= page : rows.data.length < pageSize) return records;
      }
      throw dnsError(false);
    },
    async create(record: RecommendedRecord) {
      const response = await send(new URL(recordUrl), record);
      const created = cloudflareRecord.extend({ id: z.string().min(1) }).safeParse(response.result);
      if (!created.success || canonicalName(created.data.name) !== record.name || created.data.type !== record.type
        || !sameValue(record.type, created.data.content, record.value) || created.data.proxied === true
        || (requireDnsOnly && record.type !== 'TXT' && created.data.proxied !== false)) throw dnsError(true);
    },
  };
}

const sha256 = (data: string) => createHash('sha256').update(data).digest('hex');
const percent = (data: string) => encodeURIComponent(data)
  .replace(/[!'()*]/g, character => '%' + character.charCodeAt(0).toString(16).toUpperCase());
const aliasResponse = z.object({
  TotalCount: z.number().int().nonnegative(),
  PageSize: z.number().int().positive(),
  DomainRecords: z.object({ Record: z.array(z.object({
    DomainName: z.string(), RR: z.string(), Type: z.string(), Value: z.string(), Status: z.string(), Line: z.string(),
  })).optional() }).optional(),
});

function alidnsClient(zone: Extract<WritableZone, { provider: 'aliyun' }>) {
  const host = 'alidns.aliyuncs.com';
  const rr = (name: string) => name === zone.zone ? '@' : name.slice(0, -(zone.zone.length + 1));
  async function send(action: 'AddDomainRecord' | 'DescribeDomainRecords', args: Record<string, string>) {
    const params: Record<string, string> = { ...args, DomainName: zone.zone };
    const query = Object.keys(params).sort().map(key => percent(key) + '=' + percent(params[key])).join('&');
    const url = new URL('https://' + host + '/?' + query);
    const payload = sha256('');
    const headers: Record<string, string> = {
      host, 'x-acs-action': action, 'x-acs-content-sha256': payload,
      'x-acs-date': new Date().toISOString().replace(/\.\d+Z$/, 'Z'),
      'x-acs-signature-nonce': randomUUID(), 'x-acs-version': '2015-01-09',
    };
    const keys = Object.keys(headers).sort();
    const signed = keys.join(';');
    const canonical = keys.map(key => key + ':' + headers[key] + '\n').join('');
    const hash = sha256(['POST', '/', query, canonical, signed, payload].join('\n'));
    const signature = createHmac('sha256', zone.accessKeySecret).update('ACS3-HMAC-SHA256\n' + hash).digest('hex');
    headers.authorization = 'ACS3-HMAC-SHA256 Credential=' + zone.accessKeyId + ',SignedHeaders=' + signed + ',Signature=' + signature;
    return request(url, { method: 'POST', headers }, action === 'AddDomainRecord');
  }
  return {
    async list(name: string): Promise<ObservedRecord[]> {
      const records: ObservedRecord[] = [];
      for (let page = 1; page <= 100; page++) {
        const response = await send('DescribeDomainRecords', { RRKeyWord: rr(name), SearchMode: 'COMBINATION', PageNumber: String(page), PageSize: String(pageSize) });
        const parsed = aliasResponse.safeParse(response);
        if (!parsed.success) throw dnsError(false);
        const rows = parsed.data.DomainRecords?.Record ?? [];
        if (parsed.data.TotalCount > 0 && !rows.length) throw dnsError(false);
        for (const row of rows) {
          if (canonicalName(row.DomainName) === zone.zone && row.RR.toLowerCase() === rr(name)) {
            records.push({ type: row.Type, value: row.Value, active: row.Status.toUpperCase() === 'ENABLE' && row.Line === 'default' });
          }
        }
        if (page * parsed.data.PageSize >= parsed.data.TotalCount) return records;
      }
      throw dnsError(false);
    },
    async create(record: RecommendedRecord) {
      const response = await send('AddDomainRecord', { RR: rr(record.name), Type: record.type, Value: record.value, TTL: '600' });
      if (!z.object({ RecordId: z.string().min(1) }).safeParse(response).success) throw dnsError(true);
    },
  };
}

function canonicalName(value: string) {
  return value.toLowerCase().replace(/\.$/, '');
}

function txtValue(value: string) {
  if (value.startsWith('"') && value.endsWith('"')) {
    return value.slice(1, -1).replace(/\\([\\"])/g, '$1');
  }
  return value;
}

function sameValue(type: string, observed: string, expected: string) {
  if (type === 'CNAME') return canonicalName(observed) === expected;
  return (type === 'TXT' ? txtValue(observed) : observed) === expected;
}

function vercelChallengeHost(value: string) {
  const match = /^vc-domain-verify=([^,]+),.+$/.exec(txtValue(value));
  return match && canonicalName(match[1]);
}

function safeRecords(zone: string, hostname: string, provided: RecommendedRecord[] | undefined) {
  const unsafe = new ApiError(409, 'DNS_RECORD_UNSAFE', '托管服务返回的 DNS 记录超出可自动配置的范围，请检查记录');
  if (!provided?.length || provided.length > 16) throw unsafe;
  const records = new Map<string, RecommendedRecord>();
  for (const record of provided) {
    const name = canonicalName(record.name);
    const value = record.type === 'CNAME' ? canonicalName(record.value) : record.value;
    if (name.length > 253 || !inZone(name, zone)) throw unsafe;
    if (record.type === 'TXT') {
      if (!dnsOwner.test(name) || name === hostname || !value || Buffer.byteLength(value) > 255 || /\p{Cc}/u.test(value)) throw unsafe;
    } else {
      if (name !== hostname || !dnsHost.test(name)) throw unsafe;
      if (record.type === 'A' ? isIP(value) !== 4 || !publicAddress(value, 4) :
        record.type !== 'CNAME' || !dnsHost.test(value) || value.length > 253 || value === name) throw unsafe;
    }
    records.set(JSON.stringify([name, record.type, value]), { name, type: record.type, value });
  }
  const addressing = [...records.values()].filter(record => record.type !== 'TXT');
  if (!addressing.length || (addressing.some(record => record.type === 'CNAME') && addressing.length > 1)) throw unsafe;
  return [...records.values()];
}

export async function preflightPagesDns(zone: Extract<WritableZone, { provider: 'cloudflare' }>, hostname: string, deployedUrl: string | null) {
  // Pages can create the CNAME itself when the hosting account owns the zone.
  const expected = /^https:\/\/([a-z0-9][a-z0-9-]*\.pages\.dev)\/?$/.exec(deployedUrl ?? '')?.[1];
  const client = await cloudflareClient(zone);
  const current = await client.list(hostname);
  if (current.some(record => addressTypes.has(record.type) &&
    !(record.type === 'CNAME' && expected && sameValue('CNAME', record.value, expected)))) throw recordConflict();
}

export async function applyManagedDns(zone: WritableZone, hostname: string, provided: RecommendedRecord[] | undefined,
  options: { vercel?: boolean } = {}) {
  const records = safeRecords(zone.zone, hostname, provided);
  const requireDnsOnly = options.vercel === true && zone.provider === 'cloudflare';
  const client = zone.provider === 'cloudflare' ? await cloudflareClient(zone, requireDnsOnly) : alidnsClient(zone);
  const pending: RecommendedRecord[] = [];
  for (const name of new Set(records.map(record => record.name))) {
    const desired = records.filter(record => record.name === name);
    const current = await client.list(name);
    const verifiesVercelHost = options.vercel && desired.some(record =>
      record.type === 'TXT' && vercelChallengeHost(record.value) === hostname);
    const exact = (record: RecommendedRecord, existing: ObservedRecord) =>
      record.type === existing.type && sameValue(record.type, existing.value, record.value);
    if (name === hostname && requireDnsOnly && current.some(existing =>
      existing.proxied !== false && desired.some(record => exact(record, existing)))) {
      throw new ApiError(409, 'DNS_RECORD_CONFLICT', '已有 Cloudflare 地址记录未确认关闭代理，请设为仅 DNS 后重试');
    }
    const conflict = current.some(existing => {
      const expected = desired.some(record => exact(record, existing));
      if (expected && !existing.active) return true;
      if (name === hostname) return addressTypes.has(existing.type) && !expected;
      return existing.type === 'CNAME' ||
        (verifiesVercelHost && existing.type === 'TXT' && vercelChallengeHost(existing.value) === hostname && !expected);
    });
    if (conflict) throw recordConflict();
    pending.push(...desired.filter(record => !current.some(existing => exact(record, existing))));
  }
  for (const record of pending) await client.create(record);
}

export async function verifyDomainHttps(hostname: string, entry?: Pick<ManifestFile, 'sha256' | 'size'>, probe = publicHttps) {
  try {
    const url = publicUrl('https://' + hostname);
    if (!entry) {
      const response = await probe(url, { method: 'HEAD', maxBytes: 0 });
      return response.status >= 200 && response.status < 300;
    }
    if (!Number.isSafeInteger(entry.size) || entry.size < 0 || entry.size > limits.single || !/^[a-f0-9]{64}$/.test(entry.sha256)) return false;
    const response = await probe(url, { maxBytes: entry.size });
    return response.status === 200 && response.body.length === entry.size &&
      createHash('sha256').update(response.body).digest('hex') === entry.sha256;
  } catch {
    return false;
  }
}
