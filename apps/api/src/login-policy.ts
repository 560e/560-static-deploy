import { Prisma } from '@560/database';
import { ApiError } from './common.ts';

export const passwordLoginKey = 'auth.password.enabled';

export function lockLoginPolicy(tx: Prisma.TransactionClient) {
  return tx.$executeRaw`SELECT pg_advisory_xact_lock(56003)`;
}

export async function passwordLoginEnabled(db: Pick<Prisma.TransactionClient, 'systemSetting'>) {
  const setting = await db.systemSetting.findUnique({ where: { key: passwordLoginKey }, select: { value: true } });
  return setting?.value !== false;
}

export async function requirePasswordLogin(db: Pick<Prisma.TransactionClient, 'systemSetting'>) {
  if (!await passwordLoginEnabled(db)) throw new ApiError(403, 'PASSWORD_LOGIN_DISABLED', '本站仅允许微信扫码登录');
}
