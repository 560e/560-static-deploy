import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { afterEach, expect, test, vi } from 'vitest';
import { ensureArchiveRepository, pushArchiveVersion } from './github-archive-remote.ts';

const { execFile: originalExec } = await vi.importActual<typeof import('node:child_process')>('node:child_process');
const git = promisify(originalExec);
const transport = vi.hoisted(() => ({
  localRemote: '',
  ambiguousPush: false,
  calls: [] as { args: string[]; env?: NodeJS.ProcessEnv }[],
}));
vi.mock('node:child_process', async importOriginal => {
  const original = await importOriginal<typeof import('node:child_process')>();
  return {
    ...original,
    execFile: (file: string, args: string[], options: { env?: NodeJS.ProcessEnv }, callback: (error: Error | null, stdout: string, stderr: string) => void) => {
      transport.calls.push({ args, env: options.env });
      const remoteUrl = 'https://github.com/example/site-archive.git';
      const remote = args.some(arg => arg.toLowerCase() === remoteUrl);
      const fixtureArgs = args.map(arg => arg.toLowerCase() === remoteUrl ? transport.localRemote : arg);
      if (remote) fixtureArgs.unshift('-c', 'protocol.file.allow=always');
      return original.execFile(file, fixtureArgs, options, (error, stdout, stderr) => {
        if (!error && args.includes('push') && transport.ambiguousPush) {
          transport.ambiguousPush = false;
          callback(new Error('simulated transport disconnect after the reference update'), '', '');
        } else callback(error, stdout, stderr);
      });
    },
  };
});

const input = {
  owner: 'example', ownerType: 'USER' as const, repository: 'site-archive', visibility: 'PRIVATE' as const,
  marker: 'creation-marker', token: 'fixture-token',
};
const description = '560 Static Deploy archive [560-archive-store:creation-marker]';
const remoteData = {
  id: 123, name: input.repository, owner: { login: 'Example', type: 'User' },
  default_branch: 'main', visibility: 'private', private: true, description,
};
const archive = { id: 123, owner: 'Example', repository: input.repository, branch: 'main', visibility: input.visibility, url: 'https://github.com/Example/site-archive' };
const json = (value: unknown, status = 200) => Response.json(value, { status });

afterEach(() => {
  vi.unstubAllGlobals();
  transport.localRemote = '';
  transport.ambiguousPush = false;
  transport.calls = [];
});

test('a personal GitHub archive is created once, with no initial source or redirect', async () => {
  const fetch = vi.fn<typeof globalThis.fetch>()
    .mockResolvedValueOnce(json({ login: 'Example' }))
    .mockResolvedValueOnce(json({}, 404))
    .mockResolvedValueOnce(json({ ...remoteData, html_url: 'https://example.invalid/untrusted' }, 201));
  vi.stubGlobal('fetch', fetch);
  const beforeWrite = vi.fn(async () => { expect(fetch).toHaveBeenCalledTimes(2); });
  await expect(ensureArchiveRepository({ ...input, beforeWrite })).resolves.toEqual(archive);
  expect(fetch.mock.calls.map(([url]) => String(url))).toEqual([
    'https://api.github.com/user',
    'https://api.github.com/repos/example/site-archive',
    'https://api.github.com/user/repos',
  ]);
  expect(fetch.mock.calls[2][1]).toMatchObject({
    method: 'POST', redirect: 'error', headers: { authorization: 'Bearer fixture-token' },
  });
  expect(JSON.parse(fetch.mock.calls[2][1]!.body as string)).toMatchObject({
    name: input.repository, private: true, auto_init: false, description,
  });
  expect(beforeWrite).toHaveBeenCalledOnce();
});

test('a pre-existing repository needs the stored ID or the exact creation marker', async () => {
  const fetch = vi.fn<typeof globalThis.fetch>()
    .mockResolvedValueOnce(json({ login: 'Example' }))
    .mockResolvedValueOnce(json({ ...remoteData, description: description + ' other text' }));
  vi.stubGlobal('fetch', fetch);
  const beforeWrite = vi.fn(async () => {});
  await expect(ensureArchiveRepository({ ...input, beforeWrite })).rejects.toMatchObject({ code: 'GITHUB_ARCHIVE_REPOSITORY_CONFLICT' });
  expect(fetch).toHaveBeenCalledTimes(2);
  expect(beforeWrite).not.toHaveBeenCalled();
});

test('an ambiguous repository create reconciles exact ownership and does not replay', async () => {
  const fetch = vi.fn<typeof globalThis.fetch>()
    .mockResolvedValueOnce(json({ login: 'Example' }))
    .mockResolvedValueOnce(json({}, 404))
    .mockRejectedValueOnce(new Error('disconnect including fixture-token'))
    .mockResolvedValueOnce(json(remoteData));
  vi.stubGlobal('fetch', fetch);
  await expect(ensureArchiveRepository({ ...input, beforeWrite: async () => {} })).resolves.toEqual(archive);
  expect(fetch.mock.calls.filter(([, options]) => options?.method === 'POST')).toHaveLength(1);
});

