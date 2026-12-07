import 'reflect-metadata';
import { Catch, HttpException, Module, type ArgumentsHost, type ExceptionFilter } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import type { Request, Response, NextFunction } from 'express';
import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { loadEnvFile } from 'node:process';
import { Prisma } from '@560/database';
import { InvalidArtifact } from '@560/validation';
import { ProviderError } from '@560/deployments';
import { APP, ApiContext } from './context.ts';
import { ApiError } from './common.ts';
import { describeRequests } from './openapi.ts';
import { ProjectAccountsController } from './project-accounts.controller.ts';
import { ArtifactsController } from './artifacts.controller.ts';
import { DeploymentsController } from './deployments.controller.ts';
import { ManagementController } from './management.controller.ts';
import { AccountSettingsController } from './account-settings.controller.ts';
import { SiteSettingsController } from './site-settings.controller.ts';
import { GitHubSourceController } from './github-source.controller.ts';
import { GitHubArchiveController } from './github-archive.controller.ts';
import { ProjectBackendController } from './project-backend.controller.ts';
import { ProjectMigrationsController } from './project-migrations.controller.ts';
import { PlatformOperationsController } from './platform-operations.controller.ts';
import { SsoController } from './sso.controller.ts';
import { WorkspaceBackupsController } from './workspace-backup.controller.ts';
import { PublicSitesController } from './public-sites.controller.ts';
import { publishedSiteMiddleware } from './public-sites-http.ts';
import { startGitHubPolling } from './github-source.ts';

@Catch()
class SafeErrorFilter implements ExceptionFilter {
  catch(error: unknown, host: ArgumentsHost) {
    const response = host.switchToHttp().getResponse<Response>();
    const requestId = response.getHeader('x-request-id');
    if (response.headersSent) {
      response.end();
      return;
    }
    let status = 500;
    let code = 'INTERNAL_ERROR';
    let message = '请求处理失败';
    if (error instanceof ApiError) {
      status = error.getStatus();
      code = error.code;
      message = error.message;
    } else if (error instanceof InvalidArtifact) {
      status = 400;
      code = 'INVALID_ARTIFACT';
      message = error.message;
    } else if (error instanceof ProviderError) {
      status = error.code === 'RATE_LIMITED' ? 429 : error.code === 'CONFLICT' ? 409 : 502;
      code = error.code;
      message = '托管服务未完成请求，请检查授权与服务状态';
    } else if (error instanceof Prisma.PrismaClientKnownRequestError && ['P2002', 'P2003', 'P2025'].includes(error.code)) {
      status = error.code === 'P2025' ? 404 : 409;
      code = error.code === 'P2025' ? 'NOT_FOUND' : 'CONFLICT';
      message = code === 'CONFLICT' ? '资源与现有记录冲突' : '资源不存在';
    } else if (error instanceof HttpException) {
      status = error.getStatus();
      code = status < 500 ? 'REQUEST_REJECTED' : code;
      message = status < 500 ? '请求被拒绝' : message;
    }
    if (status >= 500) console.error('API error', requestId, code);
    response.status(status).json({ code, message, requestId });
  }
}

async function start() {
  if (existsSync('.env')) loadEnvFile('.env');
  const ctx = new ApiContext();
  try {
    await ctx.init();
  } catch (error) {
    await ctx.close();
    throw error;
  }

  @Module({
    providers: [{ provide: APP, useValue: ctx }],
    controllers: [ProjectAccountsController, ArtifactsController, DeploymentsController, ManagementController, SiteSettingsController,
      GitHubSourceController, GitHubArchiveController, ProjectBackendController, ProjectMigrationsController, PlatformOperationsController, SsoController,
      WorkspaceBackupsController, PublicSitesController, AccountSettingsController],
  })
  class AppModule {}

  const app = await NestFactory.create(AppModule, { logger: ['error', 'warn'], abortOnError: false });
  app.setGlobalPrefix('api/v1');
  app.useGlobalFilters(new SafeErrorFilter());
  app.use(publishedSiteMiddleware(ctx));
  app.use((_request: Request, response: Response, next: NextFunction) => {
    response.set({
      'X-Request-Id': randomUUID(),
      'X-Content-Type-Options': 'nosniff',
      'Cache-Control': 'private, no-store',
      'Referrer-Policy': 'no-referrer',
    });
    next();
  });
  const swagger = new DocumentBuilder()
    .setTitle('560 Static Deploy API')
    .setDescription('工作空间资源和静态产物部署。受保护接口接受会话 Cookie 或 Scope API Token。多工作空间请求使用 X-Workspace-Id。')
    .setVersion('1.0')
    .addBearerAuth()
    .addCookieAuth('deploy560_session')
    .build();
  const document = SwaggerModule.createDocument(app, swagger);
  describeRequests(document);
  SwaggerModule.setup('api/docs', app, document, { jsonDocumentUrl: '/api/docs-json' });
  const port = Number(process.env.API_PORT || '4000');
  const server = await app.listen(port, process.env.API_HOST || '127.0.0.1');
  const stopGitHubPolling = startGitHubPolling(ctx);
  server.requestTimeout = 300000;
  console.log('560 API listening on port ' + port);

  let closing = false;
  async function stop() {
    if (closing) return;
    closing = true;
    const polling = stopGitHubPolling();
    await app.close();
    await polling;
    await ctx.close();
  }
  process.once('SIGINT', () => { void stop(); });
  process.once('SIGTERM', () => { void stop(); });
}

start().catch(() => {
  console.error('API could not start. Check database migrations, credentials and configuration.');
  process.exitCode = 1;
});
