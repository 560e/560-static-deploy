import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '../generated/client.ts';

export { Prisma } from '../generated/client.ts';
export type { PrismaClient } from '../generated/client.ts';
export * from '../generated/enums.ts';
export type { ProviderAccount, Deployment, DeploymentTarget } from '../generated/client.ts';

export function createDatabase(connectionString = process.env.DATABASE_URL) {
  if (!connectionString) throw new Error('DATABASE_URL is required');
  return new PrismaClient({ adapter: new PrismaPg({ connectionString }) });
}
