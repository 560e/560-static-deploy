import { execFile } from 'node:child_process';
import { createReadStream } from 'node:fs';
import { lstat, mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { z } from 'zod';
import { copyBounded, InvalidArtifact, limits, normalizeAssetPath, registerAssetPath } from '@560/validation';
import { ApiError } from './common.ts';

const apiOrigin = 'https://api.github.com';
const gitOrigin = 'https://github.com';
const tokenPattern = /^[a-zA-Z0-9_-]{1,1024}$/;
const markerPattern = /^[a-zA-Z0-9:_-]{1,128}$/;
const shaPattern = /^[0-9a-f]{40}$/;
const ownerName = z.string().regex(/^[a-zA-Z0-9]+(?:-[a-zA-Z0-9]+)*$/).max(39);
const repoName = z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,99}$/)
  .refine(name => !name.endsWith('.') && !name.toLowerCase().endsWith('.git'));
const branchName = z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9_./-]{0,254}$/)
  .refine(branch => !branch.includes('..') && branch.split('/').every(part => part && !part.startsWith('.') && !part.endsWith('.') && !part.endsWith('.lock')));
const repoId = z.number().int().positive().max(Number.MAX_SAFE_INTEGER);
const visibilityType = z.enum(['PRIVATE', 'PUBLIC']);
const remoteRepo = z.object({
  id: repoId, owner: z.object({ login: ownerName, type: z.string().optional() }), name: repoName,
  default_branch: branchName, private: z.boolean(), visibility: z.enum(['private', 'public', 'internal']).optional(),
  description: z.string().nullable().optional(), archived: z.boolean().optional(), disabled: z.boolean().optional(),
  permissions: z.object({ push: z.boolean().optional() }).optional(),
});
const remoteCommit = z.object({
  sha: z.string().regex(shaPattern), tree: z.object({ sha: z.string().regex(shaPattern) }), message: z.string(),
  parents: z.array(z.object({ sha: z.string().regex(shaPattern) })),
});
type Visibility = z.infer<typeof visibilityType>;
type Repository = { id: number; owner: string; repository: string; branch: string; visibility: Visibility; url: string };
type Destination = Pick<Repository, 'owner' | 'repository' | 'visibility'>;
type WriteGuard = { beforeWrite?: () => Promise<void> };
type CreateInput = Destination & WriteGuard & { ownerType: 'USER' | 'ORG'; marker: string; token: string; repositoryId?: number };
type PushInput = WriteGuard & { repository: Repository; token: string; directory: string; marker: string; message: string; previousCommit?: string };

const repositoryConflict = () => new ApiError(409, 'GITHUB_ARCHIVE_REPOSITORY_CONFLICT', 'GitHub 仓库的所有者、标识或可见性与已确认归档设置不符');
const branchConflict = () => new ApiError(409, 'GITHUB_ARCHIVE_BRANCH_CONFLICT', 'GitHub 归档分支状态已变更，请先核对远程提交');
const createUnknown = () => new ApiError(502, 'GITHUB_ARCHIVE_CREATE_UNKNOWN', 'GitHub 尚未确认归档仓库是否创建，请先对账');
const pushUnknown = () => new ApiError(502, 'GITHUB_ARCHIVE_PUSH_UNKNOWN', 'GitHub 尚未确认归档提交是否写入，请先对账');
const unavailable = () => new ApiError(502, 'GITHUB_ARCHIVE_REMOTE_UNAVAILABLE', '无法确认 GitHub 归档仓库的远程状态');
const notAuthorized = () => new ApiError(403, 'GITHUB_ARCHIVE_AUTHORIZATION', 'GitHub 凭证没有该归档仓库所需权限');
const writeGuardError = () => new ApiError(409, 'GITHUB_ARCHIVE_WRITE_GUARD_REQUIRED', 'GitHub 归档写入需要先验证授权和执行状态');
const sameName = (left: string, right: string) => left.toLowerCase() === right.toLowerCase();
const repoPath = (value: Destination) => '/repos/' + value.owner + '/' + value.repository;
const archiveDescription = (marker: string) => '560 Static Deploy archive [560-archive-store:' + marker + ']';
const trailer = (marker: string) => '560-Archive-Operation: ' + marker;

