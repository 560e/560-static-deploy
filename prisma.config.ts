import { defineConfig } from 'prisma/config';
import { existsSync } from 'node:fs';
import { loadEnvFile } from 'node:process';

if (existsSync('.env')) loadEnvFile('.env');

export default defineConfig({
  schema: 'packages/database/schema.prisma',
  migrations: { path: 'packages/database/migrations' },
  datasource: { url: process.env.DATABASE_URL ?? '' },
});
