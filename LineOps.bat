@echo off
rem ==========================================================================
rem LineOps на своём компьютере - одна команда (Windows). Издатель: Фастовец Дмитрий.
rem
rem   LineOps.bat                  меню с переключателями; последний выбор запоминается
rem   LineOps.bat start            собрать и запустить: http://localhost/lineops/
rem   LineOps.bat check | test     проверка здоровья сервисов, API, сокетов и раздачи APK
rem   LineOps.bat start --build    принудительная пересборка образов Docker / Go-сервера и сайта
rem   LineOps.bat start --lineprx  плюс узел LineProxy - QR и шифрованный туннель для телефонов
rem   LineOps.bat start --relay=root@VPS  то же из любой сети: через VPS
rem   LineOps.bat start --stt      плюс голос копилота без интернета - Whisper на этом компьютере
rem   LineOps.bat start --pg       PostgreSQL вместо SQLite
rem   LineOps.bat start --cached   каталог аэропортов только из public\airports, без сети при сборке
rem   LineOps.bat start --fast     без каталога аэропортов
rem   LineOps.bat start --node     без Docker: Go-сервер смены + сайт на Node.js 22.13+
rem   LineOps.bat start --offline  собрать также офлайн-файл LineOps.html
rem   LineOps.bat stop / status / logs
rem   --yes                        не спрашивать: ставить недостающее и запускать
rem
rem Порядок: Docker Desktop - нет, предложит поставить через winget - Node.js 22.13+ и Go 1.26+ -
rem офлайн-файл LineOps.html или демо https://charg3d.ru/lineops/
rem Порт: LINEOPS_PORT, иначе 80, а если занят - 8080, 8081 или 8090.
rem Бот в Telegram - переменными LINEOPS_TELEGRAM_TOKEN и LINEOPS_TELEGRAM_OWNER.
rem ==========================================================================
chcp 65001 >nul
setlocal EnableExtensions EnableDelayedExpansion
title LineOps - Фастовец Дмитрий
cd /d "%~dp0"

set "DEMO=https://charg3d.ru/lineops/"
set "RUN_DIR=.lineops-run"
if "%LINEOPS_OPEN_STAND%"=="" set "LINEOPS_OPEN_STAND=0"
if "%STT_PORT%"=="" set "STT_PORT=8178"
if "%STT_MODEL%"=="" set "STT_MODEL=small-q5_1"
if "%STT_DIR%"=="" set "STT_DIR=%LOCALAPPDATA%\lineops-stt"
rem Готовая сборка whisper.cpp для Windows x64 (8,5 МБ) из сборок на GitHub; другой адрес - переменной STT_ZIP_URL
if "%STT_ZIP_URL%"=="" set "STT_ZIP_URL=https://github.com/ggml-org/whisper.cpp/releases/download/b5454/whisper-bin-x64.zip"

rem ---- Параметры -----------------------------------------------------------
set "CMD="
set "STT="
set "LINEPRX="
if "%LINEPROXY_PORT%"=="" set "LINEPROXY_PORT=8443"
set "RELAY=%LINEOPS_RELAY%"
if "%RELAY_PUBLIC_PORT%"=="" set "RELAY_PUBLIC_PORT=8444"
if "%RELAY_TUNNEL_PORT%"=="" set "RELAY_TUNNEL_PORT=18443"
set "PG="
set "NODE_ONLY="
set "FORCE_BUILD="
set "BUILD_OFFLINE="
if "%LINEOPS_AIRPORTS%"=="" set "LINEOPS_AIRPORTS=all"
:args
if "%~1"=="" goto :args_done
if /i "%~1"=="start" set "CMD=start"
if /i "%~1"=="stop" set "CMD=stop"
if /i "%~1"=="status" set "CMD=status"
if /i "%~1"=="logs" set "CMD=logs"
if /i "%~1"=="check" set "CMD=check"
if /i "%~1"=="test" set "CMD=check"
if /i "%~1"=="-h" goto :help
if /i "%~1"=="--help" goto :help
if /i "%~1"=="/?" goto :help
if /i "%~1"=="--stt" set "STT=1"
if /i "%~1"=="--lineprx" set "LINEPRX=1"
if /i "%~1"=="--lineproxy" set "LINEPRX=1"
set "ARG_ITEM=%~1"
if /i "%ARG_ITEM:~0,8%"=="--relay=" (
  set "RELAY=%ARG_ITEM:~8%"
  set "LINEPRX=1"
)
if /i "%~1"=="--pg" set "PG=1"
if /i "%~1"=="--cached" set "LINEOPS_AIRPORTS=cached"
if /i "%~1"=="--fast" set "LINEOPS_AIRPORTS=none"
if /i "%~1"=="--node" set "NODE_ONLY=1"
if /i "%~1"=="--build" set "FORCE_BUILD=1"
if /i "%~1"=="-b" set "FORCE_BUILD=1"
if /i "%~1"=="--rebuild" set "FORCE_BUILD=1"
if /i "%~1"=="--offline" set "BUILD_OFFLINE=1"
if /i "%~1"=="--yes" set "LINEOPS_YES=1"
if /i "%~1"=="-y" set "LINEOPS_YES=1"
shift
goto :args
:args_done

