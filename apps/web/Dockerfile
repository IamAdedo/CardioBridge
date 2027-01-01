# syntax=docker/dockerfile:1
# Build context: repository root (see docker-compose.yml).
#   docker build -f apps/web/Dockerfile -t cardiobridge-web .

FROM node:24-bookworm-slim AS deps
WORKDIR /app
COPY apps/web/package.json apps/web/package-lock.json ./
RUN npm ci

FROM node:24-bookworm-slim AS builder
WORKDIR /app
ENV NEXT_TELEMETRY_DISABLED=1 \
    NEXT_OUTPUT_STANDALONE=1
COPY --from=deps /app/node_modules ./node_modules
COPY apps/web ./
RUN npm run build

FROM node:24-bookworm-slim AS runner
WORKDIR /app
ENV NODE_ENV=production \
    NEXT_TELEMETRY_DISABLED=1 \
    PORT=3000 \
    HOSTNAME=0.0.0.0 \
    STORAGE_DIR=/data/storage

RUN groupadd --system --gid 1001 nodejs \
 && useradd --system --uid 1001 --gid nodejs nextjs \
 && mkdir -p /data/storage /app/scripts /db/migrations \
 && chown -R nextjs:nodejs /data /db /app

# Next.js standalone server, static assets, and public assets (PWA, samples, pdf.worker).
COPY --from=builder --chown=nextjs:nodejs /app/public ./public
COPY --from=builder --chown=nextjs:nodejs /app/.next/standalone ./
COPY --from=builder --chown=nextjs:nodejs /app/.next/static ./.next/static

# Operational scripts + SQL migrations. /app/scripts resolves repoRoot to "/", so
# migrations must live at /db/migrations inside the image.
COPY --chown=nextjs:nodejs apps/web/scripts/db-setup.mjs apps/web/scripts/load-env.mjs apps/web/scripts/seed.mjs apps/web/scripts/purge-expired.mjs apps/web/scripts/rotate-storage-key.mjs apps/web/scripts/manage-clinician.mjs ./scripts/
COPY --chown=nextjs:nodejs db/migrations /db/migrations
COPY --chown=nextjs:nodejs apps/web/docker-entrypoint.sh ./docker-entrypoint.sh
RUN chmod +x ./docker-entrypoint.sh

USER nextjs
EXPOSE 3000

HEALTHCHECK --interval=20s --timeout=5s --start-period=20s --retries=5 \
  CMD node -e "fetch('http://127.0.0.1:3000/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

ENTRYPOINT ["./docker-entrypoint.sh"]