test('an unconfirmed repository write keeps its uncertainty code and hides API error details', async () => {
  const fetch = vi.fn<typeof globalThis.fetch>()
    .mockResolvedValueOnce(json({ login: 'Example' }))
    .mockResolvedValueOnce(json({}, 404))
    .mockRejectedValueOnce(new Error('disconnect including fixture-token'))
    .mockResolvedValueOnce(json({}, 404));
  vi.stubGlobal('fetch', fetch);
  const error: unknown = await ensureArchiveRepository({ ...input, beforeWrite: async () => {} }).catch(error => error);
  expect(error).toMatchObject({ code: 'GITHUB_ARCHIVE_CREATE_UNKNOWN' });
  expect(String(error)).not.toContain(input.token);
  expect(fetch.mock.calls.filter(([, options]) => options?.method === 'POST')).toHaveLength(1);
});

test('a denied workspace reservation prevents the GitHub create write', async () => {
  const fetch = vi.fn<typeof globalThis.fetch>()
    .mockResolvedValueOnce(json({ login: 'Example' }))
    .mockResolvedValueOnce(json({}, 404));
  vi.stubGlobal('fetch', fetch);
  const denied = new Error('reservation lost');
  await expect(ensureArchiveRepository({ ...input, beforeWrite: async () => { throw denied; } })).rejects.toBe(denied);
  expect(fetch.mock.calls.every(([, options]) => options?.method === 'GET')).toBe(true);
});

test('a previously known repository ID never authorizes a replacement repository', async () => {
  const fetch = vi.fn<typeof globalThis.fetch>()
    .mockResolvedValueOnce(json({ login: 'Example' }))
    .mockResolvedValueOnce(json({ ...remoteData, id: 321 }));
  vi.stubGlobal('fetch', fetch);
  await expect(ensureArchiveRepository({ ...input, repositoryId: 123 }))
    .rejects.toMatchObject({ code: 'GITHUB_ARCHIVE_REPOSITORY_CONFLICT' });
  expect(fetch).toHaveBeenCalledTimes(2);
});

test('native Git archives only static files, grows history, and recovers an ambiguous push', async () => {
  const root = await mkdtemp(join(tmpdir(), '560-github-archive-test-'));
  try {
    const bare = join(root, 'remote.git');
    const site = join(root, 'site');
    const local = async (...args: string[]) => (await git('git', ['--git-dir', bare, ...args], { cwd: root })).stdout.trim();
    await git('git', ['init', '--bare', '--initial-branch=main', bare]);
    await local('config', 'uploadpack.allowFilter', 'true');
    await local('config', 'uploadpack.allowAnySHA1InWant', 'true');
    transport.localRemote = bare;
    await mkdir(site);
    await writeFile(join(site, 'index.html'), '<h1>first</h1>');
    vi.stubGlobal('fetch', vi.fn<typeof globalThis.fetch>(async url => {
      const path = new URL(String(url)).pathname;
      if (path === '/repos/Example/site-archive') return json(remoteData);
      const sha = path.split('/').at(-1)!;
      const tree = await local('show', '-s', '--format=%T', sha);
      const parents = (await local('show', '-s', '--format=%P', sha)).split(' ').filter(Boolean).map(sha => ({ sha }));
      return json({ sha, tree: { sha: tree }, parents, message: await local('show', '-s', '--format=%B', sha) });
    }));
    const beforeWrite = vi.fn(async () => {});
    const version = { repository: archive, token: input.token, directory: site, message: 'Archive version one', marker: 'archive-one', beforeWrite };
    const first = await pushArchiveVersion(version);
    expect(await local('show', first + ':index.html')).toBe('<h1>first</h1>');
    expect(await local('ls-tree', '--name-only', first)).toBe('index.html');
    await writeFile(join(site, 'index.html'), '<h1>second</h1>');
    transport.ambiguousPush = true;
    const secondVersion = { ...version, previousCommit: first, marker: 'archive-two' };
    const second = await pushArchiveVersion(secondVersion);
    expect(await local('show', '-s', '--format=%P', second)).toBe(first);
    expect(await local('show', second + ':index.html')).toBe('<h1>second</h1>');
    await expect(pushArchiveVersion(secondVersion)).resolves.toBe(second);
    await expect(pushArchiveVersion({ ...secondVersion, marker: 'unrelated-operation' }))
      .rejects.toMatchObject({ code: 'GITHUB_ARCHIVE_BRANCH_CONFLICT' });
    await writeFile(join(site, 'index.html'), '<h1>third</h1>');
    // An exact operation trailer cannot recover a commit whose tree differs from the requested snapshot.
    await expect(pushArchiveVersion(secondVersion)).rejects.toMatchObject({ code: 'GITHUB_ARCHIVE_BRANCH_CONFLICT' });
    const writes = transport.calls.filter(call => call.args.includes('push'));
    expect(writes).toHaveLength(2);
    expect(writes[0].args).toContain('--force-with-lease=refs/heads/main:');
    expect(writes[1].args).toContain('--force-with-lease=refs/heads/main:' + first);
    expect(beforeWrite).toHaveBeenCalledTimes(2);
    expect(JSON.stringify(transport.calls.map(({ args }) => args))).not.toContain(input.token);
    const rewind = async () => { await local('update-ref', 'refs/heads/main', first, second); };
    await expect(pushArchiveVersion({ ...version, marker: 'archive-three', previousCommit: second, beforeWrite: rewind }))
      .rejects.toMatchObject({ code: 'GITHUB_ARCHIVE_BRANCH_CONFLICT' });
    expect(await local('rev-parse', 'refs/heads/main')).toBe(first);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}, 30000);
