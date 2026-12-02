import assert from 'node:assert/strict';
import { test } from 'vitest';
import { DeployClient } from '../src/client.ts';

test('puts a presigned upload without sending the workspace credentials', async () => {
  const calls: { url: string; options?: RequestInit }[] = [];
  const replies = [
    Response.json({ id: 'upload', uploadUrl: 'https://bucket.example/upload?signature=secret' }),
    new Response(null, { status: 200 }),
    Response.json({ id: 'artifact' }),
  ];
  const client = new DeployClient({
    origin: 'https://deploy.example', token: 'secret-token', workspaceId: 'workspace',
    fetch: async (input, options) => {
      calls.push({ url: String(input), options });
      return replies.shift()!;
    },
  });

  assert.deepEqual(await client.upload('index.html', new Uint8Array([1, 2])), { id: 'artifact' });
  assert.equal(calls[0]?.url, 'https://deploy.example/api/v1/uploads');
  assert.equal(new Headers(calls[0]?.options?.headers).get('authorization'), 'Bearer secret-token');
  assert.equal(new Headers(calls[1]?.options?.headers).get('authorization'), null);
  assert.equal(new Headers(calls[1]?.options?.headers).get('x-workspace-id'), null);
  assert.equal(calls[1]?.options?.redirect, 'error');
  assert.equal(calls[2]?.url, 'https://deploy.example/api/v1/uploads/upload/complete');
});

test('rejects insecure remote origins and redacts a token echoed in an API error', async () => {
  assert.throws(() => new DeployClient({
    origin: 'http://deploy.example', token: 'known-secret', workspaceId: 'workspace',
  }), /HTTPS|loopback/);
  const client = new DeployClient({
    origin: 'http://127.0.0.1:4000', token: 'known-secret', workspaceId: 'workspace',
    fetch: async () => Response.json({ message: 'hidden: known-secret', code: 'BAD_INPUT' }, { status: 400 }),
  });
  await assert.rejects(client.listProjects(), { message: 'hidden: [redacted]', code: 'BAD_INPUT' });
});

test('sends the selected ZIP root only on completion and authorizes the local byte upload', async () => {
  const requests: RequestInit[] = [];
  const replies = [
    Response.json({ id: 'upload', uploadUrl: '/api/v1/uploads/upload/content' }),
    new Response(null, { status: 204 }),
    Response.json({ id: 'artifact' }),
  ];
  const client = new DeployClient({
    origin: 'http://localhost:4000', token: 'scope-token', workspaceId: 'workspace',
    fetch: async (_input, options) => {
      requests.push(options!);
      return replies.shift()!;
    },
  });
  await client.upload('site.zip', new Uint8Array([1, 2, 3]), 'dist');
  assert.deepEqual(JSON.parse(String(requests[0]?.body)), { filename: 'site.zip', size: 3 });
  assert.equal(requests[1]?.method, 'PUT');
  assert.equal(new Headers(requests[1]?.headers).get('authorization'), 'Bearer scope-token');
  assert.deepEqual(JSON.parse(String(requests[2]?.body)), { root: 'dist' });
});
