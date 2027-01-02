# syntax=docker/dockerfile:1.7
# PLAN production images (task 4.10). One multi-stage file, one shared build, four final targets:
#
#   docker build -f infrastructure/prod/Dockerfile --target api     -t plan/api:<tag>     .
#   docker build -f infrastructure/prod/Dockerfile --target worker  -t plan/worker:<tag>  .
#   docker build -f infrastructure/prod/Dockerfile --target web     -t plan/web:<tag>     .
#   docker build -f infrastructure/prod/Dockerfile --target migrate -t plan/migrate:<tag> .
#
# Runtime images (api, worker, web): pinned Node base, NODE_ENV=production, non-root user `node`, read-only app files
# owned by root, a HEALTHCHECK, production dependencies only (`pnpm deploy --prod`; the web app is the Next.js
# standalone server with only the traced files). No test doubles: @plan/testing and every mock server are dev-only and
# never copied; the web app is built WITHOUT NEXT_PUBLIC_ENABLE_DEV_TOOLS (inlined at build time, so it cannot be
# switched on later). `migrate` is a one-shot tool image (Prisma CLI + migrations) that runs as plan_migrator.

ARG NODE_IMAGE=node:22.24.0-bookworm-slim@sha256:bb1bfa8eeb0ecbb463fc52f1b689d147b73f53cc57ab6cf0d22eb27504e27070

# ---------------------------------------------------------------------------------------------------------------------
FROM ${NODE_IMAGE} AS base
ENV PNPM_HOME=/pnpm \
    PATH=/pnpm:$PATH \
    CI=true \
    HUSKY=0 \
    TURBO_TELEMETRY_DISABLED=1 \
    NEXT_TELEMETRY_DISABLED=1
# OpenSSL here too, so the Prisma schema engine downloaded at install time matches the migrate image's OpenSSL 3.
RUN apt-get update && apt-get upgrade -y --no-install-recommends && apt-get install -y --no-install-recommends openssl && rm -rf /var/lib/apt/lists/*
RUN corepack enable && corepack prepare pnpm@9.15.0 --activate

# ---------------------------------------------------------------------------------------------------------------------
FROM base AS build
WORKDIR /repo
COPY . .
RUN pnpm install --frozen-lockfile
# Packages, API and worker (tsc), then the web app as a standalone server. NEXT_PUBLIC_ENABLE_DEV_TOOLS is removed
# explicitly: dev surfaces (design-system gallery, role preview, mock session) are compiled out of the bundle.
RUN pnpm exec turbo run build --filter=@plan/api --filter=@plan/worker --filter=@plan/web^...
RUN env -u NEXT_PUBLIC_ENABLE_DEV_TOOLS NEXT_OUTPUT=standalone pnpm --filter @plan/web build
# Self-contained production trees: workspace dependencies are copied (their `files`, i.e. dist), devDependencies are
# not installed. The apps have no `files` field, so their own dist is copied explicitly.
RUN pnpm --filter @plan/api deploy --prod /out/api \
 && rm -rf /out/api/dist && cp -r apps/api/dist /out/api/dist \
 && pnpm --filter @plan/worker deploy --prod /out/worker \
 && rm -rf /out/worker/dist && cp -r apps/worker/dist /out/worker/dist
# start.mjs, the newest migration this build expects and the release name (for builds without a PLAN_VERSION argument).
RUN for d in /out/api /out/worker; do \
      cp infrastructure/prod/start/start.mjs "$d/start.mjs" \
      && ls packages/database/prisma/migrations | grep -E '^[0-9]' | sort | tail -n 1 > "$d/schema-head" \
      && sed -n 's/^## \[\([0-9][^]]*\)\].*/v\1/p' CHANGELOG.md | head -n 1 > "$d/release-version" \
      && test -s "$d/schema-head" && test -s "$d/release-version" \
      && node -e "import('$d/start.mjs').then((m) => m.loadPg().Client)" || exit 1; \
    done
# Standalone web: server + traced node_modules, plus the static assets Next.js leaves out of the standalone folder.
RUN mkdir -p /out/web \
 && cp -r apps/web/.next/standalone/. /out/web/ \
 && cp -r apps/web/.next/static /out/web/apps/web/.next/static \
 && cp infrastructure/prod/web/start.mjs /out/web/apps/web/start.mjs
# Test doubles out of the runtime trees: the mock HTTP servers (mock-social, mock-llm entry points) are removed.
# @plan/ai-sdk keeps its in-process mock module because the gateway imports it; it refuses NODE_ENV=production.
RUN find /out/api /out/worker -path '*/node_modules/@plan/social-connectors/dist/mock-server' -prune -exec rm -rf {} + \
 && find /out/api /out/worker -path '*/node_modules/@plan/ai-sdk/dist/mock-server/main.*' -exec rm -f {} +
# Guard: no test double or dev-only package may reach a runtime tree.
RUN for d in /out/api /out/worker /out/web; do \
      if find "$d" -path '*/node_modules/@plan/testing' -print -quit | grep -q .; then echo "@plan/testing in $d" >&2; exit 1; fi; \
      if find "$d" -path '*/node_modules/testcontainers' -print -quit | grep -q .; then echo "testcontainers in $d" >&2; exit 1; fi; \
      if find "$d" -path '*/node_modules/vitest' -print -quit | grep -q .; then echo "vitest in $d" >&2; exit 1; fi; \
    done

