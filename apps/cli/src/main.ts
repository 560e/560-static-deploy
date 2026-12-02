import { randomUUID } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { basename, resolve } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { parseArgs } from 'node:util';
import { DeployClient, apiOrigin, errorDetails } from '@560/api-client';
import type { Batch, Deployment, DeployMode, Routing } from '@560/api-client';
import { readStaticSource } from '@560/api-client/files';
import { readCredentials, saveCredentials } from './credentials.ts';

const help = `560deploy [command] [options]

  login --origin https://deploy.example --workspace ID --token-stdin
  projects list [--cursor ID] [--limit COUNT]
  init --project ID --target ID [--source PATH]
  init --name NAME --slug SLUG [--routing STATIC|SPA] [--source PATH]
  deploy [PATH | --version ID] [--project ID] [--target ID ...] [--wait]
  status DEPLOYMENT_ID
  logs DEPLOYMENT_ID [--after SEQUENCE]
  rollback DEPLOYMENT_ID [--version ID] [--wait]

Global options: --origin, --workspace, --json, --help
CI environment: DEPLOY560_ORIGIN, DEPLOY560_WORKSPACE, DEPLOY560_TOKEN
Deploy options: --mode PRODUCTION|PREVIEW, --routing STATIC|SPA, --root PATH, --message TEXT,
                --idempotency-key KEY, --wait, --timeout SECONDS (default 600)
`;
const commonOptions = {
  origin: { type: 'string' },
  workspace: { type: 'string' },
  json: { type: 'boolean' },
  help: { type: 'boolean', short: 'h' },
} as const;
const waitOptions = {
  version: { type: 'string' },
  wait: { type: 'boolean' },
  timeout: { type: 'string' },
  'idempotency-key': { type: 'string' },
} as const;
const deployOptions = {
  ...waitOptions,
  project: { type: 'string' },
  target: { type: 'string', multiple: true },
  message: { type: 'string' },
  mode: { type: 'string' },
  routing: { type: 'string' },
  root: { type: 'string' },
} as const;
const configPath = '560deploy.json';
type ProjectConfiguration = { projectId: string; targetIds: string[]; source: string };

class CliInputError extends Error {}

function required(value: string | undefined, name: string) {
  if (!value) throw new CliInputError(`Provide ${name}.`);
  return value;
}

function routing(value?: string): Routing | undefined {
  if (value === undefined || value === 'STATIC' || value === 'SPA') return value;
  throw new CliInputError('--routing must be STATIC or SPA.');
}

function mode(value?: string): DeployMode | undefined {
  if (value === undefined || value === 'PRODUCTION' || value === 'PREVIEW') return value;
  throw new CliInputError('--mode must be PRODUCTION or PREVIEW.');
}

function seconds(value = '600') {
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed < 1 || parsed > 3_600) {
    throw new CliInputError('--timeout must be an integer between 1 and 3600 seconds.');
  }
  return parsed;
}

function key(value?: string) {
  if (value !== undefined && !/^[A-Za-z0-9_.:-]{1,128}$/.test(value)) {
    throw new CliInputError('--idempotency-key must contain 1–128 letters, digits, dots, underscores, colons, or hyphens.');
  }
  return value ?? randomUUID();
}

async function projectConfig(): Promise<ProjectConfiguration | null> {
  try {
    const saved = JSON.parse(await readFile(configPath, 'utf8'));
    if (!saved || typeof saved.projectId !== 'string' || typeof saved.source !== 'string' ||
        !Array.isArray(saved.targetIds) || saved.targetIds.some((value: unknown) => typeof value !== 'string')) {
      throw new CliInputError('560deploy.json must contain projectId, targetIds, and source.');
    }
    return saved;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    if (error instanceof SyntaxError) throw new CliInputError('560deploy.json is not valid JSON.');
    throw error;
  }
}

async function readToken() {
  if (process.stdin.isTTY) throw new CliInputError('Pipe the token from a secret manager or supply DEPLOY560_TOKEN.');
  let value = '';
  process.stdin.setEncoding('utf8');
  for await (const chunk of process.stdin) {
    value += chunk;
    if (value.length > 4_096) throw new CliInputError('The token input is too long.');
  }
  return value.trim();
}