if not "%CMD%"=="" goto :pg
if "%LINEOPS_YES%"=="1" (set "CMD=start" & goto :pg)

rem ---- Меню: действие и переключатели в любом сочетании; выбор запоминается ----
set "MENU_CONF=%RUN_DIR%\menu.cmd"
if exist "%MENU_CONF%" call "%MENU_CONF%"
:menu
set "SRV_RUNNING="
set "SRV_PORT="
for %%p in (80 8080 8081 8090) do (
  netstat -ano -p tcp 2>nul | findstr /i "LISTENING" | findstr /c:":%%p " >nul && (
    if not defined SRV_RUNNING (
      set "SRV_RUNNING=1"
      set "SRV_PORT=%%p"
    )
  )
)
if not defined SRV_PORT (
  netstat -ano -p tcp 2>nul | findstr /i "LISTENING" | findstr /c:":8787 " >nul && (
    set "SRV_RUNNING=1"
    set "SRV_PORT=8787"
  )
)

set "BX_LP=[ ]" & if defined LINEPRX set "BX_LP=[x]"
set "BX_RELAY=[ ]" & if defined USE_RELAY set "BX_RELAY=[x]"
set "BX_STT=[ ]" & if defined STT set "BX_STT=[x]"
set "BX_PG=[ ]" & if defined PG set "BX_PG=[x]"
set "BX_NODE=[ ]" & if defined NODE_ONLY set "BX_NODE=[x]"
set "BX_BUILD=[ ]" & if defined FORCE_BUILD set "BX_BUILD=[x]"
set "AP_LABEL=полный"
if /i "%LINEOPS_AIRPORTS%"=="cached" set "AP_LABEL=из public\airports, без сети"
if /i "%LINEOPS_AIRPORTS%"=="none" set "AP_LABEL=без каталога - быстрая сборка"
cls
echo.
echo   ████▌        ██████████▌████▌   ████▌███████████▌    ████████▌  ██████████▌    ██████████▌
echo   ████▌           ████▌   █████▌  ████▌████▌         ████▌   ████▌████▌   ████▌████▌   ████▌
echo   ████▌           ████▌   ██████▌ ████▌██████████▌   ████▌   ████▌██████████▌    ████████▌  
echo   ████▌           ████▌   ████▌███████▌████▌         ████▌   ████▌████▌                ████▌
echo   ████████████▌██████████▌████▌   ████▌███████████▌    ████████▌  ████▌        ██████████▌  
echo    ▀▀▀▀▀▀▀▀▀▀▀▀ ▀▀▀▀▀▀▀▀▀▀ ▀▀▀▀    ▀▀▀▀ ▀▀▀▀▀▀▀▀▀▀▀      ▀▀▀▀▀▀▀▀   ▀▀▀▀         ▀▀▀▀▀▀▀▀▀▀   
echo.
echo   ──[ made by Фастовец Дмитрий ]───────────────────────────────────────────────────────────────────
echo.
echo   ДЕЙСТВИЯ:
if defined SRV_RUNNING (
  echo     1  Остановить стенд LineOps                   [:!SRV_PORT! OK]
) else (
  echo     1  Запустить стенд LineOps                      (Enter)
)
echo     2  Остановить все сервисы
echo     3  Состояние сервисов (status)
echo     4  Журналы контейнеров (logs)
echo     5  Проверка здоровья (test/check)
echo     6  Открыть офлайн-версию (LineOps.html)
echo.
echo   ПАРАМЕТРЫ ЗАПУСКА (буква переключает флажок, можно несколько: a b c):
echo     a  %BX_LP% LineProxy — QR-туннель
if defined RELAY_ADDR (
  echo     b  %BX_RELAY% Через VPS — мобильные извне (!RELAY_ADDR!^)
) else (
  echo     b  %BX_RELAY% Через VPS — мобильные извне
)
echo     c  %BX_STT% Голос копилота без интернета (Whisper)
echo     d  %BX_PG% PostgreSQL вместо встроенного SQLite
echo     e  %BX_NODE% Без Docker: Go-сервер + vite
echo     f  [▾] Каталог аэропортов: %AP_LABEL%
echo     g  %BX_BUILD% Принудительная пересборка (--build)
echo.
set "CH=1"
set /p "CH=  Выбор: "
if "%CH%"=="1" (
  if defined SRV_RUNNING (set "CMD=stop" & goto :menu_done)
  set "CMD=start" & goto :menu_done
)
if "%CH%"=="2" (set "CMD=stop" & goto :menu_done)
if "%CH%"=="3" (set "CMD=status" & goto :menu_done)
if "%CH%"=="4" (set "CMD=logs" & goto :menu_done)
if "%CH%"=="5" goto :check
if "%CH%"=="6" goto :offline
set "CH=%CH: =%"
if defined CH set "CH=%CH:,=%"
:menu_key
if "%CH%"=="" goto :menu
set "K=%CH:~0,1%"
set "CH=%CH:~1%"
if /i "%K%"=="a" (if defined LINEPRX (set "LINEPRX=") else (set "LINEPRX=1")) & goto :menu_key
if /i "%K%"=="b" goto :toggle_relay
if /i "%K%"=="c" (if defined STT (set "STT=") else (set "STT=1")) & goto :menu_key
if /i "%K%"=="d" (if defined PG (set "PG=") else (set "PG=1")) & goto :menu_key
if /i "%K%"=="e" (if defined NODE_ONLY (set "NODE_ONLY=") else (set "NODE_ONLY=1")) & goto :menu_key
if /i "%K%"=="g" (if defined FORCE_BUILD (set "FORCE_BUILD=") else (set "FORCE_BUILD=1")) & goto :menu_key
if /i "%K%"=="f" goto :menu_airports
echo [LineOps] Нет такого пункта: %K%
goto :menu_key
:toggle_relay
if defined USE_RELAY (
  set "USE_RELAY="
  set "RELAY="
) else (
  set "USE_RELAY=1"
  set "LINEPRX=1"
  if "%RELAY_ADDR%"=="" (
    set /p "RELAY_ADDR=  Адрес VPS (user@host): "
  )
  set "RELAY=!RELAY_ADDR!"
)
goto :menu_key
:menu_airports
if /i "%LINEOPS_AIRPORTS%"=="all" (set "LINEOPS_AIRPORTS=cached") else if /i "%LINEOPS_AIRPORTS%"=="cached" (set "LINEOPS_AIRPORTS=none") else (set "LINEOPS_AIRPORTS=all")
goto :menu_key
:menu_done
if not exist %RUN_DIR% mkdir %RUN_DIR%
> "%MENU_CONF%" (
  echo set "LINEPRX=%LINEPRX%"
  echo set "USE_RELAY=%USE_RELAY%"
  echo set "RELAY_ADDR=%RELAY_ADDR%"
  echo set "STT=%STT%"
  echo set "PG=%PG%"
  echo set "NODE_ONLY=%NODE_ONLY%"
  echo set "LINEOPS_AIRPORTS=%LINEOPS_AIRPORTS%"
  echo set "FORCE_BUILD=%FORCE_BUILD%"
)
if defined USE_RELAY if not "%RELAY_ADDR%"=="" (
  set "RELAY=%RELAY_ADDR%"
  set "LINEPRX=1"
)

