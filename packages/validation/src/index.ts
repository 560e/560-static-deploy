import { createHash, randomUUID } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import { mkdir, rename, rm } from 'node:fs/promises';
import { dirname, extname, join, posix } from 'node:path';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import yauzl, { type Entry, type ZipFile } from 'yauzl';

export const limits = { upload: 256 * 1024 ** 2, total: 512 * 1024 ** 2, single: 25 * 1024 ** 2, count: 20000 };
const extensions = new Set('html htm css js mjs cjs json webmanifest map txt xml csv md pdf svg png jpg jpeg gif webp ico avif bmp tif tiff woff woff2 ttf otf eot wasm glb gltf bin obj mtl stl fbx ply ktx ktx2 hdr exr drc mp4 webm m4v ogg ogv mp3 wav opus aac flac m4a vtt srt data br gz'.split(' '));
const blockedNames = /^(?:functions|node_modules|cgi-bin|_worker\.js|_routes\.json|_headers|_redirects|edgeone\.json|wrangler(?:\.jsonc?|\.toml)|package(?:-lock)?\.json|pnpm-lock\.yaml|yarn\.lock|dockerfile|id_rsa|id_ed25519|credentials(?:\.json)?)$/i;
// eslint-disable-next-line no-control-regex -- control bytes are forbidden in extracted paths
const blockedPart = /[<>:"\\|?*\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/u;
const devices = /^(?:con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³])(?:\.|$)/i;
const exception = /^(?:CNAME|LICENSE|README|robots\.txt)$/i;

export class InvalidArtifact extends Error {}

function normalizePortablePath(input: string) {
  const name = input.normalize('NFC').replace(/\/$/, '');
  const parts = name.split('/');
  if (name.length > 220 || parts.length > 24 || parts.some(part =>
    !part || part.length > 120 || part === '.' || part === '..' || part.endsWith('.') || part.endsWith(' ') ||
    blockedPart.test(part) || devices.test(part))) {
    throw new InvalidArtifact('包含不受支持的静态资源路径');
  }
  return name;
}

export function normalizeAssetPath(input: string, directory = false) {
  const name = normalizePortablePath(input);
  const parts = name.split('/');
  if (parts.some(part => (part.startsWith('.') && part !== '.well-known') || blockedNames.test(part))) {
    throw new InvalidArtifact('包含不受支持的静态资源路径');
  }
  if (!directory && !exception.test(parts.at(-1)!) && !extensions.has(extname(name).slice(1).toLowerCase())) {
    throw new InvalidArtifact('包含不受支持的静态文件类型');
  }
  return name;
}

type PathEntry = { canonical: string; directory: boolean };

export function registerAssetPath(paths: Map<string, PathEntry>, name: string, directory: boolean) {
  const segments = name.split('/');
  for (let size = 1; size <= segments.length; size++) {
    const canonical = segments.slice(0, size).join('/');
    const folded = canonical.toLowerCase();
    const isDirectory = size < segments.length || directory;
    const previous = paths.get(folded);
    if (previous && (previous.canonical !== canonical || previous.directory !== isDirectory)) {
      throw new InvalidArtifact('ZIP 文件和目录存在路径冲突');
    }
    paths.set(folded, { canonical, directory: isDirectory });
  }
}

export type ManifestFile = { path: string; size: number; sha256: string };
export type ManifestV1 = {
  schemaVersion: 1;
  entrypoint: 'index.html';
  totalBytes: number;
  sha256: string;
  files: ManifestFile[];
};

export async function copyBounded(input: Readable, destination: string, limit: number) {
  await mkdir(dirname(destination), { recursive: true });
  let size = 0;
  const hash = createHash('sha256');
  const check = new Transform({
    transform(chunk: Buffer, _encoding, done) {
      size += chunk.length;
      if (size > limit) return done(new InvalidArtifact('文件超过允许大小'));
      hash.update(chunk);
      done(null, chunk);
    },
  });
  await pipeline(input, check, createWriteStream(destination, { flags: 'wx', mode: 0o600 }));
  return { size, sha256: hash.digest('hex') };
}

function openZip(path: string) {
  return new Promise<ZipFile>((resolve, reject) => {
    yauzl.open(path, { lazyEntries: true, autoClose: false, validateEntrySizes: true, strictFileNames: true },
      (error, file) => error || !file ? reject(error ?? new InvalidArtifact('ZIP 格式无效')) : resolve(file));
  });
}

function nextEntry(zip: ZipFile) {
  return new Promise<Entry | null>((resolve, reject) => {
    const cleanup = () => { zip.off('entry', entry); zip.off('end', end); zip.off('error', error); };
    const entry = (value: Entry) => { cleanup(); resolve(value); };
    const end = () => { cleanup(); resolve(null); };
    const error = (value: Error) => { cleanup(); reject(value); };
    zip.once('entry', entry).once('end', end).once('error', error);
    zip.readEntry();
  });
}

function entryStream(zip: ZipFile, entry: Entry) {
  return new Promise<Readable>((resolve, reject) => {
    zip.openReadStream(entry, (error, stream) => error || !stream ? reject(error ?? new InvalidArtifact('ZIP 读取失败')) : resolve(stream));
  });
}

const githubExecutableRoots = new Set(['edge-functions', 'cloud-functions', 'node-functions', 'middleware.js', 'middleware.ts']);
const githubMetadata = new Set(['.gitignore', '.gitattributes', '.gitmodules', '.nojekyll', '.editorconfig']);

