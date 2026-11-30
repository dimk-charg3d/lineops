# Контракт миграции на Go — только живой код

Источник истины: `src/` (фронт), `server/app.mjs`, `server/integration/api.mjs`, `server/host.mjs`,
`src/engine/types.ts`. Старые `.md`-отчёты и `openapi.mjs` приоритетом не пользуются.
Проверено 2026-11-30.

## Базовое решение

Один Go-модуль — существующий `engine-go/` (модуль `github.com/dimk-charg3d/lineops/engine-go`).
Второго Go-дерева (`backend/`) не создаём: parity-тест `src/services/__tests__/engineGoParity.test.ts`,
Docker и workflow уже ссылаются на `engine-go/`.

## HTTP — вызывается фронтом напрямую

`src/services/serverLink.ts`:

| Метод | Путь |
| --- | --- |
| GET | `/api/health` |
| POST | `/api/login`, `/api/register`, `/api/account/check`, `/api/role`, `/api/refresh`, `/api/logout` |
| GET | `/api/shift/access` |
| POST | `/api/rooms`, `/api/rooms/airport`, `/api/rooms/close` |
| GET | `/api/workers?room=`, `/api/scene`, `/api/timeline?limit&kinds`, `/api/journal?limit` |
| GET | `/api/shifts?limit&code`, `/api/shifts/timeline?code&limit`, `/api/shifts/export?code`, `/api/shifts/resume` (POST), `/api/shift/events.csv` |
| GET | `/api/sessions`, `/api/sessions/revoke` (POST, auth desk) |
| POST | `/api/weather/metar` |
| GET | `/api/requests/form?room`, `/api/requests`, `/api/requests/status` (POST /api/requests) |

`/api/v1` — **только реально вызываемые фронтом пути**:

- `src/shiftLead/IntegrationsTab.tsx` (`call()` на L1232): `GET /api/v1/keys`,
  `POST /api/v1/keys`, `POST /api/v1/keys/{id}/rotate`, `DELETE /api/v1/keys/{id}`,
  `GET /api/v1/webhooks`, `POST /api/v1/webhooks`, `POST /api/v1/webhooks/{id}/test`,
  `DELETE /api/v1/webhooks/{id}`, `GET /api/v1/events?limit=500`,
  `GET /api/v1/access`, `POST /api/v1/access`.
- `src/engineer/EngineerApp.tsx` (L546, L602): `POST /api/v1/track` (пакеты GPS).

Остальные строки `api/v1/...` в `src/` — **не HTTP-запросы**:
`API_DOCS` (массив справочника с cURL-примерами, `IntegrationsTab.tsx:154`), `OUTGOING`
в `IntegrationModal.tsx` и комментарий в `services/partsLogistics.ts:30`. Соответствующие
~70 моковых B2B-роутов в `server/integration/api.mjs` в Go **не переносим**, включая дубль
`/api/v1/road_block`.

Прочее: `/api/ai/parse-call`, `/api/docs`, `/api/openapi.json`, `/api/metrics`, `/healthz`.

APK/idsig: `/LineOps.apk`, `/dist-apk/LineOps.apk`, `/api/apk`, `/LineOps.apk.idsig`
(диапазонные запросы `Range` обязательны).

## WebSocket `/ws`

Входящие (`server/host.mjs`): `auth`, `seen`, `ping`, `respond`, `gps`, `gps_clear`,
`gps_mode` (synthetic), `gps_state`, `cmd`, `chat_msg`, `chat_update`, `chat_read`,
`chat_history`; `easter_egg` — **не переносить**.

Исходящие: `ready`, `hb` (15 с), `state`, `tick`, `snapshot`, `host`, `ack`, `error`,
`toast`, `alert`, `sla_breach`, `presence`, `room_closed`, `session_preempted`, `chat_msg`,
`chat_updated`, `chat_read`, `chat_history`; `rejected/ok/failed` — внутренние ответы `host`;
`easter_egg` — не переносить. `sla_breach` — единственный тип события SLA (конфликтующий
`sla_breached` из `scheduler.mjs` не переносится).

Коды закрытия: `4000` bad_request (до авторизации, `server/app.mjs:1683`), `4001` auth timeout,
`4003` unauthorized/revoked, `4004` unknown worker, `4009` session preempted, `4410` room closed,
`1008` rate limited, `1009` too large.
Лимиты: desk 30/s burst 300, engineer 5/s burst 60.

## Движок: JSON-контракт

`src/engine/ShiftEngine.ts` (3865 строк) обрабатывает 54 команды; `src/engine/types.ts` задаёт
`EngineCommand`, `EngineState`, `EngineSnapshot`, `CrewOptions`, `DispatchCandidate`.
Фронт (`src/hooks/useSimulationEngine.ts`) вызывает `ShiftEngine.restore(remote.state)` для
`previewDispatch`, `crewOptions`, `runAlgorithmBenchmark` — значит JSON `EngineState` должен
совпадать **байт-в-байт по полям**, включая опциональные (`decisionBoard`, `shiftOperators`,
`partsStock`) и вложенные (`regulation`, `faultCatalog`, `vehiclePool`, `weatherSpeeds`).

Существующий `engine-go/pkg/engine` реализует другой API (`New`, `AddWorker`, `CreateCall`,
`Tick`, `State{CompletedTasks}`) и **не**совместим с `EngineCommand`/`EngineState`.
Текущие parity-фикстуры покрывают только ETA (2 погоды × 60 точек × 2 режима) и 2 сценария
назначения; snapshot/restore и command-паритет не покрыты вообще.

## Криптография и хранилище (байтовая совместимость)

- `scrypt$<16B hex salt>$<32B hex hash>`, N=16384 r=8 p=1 keylen=32; constant-time compare.
- JWT HS256; claims `role, login, room, sid, sub, jti, typ, workerId, dev, devName, deviceId`;
  отзыв по `jti`/`sid`.
- `enc1:` AES-256-GCM + AAD = имя поля (`events.data`, `commands.payload`, `decisions.data`,
  `snapshots.data`, `rooms.summary`, `tg_links.title`, `meta.value`, `handled_cids.result`);
  ключ из `LINEOPS_DATA_KEY` (64 hex либо scrypt(pass, "lineops-data-key-v1")).
- Схема `server/migrations/001..006` — диалект Postgres (`BIGSERIAL`, `JSONB`, `::jsonb`);
  для SQLite нужен отдельный диалект. Missing: сохранение `updateChatMessage` (сейчас только WS).
- Реальный `data/lineops.db` — 55 МБ; проверять только на копии.

## Явно не переносим

`scheduler.mjs` (SLA — в тик `ShiftHost`), in-memory кэши `pgStore.mjs` и FIFO с silent drop,
`ai.mjs` (заменить тонким прокси + маппинг ATA, бренд **LineOps Copilot**), `stickers.mjs` и
WASM/SVG-генерация PNG, `easter_egg`, эвристика `resolveTrackAgent`, дубль `/api/v1/road_block`,
хардкод даты в `bot.mjs`, `weatherMode || 'NORMAL'`.

Ветка `Rust`, worktree `30662d/Rust`, удаление `server/`, `src/domain/`, `vite.engine.config.ts`,
`git push` — только после явного подтверждения пользователя.
