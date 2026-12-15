ARG NODE_IMAGE=node:26-bookworm-slim
ARG NGINX_IMAGE=nginx:1.30-alpine
ARG PNPM_VERSION=10.33.2
FROM docker.io/oven/bun:1.4.5 AS acp-compiler
FROM ${NODE_IMAGE} AS build
ARG PNPM_VERSION=10.33.2
WORKDIR /app
RUN npm install --global pnpm@${PNPM_VERSION}
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml tsconfig.json ./
COPY apps/web ./apps/web
COPY packages/contracts ./packages/contracts
COPY packages/acp-bridge ./packages/acp-bridge
COPY packages/context ./packages/context
COPY packages/database ./packages/database
COPY packages/auth ./packages/auth
COPY packages/git ./packages/git
COPY packages/policy ./packages/policy
COPY packages/reporting ./packages/reporting
RUN --mount=type=cache,id=concord-pnpm,target=/root/.local/share/pnpm/store pnpm install --frozen-lockfile
COPY --from=acp-compiler /usr/local/bin/bun /usr/local/bin/bun
COPY scripts/build-acp-downloads.sh scripts/
RUN apt-get update && apt-get install -y --no-install-recommends zip && rm -rf /var/lib/apt/lists/* \
    && sh scripts/build-acp-downloads.sh
ARG VITE_SENTRY_DSN
ARG VITE_SENTRY_RELEASE
ARG CONCORD_BUILD_COMMIT
RUN pnpm --filter @concord/web... build

FROM ${NGINX_IMAGE}
RUN apk add --no-cache util-linux
COPY apps/web/nginx.conf /etc/nginx/templates/default.conf.template
ENV AGENTSVIEW_AUTH_TOKEN=""
ENV NGINX_ENVSUBST_FILTER=^AGENTSVIEW_AUTH_TOKEN$
RUN chown -R 101:101 /etc/nginx/conf.d
COPY --from=build /app/apps/web/dist /usr/share/nginx/html
RUN mkdir -p /var/cache/nginx /var/log/nginx /run && chown -R 101:101 /var/cache/nginx /var/log/nginx /run /usr/share/nginx/html
USER 101:101
EXPOSE 8080
