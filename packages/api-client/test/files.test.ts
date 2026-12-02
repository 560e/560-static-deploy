import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'vitest';
import { readStaticSource } from '../src/files.ts';

test('reads a local HTML file and rejects paths and links outside the configured root', async () => {
  const fixture = await mkdtemp(join(tmpdir(), '560-source-'));
  try {
    const root = join(fixture, 'site');
    const outside = join(fixture, 'site-private');
    await mkdir(root);
    await mkdir(outside);
    await writeFile(join(root, 'index.html'), '<h1>safe</h1>');
    await writeFile(join(outside, 'index.html'), '<h1>private</h1>');
    await symlink(outside, join(root, 'jump'), 'junction');

    const file = await readStaticSource('index.html', root);
    assert.equal(file.filename, 'index.html');
    assert.equal(new TextDecoder().decode(file.bytes), '<h1>safe</h1>');
    await assert.rejects(readStaticSource('../site-private/index.html', root), /root/i);
    await assert.rejects(readStaticSource('jump/index.html', root), /link/i);
    await assert.rejects(readStaticSource('.', root), /link/i);
  } finally {
    await rm(fixture, { recursive: true, force: true });
  }
});
