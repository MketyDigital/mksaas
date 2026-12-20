# Offline build only; pin an approved immutable base before publication.
FROM node:22-bookworm-slim AS dependencies
WORKDIR /app
ENV HUSKY=0
RUN corepack enable
COPY package.json pnpm-lock.yaml ./
COPY ops/vendor/braces ./ops/vendor/braces
RUN pnpm install --frozen-lockfile && pnpm prune --prod
FROM node:22-bookworm-slim
WORKDIR /app
ENV NODE_ENV=production
COPY --from=dependencies --chown=node:node /app/node_modules ./node_modules
COPY --chown=node:node package.json ./
COPY --chown=node:node ops/workspace-pdf/extract.mjs ops/workspace-pdf/server.mjs ./ops/workspace-pdf/
USER node
EXPOSE 8080
CMD ["node","ops/workspace-pdf/server.mjs"]