rem PostgreSQL: профиль compose и адрес базы - и из параметра --pg, и из меню
:pg
if defined PG (
  set "PROFILE=--profile db"
  if "%DATABASE_URL%"=="" set "DATABASE_URL=postgres://lineops:lineops_secret@db:5432/lineops"
) else (
  set "PROFILE="
)

:run
if /i "%CMD%"=="stop" goto :stop
if /i "%CMD%"=="status" goto :status
if /i "%CMD%"=="logs" goto :logs
if /i "%CMD%"=="check" goto :check

rem ---- 1. Docker -----------------------------------------------------------
if defined NODE_ONLY goto :node
where docker >nul 2>&1 || call :offer_docker
where docker >nul 2>&1 || goto :node
docker info >nul 2>&1 || call :start_docker
docker info >nul 2>&1 || (echo [LineOps] Docker не запущен - продолжаю без него. & goto :node)
call :compose_detect || (echo [LineOps] Нет Docker Compose - продолжаю без Docker. & goto :node)
call :pick_port
set "BASE=http://localhost:%LINEOPS_PORT%"
if "%LINEOPS_PORT%"=="80" set "BASE=http://localhost"
set "URL=%BASE%/lineops/"
set "DOCKER_BUILDKIT=1"
set "COMPOSE_DOCKER_CLI_BUILD=1"

set "HAS_IMAGES=1"
docker image inspect lineops-web:latest >nul 2>&1 || set "HAS_IMAGES="
docker image inspect lineops-api:latest >nul 2>&1 || set "HAS_IMAGES="

if defined HAS_IMAGES (
  if not defined FORCE_BUILD (
    echo [LineOps] Запускаю сайт и сервер смены ^(быстрый старт; для пересборки: LineOps.bat start --build^)...
    %COMPOSE% %PROFILE% up -d || goto :docker_build_fallback
    goto :docker_wait
  )
)

