# Дизайн: полный паритет Go-бэкенда LineOps с Node

Дата: 2026-12-01. Статус: draft, ожидает ревью пользователя.

## Контекст

Production-образ `api` уже собирает `engine-go/cmd/lineops-server`, но Go-сервер
пока не является полноценной заменой Node. Аудит 2026-12-01 показал:

- Go-сервер запускается, открывает существующую копию `data/lineops.db`, проходит
  `go vet ./...` и `go test -race ./...`.
- `POST /api/register` с `role: SHIFT_LEAD` и `create: true` возвращает
  `400 bad_role`; UI начальника смены рассчитывает на создание смены.
- `/api/shift/access` возвращает `pin: null`; PIN смены и вход инженера по PIN
  не реализованы.
- `/api/account/check` возвращает `shifts: string[]`, а UI ожидает
  `{ code, lead }[]`.
- `/api/health` не отдаёт `version`, `builtAt`, `registration`; `deploy/deploy.sh`
  проверяет версию и не сможет подтвердить деплой.
- Go явно регистрирует 13 из 94 method/path entry `/api/v1`; отсутствуют 82.
- Go игнорирует `LINEOPS_OPEN_STAND`, `LINEOPS_REGISTRATION`, `LINEOPS_DOCS`,
  `LINEOPS_ENGINEER_PIN`, `LINEOPS_VERSION`, `LINEOPS_BUILT_AT`.
- `LINEOPS_JWT_SECRET` читается Go, но не задаётся в compose. Node тоже
  генерирует ключ подписи при старте (`server/store.mjs:388`), поэтому без
  явного override Go повторяет это поведение; стабильные сессии между
  перезапусками требуют отдельного `LINEOPS_JWT_SECRET`.
- `LineOps.sh` и desktop-сборка по-прежнему запускают/пакуют Node-сервер.
- CI Go-job собирает `cmd/lineops-engine`, но не `cmd/lineops-server`.

Полный B2B `/api/v1` уже объявлен частью миграции в
`docs/go-migration-contract.md`, поэтому сокращать scope до вызовов SPA нельзя.

## Цель и критерии успеха

Цель: Go становится единственным production-сервером, а поведение и внешний вид
приложения остаются 1:1 с текущим Node-приложением.

Критерии успеха:

- UI, экраны, карта, чат, архив и мобильный инженер не меняются.
- Все действующие `/api/*`, `/api/v1` (94 entry), `/ws` и статические маршруты
  отвечают так же, как Node.
- Вход начальника смены, диспетчера и инженера по PIN работает.
- Существующая `data/lineops.db` читается и обновляется без потери данных.
- SQLite и PostgreSQL проходят интеграционные тесты.
- `LineOps.sh`, Docker и desktop используют Go-бинарник; Node не запускается
  в production.
- Ускорение не является критерием приёмки; производительность измеряется
  отдельно после паритета.

## Границы и не-цели

- React/TypeScript UI не переписывается.
- `server/` остаётся тестовым oracle до завершения паритета, но не запускается
  в production и не участвует в dual-write.
- `pkg/engine` и `pkg/server` не подключаются к production-пути.
- `server/proxy/lineproxy.mjs` остаётся автономным бандлом.
- Удаление Node-кода, TS-ядра и desktop fallback выполняется только после
  отдельного подтверждения пользователя.
- Рабочая `data/lineops.db` не используется в тестах напрямую.

## Архитектура

```
engine-go/
  cmd/lineops-server/       # единственный production binary: HTTP + WS + static
  internal/engine/          # каноническое состояние смены и бизнес-правила
  internal/hub/             # RoomManager, ShiftHost, /ws, LineTime
  internal/httpapi/         # транспорт: маршруты, коды, JSON, scopes, aliases
  internal/auth/            # JWT, пароли, PIN-совместимость, шифрование
  internal/store/           # SQLite + PostgreSQL, миграции, snapshots
  internal/telegram/        # Telegram
```

