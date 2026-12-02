import { constants } from 'node:fs';
import { lstat, open, readdir, realpath } from 'node:fs/promises';
import { basename, extname, isAbsolute, join, parse, relative, resolve, sep } from 'node:path';
import { limits, normalizeAssetPath } from '@560/validation';
import { zipSync } from 'fflate';

const zipEpoch = new Date(2000, 0, 1);

function contain(root: string, path: string) {
  const remainder = relative(root, path);
  if (remainder === '..' || remainder.startsWith(`..${sep}`) || isAbsolute(remainder)) {
    throw new Error('Upload path is outside the configured root.');
  }
}

async function noLinks(path: string) {
  const filesystemRoot = parse(path).root;
  let current = filesystemRoot;
  for (const part of path.slice(filesystemRoot.length).split(sep).filter(Boolean)) {
    current = join(current, part);
    if ((await lstat(current)).isSymbolicLink()) throw new Error('Symbolic links and junctions are not allowed.');
  }
}

async function canonicalPath(root: string, path: string) {
  contain(root, path);
  await noLinks(path);
  const actual = await realpath(path);
  contain(root, actual);
  if (relative(path, actual) !== '') throw new Error('The upload path changed while being read.');
  return actual;
}

async function readChecked(path: string, root: string, limit: number) {
  const actual = await canonicalPath(root, path);
  const before = await lstat(actual, { bigint: true });
  if (!before.isFile() || before.nlink !== 1n) throw new Error('Only regular files without links may be packaged.');
  if (before.size > limit) throw new Error('Static file is larger than the upload limit.');
  const file = await open(actual, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
  try {
    const opened = await file.stat({ bigint: true });
    if (!opened.isFile() || opened.dev !== before.dev || opened.ino !== before.ino || opened.nlink !== 1n) {
      throw new Error('A source file changed while being opened.');
    }
    const bytes = new Uint8Array(Number(before.size));
    let used = 0;
    while (used < bytes.length) {
      const { bytesRead } = await file.read(bytes, used, bytes.length - used, used);
      if (bytesRead === 0) throw new Error('A source file changed while being read.');
      used += bytesRead;
    }
    const after = await file.stat({ bigint: true });
    await canonicalPath(root, path);
    if (after.size !== before.size || after.mtimeNs !== before.mtimeNs || after.ctimeNs !== before.ctimeNs) {
      throw new Error('A source file changed while being read.');
    }
    return bytes;
  } finally {
    await file.close();
  }
}

function checkName(name: string, directory = false) {
  return normalizeAssetPath(name, directory);
}

export async function readStaticSource(input: string, allowedRoot?: string) {
  const root = allowedRoot === undefined ? undefined : resolve(allowedRoot);
  if (root !== undefined) {
    await noLinks(root);
    if (!(await lstat(root)).isDirectory()) throw new Error('The configured root must be a directory.');
  }
  const source = resolve(root ?? process.cwd(), input);
  const boundary = root ?? parse(source).root;
  contain(boundary, source);
  if (root !== undefined) {
    for (const part of relative(root, source).split(sep).filter(Boolean)) checkName(part, true);
  }
  await canonicalPath(boundary, source);
  const info = await lstat(source);
  if (info.isFile()) {
    const filename = basename(source);
    checkName(filename, true);
    const ext = extname(filename).toLowerCase();
    if (!['.html', '.htm', '.zip'].includes(ext)) {
      throw new Error('Choose an HTML file, ZIP file, or static output directory.');
    }
    return { filename, bytes: await readChecked(source, boundary, ext === '.zip' ? limits.upload : limits.single) };
  }
  if (!info.isDirectory()) throw new Error('Choose a regular file or a directory.');

  const files: Record<string, [Uint8Array, { mtime: Date; level: 0 }]> = Object.create(null);
  let fileCount = 0;
  let entryCount = 0;
  let total = 0;
  async function walk(dir: string, prefix: string, depth: number) {
    if (depth > 32) throw new Error('The source directory is too deeply nested.');
    await canonicalPath(boundary, dir);
    const entries = await readdir(dir, { withFileTypes: true });
    for (const entry of entries.sort((a, b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0)) {
      if (++entryCount > limits.count * 2) throw new Error('The source contains too many directories or files.');
      if (entry.isSymbolicLink()) throw new Error('Symbolic links and junctions are not allowed.');
      const path = join(dir, entry.name);
      const name = checkName(prefix + entry.name, entry.isDirectory());
      if (entry.isDirectory()) {
        await walk(path, `${name}/`, depth + 1);
      } else {
        if (!entry.isFile() || ++fileCount > limits.count) throw new Error('The source contains too many or unsupported files.');
        if (Object.hasOwn(files, name)) throw new Error('The source contains conflicting resource paths.');
        const bytes = await readChecked(path, boundary, Math.min(limits.single, limits.upload - total));
        total += bytes.byteLength;
        files[name] = [bytes, { mtime: zipEpoch, level: 0 }];
      }
    }
  }
  await walk(source, '', 0);
  if (!fileCount) throw new Error('The source directory is empty.');
  const bytes = new Uint8Array(zipSync(files));
  if (bytes.byteLength > limits.upload) throw new Error('The packaged source exceeds the upload limit.');
  return { filename: 'site.zip', bytes };
}