function validate(destination: Destination, token: string, marker: string) {
  if (!ownerName.safeParse(destination.owner).success || !repoName.safeParse(destination.repository).success
    || !visibilityType.safeParse(destination.visibility).success || !tokenPattern.test(token) || !markerPattern.test(marker)) {
    throw new ApiError(400, 'GITHUB_ARCHIVE_INPUT_INVALID', 'GitHub 归档设置无效');
  }
}

async function request(path: string, token: string, body?: Record<string, string | boolean>) {
  try {
    return await fetch(new URL(path, apiOrigin), {
      method: body ? 'POST' : 'GET', redirect: 'error', signal: AbortSignal.timeout(12000),
      headers: {
        authorization: 'Bearer ' + token, accept: 'application/vnd.github+json', 'x-github-api-version': '2022-11-28',
        'user-agent': '560-Static-Deploy/1.0', ...(body ? { 'content-type': 'application/json' } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
    });
  } catch {
    throw body ? createUnknown() : unavailable();
  }
}

function statusError(response: Response, fallback = unavailable()) {
  if (response.status === 429 || (response.status === 403 && response.headers.get('x-ratelimit-remaining') === '0')) {
    return new ApiError(429, 'GITHUB_ARCHIVE_RATE_LIMITED', 'GitHub 请求达到速率限制，请稍后重试');
  }
  if (response.status === 401 || response.status === 403) return notAuthorized();
  return fallback;
}

async function readJson(response: Response): Promise<unknown> {
  if (!response.body) throw unavailable();
  try {
    const chunks: Buffer[] = [];
    let bytes = 0;
    for await (const chunk of response.body as unknown as AsyncIterable<Uint8Array>) {
      bytes += chunk.length;
      if (bytes > 256 * 1024) throw unavailable();
      chunks.push(Buffer.from(chunk));
    }
    return JSON.parse(Buffer.concat(chunks, bytes).toString('utf8'));
  } catch {
    throw unavailable();
  }
}

async function readRepository(destination: Destination, token: string) {
  const response = await request(repoPath(destination), token);
  if (response.status === 404) return undefined;
  if (!response.ok) throw statusError(response);
  const data = remoteRepo.safeParse(await readJson(response));
  if (!data.success) throw unavailable();
  return data.data;
}

function confirmRepository(remote: z.infer<typeof remoteRepo>, expected: Destination, id?: number, marker?: string, ownerType?: CreateInput['ownerType']): Repository {
  const visibility = expected.visibility === 'PRIVATE' ? 'private' : 'public';
  const owned = id !== undefined ? id === remote.id : marker !== undefined && remote.description === archiveDescription(marker);
  if (!owned
    || !sameName(remote.owner.login, expected.owner) || !sameName(remote.name, expected.repository)
    || remote.private !== (visibility === 'private') || (remote.visibility && remote.visibility !== visibility)
    || remote.archived || remote.disabled
    || (ownerType && remote.owner.type && remote.owner.type !== (ownerType === 'ORG' ? 'Organization' : 'User'))) {
    throw repositoryConflict();
  }
  return {
    id: remote.id, owner: remote.owner.login, repository: remote.name, branch: remote.default_branch,
    visibility: expected.visibility, url: gitOrigin + '/' + remote.owner.login + '/' + remote.name,
  };
}

export async function ensureArchiveRepository(input: CreateInput): Promise<Repository> {
  validate(input, input.token, input.marker);
  if ((input.ownerType !== 'USER' && input.ownerType !== 'ORG')
    || (input.repositoryId !== undefined && !repoId.safeParse(input.repositoryId).success)) throw repositoryConflict();
  const ownerPath = input.ownerType === 'ORG' ? '/orgs/' + input.owner : '/user';
  const identityResponse = await request(ownerPath, input.token);
  if (!identityResponse.ok) throw statusError(identityResponse, notAuthorized());
  const identity = z.object({ login: ownerName }).safeParse(await readJson(identityResponse));
  if (!identity.success || !sameName(identity.data.login, input.owner)) throw repositoryConflict();

  const existing = await readRepository(input, input.token);
  if (existing) return confirmRepository(existing, input, input.repositoryId, input.marker, input.ownerType);
  if (input.repositoryId !== undefined) throw repositoryConflict();
  if (!input.beforeWrite) throw writeGuardError();
  await input.beforeWrite();

  let definite: ApiError | undefined;
  try {
    const response = await request(ownerPath + '/repos', input.token, {
      name: input.repository, private: input.visibility === 'PRIVATE', auto_init: false, description: archiveDescription(input.marker),
    });
    if (response.status === 201) {
      const created = remoteRepo.safeParse(await readJson(response));
      if (created.success) return confirmRepository(created.data, input, undefined, input.marker, input.ownerType);
    } else if ([400, 401, 403, 404, 409, 422, 429].includes(response.status)) {
      definite = statusError(response, response.status === 404 ? notAuthorized() : repositoryConflict());
    }
  } catch { /* A create response can be lost after the write. Read the exact marker before reporting it. */ }
  let observed;
  try { observed = await readRepository(input, input.token); } catch { throw definite ?? createUnknown(); }
  if (observed) return confirmRepository(observed, input, undefined, input.marker, input.ownerType);
  throw definite ?? createUnknown();
}

const childEnvAllowlist = ['PATH', 'PATHEXT', 'SystemRoot', 'SYSTEMROOT', 'windir', 'WINDIR', 'ComSpec', 'COMSPEC', 'TEMP', 'TMP', 'TMPDIR'] as const;

function archiveGit(root: string, cwd: string, token: string) {
  const base: NodeJS.ProcessEnv = {};
  for (const key of childEnvAllowlist) if (process.env[key]) base[key] = process.env[key];
  Object.assign(base, {
    HOME: root, USERPROFILE: root, XDG_CONFIG_HOME: root, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: join(root, 'empty-config'),
    GIT_ATTR_NOSYSTEM: '1', GIT_TEMPLATE_DIR: join(root, 'empty-hooks'), GIT_TERMINAL_PROMPT: '0', GIT_PROTOCOL_FROM_USER: '0',
    GIT_NO_LAZY_FETCH: '1', GIT_NO_REPLACE_OBJECTS: '1',
    GIT_AUTHOR_NAME: '560 Static Deploy', GIT_AUTHOR_EMAIL: 'archive@560.invalid',
    GIT_COMMITTER_NAME: '560 Static Deploy', GIT_COMMITTER_EMAIL: 'archive@560.invalid',
  });
  const settings: Record<string, string> = {
    'protocol.allow': 'never', 'protocol.https.allow': 'always', 'core.hooksPath': join(root, 'empty-hooks'),
    'core.attributesFile': join(root, 'empty-config'), 'core.autocrlf': 'false', 'core.fileMode': 'false',
    'credential.helper': '', 'credential.interactive': 'false', 'http.followRedirects': 'false',
    'http.sslVerify': 'true', 'http.lowSpeedLimit': '1024', 'http.lowSpeedTime': '25', 'http.maxRequests': '1',
    'commit.gpgSign': 'false', 'gc.auto': '0', 'maintenance.auto': 'false', 'pack.threads': '1', 'pack.windowMemory': '32m',
  };
  return (args: string[], options: { network?: boolean; message?: string } = {}) => {
    const config = Object.entries(settings);
    if (options.network) config.push(['http.https://github.com/.extraHeader',
      'Authorization: Basic ' + Buffer.from('x-access-token:' + token).toString('base64')]);
    const env: NodeJS.ProcessEnv = { ...base, GIT_CONFIG_COUNT: String(config.length) };
    for (const [index, [key, value]] of config.entries()) {
      env['GIT_CONFIG_KEY_' + index] = key;
      env['GIT_CONFIG_VALUE_' + index] = value;
    }
    return new Promise<{ stdout: string; ok: boolean }>(resolve => {
      const child = execFile('git', args, {
        cwd, env, encoding: 'utf8', shell: false, windowsHide: true,
        timeout: options.network ? 90000 : 45000, maxBuffer: 128 * 1024,
      }, (error, stdout) => resolve({ stdout, ok: !error }));
      child.stdin?.on('error', () => undefined);
      child.stdin?.end(options.message);
    });
  };
}

async function stageSnapshot(source: string, destination: string) {
  const paths = new Map<string, { canonical: string; directory: boolean }>();
  let files = 0;
  let bytes = 0;
  let entry = false;
  async function copy(from: string, to: string, prefix: string) {
    const dir = await lstat(from);
    if (!dir.isDirectory() || dir.isSymbolicLink()) throw new InvalidArtifact('静态目录无效');
    await mkdir(to, { mode: 0o700 });
    for (const child of await readdir(from, { withFileTypes: true })) {
      const path = prefix + child.name;
      const canonical = normalizeAssetPath(path, child.isDirectory());
      if (canonical !== path || child.isSymbolicLink()) throw new InvalidArtifact('静态文件路径无效');
      registerAssetPath(paths, canonical, child.isDirectory());
      const childSource = join(from, child.name);
      const childTarget = join(to, child.name);
      if (child.isDirectory()) await copy(childSource, childTarget, canonical + '/');
      else {
        const stat = await lstat(childSource);
        if (!stat.isFile() || stat.isSymbolicLink() || ++files > limits.count || stat.size > limits.single || (bytes += stat.size) > limits.total) {
          throw new InvalidArtifact('静态文件超出归档限制或包含非普通文件');
        }
        const result = await copyBounded(createReadStream(childSource), childTarget, stat.size);
        if (result.size !== stat.size) throw new InvalidArtifact('静态文件在归档时变更');
        if (path === 'index.html' && stat.size > 0) entry = true;
      }
    }
  }
  try { await copy(source, destination, ''); } catch {
    throw new ApiError(400, 'GITHUB_ARCHIVE_ARTIFACT_INVALID', '静态产物未通过 GitHub 归档校验');
  }
  if (!entry) throw new ApiError(400, 'GITHUB_ARCHIVE_ARTIFACT_INVALID', '静态产物缺少有效的 index.html');
}

type ArchiveGit = ReturnType<typeof archiveGit>;

export async function verifyArchiveGit(directory: string) {
  if (!(await archiveGit(directory, directory, '')(['--version'])).ok) {
    throw new ApiError(503, 'GITHUB_ARCHIVE_GIT_UNAVAILABLE', '请在 API 服务环境安装 Git 后再存档');
  }
}

async function gitOutput(git: ArchiveGit, args: string[], options?: { network?: boolean; message?: string }) {
  const result = await git(args, options);
  if (!result.ok) throw new ApiError(502, 'GITHUB_ARCHIVE_GIT_UNAVAILABLE', 'Git 无法完成归档准备或读取远程仓库');
  return result.stdout.trim();
}

async function readRefs(git: ArchiveGit, url: string) {
  const output = await gitOutput(git, ['ls-remote', '--refs', '--', url], { network: true });
  const refs = new Map<string, string>();
  for (const line of output ? output.split(/\r?\n/) : []) {
    const match = /^([0-9a-f]{40})\t(refs\/[^\s]+)$/.exec(line);
    if (!match || refs.has(match[2])) throw unavailable();
    refs.set(match[2], match[1]);
  }
  return refs;
}

async function verifyTrackedRepository(input: PushInput) {
  const tracking = input.repository;
  const remote = await readRepository(tracking, input.token);
  if (!remote) throw repositoryConflict();
  const confirmed = confirmRepository(remote, tracking, tracking.id);
  if (confirmed.branch !== tracking.branch) throw branchConflict();
  if (remote.permissions?.push === false) throw notAuthorized();
  return confirmed;
}

async function matchesOperation(input: PushInput, head: string, tree: string) {
  const response = await request(repoPath(input.repository) + '/git/commits/' + head, input.token);
  if (!response.ok) throw statusError(response);
  const commit = remoteCommit.safeParse(await readJson(response));
  if (!commit.success || commit.data.sha !== head) throw unavailable();
  const parents = commit.data.parents.map(parent => parent.sha);
  return commit.data.tree.sha === tree && commit.data.message.trimEnd().split(/\r?\n/).at(-1) === trailer(input.marker)
    && parents.length === (input.previousCommit ? 1 : 0) && parents[0] === input.previousCommit;
}

export async function pushArchiveVersion(input: PushInput): Promise<string> {
  const tracking = input.repository;
  validate(tracking, input.token, input.marker);
  if (!repoId.safeParse(tracking.id).success || !branchName.safeParse(tracking.branch).success
    || (input.previousCommit !== undefined && !shaPattern.test(input.previousCommit)) || typeof input.message !== 'string'
    || Buffer.byteLength(input.message) > 4000 || input.message.includes('\0')) throw branchConflict();
  const repository = await verifyTrackedRepository(input);
  const url = repository.url + '.git';
  const ref = 'refs/heads/' + repository.branch;
  const work = await mkdtemp(join(tmpdir(), '560-github-archive-'));
  const site = join(work, 'snapshot');
  try {
    await stageSnapshot(input.directory, site);
    await mkdir(join(work, 'empty-hooks'), { mode: 0o700 });
    await writeFile(join(work, 'empty-config'), '', { mode: 0o600, flag: 'wx' });
    const git = archiveGit(work, site, input.token);
    await gitOutput(git, ['init', '--quiet', '--object-format=sha1']);
    await gitOutput(git, ['--literal-pathspecs', 'add', '--force', '--all', '--', '.']);
    const tree = await gitOutput(git, ['write-tree']);
    if (!shaPattern.test(tree)) throw unavailable();
    const refs = await readRefs(git, url);
    const head = refs.get(ref);
    if (head && head !== input.previousCommit) {
      let confirmed;
      try { confirmed = await matchesOperation(input, head, tree); } catch { throw pushUnknown(); }
      if (confirmed) return head;
      throw branchConflict();
    }
    if (head !== input.previousCommit || (!head && refs.size)) throw branchConflict();
    if (head) {
      await gitOutput(git, ['fetch', '--quiet', '--no-tags', '--no-recurse-submodules', '--no-write-fetch-head',
        '--depth=1', '--filter=tree:0', '--', url, ref + ':refs/archive/base'], { network: true });
      if (await gitOutput(git, ['rev-parse', '--verify', 'refs/archive/base']) !== head) throw branchConflict();
    }
    const message = input.message.trimEnd() + '\n\n' + trailer(input.marker) + '\n';
    const commit = await gitOutput(git, ['commit-tree', tree, ...(head ? ['-p', head] : [])], { message });
    if (!shaPattern.test(commit)) throw unavailable();
    const commitObject = await gitOutput(git, ['cat-file', '-p', commit]);
    const [commitHeaders] = commitObject.split(/\r?\n\r?\n/, 1);
    const headers = commitHeaders.split(/\r?\n/);
    const parents = headers.filter(header => header.startsWith('parent '));
    if (headers[0] !== 'tree ' + tree || parents.length !== (head ? 1 : 0) ||
      (head && parents[0] !== 'parent ' + head)) throw branchConflict();
    await verifyTrackedRepository(input);
    if (!input.beforeWrite) throw writeGuardError();
    await input.beforeWrite();

    // The candidate is a direct child of the exact advertised ref, or a root commit for an empty repository.
    // The explicit lease adds an atomic comparison without permitting any history rewrite.
    const sent = await git(['push', '--porcelain', '--no-follow-tags', '--no-verify',
      '--force-with-lease=' + ref + ':' + (head ?? ''), '--', url, commit + ':' + ref], { network: true });
    const rejected = !sent.ok && sent.stdout.split(/\r?\n/).some(line => {
      const [flag, destination, info] = line.split('\t');
      return flag === '!' && destination?.endsWith(':' + ref) && /^\[(?:remote )?rejected\]/.test(info ?? '');
    });
    try {
      await verifyTrackedRepository(input);
      const observed = (await readRefs(git, url)).get(ref);
      if (observed === commit || (observed && observed !== head && await matchesOperation(input, observed, tree))) return observed;
    } catch { /* The push may already have succeeded. Its acknowledgement alone is insufficient. */ }
    if (rejected) throw branchConflict();
    throw pushUnknown();
  } finally {
    await rm(work, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 }).catch(() => undefined);
  }
}
