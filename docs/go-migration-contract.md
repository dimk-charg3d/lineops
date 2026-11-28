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

`src/shiftLead/IntegrationsTab.tsx`, `src/components/IntegrationModal.tsx`,
`src/services/partsLogistics.ts`, `src/engineer/EngineerApp.tsx` — **все** перечисленные ниже
пути реально используются (удалять нельзя):

- `/api/v1/track` (POST), `/api/v1/events`, `/api/v1/events/export.csv`
- `/api/v1/calls`, `/api/v1/calls/preview`, `/api/v1/calls/{id}`, `/api/v1/calls/{id}/decision`,
  `/api/v1/calls/{id}/crs`, `/api/v1/calls/{id}/cancel`, `/api/v1/calls/{id}/priority`,
  `/api/v1/calls/{id}/assign`, `/api/v1/calls/{id}/complete`, `/api/v1/calls/{id}/finding`,
  `/api/v1/calls/{id}/mcc`, `/api/v1/calls/{id}/required-crew`, `/api/v1/calls/{id}/crew/{worker}/{accept|finding|decline|withdraw|aog|remove}`
- `/api/v1/deferred`, `/api/v1/faults`, `/api/v1/faults/import`, `/api/v1/faults/{id}`
- `/api/v1/workers`, `/api/v1/workers/positions`, `/api/v1/workers/{id}`
- `/api/v1/stands`, `/api/v1/stands/off-stand`, `/api/v1/vehicles`, `/api/v1/vehicles/availability`, `/api/v1/vehicle-parks`
- `/api/v1/road-blocks`, `/api/v1/road-blocks/telematics`, `/api/v1/road_block` (дубль — удалить после проверки, фронт использует `road-blocks`)
- `/api/v1/emergency`, `/api/v1/emergency/clear`, `/api/v1/alerts`, `/api/v1/anomalies`
- `/api/v1/requests`, `/api/v1/requests/{id}/accept|reject`
- `/api/v1/parts`, `/api/v1/parts/stock`, `/api/v1/parts/stock/movements`, `/api/v1/parts/items/{part}`, `/api/v1/parts/deliveries`, `/api/v1/shuttles`
- `/api/v1/regulation`, `/api/v1/shift/weather`, `/api/v1/shift/journal`, `/api/v1/shift/report`
- `/api/v1/sessions`, `/api/v1/sessions/{id}/revoke`
- `/api/v1/keys`, `/api/v1/keys/{id}/rotate`, `/api/v1/webhooks`, `/api/v1/webhooks/{id}/test`, `/api/v1/access`
- `/api/v1/me`, `/api/v1/reference`, `/api/v1/shift`, `/api/v1/crs/{code}`
- `/api/ai/parse-call`, `/api/docs`, `/api/openapi.json`, `/api/metrics`, `/healthz`

> **Расхождение с исходным планом:** утверждение «фронту нужны только `/api/v1/track` и
> keys/webhooks/events/access» не подтверждается кодом. `IntegrationsTab.tsx` использует
> ~70 `/api/v1`-путей. Сокращать B2B-слой можно только после переноса каждого из них.

APK/idsig: `/LineOps.apk`, `/dist-apk/LineOps.apk`, `/api/apk`, `/LineOps.apk.idsig`
(диапазонные запросы `Range` обязательны).

## WebSocket `/ws`

Входящие (`server/host.mjs`): `auth`, `seen`, `ping`, `respond`, `gps`, `gps_clear`,
`gps_mode` (synthetic), `gps_state`, `cmd`, `chat_msg`, `chat_update`, `chat_read`,
`chat_history`; `easter_egg` — **не переносить**.

Исходящие: `ready`, `hb` (15 с), `state`, `tick`, `snapshot`, `host`, `ack`, `error`,
`toast`, `alert`, `presence`, `room_closed`, `session_preempted`, `chat_msg`,
`chat_updated`, `chat_read`, `chat_history`; `rejected/ok/failed` — внутренние ответы `host`;
`easter_egg` — не переносить.

Коды закрытия: `4001` auth timeout, `4003` unauthorized/revoked, `4004` unknown worker,
`4009` session preempted, `4410` room closed, `1008` rate limited, `1009` too large.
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