:docker_build_fallback
echo [LineOps] Собираю и запускаю сайт и сервер смены, первый раз - несколько минут...
%COMPOSE% %PROFILE% up -d --build || (echo [LineOps] Docker не поднял сайт - пробую без него. & goto :node)

:docker_wait
call :wait "%URL%" 120 || (echo [LineOps] Сайт не ответил: LineOps.bat logs. Пробую без Docker... & goto :node)
set "API=сервер смены отвечает"
call :wait "%BASE%/lineops/api/health" 30 || set "API=сервер смены не ответил - LineOps.bat logs; сайт работает без него"
set "MODE=Docker"
goto :started

rem ---- 2. Node.js + Go -----------------------------------------------------
:node
where node >nul 2>&1 || call :offer_node
where node >nul 2>&1 || goto :fallback
node -e "const [a,b]=process.versions.node.split('.').map(Number);process.exit(a>22||(a===22&&b>=13)?0:1)" || (echo [LineOps] Node.js слишком старый, нужен 22.13 или новее. & goto :fallback)
where go >nul 2>&1 || (echo [LineOps] Для сервера смены нужен Go 1.26+ - установите Go и запустите снова. & goto :fallback)
call :pick_port
set "URL=http://localhost:%LINEOPS_PORT%/"
echo [LineOps] Node.js и Go найдены: проверка зависимостей и запуск...
if not exist node_modules call npm ci --no-audit --no-fund || goto :fallback

set "NEED_BUILD="
if not exist dist\index.html set "NEED_BUILD=1"
if defined FORCE_BUILD set "NEED_BUILD=1"

if defined NEED_BUILD (
  echo [LineOps] Собираю веб-интерфейс...
  call npm run build || goto :fallback
) else (
  echo [LineOps] Использую готовую сборку dist ^(для пересборки: LineOps.bat start --build^)
)

call :sync_apk

if defined BUILD_OFFLINE (
  echo [LineOps] Собираю офлайн-файл LineOps.html...
  call npm run build:offline >nul && copy /y dist-offline\LineOps.html dist\LineOps.html >nul
)

if not exist %RUN_DIR% mkdir %RUN_DIR%
if not exist "%RUN_DIR%\bin" mkdir "%RUN_DIR%\bin"
echo %LINEOPS_PORT% > "%RUN_DIR%\web.port"
echo 8787 > "%RUN_DIR%\server.port"
set "SRV_BIN=%RUN_DIR%\bin\lineops-server.exe"
set "SRV_BIN_ABS=%CD%\%SRV_BIN%"
echo [LineOps] Сборка сервера смены на Go...
pushd engine-go
go build -o "%SRV_BIN_ABS%" ./cmd/lineops-server
if errorlevel 1 (
  popd
  echo [LineOps] Ошибка при сборке сервера смены - см. engine-go\cmd\lineops-server.
  goto :fallback
)
popd
rem Сервер слушает 8787: на этот адрес vite preview проксирует /api и /ws
start "LineOps server" /min cmd /c "set LINEOPS_PORT=8787&& set LINEOPS_OPEN_STAND=%LINEOPS_OPEN_STAND%&& set LINEOPS_ENGINEER_PIN=%LINEOPS_ENGINEER_PIN%&& set LINEOPS_DISPATCHER_PASSWORD=%LINEOPS_DISPATCHER_PASSWORD%&& set LINEOPS_CHIEF_PASSWORD=%LINEOPS_CHIEF_PASSWORD%&& set LINEOPS_DATA_KEY=%LINEOPS_DATA_KEY%&& %SRV_BIN% >> %RUN_DIR%\server.log 2>&1"
start "LineOps web" /min cmd /c "node node_modules\vite\bin\vite.js preview --host 0.0.0.0 --port %LINEOPS_PORT% --strictPort > %RUN_DIR%\web.log 2>&1"
call :wait "%URL%" 120 || (echo [LineOps] Сайт не ответил: см. %RUN_DIR%\web.log & goto :fallback)
set "API=сервер смены отвечает"
call :wait "%URL%api/health" 30 || set "API=сервер смены не ответил - см. %RUN_DIR%\server.log; сайт работает без него"
set "MODE=Go"
goto :started

:started
call :sync_apk
if defined STT call :stt_start
if defined LINEPRX call :lineproxy_start
if defined RELAY call :relay_start
echo [LineOps] Готово, %MODE%: %URL%
echo [LineOps]   %API%
echo [LineOps]   приложение инженера: %URL%#/engineer
if exist "dist\LineOps.apk" echo [LineOps]   раздача APK: %URL%LineOps.apk
call :stt_running && (echo [LineOps]   голос копилота: на этом компьютере - Whisper, без интернета) || (echo [LineOps]   голос копилота: через браузер; без интернета - LineOps.bat start --stt)
if defined LINEPRX echo [LineOps]   LineProxy туннель: активен на порту %LINEPROXY_PORT%
if defined RELAY echo [LineOps]   туннель через VPS: активен (%RELAY%)
echo [LineOps]   остановить: LineOps.bat stop   состояние: LineOps.bat status   проверка: LineOps.bat test   журналы: LineOps.bat logs

