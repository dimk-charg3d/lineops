@echo off
rem ==========================================================================
rem LineOps - запуск на своём компьютере (Windows). Издатель: charg3d.
rem
rem   LineOps.bat          запустить и открыть в браузере
rem   LineOps.bat stop     остановить
rem
rem Выбирает способ сам, по порядку:
rem   1. Docker Desktop - сайт и сервер смены: http://localhost:8080
rem   2. Node.js 22.13+ - то же без Docker, сборка займёт минуту
rem   3. ничего         - офлайн-версия LineOps.html (если лежит рядом)
rem                       или демо https://charg3d.ru/lineops/
rem
rem Бот в Telegram локально не запускается: нужен токен LINEOPS_TELEGRAM_TOKEN
rem (см. docs\ENGINEER_APP_AND_BOT.md). Остальное работает без него.
rem ==========================================================================
chcp 65001 >nul
setlocal EnableExtensions EnableDelayedExpansion
title LineOps - charg3d
cd /d "%~dp0"

if "%LINEOPS_PORT%"=="" set "LINEOPS_PORT=8080"
set "URL=http://localhost:%LINEOPS_PORT%/"
set "DEMO=https://charg3d.ru/lineops/"
if "%LINEOPS_OPEN_STAND%"=="" set "LINEOPS_OPEN_STAND=1"

if /i "%~1"=="stop" goto :stop

rem ---- 1. Docker -----------------------------------------------------------
set "COMPOSE=docker compose"
docker compose version >nul 2>&1 || set "COMPOSE=docker-compose"
%COMPOSE% version >nul 2>&1 || goto :node
docker info >nul 2>&1 || (echo [LineOps] Docker установлен, но не запущен. Запустите Docker Desktop или продолжим без него. & goto :node)
echo [LineOps] Docker найден: собираю и запускаю сайт и сервер смены (первый раз - несколько минут)...
%COMPOSE% --profile server up -d --build || goto :node
call :wait "%URL%healthz" || (echo [LineOps] Сайт не ответил: %COMPOSE% logs. Пробую без Docker... & goto :node)
call :wait "%URL%api/health" || echo [LineOps] Сервер смены не ответил (%COMPOSE% logs api): сайт работает в режиме без сервера.
echo [LineOps] Готово: %URL%   (остановить: LineOps.bat stop)
echo [LineOps] Телефоны инженеров в той же сети: http://^<IP этого компьютера^>:%LINEOPS_PORT%/#/engineer
start "" "%URL%"
goto :eof

rem ---- 2. Node.js ----------------------------------------------------------
:node
where node >nul 2>&1 || goto :fallback
node -e "const [a,b]=process.versions.node.split('.').map(Number);process.exit(a>22||(a===22&&b>=13)?0:1)" || (echo [LineOps] Node.js слишком старый, нужен 22.13 или новее. & goto :fallback)
echo [LineOps] Node.js найден: ставлю зависимости и собираю (около минуты)...
if not exist node_modules call npm ci --no-audit --no-fund || goto :fallback
if not exist server\node_modules (pushd server & call npm ci --no-audit --no-fund & popd)
call npm run build || goto :fallback
call npm run build:offline >nul && copy /y dist-offline\LineOps.html dist\LineOps.html >nul
if not exist .lineops-run mkdir .lineops-run
rem Сервер слушает 8787: на этот адрес vite preview проксирует /api и /ws
start "LineOps server" /min cmd /c "set LINEOPS_PORT=8787&& npm run server > .lineops-run\server.log 2>&1"
start "LineOps web" /min cmd /c "npx vite preview --host 0.0.0.0 --port %LINEOPS_PORT% --strictPort > .lineops-run\web.log 2>&1"
call :wait "%URL%" || (echo [LineOps] Сайт не ответил: см. .lineops-run\web.log & goto :fallback)
call :wait "%URL%api/health" || echo [LineOps] Сервер смены не ответил (см. .lineops-run\server.log): сайт работает в режиме без сервера.
echo [LineOps] Готово: %URL%   (остановить: LineOps.bat stop или закрыть окна LineOps server и LineOps web)
start "" "%URL%"
goto :eof

rem ---- 3. Без Docker и Node.js ---------------------------------------------
:fallback
if exist LineOps.html (echo [LineOps] Открываю офлайн-версию LineOps.html - без установки и без интернета. & start "" "%CD%\LineOps.html" & goto :eof)
if exist dist-offline\LineOps.html (echo [LineOps] Открываю офлайн-версию dist-offline\LineOps.html. & start "" "%CD%\dist-offline\LineOps.html" & goto :eof)
echo [LineOps] Нет Docker и Node.js 22.13+. Открываю демо: %DEMO%
echo [LineOps] Офлайн-версия одним файлом: %DEMO%LineOps.html (сохраните и откройте двойным кликом).
start "" "%DEMO%"
goto :eof

:stop
docker compose --profile server down >nul 2>&1
docker-compose --profile server down >nul 2>&1
taskkill /fi "WINDOWTITLE eq LineOps server*" /t /f >nul 2>&1
taskkill /fi "WINDOWTITLE eq LineOps web*" /t /f >nul 2>&1
echo [LineOps] Остановлено.
goto :eof

rem Ждёт ответа по адресу до 2 минут
:wait
for /l %%i in (1,1,120) do (
  curl -fsS -o nul "%~1" >nul 2>&1 && exit /b 0
  timeout /t 1 /nobreak >nul
)
exit /b 1
