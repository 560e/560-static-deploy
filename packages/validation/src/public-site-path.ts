const reservedSegments = new Set(['admin', 'api', 'assets', 'accounts', 'deployments', 'developer', 'health', 'login', 'platform', 'projects', 'settings', 'team']);

export const minimumShortCodeLength = 4;
export const maximumShortCodeLength = 12;
const shortCodePattern = new RegExp(`^[a-z0-9]{${minimumShortCodeLength},${maximumShortCodeLength}}$`);

export function isRootPublicSegment(segment: string) {
  return shortCodePattern.test(segment) && !reservedSegments.has(segment);
}

export function rootPublicSegment(pathname: string) {
  const segment = /^\/([^/]+)(?:\/|$)/.exec(pathname)?.[1];
  return segment && isRootPublicSegment(segment) ? segment : null;
}