async function unpack(source: Readable, directory: string, requestedRoot?: string, githubArchive = false) {
  const zipPath = join(dirname(directory), randomUUID() + '.zip');
  const extracted = join(dirname(directory), randomUUID());
  let zip: ZipFile | undefined;
  try {
    await copyBounded(source, zipPath, limits.upload);
    zip = await openZip(zipPath);
    if (zip.entryCount > limits.count * 2) throw new InvalidArtifact('ZIP 条目过多');
    let bytes = 0;
    let count = 0;
    let wrapper: string | undefined;
    let selectedPrefix: string | undefined;
    const files: ManifestFile[] = [];
    const names = new Set<string>();
    const portablePaths = new Map<string, PathEntry>();
    for (let entry = await nextEntry(zip); entry; entry = await nextEntry(zip)) {
      const isDirectory = entry.fileName.endsWith('/');
      const archiveName = githubArchive ? normalizePortablePath(entry.fileName) : normalizeAssetPath(entry.fileName, isDirectory);
      const folded = archiveName.toLowerCase();
      const kind = (entry.externalFileAttributes >>> 16) & 0xf000;
      if (names.has(folded) || entry.isEncrypted() || ![0, 8].includes(entry.compressionMethod) ||
        (kind !== 0 && kind !== (isDirectory ? 0x4000 : 0x8000))) {
        throw new InvalidArtifact('ZIP 文件冲突或包含非普通文件');
      }
      names.add(folded);
      registerAssetPath(portablePaths, archiveName, isDirectory);
      let name = archiveName;
      if (githubArchive) {
        const outerDirectory = archiveName.split('/')[0];
        if (wrapper === undefined) {
          wrapper = outerDirectory;
          selectedPrefix = wrapper + (requestedRoot === '.' ? '/' : '/' + requestedRoot + '/');
        }
        if (wrapper !== outerDirectory || (!isDirectory && archiveName === wrapper)) {
          throw new InvalidArtifact('GitHub ZIP 需要唯一顶层包装目录');
        }
      }
      let selected = !githubArchive || (selectedPrefix !== undefined && archiveName.startsWith(selectedPrefix));
      if (githubArchive && selected) {
        const relative = archiveName.slice(selectedPrefix!.length);
        const rootName = relative.split('/')[0].toLowerCase();
        const metadata = (rootName === '.github' && (isDirectory || relative.includes('/'))) ||
          (!isDirectory && githubMetadata.has(relative.toLowerCase()));
        if (metadata) selected = false;
        else {
          name = normalizeAssetPath(relative, isDirectory);
          if (githubExecutableRoots.has(rootName)) throw new InvalidArtifact('发布目录包含服务端入口');
        }
      }
      if (isDirectory) continue;
      if (++count > limits.count || entry.uncompressedSize > limits.single ||
        (entry.uncompressedSize > 1024 * 1024 && entry.uncompressedSize > entry.compressedSize * 300)) {
        throw new InvalidArtifact('ZIP 超出文件数量、大小或压缩倍率限制');
      }
      if ((bytes += entry.uncompressedSize) > limits.total) throw new InvalidArtifact('ZIP 展开体积超出限制');
      if (!selected) continue;
      const written = await copyBounded(await entryStream(zip, entry), join(extracted, name), entry.uncompressedSize);
      files.push({ path: name, ...written });
    }
    const folders = files.filter(file => posix.basename(file.path) === 'index.html').map(file => posix.dirname(file.path));
    const root = githubArchive ? '.' : requestedRoot !== undefined ? (requestedRoot === '.' ? '.' : normalizeAssetPath(requestedRoot, true)) :
      folders.includes('.') ? '.' : folders.length === 1 ? folders[0] : undefined;
    if (!root || !folders.includes(root)) throw new InvalidArtifact('请指定包含 index.html 的唯一发布根目录');
    const prefix = root === '.' ? '' : root + '/';
    const selected = files.filter(file => file.path.startsWith(prefix));
    for (const file of selected) {
      const name = file.path.slice(prefix.length);
      const path = join(directory, name);
      await mkdir(dirname(path), { recursive: true });
      await rename(join(extracted, file.path), path);
      file.path = name;
    }
    return selected;
  } catch (error) {
    if (error instanceof InvalidArtifact) throw error;
    throw new InvalidArtifact('无法读取或校验 ZIP 静态资源');
  } finally {
    zip?.close();
    await Promise.all([rm(zipPath, { force: true }), rm(extracted, { recursive: true, force: true })]);
  }
}

export async function prepareArtifact(source: Readable, filename: string, directory: string, root?: string): Promise<ManifestV1> {
  const ext = extname(filename).toLowerCase();
  if (ext !== '.zip' && ext !== '.html' && ext !== '.htm') throw new InvalidArtifact('支持 HTML 或 ZIP');
  const files = ext === '.zip' ? await unpack(source, directory, root) :
    [{ path: 'index.html', ...await copyBounded(source, join(directory, 'index.html'), limits.single) }];
  return buildManifest(files);
}

export async function prepareGitHubArchive(source: Readable, directory: string, root: string): Promise<ManifestV1> {
  return buildManifest(await unpack(source, directory, root === '.' ? root : normalizeAssetPath(root, true), true));
}

function buildManifest(files: ManifestFile[]): ManifestV1 {
  if (!files.some(file => file.path === 'index.html' && file.size > 0)) throw new InvalidArtifact('缺少有效的 index.html');
  files.sort((left, right) => Buffer.from(left.path).compare(Buffer.from(right.path)));
  return {
    schemaVersion: 1, entrypoint: 'index.html',
    files,
    totalBytes: files.reduce((total, file) => total + file.size, 0),
    sha256: createHash('sha256').update(JSON.stringify(files)).digest('hex'),
  };
}
