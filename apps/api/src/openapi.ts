import type { OpenAPIObject } from '@nestjs/swagger';
import { z } from 'zod';
import { limits } from '@560/validation';
import { providerAccountCreateRequest, providerAccountUpdateRequest } from './project-accounts.controller.ts';
import { githubSourceInput } from './github-source.ts';

type OpenApiSchema = NonNullable<NonNullable<OpenAPIObject['components']>['schemas']>[string];

const id = z.uuid();
const routing = z.enum(['STATIC', 'SPA']);
const bodySchemas: { method: 'post' | 'patch' | 'put'; path: string; schema: z.ZodType }[] = [
  { method: 'post', path: '/auth/login', schema: z.object({ email: z.email(), password: z.string().min(1).max(128) }) },
  { method: 'post', path: '/projects', schema: z.object({
    name: z.string().min(1).max(120), slug: z.string().min(1).max(49), description: z.string().optional(), routing: routing.optional(),
    tags: z.array(z.string()).optional(), categoryId: id.nullable().optional(),
  }) },
  { method: 'post', path: '/uploads', schema: z.object({
    filename: z.string().min(1).max(180), size: z.number().int().positive().max(limits.upload),
  }) },
  { method: 'post', path: '/uploads/{id}/complete', schema: z.object({ root: z.string().max(220).optional() }) },
  { method: 'post', path: '/projects/{id}/versions', schema: z.object({ artifactId: id, message: z.string().optional(), routing: routing.optional() }) },
  { method: 'post', path: '/projects/{id}/targets', schema: z.object({
    accountId: id, name: z.string().optional(), remoteProjectId: z.string().optional(),
  }) },
  { method: 'post', path: '/projects/{id}/deployments', schema: z.object({
    versionId: id, targetIds: z.array(id).min(1).max(20), mode: z.enum(['PRODUCTION', 'PREVIEW']).optional(),
  }) },
  { method: 'put', path: '/projects/{id}/github-source', schema: githubSourceInput },
  { method: 'post', path: '/provider-accounts', schema: providerAccountCreateRequest },
  { method: 'patch', path: '/provider-accounts/{id}', schema: providerAccountUpdateRequest },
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
}