if not "%LP_HOST%"=="" if not "%LP_HOST%"=="127.0.0.1" (
  echo.
  echo [LineOps] Мобильное подключение инженера по локальной сети:
  echo    LAN IP:         %LP_HOST%
  echo    Инженер (URL):  http://%LP_HOST%:%LINEOPS_PORT%/#/engineer
  if exist "dist\LineOps.apk" echo    APK (Android):  http://%LP_HOST%:%LINEOPS_PORT%/LineOps.apk (прямое скачивание в 1 клик)
  echo    Диспетчерская:  http://%LP_HOST%:%LINEOPS_PORT%/
  echo.
)

if "%LINEOPS_OPEN_STAND%"=="1" start "" "%URL%"
goto :end

rem ---- 3. Без Docker, Node.js и Go -----------------------------------------
:fallback
echo [LineOps] Без Docker нужны Node.js 22.13+ (сайт) и Go 1.26+ (сервер смены).
:offline
if exist LineOps.html (echo [LineOps] Открываю офлайн-версию LineOps.html - без установки и без интернета. & start "" "%CD%\LineOps.html" & goto :end)
if exist dist-offline\LineOps.html (echo [LineOps] Открываю офлайн-версию dist-offline\LineOps.html. & start "" "%CD%\dist-offline\LineOps.html" & goto :end)
if exist dist\LineOps.html (echo [LineOps] Открываю офлайн-версию dist\LineOps.html. & start "" "%CD%\dist\LineOps.html" & goto :end)
echo [LineOps] Офлайн-файла рядом нет. Скачайте %DEMO%LineOps.html и откройте двойным кликом.
start "" "%DEMO%"
goto :end

rem ---- Остановить, состояние, журналы, проверка ---------------------------
:check
set "WP="
if exist "%RUN_DIR%\web.port" set /p WP=<"%RUN_DIR%\web.port"
if "%WP%"=="" set "WP=8080"
set "SP="
if exist "%RUN_DIR%\server.port" set /p SP=<"%RUN_DIR%\server.port"
if "%SP%"=="" set "SP=8787"
node scripts\check-health.mjs --port "%WP%" --api-port "%SP%"
pause
goto :end

:stop
call :stt_stop
call :relay_stop
taskkill /fi "WINDOWTITLE eq LineOps proxy*" /t /f >nul 2>&1
call :compose_detect && %COMPOSE% --profile db down >nul 2>&1
taskkill /fi "WINDOWTITLE eq LineOps server*" /t /f >nul 2>&1
taskkill /fi "WINDOWTITLE eq LineOps web*" /t /f >nul 2>&1
for /f "tokens=5" %%p in ('netstat -ano -p tcp ^| findstr /i "LISTENING" ^| findstr /c:":8787 " 2^>nul') do taskkill /f /pid %%p >nul 2>&1
del /f /q "%RUN_DIR%\lineproxy_qr.txt" "%RUN_DIR%\lineproxy_link.txt" >nul 2>&1
echo [LineOps] Остановлено.
goto :end

