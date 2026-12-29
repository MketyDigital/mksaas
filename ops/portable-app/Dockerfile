# Native application only. Never use the existing production Worker deploy path.
# Select a reviewed immutable base digest before publishing a release.
FROM node:22-bookworm-slim AS build
WORKDIR /app
ENV HUSKY=0 NEXT_TELEMETRY_DISABLED=1
RUN corepack enable
COPY package.json pnpm-lock.yaml ./
# Preserve the audited local braces dependency in the frozen install layer.
COPY ops/vendor/braces ./ops/vendor/braces
RUN pnpm install --frozen-lockfile
COPY . .
RUN SKIP_ENV_VALIDATION=true MKETY_OCI_BUILD=true pnpm build:next

FROM node:22-bookworm-slim AS runtime
WORKDIR /app
ENV NODE_ENV=production NEXT_TELEMETRY_DISABLED=1 PORT=8080 HOSTNAME=0.0.0.0
# Traced dependencies, public assets, and immutable static build only.
COPY --from=build --chown=node:node /app/.next/standalone ./
COPY --from=build --chown=node:node /app/.next/static ./.next/static
COPY --from=build --chown=node:node /app/public ./public
RUN mkdir -p /app/.next/cache && chown node:node /app/.next/cache
USER node
EXPOSE 8080
CMD ["node", "server.js"]
