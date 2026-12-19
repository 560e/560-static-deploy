import type { OpenAPIObject } from '@nestjs/swagger';
import { z } from 'zod';
import { limits } from '@560/validation';
import { loginInput } from './common.ts';
import { accountPasswordInput, accountUsernameInput } from './account-settings.controller.ts';
import { providerAccountCreateRequest, providerAccountUpdateRequest } from './project-accounts.controller.ts';
import { githubSourceInput } from './github-source.ts';
import { githubArchiveInput } from './github-archive.ts';
import { projectBackendCheckInput, projectBackendInput, projectBackendPatchInput, projectBackendResponse } from './project-backend.controller.ts';
import { migrationConfirmation, migrationInput } from './project-migrations.controller.ts';
import { platformUserUpdate } from './platform-operations.controller.ts';
import { ssoBindInput, ssoConfigInput, ssoStartInput, ssoStateInput, ssoToggleInput } from './sso.controller.ts';
import { providerRecommendationInput, quotaRequest } from './provider-quota.ts';
import { deploymentRequest } from './deployments.controller.ts';
import { publishingDomainInput, publishingPathRuleInput, publicLinkInput } from './public-sites.controller.ts';

type OpenApiSchema = NonNullable<NonNullable<OpenAPIObject['components']>['schemas']>[string];

const id = z.uuid();
const routing = z.enum(['STATIC', 'SPA']);
const backendPath = '/projects/{id}/backend';
const bodySchemas: { method: 'post' | 'patch' | 'put'; path: string; schema: z.ZodType }[] = [
  { method: 'post', path: '/auth/login', schema: loginInput },
  { method: 'patch', path: '/auth/account/username', schema: accountUsernameInput },
  { method: 'patch', path: '/auth/account/password', schema: accountPasswordInput },
  { method: 'post', path: '/auth/sso/start', schema: ssoStartInput },
  { method: 'post', path: '/auth/sso/silent/complete', schema: ssoStateInput },
  { method: 'post', path: '/auth/sso/bind', schema: ssoBindInput },
  { method: 'put', path: '/auth/sso/settings', schema: ssoToggleInput },
  { method: 'put', path: '/auth/sso/settings/config', schema: ssoConfigInput },
  { method: 'post', path: '/projects', schema: z.object({
    name: z.string().min(1).max(120), slug: z.string().min(1).max(49), description: z.string().optional(), routing: routing.optional(),
    tags: z.array(z.string()).optional(), categoryId: id.nullable().optional(),
    projectType: z.string().min(1).max(60).optional(), coverUrl: z.string().max(2048).nullable().optional(),
  }) },
  { method: 'post', path: '/uploads', schema: z.object({
    filename: z.string().min(1).max(180), size: z.number().int().positive().max(limits.upload),
  }) },
  { method: 'post', path: '/uploads/{id}/complete', schema: z.object({ root: z.string().max(220).optional() }) },
  { method: 'post', path: '/projects/{id}/versions', schema: z.object({ artifactId: id, message: z.string().optional(), routing: routing.optional() }) },
  { method: 'post', path: '/projects/{id}/targets', schema: z.object({
    accountId: id, name: z.string().optional(), remoteProjectId: z.string().optional(),
  }) },
  { method: 'post', path: '/projects/{id}/deployments', schema: deploymentRequest },
  { method: 'put', path: '/projects/{id}/public-link', schema: publicLinkInput },
  { method: 'put', path: '/system/publishing-domain', schema: publishingDomainInput },
  { method: 'put', path: '/system/publishing-path-rule', schema: publishingPathRuleInput },
  { method: 'put', path: '/projects/{id}/github-source', schema: githubSourceInput },
  { method: 'post', path: '/projects/{id}/github-archive', schema: githubArchiveInput },
  { method: 'put', path: backendPath, schema: projectBackendInput },
  { method: 'patch', path: backendPath, schema: projectBackendPatchInput },
  { method: 'post', path: backendPath + '/check', schema: projectBackendCheckInput },
  { method: 'post', path: '/projects/{id}/migrations', schema: migrationInput },
  { method: 'post', path: '/projects/{id}/migrations/{migrationId}/complete', schema: migrationConfirmation },
  { method: 'patch', path: '/platform/users/{id}', schema: platformUserUpdate },
  { method: 'post', path: '/provider-accounts', schema: providerAccountCreateRequest },
  { method: 'put', path: '/provider-accounts/{id}', schema: providerAccountUpdateRequest },
  { method: 'patch', path: '/provider-accounts/{id}', schema: providerAccountUpdateRequest },
  { method: 'patch', path: '/provider-accounts/{id}/quota', schema: quotaRequest },
  { method: 'post', path: '/providers/recommend', schema: providerRecommendationInput },
  { method: 'post', path: '/provider-accounts/{id}/usage/refresh', schema: z.object({ force: z.boolean().optional() }) },
  { method: 'post', path: '/targets/{id}/domains', schema: z.object({
    hostname: z.string(), zoneId: z.string().optional(), dnsZoneId: z.string().optional(), confirmHostname: z.string().optional(),
  }) },
  { method: 'post', path: '/targets/{id}/delete-remote', schema: z.object({ confirmName: z.string() }) },
  { method: 'post', path: '/api-tokens', schema: z.object({
    name: z.string(), scopes: z.array(z.string()).min(1), expiresInDays: z.number().int().min(1).max(365).optional(),
  }) },
];

export function describeRequests(document: OpenAPIObject) {
  for (const { method, path, schema } of bodySchemas) {
    const operation = document.paths['/api/v1' + path]?.[method];
    if (!operation) continue;
    const converted = z.toJSONSchema(schema, { target: 'openapi-3.0', io: 'input' }) as unknown as OpenApiSchema;
    operation.requestBody = {
      required: path !== '/uploads/{id}/complete' && path !== '/provider-accounts/{id}/usage/refresh',
      content: { 'application/json': { schema: converted } },
    };
  }
  const transfer = document.paths['/api/v1/uploads/{id}/content']?.put;
  if (transfer) transfer.requestBody = {
    required: true,
    content: { 'application/octet-stream': { schema: { type: 'string', format: 'binary' } } },
  };
  const backend = document.paths['/api/v1' + backendPath];
  const check = document.paths['/api/v1' + backendPath + '/check']?.post;
  const schema = z.toJSONSchema(projectBackendResponse, { target: 'openapi-3.0' }) as unknown as OpenApiSchema;
  for (const operation of [backend?.get, backend?.put, backend?.patch, check]) {
    if (operation) operation.responses['200'] = {
      description: 'CloudBase 预览和生产地址，以及最近一次匿名 HTTPS HEAD 检查结果。即使地址可达，也需另行确认业务接口正常。',
      content: { 'application/json': { schema } },
    };
  }
}
