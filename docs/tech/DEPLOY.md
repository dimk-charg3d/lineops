# Развёртывание

Назад к [README](../../README.md). Перевод на PostgreSQL: [DEPLOY_POSTGRES.md](DEPLOY_POSTGRES.md).

## Все способы

| # | Способ | Команда | Что получается | Нужно |
|---|---|---|---|---|
| 1 | Демо в интернете | https://charg3d.ru/lineops/ | готовый стенд: сайт, сервер смены, APK, каталог аэропортов | браузер (пока стенд закрыт паролем) |
| 2 | Двойной клик | `LineOps.bat` (Windows), `LineOps.command` (macOS), `./LineOps.sh` (Linux) | меню; Docker → Node.js → офлайн-файл; недостающее предлагает поставить | ничего: Docker или Node.js скрипт предложит сам |
| 3 | Одной командой | `./LineOps.sh start` (Windows: `LineOps.bat start`, те же параметры) | сайт и сервер смены на http://localhost/lineops/ | Docker (поставит с вашего согласия) |
|   | — без сети при сборке | `./LineOps.sh start --cached` | каталог аэропортов только из `public/airports` | |
|   | — быстро, без каталога | `./LineOps.sh start --fast` | аэропорты грузятся из OpenStreetMap по запросу | |
|   | — с PostgreSQL | `./LineOps.sh start --pg` | база PostgreSQL вместо SQLite | Docker Compose |
|   | — туннель для телефонов | `./LineOps.sh start --lineprx` | узел LineProxy, QR-код и шифрованный туннель для телефонов | Node.js 20+ |
|   | — телефоны в других сетях | `./LineOps.sh start --relay=root@VPS` | то же через VPS, настройка в [LINEPROXY.md](LINEPROXY.md) | Node.js 20+, вход на VPS по SSH-ключу |
|   | — голос без облака | `./LineOps.sh start --stt` | плюс Whisper на этой машине ([LOCAL_STT.md](LOCAL_STT.md)) | cmake, C++, ffmpeg (поставит сам) |
|   | — управление | `./LineOps.sh stop`, `status`, `logs` | | |
| 4 | Docker Compose вручную | `docker compose up -d --build` | то же, настройки — в `.env` (образец `.env.example`) | Docker Compose |
| 5 | Без Docker (Node.js) | `npm ci && (cd server && npm ci) && npm run build && npm run server` + `npx vite preview` | сервер на 8787, сайт на 4173 | Node.js 22.13+ |
| 6 | Разработка | `./scripts/dev.sh` и в соседнем окне `npm run server` | горячая перезагрузка, `/api` и `/ws` проксируются на 8787 | Node.js |
| 7 | Офлайн одним файлом | `npm run build:offline` → `dist-offline/LineOps.html` | открывается двойным кликом, без сервера и интернета | Node.js для сборки; готовый — https://charg3d.ru/lineops/LineOps.html |
| 8 | Стенд через CI | `git push` в `main` | тесты → образы в GitHub Container Registry → выкатка → проверка версии | секреты `DEPLOY_*` в GitHub |
| 9 | Стенд вручную | `deploy/deploy.sh charg3d.ru [--tag хэш \| --rollback]` | выкатка готовых образов, откат при неудаче | SSH-ключ к серверу |
| 10 | Стенд без CI | `deploy/deploy-legacy.sh <хост> [--with-server]` | сборка образов на сервере (медленнее) | SSH |
| 11 | Приложение инженера (Android) | `LINEOPS_URL=http://<адрес>:8443/ npm run build:apk` | `dist-apk/LineOps.apk`; на стенд — `scp … /srv/apps/lineops/static/` | Android SDK |
| 12 | Туннель для телефонов (LineProxy) | `./scripts/lineproxy/deploy.sh root@<VPS> --upstream <сервер>` | шифрованный канал телефонов к серверу смены ([LINEPROXY.md](LINEPROXY.md)) | VPS с SSH-ключом |
| 13 | Каталог аэропортов России | `npm run airports:fetch`, на стенд — `scripts/airports/publish.sh <хост>` | 165 аэропортов открываются сразу, без OpenStreetMap | сеть (Overpass) |
| 14 | Бот в Telegram | `LINEOPS_TELEGRAM_TOKEN=… LINEOPS_TELEGRAM_OWNER=…` к любому способу с сервером | вызовы инженерам и итоги смены в Telegram ([ENGINEER_APP_AND_BOT.md](ENGINEER_APP_AND_BOT.md)) | токен бота |
| 15 | Ядро на Go отдельно | `cd engine-go && go run ./cmd/lineops-engine` | HTTP/WebSocket на 127.0.0.1:8092 ([engine-go/README.md](../../engine-go/README.md)) | Go 1.26+ |

Основные переменные сервера (образец — `.env.example`): `LINEOPS_OPEN_STAND` — вход без пароля, `LINEOPS_DISPATCHER_PASSWORD` и `LINEOPS_CHIEF_PASSWORD`, `LINEOPS_ENGINEER_PIN`, `LINEOPS_DATA_KEY` — шифрование данных в базе, `DATABASE_URL` — PostgreSQL, `LINEOPS_REGISTRATION=0` — без регистрации (по умолчанию открыта: смену создаёт начальник, остальные входят по коду и PIN смены).

