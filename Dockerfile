# syntax=docker/dockerfile:1
# LineOps: статический сайт (React + Vite) за nginx. Сервер (цель api) необязателен:
# без него сайт работает как прежде, с ним появляются вход, журнал и телефоны инженеров.
#
#   docker build -t lineops-web .                 # образ с собранным сайтом
#   docker build --target test -t lineops-test .  # прогнать автотесты при сборке

# ── зависимости: слой кэшируется, пока не меняются package*.json ─────────────
# Базовые образы закреплены по хэшу: тот же тег завтра не подменит содержимое. Dependabot (docker) обновляет их запросами
FROM node:24-alpine@sha256:06d7adf3e0ef61a13f1d28682726366f97a15aa1888c934d3ecec86c33918b53 AS deps
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund

# Порядок стадий важен для сборщика без BuildKit: он собирает все стадии до целевой,
# поэтому ядро и сервер идут раньше тестов и сборки сайта (с выкачиванием аэропортов)

# ── ядро смены для сервера: тот же TypeScript, что в браузере, одним модулем ──
FROM deps AS engine
COPY . .
RUN npm run build:engine

# ── сервер: смена, журнал команд и решений, снимки, вход, телефоны инженеров ──
# docker build --target api -t lineops-api .
FROM node:24-alpine@sha256:06d7adf3e0ef61a13f1d28682726366f97a15aa1888c934d3ecec86c33918b53 AS api
ARG LINEOPS_VERSION=dev
ARG LINEOPS_BUILT_AT=
LABEL org.opencontainers.image.title="LineOps API" \
      org.opencontainers.image.vendor="charg3d" \
      org.opencontainers.image.authors="charg3d" \
      org.opencontainers.image.source="https://github.com/dimk-charg3d/lineops" \
      org.opencontainers.image.revision="$LINEOPS_VERSION"
WORKDIR /app
ENV NODE_ENV=production LINEOPS_DB=/data/lineops.db LINEOPS_VERSION=$LINEOPS_VERSION LINEOPS_BUILT_AT=$LINEOPS_BUILT_AT
# Только зависимости сервера (ws): React и сборка в образ не попадают
COPY server/package.json server/package-lock.json ./server/
RUN cd server && npm ci --omit=dev --no-audit --no-fund
COPY server ./server
COPY --from=engine /app/server/build ./server/build
RUN mkdir -p /data && chown node:node /data
USER node
VOLUME /data
EXPOSE 8787
HEALTHCHECK --interval=30s --timeout=3s --retries=3 CMD wget -qO- http://127.0.0.1:8787/healthz >/dev/null || exit 1
CMD ["node", "server/index.mjs"]

# ── автотесты (docker compose --profile test run --rm test) ─────────────────
FROM deps AS test
COPY . .
# тесты хранилища импортируют pg из server/node_modules
RUN cd server && npm ci --no-audit --no-fund
CMD ["npm", "test"]

# ── сборка: tsc + vite build, плюс офлайн-версия одним файлом ───────────────
# Версия (хеш коммита) приходит из CI аргументом: .git в образ не копируется.
# LineOps.html кладётся рядом с сайтом: его можно скачать с демо и открыть без сети
FROM deps AS build
ARG LINEOPS_VERSION=dev
# Каталог аэропортов России из OSM (выпадающий список в редакторе полигона, работает без сети):
#   all  — выкачать при сборке; что уже лежит в public/airports (npm run airports:fetch), не перекачивается
#   cached — взять только то, что уже лежит в public/airports, без сети
#   none — собрать без каталога: аэропорты загружаются из сети по запросу
ARG LINEOPS_AIRPORTS=all
ENV LINEOPS_VERSION=$LINEOPS_VERSION
COPY . .
# Сеть при сборке может не пустить к Overpass: сайт всё равно собирается, недостающие аэропорты грузятся по запросу
RUN case "$LINEOPS_AIRPORTS" in \
      none) rm -rf public/airports ;; \
      cached) ls public/airports/index.json >/dev/null 2>&1 || echo "каталога аэропортов нет — аэропорты загрузятся из сети по запросу" ;; \
      *) npm run airports:fetch -- --pause 3000 || echo "каталог аэропортов неполный — недостающие загрузятся из сети" ;; \
    esac; rm -f public/airports/*.tmp
RUN npm run build && npm run build:offline && cp dist-offline/LineOps.html dist/LineOps.html

# ── итоговый образ ──────────────────────────────────────────────────────────
# nginx без прав root: master-процесс работает от пользователя nginx и слушает 8080
FROM nginxinc/nginx-unprivileged:1.31-alpine@sha256:b5047b9b76845eac124358373c6852377c52e4b05834a47647e955dd91cb8f1e AS web
ARG LINEOPS_VERSION=dev
LABEL org.opencontainers.image.title="LineOps" \
      org.opencontainers.image.description="Диспетчеризация оперативного ТО воздушных судов на перроне" \
      org.opencontainers.image.vendor="charg3d" \
      org.opencontainers.image.authors="charg3d" \
      org.opencontainers.image.source="https://github.com/dimk-charg3d/lineops" \
      org.opencontainers.image.revision="$LINEOPS_VERSION"
COPY deploy/nginx.conf /etc/nginx/conf.d/default.conf
COPY deploy/security-headers.conf deploy/csp.conf /etc/nginx/snippets/
COPY --from=build /app/dist /usr/share/nginx/html
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=3s --retries=3 CMD wget -qO- http://127.0.0.1:8080/healthz >/dev/null || exit 1
