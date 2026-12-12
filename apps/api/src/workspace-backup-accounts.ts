import { randomUUID } from 'node:crypto';
import type { Request } from 'express';
import { credentialContext } from '@560/security';
import type { Prisma } from '@560/database';
import { z } from 'zod';
import { type ApiContext, type Identity } from './context.ts';
import { ApiError, uuid } from './common.ts';
import { providerAccountCreateRequest } from './project-accounts.controller.ts';
import { accountCredentialMask } from './provider-account-config.ts';
import { invalidBackup, type BackupReader } from './workspace-backup-file.ts';

const accountBundle = z.strictObject({
  kind: z.literal('accounts'),
  accounts: z.array(z.strictObject({
    ref: uuid,
    enabled: z.boolean(),
    settings: providerAccountCreateRequest,
  })).max(10000),
});
type AccountReference = { id: string; transferId: string | null; sourceAccountId: string | null };
export const transferRef = (row: AccountReference) => row.transferId ?? row.sourceAccountId ?? row.id;

export async function exportAccounts(ctx: ApiContext, workspaceId: string) {
  const owned = await ctx.db.providerAccount.findMany({
    where: { workspaceId, deletedAt: null, sourceAccountId: null, credential: { isNot: null } },
    include: { credential: true },
    orderBy: { id: 'asc' },
  });
  return accountBundle.parse({
    kind: 'accounts',
    accounts: owned.map(row => ({
      ref: transferRef(row), enabled: row.enabled,
      settings: {
        provider: row.provider, name: row.name, accountId: row.accountId ?? undefined, region: row.region ?? undefined,
        area: row.area ?? undefined, token: ctx.cipher.open(row.credential!, credentialContext(row)),
      },
    })),
  });
}

export async function lockWorkspace(tx: Prisma.TransactionClient, workspaceId: string) {
  await tx.$queryRawUnsafe('SELECT id FROM workspaces WHERE id = CAST($1 AS uuid) FOR UPDATE', workspaceId);
}

export async function importAccounts(ctx: ApiContext, actor: Identity, request: Request, backup: BackupReader) {
  backup.assertEnd();
  const parsed = accountBundle.safeParse(backup.metadata);
  if (!parsed.success) throw invalidBackup();
  const { accounts } = parsed.data;
  if (accounts.length !== new Set(accounts.map(row => row.ref)).size) throw invalidBackup();

  return ctx.db.$transaction(async tx => {
    await lockWorkspace(tx, actor.workspaceId);
    const current = await tx.providerAccount.findMany({
      where: { workspaceId: actor.workspaceId, deletedAt: null, sourceAccountId: null },
      include: { credential: true },
    });
    let added = 0;
    let matched = 0;
    for (const { ref, enabled, settings } of accounts) {
      const { token, ...details } = settings;
      const region = 'region' in details ? details.region ?? null : null;
      const area = 'area' in details ? details.area ?? null : null;
      const sameScope = (row: typeof current[number]) => row.provider === details.provider &&
        row.accountId === (details.accountId ?? null) && row.region === region && row.area === area;
      const previous = current.find(row => transferRef(row) === ref);
      if (previous) {
        if (!sameScope(previous) || !previous.credential) {
          throw new ApiError(409, 'ACCOUNT_MIGRATION_CONFLICT', '已导入的托管账户配置与备份不符');
        }
        matched++;
        continue;
      }

      const identical = current.filter(row => row.transferId === null && sameScope(row) && row.name === details.name &&
        row.credential && ctx.cipher.open(row.credential, credentialContext(row)) === token);
      if (identical.length > 1) {
        throw new ApiError(409, 'ACCOUNT_MIGRATION_CONFLICT', '有多个同名托管账户使用相同凭证，请检查目标工作空间');
      }
      if (identical.length === 1) {
        const existing = identical[0];
        await tx.providerAccount.update({ where: { id: existing.id }, data: { transferId: ref } });
        existing.transferId = ref;
        matched++;
        continue;
      }

      const identity = { id: randomUUID(), workspaceId: actor.workspaceId, provider: details.provider };
      const account = await tx.providerAccount.create({
        data: {
          ...details, ...identity, transferId: ref, enabled,
          credential: { create: { ...ctx.cipher.seal(token, credentialContext(identity)), masked: accountCredentialMask(token) } },
        },
        include: { credential: true },
      });
      current.push(account);
      added++;
    }
    await ctx.audit(actor, request, 'backup.accounts.import', actor.workspaceId, tx);
    return { added, matched };
  }, { timeout: 60_000 });
}
