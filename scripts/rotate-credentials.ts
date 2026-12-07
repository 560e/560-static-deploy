import { existsSync } from 'node:fs';
import { loadEnvFile } from 'node:process';
import { createDatabase, Prisma } from '../packages/database/src/index.ts';
import { credentialContext, githubSourceCredentialContext, loadCipher, type Sealed } from '../packages/security/src/index.ts';
import { ssoConfigContext, ssoConfigKey } from '../packages/security/src/sso-credential.ts';

if (existsSync('.env')) loadEnvFile('.env');
const db = createDatabase();
const cipher = loadCipher();
const version = Number(process.env.APP_KEY_VERSION || '1');
let count = 0;
try {
  for (;;) {
    const rows = await db.providerCredential.findMany({
      where: { keyVersion: { not: version } }, include: { account: true }, take: 50,
    });
    if (!rows.length) break;
    for (const row of rows) {
      const scope = credentialContext(row.account);
      const data = cipher.seal(cipher.open(row, scope), scope);
      const result = await db.providerCredential.updateMany({
        where: { accountId: row.accountId, keyVersion: row.keyVersion, updatedAt: row.updatedAt }, data,
      });
      count += result.count;
    }
  }
  let cursor: string | undefined;
  for (;;) {
    const endpoints = await db.webhookEndpoint.findMany({
      orderBy: { id: 'asc' }, ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}), take: 50,
    });
    if (!endpoints.length) break;
    for (const endpoint of endpoints) {
      const previous = endpoint.secret as unknown as Sealed;
      if (previous.keyVersion === version) continue;
      const scope = 'webhook:' + endpoint.id;
      const result = await db.webhookEndpoint.updateMany({
        where: { id: endpoint.id, secret: { equals: endpoint.secret as Prisma.InputJsonValue } },
        data: { secret: cipher.seal(cipher.open(previous, scope), scope) },
      });
      count += result.count;
    }
    cursor = endpoints.at(-1)?.id;
  }
  cursor = undefined;
  for (;;) {
    const sources: Prisma.GithubSourceGetPayload<object>[] = await db.githubSource.findMany({
      where: { token: { not: Prisma.DbNull } },
      orderBy: { id: 'asc' }, ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}), take: 50,
    });
    if (!sources.length) break;
    for (const source of sources) {
      if (source.token === null) continue;
      const previous = source.token as unknown as Sealed;
      if (previous.keyVersion === version) continue;
      const scope = githubSourceCredentialContext(source);
      const result = await db.githubSource.updateMany({
        where: { id: source.id, token: { equals: source.token as Prisma.InputJsonValue } },
        data: { token: cipher.seal(cipher.open(previous, scope), scope) },
      });
      count += result.count;
    }
    cursor = sources.at(-1)?.id;
  }
  const settings = await db.systemSetting.findUnique({ where: { key: ssoConfigKey } });
  if (settings) {
    const previous = settings.value as Sealed;
    if (previous.keyVersion !== version) {
      const value = cipher.seal(cipher.open(previous, ssoConfigContext), ssoConfigContext);
      const result = await db.systemSetting.updateMany({
        where: { key: ssoConfigKey, value: { equals: settings.value as Prisma.InputJsonValue } }, data: { value },
      });
      count += result.count;
    }
  }
  console.log('Rotated encrypted records: ' + count);
} catch {
  console.error('Credential rotation stopped. Keep the previous keys and review version configuration before retrying.');
  process.exitCode = 1;
} finally {
  await db.$disconnect();
}
