# Контракт паритета Go и Node

Го-сервер `engine-go/cmd/lineops-server` — продакшн-реализация. Node-сервер в `server/` заморожен и используется как оракул для `scripts/contract/differential.mjs` и `route-inventory.mjs`.

Проверки:

- все маршруты из `scripts/contract/route-inventory.json` зарегистрированы в Go (`TestEveryInventoryRouteIsRegistered`);
- ответы `/api/v1` совпадают с Node на нормализованном уровне (статус, поля, типы, коды ошибок);
- JSON состояния и команд движка совпадает с `src/engine/ShiftEngine.ts` (golden-фикстуры и parity-тесты);
- шифрование: `scrypt$<salt>$<hash>`, JWT HS256, `enc1:` AES-256-GCM с AAD по имени поля, ключ из `LINEOPS_DATA_KEY`.

Маршруты:

- `/api` — клиентское API: 41 запись в инвентаре;
- `/api/v1` — внешний B2B API: 94 записи, включая алиас `/api/v1/road_block`;
- `/api/docs`, `/api/openapi.json`, `/api/metrics`, `/healthz`, `/LineOps.apk`, `/LineOps.apk.idsig`.

## WebSocket `/ws`

Входящие (`server/host.mjs`): `auth`, `seen`, `ping`, `respond`, `gps`, `gps_clear`,
`gps_mode`, `gps_state`, `cmd`, `chat_msg`, `chat_update`, `chat_read`, `chat_history`;
`easter_egg` — не переносить.

Исходящие: `ready`, `hb`, `state`, `tick`, `snapshot`, `host`, `ack`, `error`,
`toast`, `alert`, `sla_breach`, `presence`, `room_closed`, `session_preempted`, `chat_msg`,
`chat_updated`, `chat_read`, `chat_history`; `easter_egg` — не переносить.

Коды закрытия: `4000` bad_request, `4001` auth timeout, `4003` unauthorized/revoked,
`4004` unknown worker, `4009` session preempted, `4410` room closed, `1008` rate limited, `1009` too large.
Лимиты: диспетчер 30/с (burst 300), инженер 5/с (burst 60).

## Что не переносим

`scheduler.mjs`, in-memory кэши `pgStore.mjs`, `easter_egg`, генерацию стикеров, старый Node-рантайм. Telegram-бот в Go пока минимальный, LineProxy остаётся отдельным Node-сервисом.
