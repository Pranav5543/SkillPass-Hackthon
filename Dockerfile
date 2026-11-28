# One image for every Node service; docker-compose picks the entrypoint per container.
# Services stay independently deployable: each runs as its own container with its own DB and env.
FROM node:22-slim
WORKDIR /app
# pnpm pinned via npm (more predictable than corepack on fresh machines)
RUN npm install -g pnpm@10.28.0 --no-fund --no-audit
# copy the whole workspace (node_modules excluded by .dockerignore), then install every package's dependencies
COPY . .
RUN pnpm install --frozen-lockfile
# writable mount points for named volumes (PDFs, signing key, edge files) owned by the non-root user
RUN mkdir -p /data/storage /data/keys /data/edge && chown -R node:node /data /app
USER node
CMD ["npx", "tsx", "services/batch-workflow/src/main.ts"]