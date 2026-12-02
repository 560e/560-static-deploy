import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';
import { Algorithm, hash, verify } from '@node-rs/argon2';

export type Sealed = { ciphertext: string; nonce: string; tag: string; keyVersion: number };
export class CredentialCipher {
  private readonly keys: Record<number, Buffer>;

  constructor(private readonly version: number, key: Buffer, previous: Record<number, Buffer> = {}) {
    this.keys = { ...previous, [version]: key };
    if (!Number.isSafeInteger(version) || version < 1 || Object.values(this.keys).some(key => key.length !== 32)) {
      throw new Error('Invalid AES-GCM key or version');
    }
  }

  seal(value: string, context: string): Sealed {
    const nonce = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', this.keys[this.version], nonce);
    cipher.setAAD(Buffer.from(context));
    const ciphertext = Buffer.concat([cipher.update(value, 'utf8'), cipher.final()]);
    return { ciphertext: ciphertext.toString('base64'), nonce: nonce.toString('base64'), tag: cipher.getAuthTag().toString('base64'), keyVersion: this.version };
  }

  open(value: Sealed, context: string): string {
    const key = this.keys[value.keyVersion];
    if (!key) throw new Error('Missing credential key version');
    const cipher = createDecipheriv('aes-256-gcm', key, Buffer.from(value.nonce, 'base64'));
    cipher.setAAD(Buffer.from(context));
    cipher.setAuthTag(Buffer.from(value.tag, 'base64'));
    return Buffer.concat([cipher.update(Buffer.from(value.ciphertext, 'base64')), cipher.final()]).toString('utf8');
  }
}

export function loadCipher() {
  const previous = JSON.parse(process.env.APP_PREVIOUS_KEYS || '{}') as Record<string, string>;
  return new CredentialCipher(
    Number(process.env.APP_KEY_VERSION || '1'),
    Buffer.from(process.env.APP_KEY || '', 'base64'),
    Object.fromEntries(Object.entries(previous).map(([key, value]) => [key, Buffer.from(value, 'base64')])),
  );
}

export const tokenHash = (token: string) => createHash('sha256').update(token).digest('hex');
export const opaqueToken = (prefix = '') => prefix + randomBytes(32).toString('base64url');
export const passwordHash = (password: string) => hash(password, { algorithm: Algorithm.Argon2id, memoryCost: 19456, timeCost: 2, parallelism: 1 });
export const passwordMatches = (digest: string, password: string) => verify(digest, password);
export const maskedToken = (value: string) => '••••' + (value.length > 8 ? value.slice(-4) : '');
export const credentialContext = (account: { id: string; workspaceId: string; provider: string }) => ['credential:v1', account.workspaceId, account.provider, account.id].join(':');
export const githubSourceCredentialContext = (source: { id: string; workspaceId: string; projectId: string; owner: string; repository: string }) =>
  ['github-source:v1', source.workspaceId, source.projectId, source.id, source.owner, source.repository].join(':');

export const scopes = [
  'projects:read', 'projects:write', 'accounts:read', 'accounts:write', 'deployments:read', 'deployments:write',
  'artifacts:read', 'artifacts:write', 'domains:read', 'domains:write', 'members:read', 'members:write',
  'tokens:read', 'tokens:write', 'system:read', 'system:write',
] as const;
export type Scope = typeof scopes[number];
export type Role = 'ADMIN' | 'DEVELOPER' | 'MEMBER' | 'VIEWER';

const developerWrites = new Set<Scope>(['projects:write', 'deployments:write', 'artifacts:write']);
export function hasPermission(role: Role, scope: Scope, tokenScopes?: readonly string[]) {
  if (tokenScopes && (scope.startsWith('tokens:') || !tokenScopes.includes(scope))) return false;
  if (role === 'ADMIN') return true;
  if (scope.startsWith('tokens:') || scope.startsWith('system:')) return false;
  if (scope.endsWith(':read')) return true;
  return role === 'DEVELOPER' && developerWrites.has(scope);
}

export * from './public-https.ts';
