import type { Request } from 'express';
import { expect, test, vi } from 'vitest';
import { getProvider } from '@560/deployments';
import type { ApiContext } from './context.ts';
import { DeploymentsController } from './deployments.controller.ts';

const deploymentId = 'a85d0297-a2b2-46f1-831c-92dea52b54f4';

test.each([
  ['https://preview.edgeone.app/?eo_token=fixture&eo_time=123', true],
  ['https://preview.edgeone.cool/?eo_token=fixture&eo_time=123', true],
  ['https://preview.edgeone.site/?eo_token=fixture&eo_time=123', true],
  ['https://preview.edgeone.app.example.test/?eo_token=fixture&eo_time=123', false],
] as const)('EdgeOne deployment access validates the verification URL %s', async (verificationUrl, allowed) => {
  const controller = new DeploymentsController({
    identity: async () => ({ workspaceId: 'fixture-workspace' }),
    throttle: async () => undefined,
    cipher: { open: () => 'fixture-provider-token' },
    db: { deployment: { findFirst: async () => ({
      id: deploymentId, provider: 'tencent-edgeone', mode: 'PREVIEW',
      target: { name: 'preview', remoteProjectId: 'external-project', account: {
        id: 'fixture-account', workspaceId: 'fixture-workspace', provider: 'tencent-edgeone',
        credential: {}, enabled: true, region: 'global',
      } },
    }) } },
  } as unknown as ApiContext);
  const provider = vi.spyOn(getProvider('tencent-edgeone'), 'reconcile').mockResolvedValue({
    remoteProjectId: 'external-project', remoteDeploymentId: 'external-deployment', status: 'SUCCESS', verificationUrl,
  });

  try {
    const access = controller.deploymentAccess({} as Request, deploymentId);
    if (allowed) await expect(access).resolves.toEqual({ url: verificationUrl, temporary: true });
    else await expect(access).rejects.toMatchObject({ code: 'URL_UNAVAILABLE' });
  } finally {
    provider.mockRestore();
  }
});
