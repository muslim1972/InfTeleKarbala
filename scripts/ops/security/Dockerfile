# Optional second isolation boundary. Build from the repository root.
FROM node:24-bookworm-slim
WORKDIR /work
COPY --chown=node:node package.json ./
COPY --chown=node:node node_modules/@electric-sql/pglite/ ./node_modules/@electric-sql/pglite/
COPY --chown=node:node supabase/migrations/ ./supabase/migrations/
COPY --chown=node:node src/utils/passwordPolicy.ts ./src/utils/
COPY --chown=node:node src/components/auth/supervision.ts ./src/components/auth/
COPY --chown=node:node scripts/ops/security/*.mjs ./scripts/ops/security/
COPY --chown=node:node src/context/AuthContext.tsx ./src/context/
COPY --chown=node:node src/utils/offlineReadCache.ts ./src/utils/
USER node
ENV TZ=UTC
CMD ["node","--permission","--allow-fs-read=/work","scripts/ops/security/sandbox.mjs"]
