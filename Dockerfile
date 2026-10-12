# syntax=docker/dockerfile:1
# LineOps: статический сайт (React + Vite) за nginx. База данных и сервер приложения не нужны.
#
#   docker build -t lineops-web .                 # образ с собранным сайтом
#   docker build --target test -t lineops-test .  # прогнать автотесты при сборке

# ── зависимости: слой кэшируется, пока не меняются package*.json ─────────────
FROM node:24-alpine AS deps
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund

# ── автотесты (docker compose --profile test run --rm test) ─────────────────
FROM deps AS test
COPY . .
CMD ["npm", "test"]

# ── сборка: tsc + vite build ────────────────────────────────────────────────
FROM deps AS build
COPY . .
RUN npm run build

# ── итоговый образ ──────────────────────────────────────────────────────────
FROM nginx:1.27-alpine AS web
LABEL org.opencontainers.image.title="LineOps" \
      org.opencontainers.image.description="Диспетчеризация оперативного ТО воздушных судов на перроне" \
      org.opencontainers.image.source="https://github.com/dimk-charg3d/lineops"
COPY nginx.conf /etc/nginx/conf.d/default.conf
COPY --from=build /app/dist /usr/share/nginx/html
EXPOSE 80
HEALTHCHECK --interval=30s --timeout=3s --retries=3 CMD wget -qO- http://127.0.0.1/healthz >/dev/null || exit 1