rem ---- LineProxy: шифрованный туннель для телефонов --------------------------
:lineproxy_start
where node >nul 2>&1 || (echo [LineOps] Для LineProxy нужен Node.js 20+. & exit /b 0)
if not exist "dist-proxy\lineproxy.mjs" call npm run --silent build:proxy
if not exist "dist-proxy\lineproxy.mjs" (echo [LineOps] Сборка LineProxy не удалась. & exit /b 0)
if not exist %RUN_DIR% mkdir %RUN_DIR%
set "LP_CFG=%RUN_DIR%\lineproxy.json"
rem Узел всегда перезапускается: настройки он читает только при старте, а сервер и адрес могли смениться
taskkill /fi "WINDOWTITLE eq LineOps proxy*" /t /f >nul 2>&1
rem Сайт (vite preview) только раздаёт страницы, Go-сервер смены слушает отдельно
set "LP_UP=%URL%"
if "%MODE%"=="Go" set "LP_UP=http://127.0.0.1:8787/"
if "%MODE%"=="Node.js" set "LP_UP=http://127.0.0.1:8787/"
rem Адрес берётся при каждом запуске: на другой сети QR должен вести на новый адрес
set "LP_HOST=%LINEPROXY_HOST%"
if "%LP_HOST%"=="" for /f "usebackq delims=" %%a in (`powershell -NoProfile -Command "(Get-NetIPConfiguration | Where-Object { $_.IPv4DefaultGateway -and $_.IPv4Address.IPAddress -notlike '198.18.*' } | Select-Object -First 1).IPv4Address.IPAddress"`) do set "LP_HOST=%%a"
if "%LP_HOST%"=="" (echo [LineOps] Адрес в сети не определён: телефоны не подключатся. Задайте LINEPROXY_HOST. & set "LP_HOST=127.0.0.1")
if exist "%LP_CFG%" goto :lineproxy_sync
node dist-proxy\lineproxy.mjs init --config "%LP_CFG%" --host %LP_HOST% --port %LINEPROXY_PORT% --upstream "%LP_UP%" --name "LineOps Local" --quiet >nul 2>&1 || (echo [LineOps] Не удалось создать конфиг LineProxy. & exit /b 0)
goto :lineproxy_run
:lineproxy_sync
node scripts\lineproxy\sync-config.mjs "%LP_CFG%" %LP_HOST% "%LP_UP%" %LINEPROXY_PORT% || echo [LineOps] Конфиг LineProxy не обновлён: QR может вести на старый адрес.
:lineproxy_run
start "LineOps proxy" /min cmd /c "node dist-proxy\lineproxy.mjs run --config %LP_CFG% > %RUN_DIR%\lineproxy.log 2>&1"
call :wait "http://127.0.0.1:%LINEPROXY_PORT%/lp/health" 15 || (echo [LineOps] LineProxy не ответил - см. %RUN_DIR%\lineproxy.log & exit /b 0)
echo [LineOps] LineProxy туннель: порт %LINEPROXY_PORT%, адрес для телефонов %LP_HOST%, сервер %LP_UP%
curl -fsS --max-time 2 "http://127.0.0.1:%LINEPROXY_PORT%/lp/health" 2>nul | findstr /c:"\"up\":true" >nul || echo [LineOps] Предупреждение: LineProxy не достаёт сервер смены %LP_UP%: телефоны увидят «сервер не отвечает».
node dist-proxy\lineproxy.mjs link --raw --config "%LP_CFG%" > "%RUN_DIR%\lineproxy_link.txt" 2>nul
if exist "%RUN_DIR%\lineproxy_link.txt" clip < "%RUN_DIR%\lineproxy_link.txt" 2>nul
node dist-proxy\lineproxy.mjs link --config "%LP_CFG%"
exit /b 0

rem ---- Туннель через VPS ----------------------------------------------------
:relay_start
if not defined RELAY exit /b 0
where ssh >nul 2>&1 || (echo [LineOps] Для VPS-туннеля нужен SSH-клиент (ssh.exe). & exit /b 0)
call :relay_stop
start "LineOps relay" /min cmd /c "ssh -N -o ExitOnForwardFailure=yes -o ServerAliveInterval=15 -o ServerAliveCountMax=3 -R 127.0.0.1:%RELAY_TUNNEL_PORT%:127.0.0.1:%LINEPROXY_PORT% %RELAY% > %RUN_DIR%\relay.log 2>&1"
echo [LineOps] Туннель через VPS: запущен на %RELAY% (порт %RELAY_TUNNEL_PORT%)
exit /b 0

:relay_stop
taskkill /fi "WINDOWTITLE eq LineOps relay*" /t /f >nul 2>&1
exit /b 0

:relay_running
tasklist /fi "WINDOWTITLE eq LineOps relay*" 2>nul | findstr /i "cmd.exe ssh.exe" >nul 2>&1
exit /b %errorlevel%

:status
call :compose_detect && %COMPOSE% --profile db ps
netstat -ano -p tcp | findstr /i "LISTENING" | findstr /c:":8787 " >nul 2>&1 && echo [LineOps] Локальный режим (Go + vite): работает, журналы - %RUN_DIR%\
call :stt_running && (echo [LineOps] Голос копилота: Whisper на 127.0.0.1:%STT_PORT%) || (echo [LineOps] Голос копилота: через браузер, Whisper не запущен)
netstat -ano -p tcp | findstr /i "LISTENING" | findstr /c:":%LINEPROXY_PORT% " >nul 2>&1 && (echo [LineOps] LineProxy туннель: работает на порту %LINEPROXY_PORT%) || (echo [LineOps] LineProxy туннель: выключен)
call :relay_running && (echo [LineOps] Туннель через VPS: работает (%RELAY%))
goto :end

rem ---- Раздача APK мобильного инженера -------------------------------------
:sync_apk
if exist "dist-apk\LineOps.apk" (
  if not exist "dist" mkdir dist
  if not exist "public" mkdir public
  copy /y "dist-apk\LineOps.apk" "dist\LineOps.apk" >nul 2>&1
  copy /y "dist-apk\LineOps.apk" "public\LineOps.apk" >nul 2>&1
  if exist "dist-apk\LineOps.apk.idsig" (
    copy /y "dist-apk\LineOps.apk.idsig" "dist\LineOps.apk.idsig" >nul 2>&1
    copy /y "dist-apk\LineOps.apk.idsig" "public\LineOps.apk.idsig" >nul 2>&1
  )
)
exit /b 0