# ---------------------------------------------------------------------------------------------------------------------
FROM ${NODE_IMAGE} AS runtime
ENV NODE_ENV=production \
    NEXT_TELEMETRY_DISABLED=1
# Pick up Debian security fixes published after the pinned base image was built.
RUN apt-get update && apt-get upgrade -y --no-install-recommends && rm -rf /var/lib/apt/lists/*
# Drop npm/corepack/yarn from the runtime: nothing installs packages at run time.
RUN rm -rf /usr/local/lib/node_modules/npm /usr/local/lib/node_modules/corepack /usr/local/bin/npm \
      /usr/local/bin/npx /usr/local/bin/corepack /opt/yarn-* /usr/local/bin/yarn /usr/local/bin/yarnpkg
WORKDIR /app

# ---------------------------------------------------------------------------------------------------------------------
FROM runtime AS api
COPY --from=build /out/api /app
ARG PLAN_VERSION=dev
LABEL org.opencontainers.image.title="plan-api" org.opencontainers.image.version="${PLAN_VERSION}"
ENV PLAN_VERSION=${PLAN_VERSION} API_PORT=4000
USER node
EXPOSE 4000
HEALTHCHECK --interval=10s --timeout=5s --start-period=30s --retries=6 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:'+(process.env.API_PORT||4000)+'/health').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"]
CMD ["node", "start.mjs"]

# ---------------------------------------------------------------------------------------------------------------------
FROM runtime AS worker
COPY --from=build /out/worker /app
ARG PLAN_VERSION=dev
LABEL org.opencontainers.image.title="plan-worker" org.opencontainers.image.version="${PLAN_VERSION}"
ENV PLAN_VERSION=${PLAN_VERSION} WORKER_HEALTH_PORT=4100
USER node
EXPOSE 4100
HEALTHCHECK --interval=10s --timeout=5s --start-period=30s --retries=6 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:'+(process.env.WORKER_HEALTH_PORT||4100)+'/health').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"]
CMD ["node", "start.mjs"]

# ---------------------------------------------------------------------------------------------------------------------
FROM runtime AS web
COPY --from=build /out/web /app
ARG PLAN_VERSION=dev
LABEL org.opencontainers.image.title="plan-web" org.opencontainers.image.version="${PLAN_VERSION}"
ENV PLAN_VERSION=${PLAN_VERSION} PORT=3000 HOSTNAME=0.0.0.0
USER node
EXPOSE 3000
HEALTHCHECK --interval=10s --timeout=5s --start-period=30s --retries=6 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:'+(process.env.PORT||3000)+'/health').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"]
WORKDIR /app/apps/web
# Fail-fast wrapper: exits non-zero when the production trust settings are missing (see start.mjs).
CMD ["node", "start.mjs"]

# ---------------------------------------------------------------------------------------------------------------------
# Migration tool tree: only @plan/database and @plan/permissions, installed from the lockfile WITH the Prisma CLI (a
# devDependency of @plan/database; `pnpm deploy` cannot produce a non-production tree). Tool image, not a runtime.
FROM base AS migrate-build
WORKDIR /m
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY packages/database/package.json packages/database/
COPY packages/permissions/package.json packages/permissions/
RUN pnpm install --frozen-lockfile --filter "@plan/database..."
COPY --from=build /repo/packages/permissions/dist packages/permissions/dist
COPY --from=build /repo/packages/database/dist packages/database/dist
COPY packages/database/prisma packages/database/prisma
COPY packages/database/prisma.config.ts packages/database/
COPY infrastructure/prod/migrate/check-migrations.mjs infrastructure/prod/migrate/migration-safety.mjs infrastructure/prod/migrate/release.mjs packages/database/

# ---------------------------------------------------------------------------------------------------------------------
# One-shot: `check-migrations.mjs` (refuses a database that is ahead of this image or has a failed migration), then
# `prisma migrate deploy` and the permission catalog sync, all as plan_migrator (DATABASE_MIGRATION_URL).
FROM runtime AS migrate
# The Prisma schema engine links against OpenSSL (absent from the slim base); only this tool image gets it.
RUN apt-get update && apt-get install -y --no-install-recommends openssl && rm -rf /var/lib/apt/lists/*
# The folder in which release.mjs asks the backup service for a backup belongs to this group (infrastructure/backup).
RUN groupadd -g 10070 planbackup && usermod -aG planbackup node
COPY --from=migrate-build /m /app
ARG PLAN_VERSION=dev
LABEL org.opencontainers.image.title="plan-migrate" org.opencontainers.image.version="${PLAN_VERSION}"
ENV PLAN_VERSION=${PLAN_VERSION} CHECKPOINT_DISABLE=1 PRISMA_HIDE_UPDATE_MESSAGE=1
WORKDIR /app/packages/database
USER node
CMD ["sh", "-c", "node check-migrations.mjs && node_modules/.bin/prisma migrate deploy && node dist/sync-permissions-cli.js"]
