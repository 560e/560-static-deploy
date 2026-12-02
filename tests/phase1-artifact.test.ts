import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { test } from 'vitest';
import { LocalStorage } from '../packages/storage/src/index.ts';
import { normalizeAssetPath, prepareArtifact, registerAssetPath } from '../packages/validation/src/index.ts';

test('preserves single HTML bytes and assigns the canonical entrypoint', async () => {
  const path = await mkdtemp(join(tmpdir(), '560-artifact-'));
  try {
    const storage = new LocalStorage(join(path, 'files'));
    const raw = Buffer.from('<!doctype html><title>中文</title>');
    await storage.put('test/original', Readable.from([raw]));
    const dir = join(path, 'normalized');
    await mkdir(dir);
    const result = await prepareArtifact(await storage.get('test/original'), 'example.html', dir);
    assert.equal(result.entrypoint, 'index.html');
    assert.equal(result.totalBytes, raw.length);
    assert.deepEqual(await readFile(join(dir, 'index.html')), raw);
  } finally {
    await rm(path, { recursive: true, force: true });
  }
});

test('rejects unsafe and dynamic asset names', () => {
  for (const invalid of ['../index.html', 'x\\evil.js', '.env.local', 'functions/a.js', 'index.php', 'NUL.css']) {
    assert.throws(() => normalizeAssetPath(invalid), invalid);
  }
  assert.equal(normalizeAssetPath('图片/示例.png'), '图片/示例.png');
});

test('requires consistent spelling for shared archive directory paths', () => {
  const paths = new Map();
  registerAssetPath(paths, 'Images/hero.png', false);
  registerAssetPath(paths, 'Images/logo.png', false);
  assert.throws(() => registerAssetPath(paths, 'images/other.png', false));
  assert.throws(() => registerAssetPath(paths, 'Images', false));
});
