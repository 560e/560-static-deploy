import { randomUUID } from 'node:crypto';
import { isAbsolute } from 'node:path';
import { DeployClient, errorDetails } from '@560/api-client';
import { readStaticSource } from '@560/api-client/files';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';

const id = z.string().regex(/^[A-Za-z0-9_-]{1,255}$/);
const page = { cursor: id.optional(), limit: z.number().int().min(1).max(100).optional() };
const routing = z.enum(['STATIC', 'SPA']);
const slug = z.string().regex(/^[a-z0-9](?:[a-z0-9-]{0,47}[a-z0-9])?$/);
const idempotencyKey = z.string().regex(/^[A-Za-z0-9_.:-]{1,128}$/).optional();
const readOnly = { readOnlyHint: true, destructiveHint: false, openWorldHint: true };
const create = { readOnlyHint: false, destructiveHint: false, openWorldHint: true };
const publish = { readOnlyHint: false, destructiveHint: true, openWorldHint: true };

function reply(data: Record<string, unknown>, isError = false) {
  return {
    content: [{ type: 'text' as const, text: JSON.stringify(data) }],
    structuredContent: data,
    isError,
  };
}

function createServer(client: DeployClient, uploadRoot?: string) {
  const server = new McpServer({ name: '560-static-deploy', version: '0.1.0' });
  function register<Shape extends z.ZodRawShape>(
    name: string, description: string, shape: Shape,
    annotations: typeof readOnly,
    handler: (input: z.output<z.ZodObject<Shape>>) => Promise<Record<string, unknown>>,
  ) {
    const schema = z.object(shape).strict();
    server.registerTool<z.ZodType, typeof schema>(name, { description, inputSchema: schema, annotations }, async (input) => {
      try {
        return reply(await handler(input as z.output<z.ZodObject<Shape>>));
      } catch (error) {
        const details = (error as NodeJS.ErrnoException).syscall
          ? { code: 'LOCAL_FILE_ERROR', message: 'The approved source could not be read.' }
          : errorDetails(error);
        return reply(details, true);
      }
    });
  }

  register('list_projects', 'List projects visible to the configured workspace token.', page, readOnly,
    (pagination) => client.listProjects(pagination));
  register('get_project', 'Look up a project by ID.', { projectId: id }, readOnly,
    ({ projectId }) => client.getProject(projectId));
  register('create_project', 'Create a static site project in the configured workspace.', {
    name: z.string().min(1).max(120), slug,
    description: z.string().max(5_000).optional(), routing: routing.optional(),
  }, create, (input) => client.createProject({ ...input, routing: input.routing ?? 'STATIC' }));
  register('list_providers', 'List hosting providers and their runtime capabilities.', {}, readOnly,
    () => client.listProviders());
  register('list_provider_accounts', 'List masked provider accounts in the configured workspace.', page, readOnly,
    (pagination) => client.listAccounts(pagination));
  register('recommend_provider', 'Recommend eligible providers for an artifact size, file count, and optional region.', {
    size: z.number().int().nonnegative(), fileCount: z.number().int().positive(), region: z.string().max(100).optional(),
  }, readOnly, (input) => client.recommend(input));
  register('list_versions', 'List immutable versions in a project.', { projectId: id, ...page }, readOnly,
    ({ projectId, ...pagination }) => client.listVersions(projectId, pagination));
  register('list_targets', 'List deployment targets and their known URLs.', { projectId: id }, readOnly,
    ({ projectId }) => client.listTargets(projectId));
  register('create_target', 'Register a local deployment target backed by an authorized provider account.', {
    projectId: id, accountId: id, name: slug.optional(),
  }, create, ({ projectId, ...input }) => client.createTarget(projectId, input));
  if (uploadRoot) {
    register('upload_static_site', 'Upload an HTML file, ZIP, or static build directory from the configured local root. Returns an artifact ID.', {
      path: z.string().min(1).max(1_024), root: z.string().min(1).max(220).optional(),
    }, create, async ({ path, root }) => {
      const source = await readStaticSource(path, uploadRoot);
      return client.upload(source.filename, source.bytes, root);
    });
  }
  register('create_version', 'Create an immutable project version using an uploaded artifact ID.', {
    projectId: id, artifactId: id, message: z.string().max(1_000).optional(), routing: routing.optional(),
  }, create, ({ projectId, ...input }) => client.createVersion(projectId, input));
  register('deploy_version', 'Start a deployment batch for an immutable version. Query each deployment ID for the verified URL.', {
    projectId: id, versionId: id, targetIds: z.array(id).min(1).max(20),
    mode: z.enum(['PRODUCTION', 'PREVIEW']).optional(), idempotencyKey,
  }, publish, async ({ projectId, idempotencyKey, ...input }) => {
    const key = idempotencyKey ?? randomUUID();
    return { ...(await client.deploy(projectId, input, key)), idempotencyKey: key };
  });
  register('get_deployment', 'Get a deployment status, remote references, and verified access URL when available.', {
    deploymentId: id,
  }, readOnly, ({ deploymentId }) => client.getDeployment(deploymentId));
  register('get_deployment_logs', 'Get sanitized deployment logs after an optional sequence cursor.', {
    deploymentId: id, after: z.number().int().nonnegative().max(2_147_483_647).optional(),
  }, readOnly, ({ deploymentId, after }) => client.getLogs(deploymentId, after));
  register('rollback_deployment', 'Request rollback to a prior immutable version for the same target.', {
    deploymentId: id, versionId: id.optional(), idempotencyKey,
  }, publish, async ({ deploymentId, versionId, idempotencyKey }) => {
    const key = idempotencyKey ?? randomUUID();
    return { ...(await client.rollback(deploymentId, versionId, key)), idempotencyKey: key };
  });
  return server;
}

try {
  const origin = process.env.DEPLOY560_ORIGIN?.trim();
  const token = process.env.DEPLOY560_TOKEN?.trim();
  const workspaceId = process.env.DEPLOY560_WORKSPACE?.trim();
  if (!origin || !token || !workspaceId) {
    throw new Error('Configure DEPLOY560_ORIGIN, DEPLOY560_TOKEN, and DEPLOY560_WORKSPACE.');
  }
  const uploadRoot = process.env.DEPLOY560_UPLOAD_ROOT;
  if (uploadRoot && !isAbsolute(uploadRoot)) throw new Error('DEPLOY560_UPLOAD_ROOT must be an absolute directory path.');
  await createServer(new DeployClient({ origin, token, workspaceId }), uploadRoot).connect(new StdioServerTransport());
} catch (error) {
  process.stderr.write(`${errorDetails(error).message}\n`);
  process.exitCode = 1;
}