HTTP и WebSocket работают с одним экземпляром `internal/engine` на комнату.
`internal/httpapi` не хранит собственную копию состояния смены и не дублирует
бизнес-правила.

## Контракт и проверка паритета

Источник истины на время миграции — живой Node-сервер и его тесты.

Контракт включает:

- HTTP-статусы, JSON-формы, коды ошибок и `requestId`;
- auth: роли, scopes, access/refresh tokens, истёкшие и отозванные токены;
- `openStand`, `registration`, `docs`, PIN смены и вход инженера;
- idempotency и повторные запросы;
- aliases `/api/v1/road-blocks` и `/api/v1/road_block`;
- пагинацию, лимиты, `beforeId`, CSV/JSON-экспорт;
- WS: `ready`, `tick`, `cmd`, `ack`, `chat_msg`, close codes, дедуп по `cid`.

Тестовая стратегия:

1. Golden-фикстуры из Node для каждой группы маршрутов.
2. Differential-тесты: одинаковый запрос в Node и Go, нормализация
   `requestId`, токенов, timestamp и случайных id.
3. Go contract-тесты: success, validation, 401/403, 404/410, 429, повторный
   запрос, чужой scope.
4. WS-тесты: подключение, `ready` + `tick`, команда + `ack`, чат, переподключение.
5. DB-тесты на копиях SQLite и PostgreSQL.
6. Live smoke: логин, PIN инженера, health и representative `/api/v1`.

Текущие Go-тесты, закрепляющие неверный контракт (`SHIFT_LEAD → bad_role`),
переписываются под реальное поведение UI.

## Auth, роли и данные

Сохраняем совместимость с Node:

- тот же HS256 JWT; `LINEOPS_JWT_SECRET` — опциональный override, без него
  Go повторяет поведение Node и генерирует ключ при старте;
- claims `role`, `login`, `room`, `sid`, `jti`, `workerId`;
- access/refresh token, отзыв сессий;
- роли `DISPATCHER`, `SHIFT_LEAD`, `ENGINEER`, `INTEGRATION`.

Сценарии входа:

- `LINEOPS_OPEN_STAND=1`: вход без пароля в свою смену;
- закрытый сервер: начальник создаёт смену с PIN, диспетчер подключается по
  `room + pin`;
- участник смены возвращается без PIN;
- `resume` и продолжение своей смены;
- ошибки `bad_shift_pin`, `bad_pin`, `lead_only`, `shift_required`, `room_closed`;
- инженер: `workerId + room + PIN` (PIN инженеров или PIN смены);
- `/api/account/check` возвращает `shifts: [{ code, lead }]`;
- `/api/health` возвращает `openStand`, `registration`, `version`, `builtAt` и
  данные комнат.

Хранение:

- PIN смены и `engineer_pin` — в `meta` с тем же шифрованием `enc1:`, что и Node;
- существующая SQLite-база открывается без переименований таблиц; недостающие
  колонки добавляются через `PRAGMA`-проверку;
- PostgreSQL приводится к тем же миграциям и ledger, что Node;
- архивы, чаты, редактирование, удаление, реакции, `handled_cids` и snapshots
  сохраняются.

## Этапы

### Этап 0. Контрактный baseline

- Зафиксировать route inventory: все `/api/*`, 94 entry `/api/v1`, WS-типы,
  health, static.
- Собрать goldens из Node и нормализацию нестабильных полей.
- Добавить differential-тесты Node vs Go.
- Переписать Go-тесты, закрепляющие неверный контракт.

Критерий: для каждого маршрута есть эталонный запрос/ответ и тест-заглушка в Go.

### Этап 1. Auth, PIN, инженер, health

