import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { test } from 'vitest';

test('exposes tools over stdio and keeps uploads inside the approved root', async () => {
  const root = await mkdtemp(join(tmpdir(), '560-mcp-'));
  const token = 'test-scope-only';
  const requests: string[] = [];
  const server = createServer((request, response) => {
    const authorized = request.headers.authorization === `Bearer ${token}` && request.headers['x-workspace-id'] === 'workspace';
    if (authorized && request.url) requests.push(request.url);
    response.writeHead(authorized ? 200 : 401, { 'content-type': 'application/json' });
    response.end(JSON.stringify({ items: [{ id: 'project' }] }));
  });
  const client = new Client({ name: '560-test', version: '1.0.0' });
  let transport: StdioClientTransport | undefined;
  try {
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('Expected TCP listener.');
    transport = new StdioClientTransport({
      command: process.execPath,
      args: [fileURLToPath(new URL('../src/main.ts', import.meta.url))],
      env: {
        DEPLOY560_ORIGIN: `http://127.0.0.1:${address.port}`, DEPLOY560_WORKSPACE: 'workspace',
        DEPLOY560_TOKEN: token, DEPLOY560_UPLOAD_ROOT: root,
      },
      stderr: 'pipe',
    });
    await client.connect(transport);
    const { tools } = await client.listTools();
    assert.ok(tools.some(tool => tool.name === 'upload_static_site' && tool.inputSchema.required?.includes('path')));
    assert.ok(tools.some(tool => tool.name === 'deploy_version'));
    const listed = await client.callTool({ name: 'list_projects', arguments: {} });
    assert.deepEqual(listed.structuredContent, { items: [{ id: 'project' }] });
    const rejected = await client.callTool({ name: 'upload_static_site', arguments: { path: '../private.html' } });
    assert.equal(rejected.isError, true);
    assert.deepEqual(requests, ['/api/v1/projects']);
  } finally {
    await transport?.close();
    await new Promise<void>(resolve => server.close(() => resolve()));
    await rm(root, { recursive: true, force: true });
  }
}, 20_000);
