import { createHash } from 'node:crypto';
import { publicUrl } from '@560/security';
import { limits, normalizeAssetPath, registerAssetPath } from '@560/validation';
import { BackendEnvironment, DeploymentMode } from '@560/database';
import { z } from 'zod';
import { hostname, name, routing, slug, uuid } from './common.ts';
import { invalidBackup } from './workspace-backup-file.ts';
import { publicSitePath } from './public-sites-routing.ts';

const date = z.iso.datetime().transform(value => new Date(value));
const remoteId = z.string().min(1).max(256).nullable();
const sha256 = z.string().regex(/^[a-f0-9]{64}$/);
const url = z.string().max(2048).refine(value => {
  try { publicUrl(value); return true; } catch { return false; }
});
const provider = z.enum(['cloudflare-workers', 'cloudflare-pages', 'tencent-edgeone', 'vercel']);
const artifact = z.object({
  ref: uuid,
  filename: z.string().max(180).regex(/^[^/\\]+\.(?:html?|zip)$/i),
  size: z.number().int().positive().max(limits.upload),
  sha256,
  createdAt: date,
  manifest: z.object({
    schemaVersion: z.literal(1),
    entrypoint: z.literal('index.html'),
    totalBytes: z.number().int().positive().max(limits.total),
    sha256,
    files: z.array(z.object({ path: z.string().max(220), size: z.number().int().nonnegative().max(limits.single), sha256 }))
      .min(1).max(limits.count),
  }),
});
const domain = z.object({
  id: uuid, hostname, remoteId, status: z.string().max(40), dnsStatus: z.string().max(40), tlsStatus: z.string().max(40),
  verifiedAt: date.nullable(), records: z.json().nullable(), createdAt: date,
});
const target = z.object({
  id: uuid, provider, name: slug, accountRef: uuid, accountName: name,
  accountId: remoteId, region: z.enum(['global', 'china']).nullable(), area: z.enum(['mainland', 'overseas', 'global']).nullable(),
  remoteProjectId: remoteId, remoteState: z.enum(['ACTIVE', 'DELETED', 'UNKNOWN']),
  currentDeploymentId: uuid.nullable(), currentVersionId: uuid.nullable(), currentRemoteVersionId: remoteId,
  url: url.nullable(), createdAt: date, domains: z.array(domain),
});
const deployment = z.object({
  id: uuid, targetId: uuid, provider, mode: z.enum(DeploymentMode), status: z.enum(['SUCCESS', 'FAILED', 'CANCELED', 'UNKNOWN']),
  actualMode: z.enum(DeploymentMode).nullable().optional(),
  writeStarted: z.boolean(), remoteProjectId: remoteId, remoteDeploymentId: remoteId, remoteVersionId: remoteId,
  rollbackRemoteDeploymentId: remoteId, rollbackRemoteVersionId: remoteId,
  url: url.nullable(), previewUrl: url.nullable(), errorCode: z.string().max(120).nullable(),
  createdAt: date, updatedAt: date, finishedAt: date.nullable(), verifiedAt: date.nullable(),
});
const batch = z.object({
  id: uuid, versionId: uuid, mode: z.enum(DeploymentMode), createdAt: date,
  idempotencyKey: z.string().min(1).max(128).regex(/^[A-Za-z0-9_.:-]+$/), fingerprint: sha256,
  deployments: z.array(deployment),
});
const version = z.object({
  id: uuid, artifactRef: uuid, number: z.number().int().positive(), routing, message: z.string().max(1000),
  protectedOriginal: z.boolean(), createdAt: date,
});
const project = z.object({
  id: uuid, name, slug, description: z.string().max(5000), routing, projectType: z.string().min(1).max(60),
  coverUrl: url.nullable(), tags: z.array(z.string().min(1).max(40)).max(20), category: name.nullable(),
  archivedAt: date.nullable(), createdAt: date, updatedAt: date,
  backends: z.array(z.object({
    environment: z.enum(BackendEnvironment), url: url.refine(value => !/[?#]/.test(value)),
  })).max(2),
  publicPaths: z.array(z.object({
    slug: publicSitePath, state: z.enum(['ACTIVE', 'REDIRECT', 'RETIRED']), createdAt: date,
  })).default([]),
  versions: z.array(version), targets: z.array(target), batches: z.array(batch),
});
const bundle = z.object({ kind: z.literal('projects'), artifacts: z.array(artifact), projects: z.array(project).max(10000) });

export type ProjectBundle = z.output<typeof bundle>;
export type BackupProject = ProjectBundle['projects'][number];
export type BackupArtifact = ProjectBundle['artifacts'][number];

function assertUnique<T>(values: readonly T[]) {
  if (new Set(values).size !== values.length) throw invalidBackup();
}

function validateManifest(item: BackupArtifact) {
  const { manifest } = item;
  const paths = new Map();
  let entry = false;
  let size = 0;
  let previous: string | undefined;
  for (const file of manifest.files) {
    if (normalizeAssetPath(file.path) !== file.path ||
      (previous && Buffer.from(previous).compare(Buffer.from(file.path)) >= 0)) throw invalidBackup();
    registerAssetPath(paths, file.path, false);
    previous = file.path;
    size += file.size;
    entry ||= file.path === manifest.entrypoint && file.size > 0;
  }
  if (!entry || size !== manifest.totalBytes ||
    manifest.sha256 !== createHash('sha256').update(JSON.stringify(manifest.files)).digest('hex')) throw invalidBackup();
}

export function parseProjectBundle(input: unknown, bytes: number): ProjectBundle {
  const result = bundle.safeParse(input);
  if (!result.success) throw invalidBackup();
  const value = result.data;
  assertUnique(value.projects.map(row => row.id));
  assertUnique(value.projects.map(row => row.slug));
  assertUnique(value.projects.flatMap(row => row.publicPaths.map(path => path.slug)));
  assertUnique(value.artifacts.map(row => row.ref));
  assertUnique(value.projects.flatMap(row => row.versions.map(item => item.id)));
  assertUnique(value.projects.flatMap(row => row.targets.map(item => item.id)));
  assertUnique(value.projects.flatMap(row => row.targets.flatMap(item => item.domains.map(row => row.hostname))));
  assertUnique(value.projects.flatMap(row => row.batches.map(item => item.id)));
  assertUnique(value.projects.flatMap(row => row.batches.flatMap(item => item.deployments.map(row => row.id))));
  const artifacts = new Set(value.artifacts.map(row => row.ref));
  const referenced = new Set<string>();
  let total = 0;
  for (const item of value.artifacts) {
    validateManifest(item);
    total += item.size + item.manifest.totalBytes;
  }
  if (total !== bytes) throw invalidBackup();
  for (const row of value.projects) {
    if (row.publicPaths.length && row.publicPaths.filter(path => path.state === 'ACTIVE').length !== 1) throw invalidBackup();
    const versions = new Set(row.versions.map(item => item.id));
    const targets = new Map(row.targets.map(item => [item.id, item]));
    const deployments = new Map(row.batches.flatMap(batch => batch.deployments.map(deployment => [deployment.id, { ...deployment, versionId: batch.versionId }] as const)));
    assertUnique(row.versions.map(item => item.artifactRef));
    assertUnique(row.versions.map(item => item.number));
    assertUnique(row.backends.map(item => item.environment));
    assertUnique(row.batches.map(item => item.idempotencyKey));
    for (const item of row.versions) {
      if (!artifacts.has(item.artifactRef)) throw invalidBackup();
      referenced.add(item.artifactRef);
    }
    for (const item of row.targets) {
      const current = item.currentDeploymentId && deployments.get(item.currentDeploymentId);
      if ((item.currentVersionId || item.currentDeploymentId) && (!current || current.targetId !== item.id ||
        current.versionId !== item.currentVersionId || current.status !== 'SUCCESS' || (current.actualMode ?? current.mode) !== 'PRODUCTION')) throw invalidBackup();
    }
    for (const batch of row.batches) {
      if (!versions.has(batch.versionId)) throw invalidBackup();
      assertUnique(batch.deployments.map(item => item.targetId));
      for (const item of batch.deployments) {
        if (item.mode !== batch.mode || targets.get(item.targetId)?.provider !== item.provider) throw invalidBackup();
      }
    }
  }
  if (artifacts.size !== referenced.size) throw invalidBackup();
  return value;
}
