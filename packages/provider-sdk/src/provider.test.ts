import { afterEach, expect, test, vi } from "vitest";
import { cloudflare } from "./cloudflare.ts";
import { stageStaticSite } from "./staging.ts";
import { mkdtemp, mkdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

afterEach(() => vi.unstubAllGlobals());

test("a Cloudflare transport error on write keeps the remote result unknown", async () => {
  vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("private upstream details")));
  const call = cloudflare({ accountId: "a".repeat(32), token: "example-token" });
  await expect(call("/workers/workers", { method: "POST" })).rejects.toMatchObject({
    code: "UNKNOWN_RESULT",
    unknownResult: true,
  });
});

test("Pages staging rejects uploaded server-side entries", async () => {
  const root = await mkdtemp(join(tmpdir(), "provider-test-"));
  try {
    const source = join(root, "upload");
    await mkdir(source);
    await writeFile(join(source, "index.html"), "<h1>unchanged</h1>");
    await writeFile(join(source, "_worker.js"), "");
    await expect(stageStaticSite(source, join(root, "staged"))).rejects.toMatchObject({
      code: "INPUT_REJECTED",
    });
    expect(await readFile(join(source, "index.html"), "utf8")).toBe("<h1>unchanged</h1>");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("staging never follows an uploaded directory link", async () => {
  const root = await mkdtemp(join(tmpdir(), "provider-test-"));
  try {
    const source = join(root, "upload");
    await mkdir(source);
    await mkdir(join(root, "other"));
    await symlink(join(root, "other"), join(source, "linked"), "junction");
    await expect(stageStaticSite(source, join(root, "staged"))).rejects.toMatchObject({
      code: "INPUT_REJECTED",
    });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