:help
echo LineOps на своём компьютере - одна команда (Windows). Издатель: Фастовец Дмитрий.
echo.
echo   LineOps.bat                  меню с переключателями; последний выбор запоминается
echo   LineOps.bat start            собрать и запустить: http://localhost/lineops/
echo   LineOps.bat check ^| test     проверка здоровья сервисов, API, сокетов и раздачи APK
echo   LineOps.bat start --build    принудительная пересборка образов Docker / Node
echo   LineOps.bat start --lineprx  плюс узел LineProxy - QR и шифрованный туннель для телефонов
echo   LineOps.bat start --relay=root@VPS  то же из любой сети: через VPS
echo   LineOps.bat start --stt      плюс голос копилота без интернета - Whisper на этом компьютере
echo   LineOps.bat start --pg       PostgreSQL вместо SQLite
echo   LineOps.bat start --cached   каталог аэропортов только из public\airports, без сети при сборке
echo   LineOps.bat start --fast     без каталога аэропортов
echo   LineOps.bat start --node     без Docker: Go-сервер смены + сайт на Node.js 22.13+
echo   LineOps.bat start --offline  собрать также офлайн-файл LineOps.html
echo   LineOps.bat stop ^| status ^| logs
echo   --yes                        не спрашивать: ставить недостающее и запускать
goto :end

:logs
call :compose_detect && (%COMPOSE% --profile db logs -f --tail 100 & goto :end)
for %%f in (%RUN_DIR%\*.log) do (echo ==== %%f & type "%%f")
goto :end

rem ---- Docker --------------------------------------------------------------
:compose_detect
set "COMPOSE=docker compose"
docker compose version >nul 2>&1 && exit /b 0
set "COMPOSE=docker-compose"
docker-compose version >nul 2>&1 && exit /b 0
exit /b 1

rem Порт: LINEOPS_PORT, иначе 80, а если занят - 8080, 8081, 8090
:pick_port
if not "%LINEOPS_PORT%"=="" exit /b 0
if not exist "%RUN_DIR%" mkdir "%RUN_DIR%"
netstat -ano -p tcp | findstr /i "LISTENING" > "%RUN_DIR%\ports.tmp" 2>nul
for %%p in (80 8080 8081 8090) do (
  findstr /r /c:":%%p .*LISTENING" "%RUN_DIR%\ports.tmp" >nul 2>&1 || (
    set "LINEOPS_PORT=%%p"
    del /f /q "%RUN_DIR%\ports.tmp" >nul 2>&1
    exit /b 0
  )
  docker ps --format "{{.Names}} {{.Ports}}" 2>nul | findstr /c:"lineops_web" | findstr /c:":%%p->" >nul && (
    set "LINEOPS_PORT=%%p"
    del /f /q "%RUN_DIR%\ports.tmp" >nul 2>&1
    exit /b 0
  )
)
del /f /q "%RUN_DIR%\ports.tmp" >nul 2>&1
set "LINEOPS_PORT=8090"
exit /b 0

rem ---- Голос копилота без облака: готовая сборка whisper.cpp ----------------
:stt_running
curl -fsS -o nul --connect-timeout 0.3 --max-time 0.5 "http://127.0.0.1:%STT_PORT%/" >nul 2>&1
exit /b %errorlevel%

:stt_stop
taskkill /fi "WINDOWTITLE eq LineOps STT*" /t /f >nul 2>&1
exit /b 0

