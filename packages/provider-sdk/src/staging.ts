import { copyFile, lstat, mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ProviderError, type RoutingMode } from "./index.ts";

export async function withStaging<T>(action: (root: string) => Promise<T>): Promise<T> {
  const root = await mkdtemp(join(tmpdir(), "560-deploy-"));
  try {
    return await action(root);
  } finally {
    await rm(root, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 }).catch(() => undefined);
  }
}

const blockedRoots = new Set([
  ".cloudflare", ".wrangler", ".git", ".edgeone", ".assetsignore", ".dev.vars", "_worker.js",
  "functions", "edge-functions", "cloud-functions", "edgeone.json", "wrangler.json", "wrangler.jsonc",
  "wrangler.toml", "_routes.json", "_redirects", "_headers", "node_modules", "package.json",
]);

export async function stageStaticSite(source: string, destination: string): Promise<void> {
  async function copy(from: string, to: string, root: boolean): Promise<void> {
    const stat = await lstat(from);
    if (!stat.isDirectory() || stat.isSymbolicLink()) {
      throw new ProviderError("INPUT_REJECTED", "Static deployment requires a regular asset directory.");
    }
    await mkdir(to, { mode: 0o700 });
    for (const child of await readdir(from, { withFileTypes: true })) {
      const canonical = child.name.normalize("NFKC").toLowerCase();
      if (canonical.startsWith(".env") || (root && blockedRoots.has(canonical))) {
        throw new ProviderError("INPUT_REJECTED", "Asset directory contains reserved provider files.");
      }
      const src = join(from, child.name);
      const dst = join(to, child.name);
      if (child.isDirectory()) await copy(src, dst, false);
      else if (child.isFile()) await copyFile(src, dst);
      else throw new ProviderError("INPUT_REJECTED", "Asset directory contains a link or special file.");
    }
  }
  await copy(source, destination, true);
  if (!(await readdir(destination)).includes("index.html")) {
    throw new ProviderError("INPUT_REJECTED", "The static asset directory needs a root index.html file.");
  }
  if (!(await lstat(join(destination, "index.html"))).isFile()) {
    throw new ProviderError("INPUT_REJECTED", "The static site entry point must be a regular index.html file.");
  }
}

export async function prepare404(directory: string, routing: RoutingMode): Promise<void> {
  const file = join(directory, "404.html");
  const existing = (await readdir(directory)).find((name) => name.toLowerCase() === "404.html");
  if (routing === "SPA" && existing) {
    throw new ProviderError("INPUT_REJECTED", "SPA routing requires the upload to omit a top-level 404.html.");
  }
  if (routing === "STATIC" && existing && (existing !== "404.html" || !(await lstat(file)).isFile())) {
    throw new ProviderError("INPUT_REJECTED", "The custom 404 page must be a regular file named 404.html.");
  }
  if (routing === "STATIC" && !existing) {
    await writeFile(file, '<!doctype html><meta charset="UTF-8"><title>404</title><h1>404</h1>', { flag: "wx" });
  }
}
