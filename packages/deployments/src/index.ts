import type { HostingProvider, Credentials } from '@560/provider-sdk';
import { workers } from '@560/cloudflare-workers';
import { pages } from '@560/cloudflare-pages';
import { edgeone } from '@560/tencent-edgeone';
import { vercel } from '@560/vercel';
import { isConnectionOnlyProvider } from '../../provider-account-settings.ts';

export { ProviderError } from '@560/provider-sdk';
export type { HostingProvider, Credentials, DeployInput, RollbackInput, RemoteRelease, RemoteDomain } from '@560/provider-sdk';
export * from './queue.ts';

const active: HostingProvider[] = [workers, pages, edgeone, vercel];
const labels: Record<string, string> = {
  'cloudflare-workers': 'Cloudflare Workers', 'cloudflare-pages': 'Cloudflare Pages', 'tencent-edgeone': '腾讯 EdgeOne Makers',
  netlify: 'Netlify', vercel: 'Vercel', 'github-pages': 'GitHub Pages', render: 'Render',
  'firebase-hosting': 'Firebase Hosting', 'sftp-hosting': 'SFTP', 'custom-provider': '自定义服务商',
};

export function getProvider(id: string) {
  const provider = active.find(provider => provider.id === id);
  if (!provider) throw new Error('Provider is unavailable');
  return provider;
}

export function providerCatalog() {
  return Object.entries(labels).map(([id, name]) => {
    const provider = active.find(candidate => candidate.id === id);
    return { id, name, available: Boolean(provider), configurable: Boolean(provider) || isConnectionOnlyProvider(id),
      capabilities: provider?.capabilities ?? {} };
  });
}

export function providerCredentials(
  account: { accountId: string | null; region: string | null; area: string | null }, token: string,
): Credentials {
  return {
    token,
    accountId: account.accountId ?? undefined,
    region: account.region === 'china' || account.region === 'global' ? account.region : undefined,
    area: account.area === 'mainland' || account.area === 'overseas' || account.area === 'global' ? account.area : undefined,
  };
}

export * from './state.ts';