async function clientFor(options: { origin?: string; workspace?: string }) {
  const token = process.env.DEPLOY560_TOKEN?.trim() || undefined;
  const profile = token ? null : await readCredentials();
  const origin = apiOrigin(required(options.origin ?? (process.env.DEPLOY560_ORIGIN?.trim() || profile?.origin), '--origin or DEPLOY560_ORIGIN'));
  const workspaceId = required(options.workspace ?? (process.env.DEPLOY560_WORKSPACE?.trim() || profile?.workspaceId), '--workspace or DEPLOY560_WORKSPACE');
  if (profile && (profile.origin !== origin || profile.workspaceId !== workspaceId)) {
    throw new CliInputError('The saved token belongs to another origin or workspace. Run login again or supply DEPLOY560_TOKEN.');
  }
  return new DeployClient({ origin, workspaceId, token: required(token ?? profile?.token, 'DEPLOY560_TOKEN or run login') });
}

const terminal = new Set(['SUCCESS', 'FAILED', 'CANCELED']);

function isSettled(deployment: Deployment) {
  return terminal.has(deployment.status) || (deployment.status === 'UNKNOWN' && Boolean(deployment.finishedAt));
}

async function waitFor(client: DeployClient, result: Batch | Deployment, timeout: number) {
  const initial = Array.isArray(result.deployments) ? result.deployments as Deployment[] : [result as Deployment];
  if (!initial.length) throw new Error('The API returned a deployment batch with no targets.');
  const deadline = Date.now() + timeout * 1000;
  let deployments = initial;
  while (deployments.some(deployment => !isSettled(deployment)) && Date.now() < deadline) {
    deployments = await Promise.all(deployments.map(deployment =>
      isSettled(deployment) ? deployment : client.getDeployment(deployment.id)));
    if (deployments.some(deployment => !isSettled(deployment))) {
      await sleep(Math.min(2_000, Math.max(0, deadline - Date.now())));
    }
  }
  const succeeded = deployments.filter(deployment => deployment.status === 'SUCCESS').length;
  const timedOut = deployments.some(deployment => !isSettled(deployment));
  const status = timedOut ? 'WAIT_TIMEOUT' : succeeded === deployments.length ? 'SUCCESS'
    : succeeded ? 'PARTIAL_SUCCESS' : deployments.some(deployment => deployment.status === 'UNKNOWN') ? 'UNKNOWN' : 'FAILED';
  return { payload: { ...result, status, deployments }, exitCode: timedOut ? 4 : status === 'SUCCESS' ? 0 : 3 };
}

