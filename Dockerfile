FROM node:24.14.0-trixie-slim@sha256:8c8f12cedb96c3b59642cf30d713943c2b223990c9919b96a141681f62e6e292 AS base
ENV COREPACK_HOME=/opt/corepack
RUN apt-get update \
    && apt-get install -y --no-install-recommends ca-certificates openssl \
    && rm -rf /var/lib/apt/lists/* \
    && corepack enable \
    && corepack install --global pnpm@10.13.1 \
    && install -d -o node -g node -m 0755 /app \
    && install -d -o node -g node -m 0700 /var/lib/560deploy
WORKDIR /app

FROM base AS workspace
COPY --chown=node:node . .
USER node
RUN pnpm install --frozen-lockfile
RUN DATABASE_URL=postgresql://build:build@localhost:5432/build pnpm db:generate

FROM workspace AS api
USER root
ARG ARCHIVE_GIT_VERSION=1:2.47.3-0+deb13u1
RUN apt-get update \
    && apt-get install -y --no-install-recommends "git=$ARCHIVE_GIT_VERSION" "git-man=$ARCHIVE_GIT_VERSION" \
    && rm -rf /var/lib/apt/lists/*
USER node
ENV NODE_ENV=production
EXPOSE 4000
CMD ["pnpm", "api"]

FROM workspace AS worker
ENV NODE_ENV=production
CMD ["pnpm", "worker"]

FROM workspace AS web-build
ARG API_ORIGIN=http://api:4000
ENV API_ORIGIN=${API_ORIGIN} NEXT_TELEMETRY_DISABLED=1
RUN pnpm --filter @560/web build
RUN set -eu; \
    standalone=apps/web/.next/standalone; \
    app=.; \
    if [ -f "$standalone/apps/web/server.js" ]; then app=apps/web; fi; \
    test -f "$standalone/$app/server.js"; \
    mkdir -p "$standalone/$app/.next"; \
    cp -r apps/web/.next/static "$standalone/$app/.next/static"; \
    if [ -d apps/web/public ]; then cp -r apps/web/public "$standalone/$app/public"; fi

FROM base AS web
ARG API_ORIGIN=http://api:4000
ENV NODE_ENV=production NEXT_TELEMETRY_DISABLED=1 HOSTNAME=0.0.0.0 PORT=3000 API_ORIGIN=${API_ORIGIN}
COPY --from=web-build --chown=node:node /app/apps/web/.next/standalone /app
COPY --chown=node:node docker/start-web.sh /app/start-web.sh
USER node
EXPOSE 3000
CMD ["sh", "/app/start-web.sh"]