На своём компьютере проще всего скриптом `LineOps` (`LineOps.bat`, `LineOps.command`, `./LineOps.sh`): он сам выбирает Docker, Node.js 22.13+ или офлайн-файл. Офлайн-версия одним файлом собирается командой `npm run build:offline` и лежит на стенде: https://charg3d.ru/lineops/LineOps.html. Подробно — [Инструкция по эксплуатации](../guide/Инструкция_по_эксплуатации_LineOps.md), раздел 2.

Образ состоит из двух стадий: сборка (`node:24-alpine`, `npm ci`, `tsc` и `vite build`) и раздача (`nginxinc/nginx-unprivileged:1.27-alpine`, только `dist/`, порт 8080 внутри контейнера, без root; оба базовых образа закреплены по хэшу). Контейнер запускается с `read_only`, `no-new-privileges`, лимитом памяти и проверкой здоровья по `/healthz`.

За обратным прокси, на подпути (например `/lineops/`), сайт работает без перенастройки: сборка использует относительные пути.

```bash
LINEOPS_BIND=127.0.0.1 LINEOPS_PORT=8091 docker compose up -d --build
```

## Стенд: готовые образы из CI

Сервер ничего не собирает. При каждом пуше в `main` GitHub Actions (`.github/workflows/images.yml`) прогоняет тесты, собирает образы `lineops-web` и `lineops-api` и публикует их в GitHub Container Registry с тегом из хеша коммита. Версия зашита в образ: она видна в `/api/health` и под названием в шапке приложения.

```bash
git push                                  # CI: тесты → образы ghcr.io/dimk-charg3d/lineops-{web,api}:<хеш>
deploy/deploy.sh charg3d.ru                    # выкатить текущий коммит
deploy/deploy.sh charg3d.ru --tag d767c33      # выкатить конкретную версию
deploy/deploy.sh charg3d.ru --rollback         # вернуть предыдущую
```

`deploy.sh` дожидается CI, кладёт на сервер `deploy/docker-compose.prod.yml` и конфиг nginx, скачивает образы и перезапускает контейнеры. Затем ждёт проверки здоровья обоих (если не дождался, сам возвращает прежнюю версию) и проверяет снаружи: версия в `/api/health` совпадает, WebSocket отвечает `101`. Пароли и PIN лежат в `.env` на сервере и деплоем не перезаписываются; база смены — в томе `lineops_data`, переживает обновления. Для перевода продакшена на PostgreSQL см. [инструкцию по миграции](DEPLOY_POSTGRES.md).

База данных. По умолчанию сервер хранит журналы, решения и снимки смен в SQLite (том `lineops_data`). PostgreSQL включается переменной `DATABASE_URL` и профилем `pg` в `deploy/docker-compose.prod.yml`; готовый скрипт переноса данных и откат описаны в [docs/tech/DEPLOY_POSTGRES.md](DEPLOY_POSTGRES.md).

Один раз на сервере:

```bash
docker login ghcr.io -u <логин GitHub>    # токен с правом read:packages
# в конфиге сайта nginx вместо прежнего location /lineops/ { ... }:
include snippets/lineops.conf;            # файл кладёт deploy.sh (deploy/nginx-lineops.conf)
```

Запасной путь без CI и реестра — `deploy/deploy-legacy.sh` (сборка образов на сервере, медленнее).

Ключ шифрования базы. Сгенерируйте один раз `openssl rand -hex 32`, впишите в `.env` на сервере как `LINEOPS_DATA_KEY` и сохраните копию отдельно от базы: потеряете ключ, зашифрованное не прочитать. Новые записи шифруются сразу, старые из SQLite шифрует `LINEOPS_DATA_KEY=… node server/tools/seal-existing.mjs --sqlite /data/lineops.db` (сначала остановите api и сделайте копию тома). Подробнее и границы защиты: [SECURITY.md](SECURITY.md).

Пределы на nginx. `deploy.sh` кладёт рядом с `snippets/lineops.conf` ещё `conf.d/lineops-limits.conf`: зона предела на вход и создание смен объявляется на уровне `http`. Если `nginx -t` не проходит, оба файла возвращаются как были. Метрики снаружи закрыты (403), Prometheus на этой же машине берёт их с 127.0.0.1.

Пароль на сайт. До открытия репозитория стенд закрыт паролем nginx (`auth_basic` в `deploy/nginx-lineops.conf`, файл паролей `/etc/nginx/.lineops_htpasswd`). Запросы приложения с токеном смены пароль не спрашивают: их проверяет сам сервер. Чтобы открыть демо жюри, удалите строки `auth_basic` и выкатите заново: по Положению ссылки на материалы не должны требовать авторизации. После этого сайт держится на `LINEOPS_OPEN_STAND=1`: каждый посетитель получает свою смену без пароля, поэтому на этом сервере не должно быть данных авиакомпании. Меры против занятия всех мест и перебора кодов описаны в [SECURITY.md](SECURITY.md). Заголовок `Authorization: Bearer` снимает пароль сайта только с адресов, которые сервер закрывает токеном.

## Без интернета (ноутбук на защите)

```bash
./LineOps.sh start                              # сайт + сервер + каталог аэропортов: http://localhost/lineops/ (Compose необязателен)
```

Телефоны инженеров подключаются к ноутбуку по локальной сети (например, через раздачу Wi-Fi с телефона): запустите с `LINEOPS_BIND=0.0.0.0` и откройте `http://<ip-ноутбука>/lineops/#/engineer`. Каталог аэропортов выкачайте заранее (`npm run airports:fetch`) и собирайте с `--cached`.
