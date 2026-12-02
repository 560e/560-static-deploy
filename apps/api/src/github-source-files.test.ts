import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { crc32 } from 'node:zlib';
import { afterEach, expect, test, vi } from 'vitest';
import { prepareGitHubArchive } from '@560/validation';
import { downloadGitHubArchive, resolveGitHubCommit } from './github-source-files.ts';

const commit = '7fd1a60b01f91b314f59955a4e4d4e80d8edf11d';
const repository = { owner: 'octocat', repository: 'hello-world', ref: 'release/test' };
afterEach(() => vi.unstubAllGlobals());

test('GitHub downloads by the resolved commit and keeps credentials off the codeload request', async () => {
  const archive = new URL('https://codeload.github.com/octocat/Hello-World/legacy.zip/' + commit + '?token=temporary-link-token');
  const transport = vi.fn<typeof fetch>()
    .mockResolvedValueOnce(new Response(commit))
    .mockResolvedValueOnce(new Response(null, { status: 302, headers: { location: archive.href } }))
    .mockResolvedValueOnce(new Response('fake-zip', { headers: { 'content-length': '8' } }));
  vi.stubGlobal('fetch', transport);
  const directory = await mkdtemp(join(tmpdir(), '560-github-test-'));
  try {
    const sha = await resolveGitHubCommit(repository, 'test-private-token');
    await downloadGitHubArchive(repository, sha, 'test-private-token', join(directory, 'original.zip'));
    expect(await readFile(join(directory, 'original.zip'), 'utf8')).toBe('fake-zip');
    expect(transport.mock.calls.map(([url]) => String(url))).toEqual([
      'https://api.github.com/repos/octocat/hello-world/commits/release%2Ftest',
      'https://api.github.com/repos/octocat/hello-world/zipball/' + commit,
      archive.href,
    ]);
    for (const [, request] of transport.mock.calls.slice(0, 2)) {
      expect(new Headers(request?.headers).get('authorization')).toBe('Bearer test-private-token');
    }
    expect(new Headers(transport.mock.calls[2][1]?.headers).get('authorization')).toBeNull();
    expect(transport.mock.calls[2][1]?.redirect).toBe('error');
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test.each([
  'https://codeload.github.com.example.org/octocat/hello-world/legacy.zip/' + commit,
  'https://codeload.github.com/octocat/another/legacy.zip/' + commit,
  'https://codeload.github.com/octocat/hello-world/legacy.zip/main',
])('GitHub rejects an unexpected archive redirect %s', async url => {
  const transport = vi.fn<typeof fetch>().mockResolvedValueOnce(new Response(null, { status: 302, headers: { location: url } }));
  vi.stubGlobal('fetch', transport);
  await expect(downloadGitHubArchive(repository, commit, 'test-private-token', '/unused')).rejects.toMatchObject({ code: 'GITHUB_ARCHIVE_UNAVAILABLE' });
  expect(transport).toHaveBeenCalledOnce();
});

function zip(files: { path: string; content: string; kind?: number; encrypted?: boolean }[]) {
  const local: Buffer[] = [];
  const central: Buffer[] = [];
  let offset = 0;
  let entriesSize = 0;
  for (const file of files) {
    const path = Buffer.from(file.path);
    const content = Buffer.from(file.content);
    const header = Buffer.alloc(30);
    header.writeUInt32LE(0x04034b50, 0);
    header.writeUInt16LE(20, 4);
    header.writeUInt16LE(file.encrypted ? 1 : 0, 6);
    header.writeUInt32LE(crc32(content), 14);
    header.writeUInt32LE(content.length, 18);
    header.writeUInt32LE(content.length, 22);
    header.writeUInt16LE(path.length, 26);
    const entry = Buffer.alloc(46);
    entry.writeUInt32LE(0x02014b50, 0);
    entry.writeUInt16LE(0x0314, 4);
    header.copy(entry, 6, 4);
    entry.writeUInt32LE(((file.kind ?? 0o100644) << 16) >>> 0, 38);
    entry.writeUInt32LE(offset, 42);
    local.push(header, path, content);
    central.push(entry, path);
    offset += header.length + path.length + content.length;
    entriesSize += entry.length + path.length;
  }
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(files.length, 8);
  end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(entriesSize, 12);
  end.writeUInt32LE(offset, 16);
  return Readable.from([Buffer.concat([...local, ...central, end])]);
}

test('GitHub selects only the requested static directory beneath its archive wrapper', async () => {
  const directory = await mkdtemp(join(tmpdir(), '560-github-fixture-'));
  try {
    const manifest = await prepareGitHubArchive(zip([
      { path: 'owner-repo-hash/package.json', content: '{"scripts":{"build":"untrusted"}}' },
      { path: 'owner-repo-hash/.github/workflows/example.yml', content: 'untrusted' },
      { path: 'owner-repo-hash/dist/index.html', content: '<h1>exact source</h1>' },
      { path: 'owner-repo-hash/dist/assets/style.css', content: 'h1 {}' },
      { path: 'owner-repo-hash/other/index.html', content: 'wrong site' },
    ]), directory, 'dist');
    expect(manifest.files.map(file => file.path)).toEqual(['assets/style.css', 'index.html']);
    expect(await readFile(join(directory, 'index.html'), 'utf8')).toBe('<h1>exact source</h1>');
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test('root GitHub Pages archives ignore repository metadata without publishing it', async () => {
  const directory = await mkdtemp(join(tmpdir(), '560-github-fixture-'));
  try {
    const manifest = await prepareGitHubArchive(zip([
      { path: 'owner-repo-hash/.gitignore', content: 'tmp.txt' },
      { path: 'owner-repo-hash/.nojekyll', content: '' },
      { path: 'owner-repo-hash/.github/workflows/example.yml', content: 'untrusted' },
      { path: 'owner-repo-hash/index.html', content: '<h1>site</h1>' },
    ]), directory, '.');
    expect(manifest.files.map(file => file.path)).toEqual(['index.html']);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test.each([
  { path: 'second-wrapper/file.txt', content: 'unrelated root' },
  { path: 'owner-repo-hash/../escape.txt', content: 'traversal' },
  { path: 'owner-repo-hash/outside/symlink.txt', content: 'target', kind: 0o120777 },
  { path: 'owner-repo-hash/outside/secret.txt', content: 'encrypted', encrypted: true },
  { path: 'owner-repo-hash/dist/package.json', content: '{}' },
  { path: 'owner-repo-hash/dist/.env', content: 'secret=example' },
  { path: 'owner-repo-hash/dist/node-functions/api.js', content: 'server entry' },
])('GitHub archive rejects unsafe path or entry $path', async entry => {
  const directory = await mkdtemp(join(tmpdir(), '560-github-fixture-'));
  try {
    await expect(prepareGitHubArchive(zip([
      { path: 'owner-repo-hash/dist/index.html', content: '<h1>site</h1>' }, entry,
    ]), directory, 'dist')).rejects.toThrow();
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
