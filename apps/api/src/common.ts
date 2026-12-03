import { HttpException } from '@nestjs/common';
import type { Request } from 'express';
import { z } from 'zod';
import { loginNamePattern } from '../../../packages/security/src/login-name.ts';

export const uuid = z.uuid();
export const routing = z.enum(['STATIC', 'SPA']);
export const name = z.string().trim().min(1).max(120);
export const slug = z.string().regex(/^[a-z0-9](?:[a-z0-9-]{0,47}[a-z0-9])?$/);
export const email = z.email().max(200).transform(value => value.toLowerCase());
export const hostname = z.string().trim().toLowerCase().max(253).regex(/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]{1,62}$/);
export const safePassword = z.string().min(12).max(128);
const loginPassword = z.string().min(1).max(128);
export const loginInput = z.union([
  z.object({ email, password: loginPassword }),
  z.object({ username: z.string().trim().regex(loginNamePattern).toLowerCase(), password: loginPassword }),
]);
export const missing = () => new ApiError(404, 'NOT_FOUND', '资源不存在');

export class ApiError extends HttpException {
  constructor(status: number, readonly code: string, message: string) {
    super(message, status);
  }
}

export function parse<T>(schema: z.ZodType<T>, data: unknown): T {
  const result = schema.safeParse(data);
  if (!result.success) {
    const path = result.error.issues[0]?.path.map(String).join('.');
    throw new ApiError(400, 'INVALID_INPUT', path ? '请检查参数 ' + path : '请求参数无效');
  }
  return result.data;
}

export function page(query: Request['query']) {
  return parse(z.object({ cursor: uuid.optional(), limit: z.coerce.number().int().min(1).max(100).default(30) }), query);
}

export function pageQuery(query: Request['query']) {
  const { cursor, limit } = page(query);
  return { take: limit + 1, ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}) };
}

export function paginated<T extends { id: string }>(items: T[], limit: number) {
  const result = items.slice(0, limit);
  return { items: result, nextCursor: items.length > limit ? result.at(-1)?.id : null };
}
