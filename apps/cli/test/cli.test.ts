import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'vitest';

const entry = fileURLToPath(new URL('../bin/560deploy.mjs', import.meta.url));
const token = 'test-scope-only';

function invoke(args: string[], env: NodeJS.ProcessEnv, cwd: string, input?: string) {
  return new Promise<{ code: number | null; stdout: string; stderr: string }>((resolve, reject) => {
    const child = spawn(process.execPath, [entry, ...args], { env, cwd, windowsHide: true });
    let stdout = '';
    let stderr = '';
    child.stdout.setEncoding('utf8').on('data', (chunk: string) => { stdout += chunk; });
    child.stderr.setEncoding('utf8').on('data', (chunk: string) => { stderr += chunk; });
    child.once('error', reject);
    child.once('close', (code) => resolve({ code, stdout, stderr }));
    child.stdin.end(input);
  });
}

test('logs in through stdin and uses the saved token with a workspace header', async () => {
  const root = await mkdtemp(join(tmpdir(), '560-cli-'));
  const requests: string[] = [];
  const server = createServer((request, response) => {
    const authorized = request.headers.authorization === `Bearer ${token}` && request.headers['x-workspace-id'] === 'workspace';
    if (authorized && request.url) requests.push(request.url);
    response.writeHead(authorized ? 200 : 401, { 'content-type': 'application/json' });
    response.end(JSON.stringify(request.url?.endsWith('projects')
      ? { items: [{ id: 'project' }] } : { workspaces: [{ id: 'workspace' }] }));
  });
  try {
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('Expected TCP listener.');
    const origin = `http://127.0.0.1:${address.port}`;
    const env: NodeJS.ProcessEnv = { ...process.env, DEPLOY560_TOKEN: '', DEPLOY560_ORIGIN: '', DEPLOY560_WORKSPACE: '',
      LOCALAPPDATA: root, XDG_CONFIG_HOME: root };
    const login = await invoke(['login', '--origin', origin, '--workspace', 'workspace', '--token-stdin', '--json'], env, root, token);
    assert.equal(login.code, 0, login.stderr);
    assert.equal(login.stdout.includes(token), false);
    if (process.platform === 'win32') {
      assert.equal((await readFile(join(root, '560deploy', 'credentials.json'), 'utf8')).includes(token), false);
    }
    const listed = await invoke(['projects', 'list', '--json'], env, root);
    assert.equal(listed.code, 0, listed.stderr);
    assert.deepEqual(JSON.parse(listed.stdout), { items: [{ id: 'project' }] });
    assert.deepEqual(requests, ['/api/v1/auth/session', '/api/v1/projects']);
  } finally {
    await new Promise<void>(resolve => server.close(() => resolve()));
    await rm(root, { recursive: true, force: true });
  }
}, 20_000);

test('waits for ongoing reconciliation and returns the verified URL', async () => {
  const root = await mkdtemp(join(tmpdir(), '560-cli-deploy-'));
  let calls = 0;
  const server = createServer((request, response) => {
    response.setHeader('content-type', 'application/json');
    if (request.method === 'POST') {
      assert.equal(request.url, '/api/v1/projects/project/deployments');
      assert.equal(request.headers['idempotency-key'], 'stable-key');
      response.end(JSON.stringify({ id: 'batch', status: 'RUNNING', deployments: [{ id: 'deployment', status: 'UNKNOWN', finishedAt: null }] }));
    } else {
      assert.equal(request.url, '/api/v1/deployments/deployment');
      calls++;
      response.end(JSON.stringify({ id: 'deployment', status: 'SUCCESS', url: 'https://site.example.test' }));
    }
  });
  try {
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('Expected TCP listener.');
    const result = await invoke(['deploy', '--project', 'project', '--version', 'version', '--target', 'target',
      '--idempotency-key', 'stable-key', '--wait', '--json'], {
      ...process.env, DEPLOY560_ORIGIN: `http://127.0.0.1:${address.port}`, DEPLOY560_WORKSPACE: 'workspace',
      DEPLOY560_TOKEN: token,
    }, root);
    assert.equal(result.code, 0, result.stderr);
    assert.equal(calls, 1);
    assert.equal(JSON.parse(result.stdout).deployments[0].url, 'https://site.example.test');
  } finally {
    await new Promise<void>(resolve => server.close(() => resolve()));
    await rm(root, { recursive: true, force: true });
  }
}, 15_000);
