# Dedicated preview origin only; no customer code executes in this image.
FROM node:22-bookworm-slim AS build
WORKDIR /app
ENV HUSKY=0
RUN corepack enable
COPY package.json pnpm-lock.yaml ./
COPY ops/vendor/braces ./ops/vendor/braces
RUN pnpm install --frozen-lockfile
COPY . .
RUN node scripts/build-workspace-preview-host.mjs

FROM node:22-bookworm-slim
WORKDIR /app
ENV NODE_ENV=production PORT=8080 MKETY_WORKSPACE_PREVIEW_HOST_ENABLED=false
COPY --from=build --chown=node:node /app/dist/workspace-preview/index.cjs ./index.cjs
USER node
EXPOSE 8080
CMD ["node","index.cjs"]
