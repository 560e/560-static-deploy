import { isIP } from "node:net";
import { hostname, ProviderError, remoteSegment, type RemoteDomain } from "@560/provider-sdk";
import { optional, type VercelApi } from "./api.ts";

export type ProjectDomain = {
  name: string;
  apexName: string;
  projectId?: string;
  verified: boolean;
  gitBranch?: string | null;
  customEnvironmentId?: string | null;
  redirect?: string | null;
  verification?: { type: string; domain: string; value: string }[];
};

type DomainConfig = {
  misconfigured: boolean;
  recommendedCNAME?: { rank: number; value: string }[];
  recommendedIPv4?: { rank: number; value: string[] }[];
};

const safeCname = /^(?:[a-z0-9-]+\.)*vercel-dns(?:-\d+)?\.com$|^[a-z0-9-]+\.vercel\.app$/;
const challengeName = /^(?:_?[a-z0-9][a-z0-9-]*\.)+[a-z0-9][a-z0-9-]*$/;

export function domainPath(project: string, name: string) {
  return `/v9/projects/${remoteSegment(project)}/domains/${hostname(name)}`;
}

export function requireDomain(domain: ProjectDomain, project: string, name: string) {
  if (domain.name !== name || (domain.projectId && domain.projectId !== project)
    || domain.gitBranch || domain.customEnvironmentId || domain.redirect) {
    throw new ProviderError("CONFLICT", "The Vercel domain is assigned to a different target or redirects elsewhere.");
  }
  return domain;
}

export async function describeDomain(api: VercelApi, project: string, domain: ProjectDomain, name: string): Promise<RemoteDomain> {
  requireDomain(domain, project, name);
  const config = await optional(api<DomainConfig>(`/v6/domains/${hostname(name)}/config`, { query: { projectIdOrName: project } }));
  const records: NonNullable<RemoteDomain["dns"]> = [];
  if (name === domain.apexName) {
    const address = config?.recommendedIPv4?.find(item => item.rank === 1)?.value.find(value => isIP(value) === 4);
    if (address) records.push({ name, type: "A", value: address });
  } else {
    const value = config?.recommendedCNAME?.find(item => item.rank === 1)?.value.toLowerCase().replace(/\.$/, "");
    if (value && safeCname.test(value)) records.push({ name, type: "CNAME", value });
  }
  for (const check of domain.verification ?? []) {
    if (check.type.toUpperCase() === "TXT" && challengeName.test(check.domain) && check.value && check.value.length <= 255) {
      records.push({ name: check.domain, type: "TXT", value: check.value });
    }
  }
  return { id: name, hostname: name, status: domain.verified && config?.misconfigured === false ? "ACTIVE" : "PENDING", dns: records };
}
