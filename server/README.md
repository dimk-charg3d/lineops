# server/ — Node-оракул (заморожен)

Этот каталог **не является боевым сервером**. Прод, Docker-образ `api`, `LineOps.sh`,
десктоп и локальный `npm run server` запускают Go-бинарник
`engine-go/cmd/lineops-server`.

Node-версия сервера остаётся только как эталон для контрактных проверок:

- `scripts/contract/differential.mjs` поднимает Node и Go рядом и сверяет ответы
  по 94 маршрутам `/api/v1`;
- `scripts/contract/route-inventory.json` снимает таблицу маршрутов;
- `server/*.test.mjs` проверяют поведение оракула.

Правила:

- новые фичи и багфиксы сервера — только в `engine-go/`;
- Node-код не развиваем, трогаем лишь при обновлении контракта/инвентаря;
- `server/build/engine.mjs` собирается `npm run build:engine` только для тестов;
- после стабилизации Go-сервера каталог будет удалён вместе с `vite.engine.config.ts`
  и `scripts/contract/differential.mjs`.

Контракт миграции: `docs/go-migration-contract.md`.