- `SHIFT_LEAD` + `create: true`, PIN смены, вход по `room + pin`.
- `ENGINEER` + `workerId + PIN`, `LINEOPS_ENGINEER_PIN`.
- `/api/account/check` → `{ code, lead }[]`.
- `/api/health` → `openStand`, `registration`, `version`, `builtAt`.
- Env: `LINEOPS_OPEN_STAND`, `LINEOPS_REGISTRATION`, `LINEOPS_DOCS`,
  `LINEOPS_JWT_SECRET`.

Критерий: сценарии входа начальника, диспетчера и инженера проходят против Go;
UI не меняется; live smoke зелёный.

### Этап 2. Хранилище

- SQLite: существующая `data/lineops.db` читается и обновляется без потери данных.
- PostgreSQL: те же миграции и ledger, что Node.
- PIN, `engineer_pin`, архивы, чаты, реакции, `handled_cids`, snapshots.

Критерий: Go integration suite на SQLite и PostgreSQL; копия рабочей базы
проходит read/write smoke.

### Этап 3. `/api/v1` группами

1. identity/reference, shift/report/weather, health;
2. calls/crew/decision/MCC/CRS/deferred;
3. workers/track/stands, road-blocks/telematics;
4. faults/requests, parts/stocks/deliveries/shuttles;
5. vehicles/anomalies/alerts/events;
6. keys/webhooks/access/sessions;
7. aliases `/api/v1/road_block*`.

После каждой группы — differential-проверка и отдельный зелёный срез.

Критерий: 94/94 route entries, включая success, validation, 401/403, 404/410,
429, повторные запросы.

### Этап 4. Runtime и деплой

- `LineOps.sh` собирает и запускает Go-бинарник.
- Desktop собирает и пакует Go-бинарник под платформу.
- CI собирает `cmd/lineops-server` и гоняет contract/smoke.
- `deploy.sh` видит `version` в `/api/health`.
- Docker image собирается, healthcheck и `/ws` работают.

Критерий: ни один production/local/desktop путь не запускает
`node server/index.mjs`.

### Этап 5. Финальный паритет

- Полный differential-прогон Node vs Go.
- UI e2e: вход, смена, инженер, GPS, LineTime, архив, интеграции.
- `go test -race ./...`, `go vet ./...`, `tsc --noEmit`, `vite build`.
- Решение об удалении Node-кода — только после отдельного подтверждения.

Критерий: Go — единственный production-сервер; Node не нужен для работы
приложения.

## Риски и откат

- Расхождение контракта лечится differential-тестами и запретом подгонять UI
  под Go.
- `LINEOPS_JWT_SECRET` не является обязательным для паритета: без него Go
  повторяет поведение Node. Для сохранения сессий между перезапусками его
  нужно задать явно.
- Миграции БД выполняются на копии; перед первым запуском — резервная копия.
- PostgreSQL требует полного ledger и теста на реальном сервисе.
- 82 маршрута `/api/v1` — жёсткий gate: нет полного inventory, нет
  production-переключения.
- Локальный запуск и desktop переключаются только после CI-сборки и упаковки
  Go-бинарника.
- `LINEOPS_DOCS=0` должен реально закрывать Swagger/OpenAPI; открытый стенд не
  должен случайно оказаться в сети; PIN и login имеют rate limit.
- Производительность измеряется после паритета; ускорение не обещается.

Стратегия отката:

- до финального переключения production остаётся на текущем рабочем образе;
- каждый этап — отдельный commit/PR с зелёными проверками;
- перед выкаткой Go — тег предыдущего образа и проверенный rollback;
- Node-код не удаляется до полного паритета и отдельного подтверждения;
- при расхождении контракта возвращаемся на предыдущий образ.

## Проверка

Финальный отчёт должен содержать:

- `go test -race ./...`, `go vet ./...`;
- `npx tsc --noEmit`, `npm run build`;
- contract/differential-результаты по всем 94 маршрутам;
- SQLite и PostgreSQL integration;
- live HTTP/WS smoke;
- проверку `LineOps.sh` и desktop-пакета;
- список оставшихся Node-зависимостей и файлов, безопасных к удалению только
  после подтверждения.
