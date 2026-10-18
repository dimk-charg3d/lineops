# Перенос продакшена на PostgreSQL

По умолчанию сервер LineOps хранит журналы, решения, снимки смен и учётные записи в SQLite (`/data/lineops.db` в томе `lineops_data`). PostgreSQL включается переменной `DATABASE_URL` и ничего не требует менять в приложении: тот же интерфейс хранилища, версионные миграции (`server/migrations`, таблица `schema_migrations`), общий набор контрактных тестов на обоих адаптерах.

Файл SQLite при переходе не изменяется и остаётся точкой отката.

## Что нужно на сервере

- Docker Compose ≥ 2.20 (в `deploy/docker-compose.prod.yml` используется `depends_on … required: false`);
- образ `lineops-api` с кодом переноса: тег, собранный после коммита `feat(server): PostgreSQL…` (в образ входит `server/tools/sqlite-to-pg.mjs`).

## Порядок действий

Команды выполняются на сервере в каталоге приложения (рядом с `docker-compose.yml` и `.env`).

1. **Резервная копия SQLite.** Имя тома можно уточнить командой `docker volume ls | grep lineops_data`.
   ```bash
   docker run --rm -v lineops_lineops_data:/data -v "$PWD":/backup alpine \
     cp /data/lineops.db /backup/lineops.db.bak-$(date +%F)
   ```
2. **Параметры в `.env`:**
   ```
   COMPOSE_PROFILES=pg
   POSTGRES_PASSWORD=<длинный случайный пароль>
   DATABASE_URL=postgres://lineops:<тот же пароль>@db:5432/lineops
   ```
   Пароль без символов `@ : / ?` или закодированный в URL.
3. **Поднять только базу** и дождаться готовности:
   ```bash
   docker compose up -d db
   docker compose ps db        # состояние healthy
   ```
4. **Остановить api**, чтобы данные не менялись во время переноса:
   ```bash
   docker compose stop api
   ```
5. **Пробный прогон** (ничего не пишет, показывает число строк по таблицам):
   ```bash
   docker compose run --rm --no-deps api \
     node server/tools/sqlite-to-pg.mjs --sqlite /data/lineops.db --pg "$DATABASE_URL" --dry-run
   ```
6. **Перенос** (одна транзакция, в конце сверка числа строк; при ошибке в PostgreSQL ничего не остаётся):
   ```bash
   docker compose run --rm --no-deps api \
     node server/tools/sqlite-to-pg.mjs --sqlite /data/lineops.db --pg "$DATABASE_URL"
   ```
   Если в PostgreSQL уже есть данные, скрипт откажется работать; `--force` очищает таблицы и переносит заново.
7. **Запуск:**
   ```bash
   docker compose up -d
   docker compose logs api | grep -i postgresql     # «подключено к PostgreSQL»
   curl -fsS http://127.0.0.1:8091/api/health
   ```
   Секрет подписи токенов и PIN инженеров переезжают вместе с таблицей `meta`, поэтому выданные токены и привязки Telegram продолжают работать; открытые смены поднимаются с последних снимков.

## Откат

Убрать `DATABASE_URL` (и `COMPOSE_PROFILES=pg`) из `.env` и выполнить `docker compose up -d`: api вернётся на SQLite из тома `lineops_data`. Всё, что записано в PostgreSQL после перехода, в SQLite не попадёт (обратного переноса нет), поэтому откат разумно делать сразу, если что-то не так.

## Проверка перед выкаткой

Контрактные тесты и тест переноса запускаются на любой базе PostgreSQL (каждый тест переноса работает в своей схеме и удаляет её):
```bash
TEST_DATABASE_URL=postgres://user:pass@localhost:5432/test npm test
```
В CI это делает служба `postgres` в `.github/workflows/images.yml`.
