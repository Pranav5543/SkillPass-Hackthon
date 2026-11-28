# One image for every Node service; docker-compose picks the entrypoint per container.
# Services stay independently deployable: each runs as its own container with its own DB and env.
FROM node:22-slim
WORKDIR /app
# pnpm pinned via npm (more predictable than corepack on fresh machines)
RUN npm install -g pnpm@10.28.0 --no-fund --no-audit
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml tsconfig.json ./
COPY packages/shared/package.json packages/shared/
COPY services/batch-workflow/package.json services/batch-workflow/
COPY services/certificate/package.json services/certificate/
COPY services/verification/package.json services/verification/
COPY services/edge-publisher/package.json services/edge-publisher/
COPY services/notification/package.json services/notification/
COPY mocks/package.json mocks/
RUN pnpm install --frozen-lockfile
COPY . .
# writable mount points for named volumes (PDFs, signing key, edge files) owned by the non-root user
RUN mkdir -p /data/storage /data/keys /data/edge && chown -R node:node /data /app
USER node
CMD ["npx", "tsx", "services/batch-workflow/src/main.ts"]
