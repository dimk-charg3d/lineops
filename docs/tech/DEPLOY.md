# Развёртывание

Назад к [README](../../README.md). Перевод на PostgreSQL: [DEPLOY_POSTGRES.md](DEPLOY_POSTGRES.md).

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
./deploy.sh charg3d.ru                    # выкатить текущий коммит
./deploy.sh charg3d.ru --tag d767c33      # выкатить конкретную версию
./deploy.sh charg3d.ru --rollback         # вернуть предыдущую
```

`deploy.sh` дожидается CI, кладёт на сервер `deploy/docker-compose.prod.yml` и конфиг nginx, скачивает образы и перезапускает контейнеры. Затем ждёт проверки здоровья обоих (если не дождался, сам возвращает прежнюю версию) и проверяет снаружи: версия в `/api/health` совпадает, WebSocket отвечает `101`. Пароли и PIN лежат в `.env` на сервере и деплоем не перезаписываются; база смены — в томе `lineops_data`, переживает обновления. Для перевода продакшена на PostgreSQL см. [инструкцию по миграции](DEPLOY_POSTGRES.md).

База данных. По умолчанию сервер хранит журналы, решения и снимки смен в SQLite (том `lineops_data`). PostgreSQL включается переменной `DATABASE_URL` и профилем `pg` в `deploy/docker-compose.prod.yml`; готовый скрипт переноса данных и откат описаны в [docs/tech/DEPLOY_POSTGRES.md](DEPLOY_POSTGRES.md).

Один раз на сервере:

```bash
docker login ghcr.io -u <логин GitHub>    # токен с правом read:packages
# в конфиге сайта nginx вместо прежнего location /lineops/ { ... }:
include snippets/lineops.conf;            # файл кладёт deploy.sh (deploy/nginx-lineops.conf)
```

Запасной путь без CI и реестра — `scripts/deploy-legacy.sh` (сборка образов на сервере, медленнее).

Ключ шифрования базы. Сгенерируйте один раз `openssl rand -hex 32`, впишите в `.env` на сервере как `LINEOPS_DATA_KEY` и сохраните копию отдельно от базы: потеряете ключ, зашифрованное не прочитать. Новые записи шифруются сразу, старые из SQLite шифрует `LINEOPS_DATA_KEY=… node server/tools/seal-existing.mjs --sqlite /data/lineops.db` (сначала остановите api и сделайте копию тома). Подробнее и границы защиты: [SECURITY.md](SECURITY.md).

Пределы на nginx. `deploy.sh` кладёт рядом с `snippets/lineops.conf` ещё `conf.d/lineops-limits.conf`: зона предела на вход и создание смен объявляется на уровне `http`. Если `nginx -t` не проходит, оба файла возвращаются как были. Метрики снаружи закрыты (403), Prometheus на этой же машине берёт их с 127.0.0.1.

Пароль на сайт. До открытия репозитория стенд закрыт паролем nginx (`auth_basic` в `deploy/nginx-lineops.conf`, файл паролей `/etc/nginx/.lineops_htpasswd`). Запросы приложения с токеном смены пароль не спрашивают: их проверяет сам сервер. Чтобы открыть демо жюри, удалите строки `auth_basic` и выкатите заново: по Положению ссылки на материалы не должны требовать авторизации. После этого сайт держится на `LINEOPS_OPEN_STAND=1`: каждый посетитель получает свою смену без пароля, поэтому на этом сервере не должно быть данных авиакомпании. Меры против занятия всех мест и перебора кодов описаны в [SECURITY.md](SECURITY.md). Заголовок `Authorization: Bearer` снимает пароль сайта только с адресов, которые сервер закрывает токеном.

## Без интернета (ноутбук на защите)

```bash
./scripts/up.sh                                 # сайт + сервер + каталог аэропортов: http://localhost/lineops/ (Compose необязателен)
```

Телефоны инженеров подключаются к ноутбуку по локальной сети (например, через раздачу Wi-Fi с телефона): запустите с `LINEOPS_BIND=0.0.0.0` и откройте `http://<ip-ноутбука>/lineops/#/engineer`. Каталог аэропортов выкачайте заранее (`npm run airports:fetch`) и собирайте с `--cached`.
