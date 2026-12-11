# One image, several roles: pass the entrypoint as the command (see docker-compose.yml).
FROM oven/bun:1 AS build
WORKDIR /app
COPY package.json tsconfig.json ./
RUN bun install
COPY . .
RUN bun run build:client

FROM oven/bun:1-slim
WORKDIR /app
ENV NODE_ENV=production
COPY --from=build /app /app
RUN mkdir -p /app/data && chown -R bun:bun /app/data
USER bun
CMD ["bun", "servers/master-server/main.ts"]
