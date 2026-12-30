# Развёртывание

## Варианты запуска

| Способ | Команда | Что нужно |
|---|---|---|
| Демо | https://charg3d.ru/lineops/ | браузер |
| Офлайн-файл | `npm run build:offline` → `dist-offline/LineOps.html` | Node.js для сборки |
| Скрипт | `./LineOps.sh start` (Linux/macOS), `LineOps.bat start` (Windows) | Docker или Go + Node.js |
| Docker Compose | `docker compose up -d --build` | Docker |
| Вручную | `npm run build && npm run server` + `npx vite preview` | Node.js 22.13+, Go 1.26+ |
| Разработка | `npm run dev`, во втором окне `npm run server` | Node.js, Go |

`LineOps.sh start` сам выбирает Docker, локальную сборку или офлайн-файл. Полезные флаги: `--pg` (PostgreSQL), `--cached` (каталог аэропортов без сети), `--fast` (без каталога), `--stt` (локальный Whisper), `--lineprx` (LineProxy), `--relay=root@VPS` (туннель через VPS), `--node` (без Docker). `./LineOps.sh stop`, `status`, `logs`.

## Прод на сервере

Прод собирается из готовых образов GHCR: `lineops-web` (nginx со статикой) и `lineops-api` (Go-бинарник). Сборка на сервере не нужна.

```bash
deploy/deploy.sh charg3d.ru                 # текущий коммит
deploy/deploy.sh charg3d.ru --tag 71200d7   # конкретная версия
deploy/deploy.sh charg3d.ru --rollback      # предыдущая версия
```

Что делает скрипт: проверяет, что коммит в `origin/main` и CI собрал образы; копирует compose и nginx-конфиг; скачивает образы, перезапускает контейнеры, ждёт healthcheck и проверяет `/api/health` снаружи. При ошибке возвращает предыдущую версию. Секреты и переменные лежат в `/srv/apps/lineops/.env` (шаблон — `.env.example`): `LINEOPS_ENGINEER_PIN`, пароли ролей, `LINEOPS_DATA_KEY`, `LINEOPS_JWT_SECRET`, токен Telegram, параметры PostgreSQL.

CI `.github/workflows/images.yml` на push в `main` запускает тесты, Go-тесты с race, differential, собирает и пушит образы, сканирует их и вызывает `deploy/deploy.sh`. Автодеплой работает, если в GitHub заданы `DEPLOY_PASSWORD` или `DEPLOY_SSH_KEY` и `DEPLOY_HOST` (по умолчанию `charg3d.ru`).

## PostgreSQL

По умолчанию API пишет в SQLite в томе `lineops_data`. Для PostgreSQL:

1. Задать `POSTGRES_PASSWORD` и `DATABASE_URL=postgres://lineops:<пароль>@db:5432/lineops`.
2. Поднять контейнер базы: `docker compose --profile pg up -d db` (или `./LineOps.sh start --pg`).
3. Перезапустить `api`. Миграции применяются при старте, они лежат в `engine-go/internal/store/migrations`.

Перенос данных из SQLite: `node server/tools/sqlite-to-pg.mjs --sqlite /data/lineops.db --pg postgres://...` (сначала с `--dry-run`). Откат: вернуть `DATABASE_URL` на SQLite и перезапустить API. Перед переносом сделать копию тома и проверить смены на тестовой базе.

## LineProxy

LineProxy — отдельный узел для телефонов инженеров, которым нужен доступ к серверу смены из другой сети. Он остаётся Node-сервисом: исходники в `server/proxy`, сборка — `npm run build:proxy` → `dist-proxy/lineproxy.mjs`, на сервере работает как `lineproxy.service` на порту 8443.

```bash
scripts/lineproxy/install.sh            # установка узла на VPS
scripts/lineproxy/relay-setup.sh        # обратный туннель к ноутбуку
./LineOps.sh start --lineprx            # локальный узел и QR для телефонов
./LineOps.sh start --relay=root@VPS     # через VPS
```

Nginx проксирует `/lineops/lp` на узел 127.0.0.1:8443. В приложении инженера маршруты задаются в настройках или приходят из APK (`scripts/apk/endpoints.local.json`). Для работы узла нужен Node.js 20+ и SSH-ключ к VPS.

## Автономный запуск

Офлайн-файл `LineOps.html` содержит клиент, движок, граф SVO и данные каталога. Сервер и интернет не нужны; смена считается в браузере. Для разных устройств нужен сервер смены или LineProxy. Каталог аэропортов собирается `npm run airports:fetch` (Overpass) и кладётся в `public/airports`.
