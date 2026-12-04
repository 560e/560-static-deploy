import { Readable } from 'node:stream';
import type { Request, Response } from 'express';
import { expect, test, vi } from 'vitest';
import type { ApiContext } from './context.ts';
import { ProjectAccountsController } from './project-accounts.controller.ts';
import { projectHomeImage } from './project-home-image.ts';

const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+nmSgAAAAASUVORK5CYII=', 'base64');
const gif = Buffer.from('R0lGODlhAQABAAAAACwAAAAAAQABAAA=', 'base64');

function artifact(html: string, images: Record<string, Buffer> = {}) {
  const content = { 'index.html': Buffer.from(html), ...images } as Record<string, Buffer>;
  const get = vi.fn(async (key: string) => Readable.from([content[key.replace('content/', '')]]));
  const version = {
    contentKey: 'content',
    manifest: { schemaVersion: 1, files: Object.entries(content).map(([path, bytes]) => ({ path, size: bytes.length })) },
  };
  return { get, version };
}

test('chooses local social artwork ahead of the first homepage image', async () => {
  const { get, version } = artifact(
    '<img src="/first.gif"><meta content="./images/home%20cover.png?v=1" property="og:image">',
    { 'first.gif': gif, 'images/home cover.png': png },
  );
  await expect(projectHomeImage({ get }, version)).resolves.toEqual({ bytes: png, type: 'image/png' });
  expect(get.mock.calls.map(([key]) => key)).toEqual(['content/index.html', 'content/images/home cover.png']);
});

test('uses embedded raster artwork and ignores off-site, scripted and non-image sources', async () => {
  const { get, version } = artifact(
    '<meta property="og:image" content="https://example.test/remote.png"><img src="pretender.png">' +
    '<script>document.write("<img src=hidden.png>")</script>' +
    '<main style="background-image: url(data:image/png;base64,' + png.toString('base64') + ')"></main>',
    { 'pretender.png': Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"></svg>'), 'hidden.png': png },
  );
  await expect(projectHomeImage({ get }, version)).resolves.toEqual({ bytes: png, type: 'image/png' });
  expect(get.mock.calls.map(([key]) => key)).toEqual(['content/index.html', 'content/pretender.png']);
});

test('returns no image if the homepage only contains off-site or missing artwork', async () => {
  const { get, version } = artifact('<img src="//example.test/image.png"><img src="missing.png">');
  await expect(projectHomeImage({ get }, version)).resolves.toBeNull();
  expect(get).toHaveBeenCalledTimes(1);
});

test('requires project access before reading storage and prefers the verified version', async () => {
  const { get, version } = artifact('<img src="cover.png">', { 'cover.png': png });
  const id = 'ea06d0aa-524e-4bd2-97fe-c8908c2c3b49';
  const identity = vi.fn(async () => ({ workspaceId: 'workspace' }));
  const findProject = vi.fn().mockResolvedValueOnce(null).mockResolvedValueOnce({ id });
  const findPublished = vi.fn().mockResolvedValue({ version: { artifact: version } });
  const findDraft = vi.fn();
  const controller = new ProjectAccountsController({
    identity,
    storage: { get },
    db: {
      project: { findFirst: findProject }, deploymentBatch: { findFirst: findPublished },
      projectVersion: { findFirst: findDraft },
    },
  } as unknown as ApiContext);
  const response = {
    set: vi.fn().mockReturnThis(), status: vi.fn().mockReturnThis(), end: vi.fn(),
  };
  const request = {} as Request;

  await expect(controller.homeImage(request, id, response as unknown as Response)).rejects.toMatchObject({ code: 'NOT_FOUND' });
  expect(findPublished).not.toHaveBeenCalled();
  expect(get).not.toHaveBeenCalled();
  await controller.homeImage(request, id, response as unknown as Response);
  expect(identity).toHaveBeenCalledWith(request, 'projects:read');
  expect(findProject).toHaveBeenCalledWith(expect.objectContaining({ where: { id, workspaceId: 'workspace', deletedAt: null } }));
  expect(findDraft).not.toHaveBeenCalled();
  expect(response.status).toHaveBeenCalledWith(200);
  expect(response.end).toHaveBeenCalledWith(png);
});
