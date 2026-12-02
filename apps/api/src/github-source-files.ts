import { Readable } from 'node:stream';
import { copyBounded, InvalidArtifact, limits } from '@560/validation';
import { ApiError } from './common.ts';

export type GitHubRepository = { owner: string; repository: string; ref: string };
const apiOrigin = 'https://api.github.com';
const archiveOrigin = 'https://codeload.github.com';
const userAgent = '560-Static-Deploy/1.0';
export const githubCommitPattern = /^[0-9a-f]{40}$/;

function headers(accept: string, token?: string) {
  return {
    accept, 'user-agent': userAgent, 'x-github-api-version': '2022-11-28',
    ...(token ? { authorization: 'Bearer ' + token } : {}),
  };
}

function urlFor(repo: GitHubRepository, action: 'commits' | 'zipball', ref: string) {
  return new URL('/repos/' + [repo.owner, repo.repository, action, ref].map(encodeURIComponent).join('/'), apiOrigin);
}

function upstreamError(response: Response, fallback: ApiError) {
  if (response.status === 429 || (response.status === 403 && response.headers.get('x-ratelimit-remaining') === '0')) {
    return new ApiError(429, 'GITHUB_RATE_LIMITED', 'GitHub 请求达到速率限制，请稍后再试');
  }
  if ([401, 403, 404].includes(response.status)) {
    return new ApiError(409, 'GITHUB_REPOSITORY_UNAVAILABLE', '无法读取 GitHub 仓库或引用，请检查仓库、引用和读取权限');
  }
  return fallback;
}

export async function resolveGitHubCommit(repo: GitHubRepository, token?: string) {
  const unavailable = new ApiError(502, 'GITHUB_COMMIT_UNAVAILABLE', 'GitHub 未确认引用对应的提交');
  try {
    const response = await fetch(urlFor(repo, 'commits', repo.ref), {
      headers: headers('application/vnd.github.sha', token), redirect: 'error', signal: AbortSignal.timeout(12000),
    });
    if (!response.ok || !response.body) throw upstreamError(response, unavailable);
    let sha = '';
    for await (const chunk of response.body as unknown as AsyncIterable<Uint8Array>) {
      sha += Buffer.from(chunk).toString('utf8');
      if (sha.length > 64) throw unavailable;
    }
    sha = sha.trim();
    if (!githubCommitPattern.test(sha)) throw unavailable;
    return sha;
  } catch (error) {
    if (error instanceof ApiError) throw error;
    throw unavailable;
  }
}

function codeloadUrl(location: string | null, repo: GitHubRepository, commit: string) {
  const target = location && URL.canParse(location) ? new URL(location) : undefined;
  if (!target || target.origin !== archiveOrigin || target.username || target.password || target.hash) return undefined;
  const prefix = '/' + repo.owner.toLowerCase() + '/' + repo.repository.toLowerCase();
  const path = target.pathname.toLowerCase();
  if (path === prefix + '/legacy.zip/' + commit || path === prefix + '/zip/' + commit) return target;
}

export async function downloadGitHubArchive(repo: GitHubRepository, commit: string, token: string | undefined, destination: string) {
  const unavailable = new ApiError(502, 'GITHUB_ARCHIVE_UNAVAILABLE', '无法下载该 GitHub 提交的 ZIP 原件');
  if (!githubCommitPattern.test(commit)) throw unavailable;
  try {
    const response = await fetch(urlFor(repo, 'zipball', commit), {
      headers: headers('application/vnd.github+json', token), redirect: 'manual', signal: AbortSignal.timeout(12000),
    });
    if (response.status !== 302) throw upstreamError(response, unavailable);
    const target = codeloadUrl(response.headers.get('location'), repo, commit);
    if (!target) throw unavailable;
    const archive = await fetch(target, {
      headers: { 'user-agent': userAgent }, redirect: 'error', signal: AbortSignal.timeout(60000),
    });
    if (!archive.ok || !archive.body) throw upstreamError(archive, unavailable);
    if (Number(archive.headers.get('content-length')) > limits.upload) {
      await archive.body.cancel().catch(() => undefined);
      throw new InvalidArtifact('GitHub ZIP 原件超过上传大小限制');
    }
    const result = await copyBounded(Readable.from(archive.body as unknown as AsyncIterable<Uint8Array>), destination, limits.upload);
    if (!result.size) throw unavailable;
    return result;
  } catch (error) {
    if (error instanceof ApiError || error instanceof InvalidArtifact) throw error;
    throw unavailable;
  }
}
