import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { lstat, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { isAbsolute, join } from 'node:path';

type Credentials = { origin: string; workspaceId: string; token: string };
const windows = process.platform === 'win32';
const base = windows ? process.env.LOCALAPPDATA : process.env.XDG_CONFIG_HOME;
const directory = join(base && isAbsolute(base) ? base : join(homedir(), windows ? 'AppData/Local' : '.config'), '560deploy');
const path = join(directory, 'credentials.json');

const dpapi = {
  protect: 'Protect',
  unprotect: 'Unprotect',
};

function protect(input: string, operation: keyof typeof dpapi) {
  if (!windows) return Promise.resolve(input);
  const script = `$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Security
$data = [Convert]::FromBase64String([Console]::In.ReadToEnd())
$result = [System.Security.Cryptography.ProtectedData]::${dpapi[operation]}($data, $null, [System.Security.Cryptography.DataProtectionScope]::CurrentUser)
[Console]::Out.Write([Convert]::ToBase64String($result))`;
  return new Promise<string>((resolve, reject) => {
    const child = spawn(join(process.env.SystemRoot ?? 'C:/Windows', 'System32/WindowsPowerShell/v1.0/powershell.exe'),
      ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', script],
      { windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'], timeout: 10_000 });
    const error = new Error('Windows could not access the local credential store.');
    let result = '';
    child.stdout.setEncoding('ascii').on('data', (chunk: string) => { result += chunk; });
    child.once('error', () => reject(error));
    child.stdin.once('error', () => reject(error));
    child.once('close', (code) => code === 0 && result
      ? resolve(operation === 'unprotect' ? Buffer.from(result, 'base64').toString('utf8') : result)
      : reject(error));
    child.stdin.end(operation === 'protect' ? Buffer.from(input, 'utf8').toString('base64') : input);
  });
}

async function checkDirectory() {
  const info = await lstat(directory);
  if (!info.isDirectory() || (!windows && (info.mode & 0o077 || info.uid !== process.getuid?.()))) {
    throw new Error('The 560deploy credential directory must be owned by the current user and private.');
  }
}

export async function readCredentials(): Promise<Credentials | null> {
  try {
    await checkDirectory();
    const info = await lstat(path);
    if (!info.isFile() || info.size > 8_192 || (!windows && (info.mode & 0o077 || info.uid !== process.getuid?.()))) {
      throw new Error('The 560deploy credential file must be owned by the current user and private.');
    }
    const saved = JSON.parse(await readFile(path, 'utf8'));
    if (!saved || [saved.origin, saved.workspaceId, saved.token].some(value => typeof value !== 'string')) {
      throw new Error('The 560deploy credential file is invalid.');
    }
    return { origin: saved.origin, workspaceId: saved.workspaceId, token: await protect(saved.token, 'unprotect') };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    if (error instanceof SyntaxError) throw new Error('The 560deploy credential file is invalid.');
    throw error;
  }
}

export async function saveCredentials(credentials: Credentials) {
  await mkdir(directory, { recursive: true, mode: 0o700 });
  await checkDirectory();
  const temporary = join(directory, `${randomUUID()}.tmp`);
  const token = await protect(credentials.token, 'protect');
  try {
    await writeFile(temporary, JSON.stringify({ ...credentials, token }) + '\n', { mode: 0o600, flag: 'wx' });
    await rename(temporary, path);
  } finally {
    await rm(temporary, { force: true });
  }
}
