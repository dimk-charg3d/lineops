# LineOps

Диспетчеризация оперативного техобслуживания воздушных судов на перроне Шереметьево (SVO).
Система распределяет инженеров по вызовам с учётом допусков, считает маршрут и ETA по дорогам перрона и следит за нормативом прибытия 15 минут.

Стенд: https://charg3d.ru/lineops/

![Экран диспетчера: карта перрона, бригады в пути, стоянки](docs/img/screen_map.png)

## Что умеет

- Пульт диспетчера: карта перрона, вызовы, бригады, маршруты, очередь. Новый вызов можно завести руками, из сценария или голосом.
- Назначение бригады венгерским алгоритмом. Учитываются категории B1/B2/A, допуск на тип ВС, сроки отметок, местоположение и занятость людей, спецтехника и логистика ЗИП.
- Кабинет начальника смены: разбор решений, допуски, экономика, архив смен, мониторинг, API-ключи и вебхуки.
- Телефон инженера: PWA и Android APK. Вызов, маршрут, статусы, чат LineTime, тревога AOG, работа при плохой связи.
- Голосовой помощник LineOps Copilot: разбор фраз диспетчера, локальный Whisper без интернета.
- Сценарии смены, ЧС и укрытия, перекрытия дорог, погода, MEL/MCC, CRS, экспорт CSV/ODS.
- Три режима работы: демо в браузере, сервер смены на Go, офлайн-файл `LineOps.html`.

## Стек

Клиент: React 19, TypeScript, Vite, Tailwind CSS, Canvas 2D.
Сервер: Go (`engine-go/cmd/lineops-server`), WebSocket, SQLite или PostgreSQL. Один бинарник, без Node в рантайме.
Node.js остаётся для сборки и как замороженный оракул контрактных тестов в `server/`: по нему сверяется Go-сервер.
TypeScript-ядро `src/engine/ShiftEngine.ts` работает в браузере для офлайна и предпросмотра; на сервере его Go-порт `engine-go/internal/engine`. Совпадение проверяют golden-фикстуры и differential-тесты.

## Быстрый старт

Готовые варианты: онлайн-стенд, офлайн-файл `LineOps.html`, скрипт `LineOps.sh` (Linux/macOS) или `LineOps.bat` (Windows).

```bash
git clone https://github.com/dimk-charg3d/lineops.git
cd lineops
./LineOps.sh start          # сайт и Go-сервер смены на http://localhost/lineops/
./LineOps.sh check          # порты, процессы, API, WS
./LineOps.sh stop
```

Docker:

```bash
docker compose up -d --build
docker compose --profile test run --rm test
```

Разработка:

```bash
npm ci
npm run dev             # клиент, http://localhost:5173
npm run server          # Go-сервер смены, :8787 (собирает engine-go/cmd/lineops-server)
npm run build           # SPA в dist/
npm run build:offline   # dist-offline/LineOps.html
npm run build:apk       # dist-apk/LineOps.apk
```

Нужны Node.js 22.13+ и Go 1.26+.

## Проверка

```bash
npm test          # Vitest: 1274 теста в CI с SQLite + PostgreSQL (1272 проходят, 2 пропущены, 143 файла)
                  # локально на SQLite — 1264: 1259 проходят, 5 пропущены
npm run test:go   # 244 Go-теста, go test -race ./...
```

CI на каждый push в `main`: тесты, Go-тесты с race detector, differential Node ↔ Go по 94 маршрутам `/api/v1`, сборка образов web/api, сканирование, деплой на стенд и проверка `/api/health`.

## Структура

```
src/          клиент: React, движок смены, экраны диспетчера, начальника смены и инженера
engine-go/    Go-сервер и порт движка: HTTP, WebSocket, хранилище, Telegram
server/       Node-оракул для контрактных тестов (в рантайме не используется)
scripts/      сборка, деплой, контрактные проверки, генераторы документации
deploy/       compose для прода, nginx, скрипты выкатки
docs/         документация и материалы
android/      оболочка Android APK
```

## Показатели

- 14 из 14 контрольных сценариев проходят детерминированно.
- Средний ETA 3,43 мин против 4,8 мин у «интуитивного» выбора; прибытие за 15 минут — 99,7% против 97,6% на 576 назначениях.
- Расчёт очереди из 200 вызовов на TypeScript — 128,5 мс, на Go-ядре — единицы миллисекунд.
- 100% совпадение Go и TS по ETA на 240 контрольных отрезках; differential по 94 маршрутам `/api/v1` проходит.
- 827+ коммитов, офлайн-файл 8,0 МБ, APK 2,6 МБ.

## Документы

- [Инструкция по эксплуатации](docs/guide/Инструкция_по_эксплуатации_LineOps.md) ([PDF](docs/guide/Инструкция_по_эксплуатации_LineOps.pdf))
- [Техническое описание](docs/tech/TECHNICAL.md)
- [API и журналы](docs/tech/API.md)
- [Развёртывание](docs/tech/DEPLOY.md)
- [Безопасность](docs/tech/SECURITY.md)
- [Экономика и бенчмарки](docs/economics/ECONOMICS.md)
- [Все документы](docs/README.md)

## Автор

charg3d
