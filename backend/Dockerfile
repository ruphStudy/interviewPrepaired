# Multi-stage build: the builder installs dev+prod dependencies and compiles TypeScript; the runtime stage installs
# production dependencies only and copies the compiled dist/ output.
#
# QA-BL-460 (QA-6C): the previous node:18-alpine image could not start (logger.ts writes <cwd>/logs, /app was
# root-owned, the process runs as USER node), could not render PDFs (puppeteer's downloaded Chrome is a glibc build
# cached under root's home: unusable on Alpine/musl and by USER node) and ran a Node.js version below the supported
# engines (@aws-sdk requires >= 20). Now:
#  - a supported Node.js LTS line on Debian slim;
#  - PDFs use the distribution Chromium (security updates through apt), found via PUPPETEER_EXECUTABLE_PATH;
#    puppeteer never downloads a browser (PUPPETEER_SKIP_DOWNLOAD). The Chromium sandbox stays enabled: never set
#    PDF_CHROMIUM_DISABLE_SANDBOX in production (PDFService renders untrusted text, QA-BL-049);
#  - a node-owned /app/logs, and the process runs as the non-root node user.

FROM node:24-trixie-slim AS builder

WORKDIR /app
ENV PUPPETEER_SKIP_DOWNLOAD=true

COPY package*.json ./
RUN npm ci

COPY . .
# tsc against mongoose 9's types needs about 2.4 GB; the container's default Node heap (~2.2 GB) is too small.
RUN NODE_OPTIONS=--max-old-space-size=4096 npm run build

FROM node:24-trixie-slim

WORKDIR /app

ENV NODE_ENV=production \
    PUPPETEER_SKIP_DOWNLOAD=true \
    PUPPETEER_EXECUTABLE_PATH=/usr/bin/chromium

RUN apt-get update \
  && apt-get install -y --no-install-recommends chromium fonts-liberation ca-certificates \
  && rm -rf /var/lib/apt/lists/*

COPY package*.json ./
RUN npm ci --omit=dev && npm cache clean --force

COPY --from=builder /app/dist ./dist

# logger.ts writes to <cwd>/logs; /app itself stays root-owned (read-only for the app).
RUN mkdir -p /app/logs && chown node:node /app/logs

EXPOSE 5000

# Cheap liveness check only — no DB/dependency call (see GET /health).
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD node -e "require('http').get('http://127.0.0.1:' + (process.env.PORT || 5000) + '/health', (res) => process.exit(res.statusCode === 200 ? 0 : 1)).on('error', () => process.exit(1))"

USER node

CMD ["node", "dist/server.js"]
