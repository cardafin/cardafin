# SPDX-License-Identifier: Apache-2.0
# Copyright 2026 Ajay George
#
# cardafin in one container: Node 24, the app, and SQLite on a volume.
#
#   docker build -t cardafin .
#   docker run --rm -p 8787:8787 -v cardafin-data:/data --env-file .env cardafin
#
# There is no build step: Node runs the TypeScript as it is, and the website is
# plain files. docs/HOSTING.md has the rest.

FROM node:24-bookworm-slim

ENV NODE_ENV=production
WORKDIR /app

# What the server needs to run, and nothing it does not: no dev tools, no test runner.
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund && npm cache clean --force

COPY src ./src
COPY web ./web
# The contract scripts the Contracts page reads (the compiled blueprint and its sources).
COPY contracts ./contracts
# Only for `npm run console` (the Dev network): the built-in test wallet's files.
COPY test-wallet ./test-wallet

# The database, and on a test network the mail file, live here: mount a volume.
RUN mkdir -p /data && chown node:node /data
VOLUME /data

ENV CARDAFIN_DATA_DIR=/data \
    CARDAFIN_HTTP_PORT=8787 \
    CARDAFIN_NETWORK=Preprod

USER node
EXPOSE 8787

HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:' + (process.env.CARDAFIN_HTTP_PORT || 8787) + '/v1/health').then((r) => process.exit(r.ok ? 0 : 1), () => process.exit(1))"

# The same command as `npm run serve`, without npm in between, so SIGTERM reaches the server and it shuts down cleanly.
CMD ["node", "--experimental-strip-types", "--disable-warning=ExperimentalWarning", "src/http/server.ts"]