:stt_start
call :stt_running && exit /b 0
set "STT_EXE="
call :stt_find
if not defined STT_EXE (
  call :ask "Скачать Whisper для Windows - готовую сборку whisper.cpp, 8,5 МБ?" || exit /b 0
  if not exist "%STT_DIR%" mkdir "%STT_DIR%"
  curl -fL -o "%STT_DIR%\whisper.zip" "%STT_ZIP_URL%" || (echo [LineOps] Не скачалось - голос копилота через браузер. & exit /b 0)
  tar -xf "%STT_DIR%\whisper.zip" -C "%STT_DIR%" || (echo [LineOps] Не распаковалось - голос копилота через браузер. & exit /b 0)
  del "%STT_DIR%\whisper.zip"
  call :stt_find
)
if not defined STT_EXE (echo [LineOps] В сборке нет сервера распознавания - голос копилота через браузер. & exit /b 0)
if not exist "%STT_DIR%\ggml-%STT_MODEL%.bin" (
  call :ask "Скачать модель распознавания %STT_MODEL%, около 190 МБ?" || exit /b 0
  curl -fL -o "%STT_DIR%\ggml-%STT_MODEL%.bin" "https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-%STT_MODEL%.bin" || (echo [LineOps] Модель не скачалась. & exit /b 0)
)
rem Копилот присылает запись в webm: whisper-server переводит её в wav через ffmpeg
where ffmpeg >nul 2>&1 || call :offer_ffmpeg
where ffmpeg >nul 2>&1 || (echo [LineOps] Без ffmpeg Whisper не прочитает запись - голос копилота через браузер. & exit /b 0)
if not exist %RUN_DIR% mkdir %RUN_DIR%
start "LineOps STT" /min cmd /c ""%STT_EXE%" --host 127.0.0.1 --port %STT_PORT% -m "%STT_DIR%\ggml-%STT_MODEL%.bin" -l ru -t 8 --convert --no-timestamps > %RUN_DIR%\stt.log 2>&1"
call :wait "http://127.0.0.1:%STT_PORT%/" 30 || echo [LineOps] Whisper не поднялся - см. %RUN_DIR%\stt.log; голос копилота через браузер.
exit /b 0

rem Сервер распознавания в сборке: whisper-server.exe, в старых сборках - server.exe
:stt_find
set "STT_EXE="
for /f "delims=" %%f in ('dir /s /b "%STT_DIR%\whisper-server.exe" "%STT_DIR%\server.exe" 2^>nul') do if not defined STT_EXE set "STT_EXE=%%f"
exit /b 0

rem ---- Установка недостающего - только с согласия ---------------------------
:ask
if "%LINEOPS_YES%"=="1" exit /b 0
choice /c YN /n /m "[LineOps] %~1 [Y/N] "
if errorlevel 2 exit /b 1
exit /b 0

:offer_docker
where winget >nul 2>&1 || (echo [LineOps] Docker не найден. Поставьте Docker Desktop: https://docs.docker.com/desktop/setup/install/windows-install/ & exit /b 1)
call :ask "Docker не найден. Поставить Docker Desktop - так проще всего?" || exit /b 1
winget install -e --id Docker.DockerDesktop --accept-package-agreements --accept-source-agreements || exit /b 1
echo [LineOps] Docker Desktop установлен. Windows может попросить перезагрузку; затем запустите LineOps.bat снова.
set "PATH=%PATH%;%ProgramFiles%\Docker\Docker\resources\bin"
call :start_docker
exit /b 0

:start_docker
if not exist "%ProgramFiles%\Docker\Docker\Docker Desktop.exe" exit /b 1
call :ask "Docker Desktop не запущен. Запустить?" || exit /b 1
start "" "%ProgramFiles%\Docker\Docker\Docker Desktop.exe"
echo [LineOps] Жду, пока Docker поднимется, до 3 минут...
for /l %%i in (1,1,90) do (
  docker info >nul 2>&1 && exit /b 0
  timeout /t 2 /nobreak >nul
)
exit /b 1

:offer_node
where winget >nul 2>&1 || exit /b 1
call :ask "Нет ни Docker, ни Node.js. Поставить Node.js LTS?" || exit /b 1
winget install -e --id OpenJS.NodeJS.LTS --accept-package-agreements --accept-source-agreements || exit /b 1
rem Новый PATH виден только новым окнам: подхватываем путь установки сами
set "PATH=%PATH%;%ProgramFiles%\nodejs"
exit /b 0

:offer_ffmpeg
where winget >nul 2>&1 || exit /b 1
call :ask "Для Whisper нужен ffmpeg. Поставить?" || exit /b 1
winget install -e --id Gyan.FFmpeg --accept-package-agreements --accept-source-agreements || exit /b 1
echo [LineOps] ffmpeg установлен; если Whisper его не увидит - запустите LineOps.bat в новом окне.
for /f "delims=" %%d in ('dir /s /b /ad "%LOCALAPPDATA%\Microsoft\WinGet\Packages\Gyan.FFmpeg*" 2^>nul') do if exist "%%d\bin\ffmpeg.exe" set "PATH=%PATH%;%%d\bin"
for /f "delims=" %%f in ('dir /s /b "%LOCALAPPDATA%\Microsoft\WinGet\Packages\ffmpeg.exe" 2^>nul') do set "PATH=%PATH%;%%~dpf"
exit /b 0

rem Ждёт ответа по адресу: %1 - адрес, %2 - секунд
:wait
set /a "_max_tries=%~2 * 3"
for /l %%i in (1,1,%_max_tries%) do (
  curl -fsS -o nul --connect-timeout 1 --max-time 2 "%~1" >nul 2>&1 && exit /b 0
  ping -n 1 -w 300 127.255.255.255 >nul 2>&1 || ping -n 1 127.0.0.1 >nul 2>&1
)
exit /b 1

:end
endlocal
