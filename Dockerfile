FROM --platform=$BUILDPLATFORM oven/bun:1.4.5 AS build
WORKDIR /app
COPY package.json bun.lock ./
RUN bun install --frozen-lockfile
COPY . .
RUN bun --bun run build

FROM ghcr.io/typst/typst:0.15.1 AS typst
FROM oven/bun:1.4.5
WORKDIR /app
COPY --from=typst /bin/typst /usr/local/bin/typst
RUN typst --version && mkdir uploads && chown bun:bun uploads
COPY package.json bun.lock ./
RUN bun install --production --frozen-lockfile
COPY . .
COPY --from=build /app/build ./build
ENV NODE_ENV=production BODY_SIZE_LIMIT=11M
USER bun
CMD ["bun", "build/index.js"]