export async function main(argv: string[]) {
  const print = (data: unknown) => console.log(JSON.stringify(data, null, argv.includes('--json') ? undefined : 2));
  let deploymentContext: { versionId: string; idempotencyKey: string } | undefined;
  if (!argv.length || argv.includes('--help') || argv.includes('-h')) {
    console.log(help);
    return 0;
  }
  try {
    const [command, ...args] = argv;
    switch (command) {
      case 'login': {
        const { values } = parseArgs({ args, options: { ...commonOptions, 'token-stdin': { type: 'boolean' } } });
        const origin = apiOrigin(required(values.origin ?? process.env.DEPLOY560_ORIGIN, '--origin or DEPLOY560_ORIGIN'));
        const workspaceId = required(values.workspace ?? process.env.DEPLOY560_WORKSPACE, '--workspace or DEPLOY560_WORKSPACE');
        const token = required(values['token-stdin'] ? await readToken() : process.env.DEPLOY560_TOKEN?.trim(),
          '--token-stdin or DEPLOY560_TOKEN');
        const client = new DeployClient({ origin, workspaceId, token });
        const session = await client.whoAmI();
        if (!Array.isArray(session.workspaces) || !session.workspaces.some(workspace => workspace.id === workspaceId)) {
          throw new CliInputError('The token does not have access to the selected workspace.');
        }
        await saveCredentials({ origin, workspaceId, token });
        print({ origin, workspaceId, authenticated: true });
        break;
      }
      case 'projects': {
        const { values, positionals } = parseArgs({ args, options: {
          ...commonOptions, cursor: { type: 'string' }, limit: { type: 'string' },
        }, allowPositionals: true });
        if (positionals.length !== 1 || positionals[0] !== 'list') throw new CliInputError('Use projects list.');
        const limit = values.limit === undefined ? undefined : Number(values.limit);
        if (limit !== undefined && (!Number.isSafeInteger(limit) || limit < 1 || limit > 100)) {
          throw new CliInputError('--limit must be an integer between 1 and 100.');
        }
        print(await (await clientFor(values)).listProjects({ cursor: values.cursor, limit }));
        break;
      }
      case 'init': {
        const { values } = parseArgs({ args, options: {
          ...commonOptions, project: { type: 'string' }, target: { type: 'string', multiple: true },
          source: { type: 'string' }, name: { type: 'string' }, slug: { type: 'string' }, routing: { type: 'string' },
        } });
        if (await projectConfig()) throw new CliInputError('560deploy.json already exists.');
        const targetIds = values.target ?? [];
        if (values.project && (values.name || values.slug || values.routing)) {
          throw new CliInputError('Use --project for an existing project, or --name and --slug to create one.');
        }
        if (!values.project && targetIds.length) throw new CliInputError('Add target IDs after creating the project.');
        const client = await clientFor(values);
        const project = values.project ? await client.getProject(values.project)
          : await client.createProject({ name: required(values.name, '--name'), slug: required(values.slug, '--slug'), routing: routing(values.routing) ?? 'STATIC' });
        const saved = { projectId: project.id, targetIds, source: values.source ?? 'dist' };
        await writeFile(configPath, JSON.stringify(saved, null, 2) + '\n', { flag: 'wx' });
        print({ ...saved, config: basename(resolve(configPath)) });
        break;
      }
      case 'deploy': {
        const { values, positionals } = parseArgs({ args, options: { ...commonOptions, ...deployOptions }, allowPositionals: true });
        if (positionals.length > 1 || (values.version && (positionals.length || values.root || values.message || values.routing))) {
          throw new CliInputError('Choose a source path or an existing --version. Root, message, and routing apply to new versions.');
        }
        const timeout = seconds(values.timeout);
        const deployKey = key(values['idempotency-key']);
        const deployMode = mode(values.mode);
        const versionRouting = routing(values.routing);
        const config = await projectConfig();
        const projectId = required(values.project ?? config?.projectId, '--project or 560deploy init');
        const targetIds = [...new Set(values.target ?? (config?.projectId === projectId ? config.targetIds : []))];
        if (!targetIds.length) throw new CliInputError('Provide at least one --target belonging to the project.');
        const client = await clientFor(values);
        let versionId: string;
        if (values.version) {
          versionId = values.version;
        } else {
          const source = await readStaticSource(required(positionals[0] ?? config?.source, 'an HTML, ZIP, or directory path'));
          const artifact = await client.upload(source.filename, source.bytes, values.root);
          const version = await client.createVersion(projectId, { artifactId: artifact.id, message: values.message, routing: versionRouting });
          versionId = version.id;
        }
        deploymentContext = { versionId, idempotencyKey: deployKey };
        const result = await client.deploy(projectId, { versionId, targetIds, mode: deployMode }, deployKey);
        if (values.wait) {
          const { payload, exitCode } = await waitFor(client, result, timeout);
          print({ ...payload, versionId, idempotencyKey: deployKey });
          return exitCode;
        }
        print({ ...result, versionId, idempotencyKey: deployKey });
        break;
      }
      case 'status': {
        const { values, positionals } = parseArgs({ args, options: commonOptions, allowPositionals: true });
        if (positionals.length !== 1) throw new CliInputError('Provide one deployment ID.');
        print(await (await clientFor(values)).getDeployment(positionals[0]!));
        break;
      }
      case 'logs': {
        const { values, positionals } = parseArgs({ args, options: {
          ...commonOptions, after: { type: 'string' },
        }, allowPositionals: true });
        if (positionals.length !== 1) throw new CliInputError('Provide one deployment ID.');
        const after = values.after === undefined ? undefined : Number(values.after);
        if (after !== undefined && (!Number.isSafeInteger(after) || after < 0 || after > 2_147_483_647)) {
          throw new CliInputError('--after must be a non-negative sequence no larger than 2147483647.');
        }
        print(await (await clientFor(values)).getLogs(positionals[0]!, after));
        break;
      }
      case 'rollback': {
        const { values, positionals } = parseArgs({ args, options: { ...commonOptions, ...waitOptions }, allowPositionals: true });
        if (positionals.length !== 1) throw new CliInputError('Provide one deployment ID.');
        const timeout = seconds(values.timeout);
        const rollbackKey = key(values['idempotency-key']);
        const client = await clientFor(values);
        const result = await client.rollback(positionals[0]!, values.version, rollbackKey);
        if (values.wait) {
          const { payload, exitCode } = await waitFor(client, result, timeout);
          print(payload);
          return exitCode;
        }
        print(result);
        break;
      }
      default:
        throw new CliInputError('Unknown command. Run 560deploy --help.');
    }
    return 0;
  } catch (error) {
    const details = errorDetails(error);
    console.error(argv.includes('--json') ? JSON.stringify({ ...details, ...deploymentContext })
      : details.message + (deploymentContext ? `\nVersion ${deploymentContext.versionId}, idempotency key ${deploymentContext.idempotencyKey}` : ''));
    return error instanceof CliInputError || (error as NodeJS.ErrnoException).code?.startsWith('ERR_PARSE_ARGS') ? 2 : 1;
  }
}
