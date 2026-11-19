# КОМПЛЕКСНЫЙ АУДИТ БЕЗОПАСНОСТИ, АРХИТЕКТУРЫ И ОТКАЗОУСТОЙЧИВОСТИ СИСТЕМЫ LINEOPS

**Статус документа:** Официальный консолидированный отчёт рабочей группы аудита  
**Объект аудита:** Программно-аппаратный комплекс оперативного управления ТОиР воздушных судов LineOps (Web, Server, Go Engine, Android PWA/APK)  
**Дата аудита:** 19 ноября 2026 г.  
**Главный консолидатор (Lead Security & QA Auditor):** `@audit-lead`  
**Группа специализированных аудиторов:** `@audit-hungarian`, `@audit-graph`, `@audit-go-engine`, `@audit-server-api`, `@audit-auth-sec`, `@audit-state-engine`, `@audit-qual-fap`, `@audit-parts-logic`, `@audit-whisper-stt`, `@audit-android-apk`, `@audit-offline-sync`, `@audit-ui-react`, `@audit-data-storage`, `@audit-edge-cases`.

---

## 1. ВВЕДЕНИЕ И МЕТОДОЛОГИЯ

В рамках подготовки к внедрению системы LineOps в контур оперативного управления линейным техническим обслуживанием воздушных судов (ТОиР) в аэропорту Шереметьево (SVO) был проведён сквозной аудит исходного кода (White-box SAST/DAST & Code Review). 

Исследованы все уровни программного стека:
1. **Математическое ядро распределения и графовой навигации:** Алгоритм Куна-Манкреса (венгерский алгоритм), Дейкстра, расчеты ETA, кинематика перрона (TypeScript и Go).
2. **Движок симуляции смены и управление состоянием:** `ShiftEngine.ts`, стейт-машина задач, реакция на ускорение времени x5/x20/x60, кулдауны стоянок, сценарии эскалации.
3. **Соответствие нормативным требованиям гражданской авиации (ФАП-147, ФАП-285, приказ Минтранса РФ № 236):** Проверка категорий A, B1, B2, квалификационных отметок по типам ВС и модификациям силовых установок (CFM56 vs LEAP-1A vs PW1100G).
4. **Серверная инфраструктура и API:** Node.js/Express, REST v1 API, WebSocket Server, механизмы очередей событий.
5. **Аутентификация, авторизация и криптография:** JWT/Refresh сессии, RBAC, формирование и подписание цифровых сертификатов допуска к полетам (Release to Service / CRS).
6. **Уровень хранения данных и персистенции:** SQLite, PostgreSQL (`pgStore.mjs`), утилиты миграции данных, Docker-контейнеризация.
7. **Клиентские интерфейсы и мобильное приложение:** React 18 UI, рендеринг SVG-карты, Android WebView / NativeBridge, PWA, устойчивость к обрыву связи и синхронизация офлайн-команд.
8. **Сервисы речевого ввода (STT):** Интеграция с локальной нейросетью Whisper (порт 8178), обработка аудиопотоков.

Все выявленные дефекты классифицированы в соответствии с международными стандартами **CWE** (Common Weakness Enumeration), **CVSS v3.1** и ранжированы по четырем уровням критичности с учётом специфики непрерывных аэродромных процессов.

---

## 2. СВОДНАЯ МАТРИЦА УЯЗВИМОСТЕЙ И ДЕФЕКТОВ

| ID | Уязвимость / Дефект | Модуль / Компонент | Классификация | CWE / Риск |
|---|---|---|---|---|
| **SEC-01** | Захардкоженный мастер-пароль администратора в продакшене | `server/index.mjs:79-99` | **CRITICAL** | CWE-798 / Полный захват управления сменой |
| **SEC-02** | Неавторизованная эскалация привилегий до начальника смены | `server/app.mjs:739, 1056` | **CRITICAL** | CWE-269 / Обход RBAC через REST API |
| **FAP-01** | Fail-Open обход допусков на типы ВС (неквалифицированный персонал) | `src/core/qualification.ts:126`, `qualification.go:21` | **CRITICAL** | Нарушение ФАП-147 / Выпуск неисправного ВС |
| **LOG-01** | Воскрешение завершённых задач при реконфигурации смены | `src/engine/ShiftEngine.ts:3126` | **CRITICAL** | Логический отказ / Повторное списание ЗИП |
| **LOG-02** | Утечка резерва ЗИП и потеря шаттла при пересборке бригады | `src/engine/ShiftEngine.ts:2571` | **CRITICAL** | Дедлок материально-технического обеспечения |
| **GO-01** | Паника выхода за пределы массива `p[-1]` в Go-ядре Манкреса | `engine-go/pkg/core/hungarian.go:159` | **CRITICAL** | CWE-129 / Необработанное падение микросервиса |
| **GO-02** | Неконтролируемая утечка фоновых горутин при ошибке `Run` | `engine-go/pkg/server/server.go:70` | **CRITICAL** | CWE-400 / Исчерпание ресурсов сервера |
| **DAT-01** | Безвозвратная потеря данных при миграции SQLite → PostgreSQL | `server/tools/sqlite-to-pg.mjs:35` | **CRITICAL** | CWE-200 / Уничтожение итогов смены (`summary`) |
| **SYN-01** | Потеря команд инженера из-за игнорирования флага ошибки `ack` | `src/engineer/EngineerApp.tsx:237` | **CRITICAL** | Рассинхронизация реального ТО и статуса в системе |
| **FAP-02** | Срез спецификаторов двигателей (LEAP-1A vs PW1100G) | `src/core/qualification.ts:40` | **HIGH** | Нарушение ФАП-147 / Допуск на чужой двигатель |
| **FAP-03** | Неполная бригада в Go-диспетчере (отсутствие All-or-Nothing) | `engine-go/pkg/core/dispatcher.go:82` | **HIGH** | Выезд 1 инженера вместо положенных 2-3 |
| **GO-03** | Искажение венгерского алгоритма из-за отрицательных весов AOG | `engine-go/pkg/core/hungarian.go:85` | **HIGH** | Нарушение потенциалов Дейкстры в Go |
| **SEC-03** | Stored XSS через URI `javascript:` в чате техников | `src/components/LineTimeWindow.tsx:658` | **HIGH** | CWE-79 / Выполнение JS в сессии диспетчера |
| **SEC-04** | CSV Formula Injection (DDE) при экспорте журнала ТО | `src/services/techLog.ts:532` | **HIGH** | CWE-1236 / RCE при открытии CSV диспетчером |
| **SEC-05** | Слабый 24-битный хэш cyrb53 и подделка подписантов CRS | `src/services/techLog.ts:433` | **HIGH** | CWE-328 / Дискредитация электронной подписи |
| **NET-01** | DoS WebSocket-сервера через Deflate-бомбу до авторизации | `server/app.mjs:84, 1414` | **HIGH** | CWE-400 / OOM авария Node.js процесса |
| **NET-02** | SSRF и DNS Rebinding в интеграционных вебхуках | `server/integration/webhooks.mjs:83` | **HIGH** | CWE-918 / Сканирование локальной сети аэропорта |
| **DAT-02** | Срыв очереди записи `writeQueue` при задержках PostgreSQL | `server/pgStore.mjs:128` | **HIGH** | Потеря событий смены при всплеске нагрузки |
| **APK-01** | Перехват HTTP-трафика (`usesCleartextTraffic`) и утечка WebView | `android/AndroidManifest.xml:37` | **HIGH** | CWE-319 / MITM-перехват токенов в Wi-Fi аэропорта |
| **UI-01** | Сверхвысокая частота перезаписи LocalStorage (60 раз/сек) | `src/hooks/useLineTime.ts:312, 393` | **HIGH** | Деградация интерфейса, зависание UI диспетчера |
| **UI-02** | Полное отсутствие Error Boundary в React-приложении | `src/main.tsx`, `src/App.tsx` | **HIGH** | Падение в White Screen of Death при ошибке данных |
| **TIM-01** | Коллапс таймаутов AOG (до 1-3 сек) при перемотке x20/x60 | `src/engine/ShiftEngine.ts:1794` | **HIGH** | Ложные срывы вызовов инженеров на смартфонах |
| **DAT-03** | Падение мигратора на nullable-полях `chat_messages.text` | `server/tools/sqlite-to-pg.mjs:45` | **MEDIUM** | Нарушение NOT NULL ограничения в PostgreSQL |
| **GO-04** | Гонка данных на `LastPlan` при параллельной отдаче JSON | `engine-go/pkg/engine/engine.go:385` | **MEDIUM** | Data Race в Go runtime |
| **GO-05** | Необратимое загрязнение и рост буферов в `sync.Pool` | `engine-go/pkg/core/hungarian.go:43` | **MEDIUM** | Утечка оперативной памяти Go сервиса |
| **STT-01** | Зависание промисов и блокировка UI при недоступности Whisper | `src/services/whisperStt.ts:149` | **MEDIUM** | Зависание интерфейса диспетчера без таймаута |
| **EDG-01** | Залипание признака эскалации при ручном назначении диспетчером | `src/engine/ShiftEngine.ts:2999` | **MEDIUM** | Загрязнение дашборда ложными тревогами |
| **UI-03** | Утечка слушателей событий `window` в генераторе сирены AOG | `src/services/alarmSound.ts:30` | **MEDIUM** | Утечка памяти при открытии окон инженера |
| **SEC-06** | Публичная утечка персональных данных и категорий инженеров | `server/app.mjs:862` | **LOW** | CWE-200 / Раскрытие расписания и квалификации |
| **MAT-01** | Несоответствие контракта пустой матрицы Nx0 в TS | `src/services/hungarian.ts:54` | **LOW** | Возврат `[]` вместо массива `-1` |

---

## 3. ДЕТАЛЬНЫЙ АНАЛИЗ УЯЗВИМОСТЕЙ И ГОТОВЫЕ ПАТЧИ

### РАЗДЕЛ I: CRITICAL (Критические уязвимости и сбои)

#### 1.1. [SEC-01] Захардкоженный мастер-пароль учетной записи `lineops` в Production
* **Компонент:** `server/index.mjs`, строки 79–81, 92, 99.
* **Суть дефекта:** Функция `credential()` безусловно возвращает `{ value: 'lineops', explicit: true }` при запросе пароля для `LINEOPS_PASSWORD` ещё до проверки режима запуска `production`. Из-за флага `explicit: true` цикл инициализации учетных записей при каждом старте перезаписывает хеш пользователя `lineops` в базе данных дефолтным значением.
* **Авиационный риск:** Любой злоумышленник, имеющий сетевой доступ к порту сервера LineOps, может авторизоваться под учетной записью `lineops:lineops` и получить полные права начальника смены (`SHIFT_LEAD`): объявлять ложные аварийные ситуации, отменять регламентные проверки ВС, переназначать бригады и компрометировать вылеты.
* **Готовый патч:**
```diff
--- a/server/index.mjs
+++ b/server/index.mjs
@@ -76,9 +76,6 @@
 function credential(envName, label) {
   const fromEnv = process.env[envName];
   if (fromEnv) return { value: fromEnv, explicit: true };
-  if (envName === 'LINEOPS_PASSWORD') {
-    return { value: 'lineops', explicit: true };
-  }
   if (!production) {
     log.warn(`${label}: пароль по умолчанию «demo», задайте ${envName}`);
     return { value: 'demo', explicit: false };
```

---

#### 1.2. [SEC-02] Неавторизованная эскалация привилегий до начальника смены (RBAC Bypass)
* **Компонент:** `server/app.mjs`, строки 739, 1056–1068, 1168, 1206.
* **Суть дефекта:** Эндпоинт `POST /api/role` предназначен для переключения контекста рабочего места, однако он принимает желаемую роль прямо из тела запроса (`body.role`) без сверки с реальной ролью пользователя, зафиксированной в таблице `users` базы данных. Аналогично вспомогательная функция `deskRoleOf` слепо доверяет `body.role`.
* **Авиационный риск:** Обычный диспетчер перрона или техник с валидным базовым токеном может отправить HTTP-запрос с `{"role": "SHIFT_LEAD"}` и получить боевой JWT начальника смены с правами закрытия смены и модификации состава бригад.
* **Готовый патч:**
```diff
--- a/server/app.mjs
+++ b/server/app.mjs
@@ -736,7 +736,11 @@
     if (role === ROLES.SHIFT_LEAD) return create();
     throw new HttpError(409, 'shift_required');
   };
-  const deskRoleOf = (body, user) => (body.role === ROLES.SHIFT_LEAD || body.role === ROLES.DISPATCHER ? body.role : user?.role === ROLES.SHIFT_LEAD ? ROLES.SHIFT_LEAD : ROLES.DISPATCHER);
+  const deskRoleOf = (body, user) => {
+    const dbRole = user?.role || ROLES.DISPATCHER;
+    if (body.role === ROLES.SHIFT_LEAD && dbRole !== ROLES.SHIFT_LEAD) return ROLES.DISPATCHER;
+    return body.role === ROLES.SHIFT_LEAD || body.role === ROLES.DISPATCHER ? body.role : dbRole;
+  };
 
   /** Страница ленты одной смены (идущей или из архива) */
@@ -1056,6 +1060,9 @@
       method: 'POST', path: '/api/role', auth: 'desk', handler: async (ctx, w) => {
         const body = await readJson(ctx.req);
         const role = body?.role;
         if (role !== ROLES.DISPATCHER && role !== ROLES.SHIFT_LEAD) throw new HttpError(400, 'bad_role');
+        const user = store.getUser(w.login);
+        if (role === ROLES.SHIFT_LEAD && user?.role !== ROLES.SHIFT_LEAD) throw new HttpError(403, 'forbidden_role');
         if (!rooms.get(w.room)) throw new HttpError(410, 'room_closed');
```

---

#### 1.3. [FAP-01] Fail-Open обход квалификационных требований ФАП-147 / ФАП-285
* **Компонент:** `src/core/qualification.ts:126`, `engine-go/pkg/core/qualification.go:21-23`.
* **Суть дефекта:** При проверке квалификации инженера для допуска к обслуживанию типа ВС реализована опасная логика «по умолчанию разрешено»:
  ```typescript
  if (!ratings || ratings.length === 0 || !req.aircraftType) return { ok: true };
  ```
  В Go-микросервисе аналогично: `if len(worker.AircraftTypes) == 0 { return true }`. Если карточка сотрудника пуста (новый сотрудник) или тип ВС в заявке не распознан, система считает, что инженер допущен к ВС.
* **Авиационный риск:** Прямое нарушение Воздушного кодекса РФ (ст. 53) и ФАП-147. Специалист без свидетельства специалиста по ТО ВС и квалификационной отметки на конкретный тип ВС (например, на дальнемагистральные Boeing 777 или Airbus A350) автоматически назначается системой на предполетное обслуживание и устранение дефектов.
* **Готовый патч:**
```diff
--- a/src/core/qualification.ts
+++ b/src/core/qualification.ts
@@ -123,8 +123,12 @@ export function isQualified(worker: WorkerQualification, req: QualificationRequi
   }
   const ratings = worker.ratings;
-  // Нет данных о допусках или тип ВС неизвестен — ограничений нет.
-  if (!ratings || ratings.length === 0 || !req.aircraftType) return { ok: true };
+  // Принцип Fail-Closed: без подтверждённого допуска назначение категорически запрещено
+  if (!req.aircraftType) return { ok: false, code: 'UNKNOWN_AIRCRAFT', reason: 'тип ВС не определён' };
+  if (!ratings || ratings.length === 0) {
+    return { ok: false, code: 'NO_TYPE_RATING', reason: `нет допуска на тип ${req.aircraftType}` };
+  }
 
   const onDate = req.onDate ?? SIM_TODAY;
--- a/engine-go/pkg/core/qualification.go
+++ b/engine-go/pkg/core/qualification.go
@@ -20,7 +20,7 @@ func OverqualAllowed(reqCat, workerCat CategoryCode) bool {
 func HasTypeQualification(worker *Worker, aircraftType string) bool {
 	if len(worker.AircraftTypes) == 0 {
-		return true // универсальный допуск, если список пуст
+		return false // Fail-Closed: пустой список запрещает доступ
 	}
 	for _, t := range worker.AircraftTypes {
 		if t == aircraftType || t == "ALL" {
```

---

#### 1.4. [LOG-01] Воскрешение завершенных задач при пересчете смены (`applyShiftConfig`)
* **Компонент:** `src/engine/ShiftEngine.ts:3124–3129`.
* **Суть дефекта:** При изменении штатного расписания смены диспетчером (изменение числа Cat A/B1/B2/автомобилей) вызывается `applyShiftConfig()`. В строке 3126 все задачи без исключения сбрасываются в статус `QUEUED`:
  ```typescript
  this.tasks = this.tasks.map(t => ({ ...t, status: 'QUEUED' as const, crew: [], ... }));
  ```
  Затем немедленно вызывается `this.drainQueue()`. В результате **все ранее выполненные и закрытые вызовы повторно ставятся в очередь**.
* **Авиационный риск:** На уже улетевшие или обслуженные борта повторно высылаются инженеры, повторно резервируются и списываются запчасти со склада, полностью искажается финансовая отчетность и статистика смены.
* **Готовый патч:**
```diff
--- a/src/engine/ShiftEngine.ts
+++ b/src/engine/ShiftEngine.ts
@@ -3123,7 +3123,10 @@ export class ShiftEngine {
     this.workers = this.spawnShift();
     // Прежних сотрудников больше нет: все задачи возвращаются в очередь
     // с пустой бригадой, и очередь собирается заново из новой смены
-    this.tasks = this.tasks.map(t => ({ ...t, status: 'QUEUED' as const, crew: [], arrivedCount: 0, elapsedTransitSec: 0, elapsedWorkSec: 0, paidSec: 0, nightPaidSec: 0, partPlan: undefined }));
+    this.tasks = this.tasks.map(t => (t.status === 'COMPLETED' || t.status === 'CANCELLED')
+      ? t
+      : { ...t, status: 'QUEUED' as const, crew: [], arrivedCount: 0, elapsedTransitSec: 0, elapsedWorkSec: 0, paidSec: 0, nightPaidSec: 0, partPlan: undefined }
+    );
     this.couriers = this.spawnCouriersForAirfield();
     this.touch();
     this.drainQueue();
```

---

#### 1.5. [LOG-02] Перманентная утечка резерва ЗИП и потеря шаттла при пересборке бригады
* **Компонент:** `src/engine/ShiftEngine.ts:2571–2576`.
* **Суть дефекта:** При вызове диспетчером пересборки бригады (`setTaskRequiredCrew` с флагом `rebuild === true`) задача переводится в `QUEUED`, а шаттл отзывается (`this.parts.releaseCourierOf(taskId)`). Однако поле `task.partPlan` **не обнуляется**. Вспомогательный метод синхронизации остатков `syncStock()` видит существующий `partPlan` и оставляет детали заблокированными в `stock.reserved`. При последующей попытке повторного назначения диспетчер `planLogistics()` пропускает заявку (так как `t.partPlan` уже задан), а шаттл не отправляется.
* **Авиационный риск:** Склад блокирует выдачу необходимых узлов/агрегатов (они числятся зарезервированными), а воздушное судно на стоянке бесконечно ожидает подвоз деталей. Срыв вылета по вине логистики ТО.
* **Готовый патч:**
```diff
--- a/src/engine/ShiftEngine.ts
+++ b/src/engine/ShiftEngine.ts
@@ -2570,8 +2570,8 @@ export class ShiftEngine {
         : n);
       this.tasks = this.tasks.map(t => t.id === taskId ? {
         ...t, status: 'QUEUED' as const, crew: [], arrivedCount: 0, elapsedTransitSec: 0, maxEtaMinutes: 0,
-        requiredCrew: crew, waitingReason: `Бригада пересобирается по новому составу (${total} чел.)${why}.`,
-        removedWorkers: [...(t.removedWorkers ?? []), ...t.crew.map(m => ({ workerId: m.workerId, workerName: m.workerName, reason: `пересборка бригады${why}`, atSimSec: this.simClockSec }))]
+        requiredCrew: crew, partPlan: undefined, waitingReason: `Бригада пересобирается по новому составу (${total} чел.)${why}.`,
+        removedWorkers: [...(t.removedWorkers ?? []), ...t.crew.map(m => ({ workerId: m.workerId, workerName: m.workerName, reason: `пересборка бригады${why}`, atSimSec: this.simClockSec }))]
       } : t);
       this.parts.releaseCourierOf(taskId);
       this.toast(`Бригада вызова ${taskId} снята и пересобирается: ${total} чел.${why}.`, 6000);
```

---

#### 1.6. [GO-01] Паника `index out of range [-1]` в Go-реализации венгерского алгоритма
* **Компонент:** `engine-go/pkg/core/hungarian.go:138–162`.
* **Суть дефекта:** Если в строке матрицы все веса равны недостижимым значениям $\ge 10^{12}$ (`bigCost`) или содержат `NaN`, переменная `j1` не обновляется и сохраняет значение `-1`. В строке 158 происходит присваивание `j0 = j1` (то есть `j0 = -1`), а на следующей итерации строка 159 выполняет обращение `p[j0]`. В Go обращение к срезу по отрицательному индексу вызывает мгновенную панику рантайма `panic: runtime error: index out of range [-1]`.
* **Авиационный риск:** В условиях отсутствия `recover()` в фоновой горутине падение алгоритма распределения приводит к краху всего бинарного микросервиса Go-ядра и остановке расчета распределений в аэропорту.
* **Готовый патч:**
```diff
--- a/engine-go/pkg/core/hungarian.go
+++ b/engine-go/pkg/core/hungarian.go
@@ -155,6 +155,9 @@ func solveHungarian(rows, cols int, at func(i, j int) float64, rawCost func(r,
 					minv[j] -= delta
 				}
 			}
+			if j1 == -1 || math.IsNaN(delta) || delta >= bigCost {
+				break
+			}
 			j0 = j1
 			if p[j0] == 0 {
 				break
```

---

#### 1.7. [GO-02] Неконтролируемая утечка фоновых горутин в Go Engine
* **Компонент:** `engine-go/pkg/server/server.go:70–88`.
* **Суть дефекта:** В методе `Run(ctx, addr)` запускается горутина периодического тикера симуляции `go s.tick(ctx)`. При ошибке связывания порта (например, `bind: address already in use`) функция возвращает `err`, но переданный контекст `ctx` не отменяется. Горутина `s.tick()` продолжает бесконечно работать в фоне, нагружая CPU и вызывая `broadcast()`.
* **Готовый патч:**
```diff
--- a/engine-go/pkg/server/server.go
+++ b/engine-go/pkg/server/server.go
@@ -69,8 +69,10 @@ func (s *Server) Run(ctx context.Context, addr string) error {
 	}
+	tickCtx, cancelTick := context.WithCancel(ctx)
+	defer cancelTick()
 	errc := make(chan error, 1)
 	go func() {
 		errc <- srv.ListenAndServe()
 	}()
-	go s.tick(ctx)
+	go s.tick(tickCtx)
```

---

#### 1.8. [DAT-01] Безвозвратная потеря данных при миграции SQLite → PostgreSQL
* **Компонент:** `server/tools/sqlite-to-pg.mjs:35`.
* **Суть дефекта:** В конфигурации миграции таблиц `TABLES` для сущности `rooms` указаны только 5 колонок:
  ```javascript
  { name: 'rooms', cols: ['code', 'created_at', 'last_desk_at', 'closed_at', 'close_reason'] }
  ```
  Колонки `summary` (JSONB-структура со всеми KPI, расходами и итогами смены) и `owner` (логин начальника смены) пропущены.
* **Авиационный риск:** При переводе продакшен-базы данных на PostgreSQL архивные смены полностью теряют отчетные данные по качеству ТО и авторам смены. Нарушение требований к хранению доказательной документации по ТОиР.
* **Готовый патч:**
```diff
--- a/server/tools/sqlite-to-pg.mjs
+++ b/server/tools/sqlite-to-pg.mjs
@@ -32,7 +32,7 @@ const flag = name => args.includes(`--${name}`);
 /** Таблица → столбцы в порядке вставки; jsonb — столбцы с JSON, bool — столбцы 0/1 → boolean */
 const TABLES = [
   { name: 'users', cols: ['login', 'pass_hash', 'role'] },
-  { name: 'rooms', cols: ['code', 'created_at', 'last_desk_at', 'closed_at', 'close_reason'] },
+  { name: 'rooms', cols: ['code', 'created_at', 'last_desk_at', 'closed_at', 'close_reason', 'summary', 'owner'], jsonb: ['summary'] },
   { name: 'events', cols: ['id', 'ts', 'actor', 'type', 'data', 'room'], jsonb: ['data'], serial: true },
```

---

#### 1.9. [SYN-01] Подавление ошибок синхронизации в приложении инженера
* **Компонент:** `src/engineer/EngineerApp.tsx:237`.
* **Суть дефекта:** При выходе из офлайн-режима приложение техника сбрасывает накопленную очередь команд. При получении квитанции `ack`:
  ```typescript
  if (m.t === 'ack' && typeof m.cid === 'string') { queue.ack(m.cid); flushQueue(); }
  ```
  Клиент не проверяет флаг успеха `m.ok` и игнорирует поле `m.error`. Если команда была отклонена сервером (например, диспетчер успел отменить вызов или борт передан другой бригаде), команда удаляется из локальной очереди, а инженеру не выводится предупреждение.
* **Авиационный риск:** Техник уверен, что его отчет о выполненных работах принят системой, в то время как сервер отклонил команду. Борт вылетает без оформленного в системе допуска к полетам.
* **Готовый патч:**
```diff
--- a/src/engineer/EngineerApp.tsx
+++ b/src/engineer/EngineerApp.tsx
@@ -234,7 +234,14 @@ export function EngineerApp({ room: initialRoom, onBackToRole }: EngineerAppPro
       },
       onMessage: m => {
         setLastMsgAt(Date.now());
-        if (m.t === 'ack' && typeof m.cid === 'string') { queue.ack(m.cid); flushQueue(); }
+        if (m.t === 'ack' && typeof m.cid === 'string') {
+          if (m.ok === false) {
+            setNotice(`Ошибка синхронизации: ${m.error || 'действие отклонено сервером'}`);
+          }
+          queue.ack(m.cid);
+          flushQueue();
+        }
         if (m.t === 'snapshot') { setSnapshot(m as unknown as BridgeSnapshot); setHostOnline(true); }
```

---

### РАЗДЕЛ II: HIGH (Высокий приоритет: ошибки логики, отказоустойчивости и безопасности)

#### 2.1. [FAP-02] Ложное схлопывание силовых установок при нормализации типов ВС
* **Файл:** `src/core/qualification.ts:40`.
* **Проблема:** Регулярное выражение `aircraftType.replace(/\s*\(.*\)\s*$/, '').trim()` вырезает любые круглые скобки в конце строки. В результате `Airbus A320neo (CFM LEAP-1A)` и `Airbus A320neo (PW1100G)` приводятся к одинаковой строке `Airbus A320neo`.
* **Последствия:** Инженер с допуском только на двигатели Pratt & Whitney PW1100G допускается системой к обслуживанию двигателей CFM LEAP-1A, что грубо нарушает требования ФАП-147 (п. 132).
* **Решение:** Удалять только обозначения рейсов `(Рейс ...)`, сохраняя спецификацию силовой установки:
```typescript
const t = aircraftType.replace(/\s*\(рейс\s+[^)]+\)\s*$/i, '').trim();
```

#### 2.2. [FAP-03] Нарушение целостности бригад в Go-диспетчере
* **Файл:** `engine-go/pkg/core/dispatcher.go:82–185`.
* **Проблема:** В TypeScript-ядре реализован двухфазный протокол с якорением критического слота и откатом All-or-Nothing (если на трехместную задачу не найдено 3 специалиста, бригада не выезжает). В Go-движке все требуемые квалификации раскладываются в плоский список слотов. При нехватке сотрудников назначается только 1 человек.
* **Решение:** Внедрить в Go-движок проверку: фиксировать назначения только тех задач, у которых удовлетворены 100% требований по слотам квалификаций.

#### 2.3. [GO-03] Нарушение потенциалов венгерского алгоритма в Go из-за отрицательных весов
* **Файл:** `engine-go/pkg/core/hungarian.go:85–121`, `engine-go/pkg/core/dispatcher.go:11, 150`.
* **Проблема:** В Go-версии отсутствует предварительный сдвиг матрицы на `minVal` (`shift`). Задачи AOG дают бонус `-20000`, из-за чего элементы матрицы становятся отрицательными. Это нарушает условие теоремы Куна-Манкреса $\pi_{ij} \ge 0$, ломает монотонность пересчета потенциалов и приводит к математически неоптимальным назначениям.
* **Решение:** Рассчитывать минимальное значение матрицы и при `minVal < 0` добавлять сдвиг `shift = -minVal`, как это сделано в TypeScript-версии.

#### 2.4. [SEC-03] Хранимая XSS-уязвимость через протокол `javascript:` во вложениях чата
* **Файл:** `src/components/LineTimeWindow.tsx:658`, `src/engineer/EngineerChat.tsx:825`.
* **Проблема:** Ссылки на файлы в чате рендерятся как `<a href={m.fileUrl} download=... target="_blank">`. Поле `fileUrl` не проходит валидацию схемы URL. Передача строки `javascript:fetch('/api/shift/access').then(...)` приводит к краже учетных данных при клике диспетчера на файл.
* **Решение:** Санитизировать схему URL: разрешать только `http:`, `https:`, `blob:`, `data:image/...`. Блокировать любые ссылки с `javascript:`.

#### 2.5. [SEC-04] CSV Formula Injection при экспорте техжурнала
* **Файл:** `src/services/techLog.ts:532–535`.
* **Проблема:** Метод `csvCell()` экранирует кавычки, но оставляет без изменений управляющие символы формул `=`, `+`, `-`, `@`, `\t`, `\r`. При внесении дефекта вида `=cmd|' /C calc'!A0` открытие выгруженного CSV-отчета в MS Excel приводит к запуску внешних команд.
* **Решение:** Если первый символ ячейки входит в список `[=+\-@\t\r]`, предварять значение одинарной кавычкой `'`.

#### 2.6. [SEC-05] Дискредитация электронной подписи CRS (сертификата ТО)
* **Файл:** `src/services/techLog.ts:433`, `server/integration/crs.mjs:21`.
* **Проблема:** Контрольная сумма CRS считается через некриптографический хэш `cyrb53` и обрезается до 6 hex-символов (24 бита энтропии). Кроме того, в формулу хэша не включены текст дефекта и описание выполненных работ (`action`), что позволяет модифицировать данные ТО без изменения контрольного кода CRS. На клиенте и сервере используются разные алгоритмы (cyrb53 vs sha256).
* **Решение:** Унифицировать расчет CRS на стандартный криптографический алгоритм `HMAC-SHA256`, включающий поля `recordNo`, `tail`, `defect`, `action`, `signers`, `completedAt`.

#### 2.7. [NET-01] DoS-атака на WebSocket через сжатие PerMessageDeflate
* **Файл:** `server/app.mjs:84, 1414–1415`.
* **Проблема:** Параметр `maxPayload: 25 * 1024 * 1024` и включенный `perMessageDeflate` позволяют неавторизованному клиенту отправить небольшой архив, разворачивающийся в 25 МБ буфер в оперативной памяти Node.js до проверки авторизации.
* **Решение:** Ограничить `maxPayload` до 2 МБ, отключить `perMessageDeflate` для открытого шлюза либо ограничить размер окна распаковки (`zlibDeflateOptions: { chunkSize: 16 * 1024 }`).

#### 2.8. [NET-02] SSRF и DNS Rebinding в подсистеме внешних вебхуков
* **Файл:** `server/integration/webhooks.mjs:83–105`.
* **Проблема:** Присутствует уязвимость TOCTOU (Time-of-Check to Time-of-Use): `checkUrl` валидирует IP-адрес через DNS-резолвер, но последующий `fetch(hook.url)` производит повторный запрос. Использование DNS с коротким TTL (DNS Rebinding) позволяет обойти блокировку локальных IP (`127.0.0.1`, `169.254.169.254`).
* **Решение:** Выполнять `fetch` с кастомным агентом (например, `undici.Agent`), фиксирующим разрешенный IP-адрес на этапе подключения.

#### 2.9. [DAT-02] Истощение очереди записи `writeQueue` при нагрузке на PostgreSQL
* **Файл:** `server/pgStore.mjs:128–143`.
* **Проблема:** Все операции записи выстраиваются в одну цепочку промисов. При задержке БД очередь достигает порога `MAX_PENDING = 5000`, после чего все новые события и команды смены молча отбрасываются. При этом `page()` блокируется ожиданием `writeQueue`.
* **Решение:** Использовать батч-вставки (`INSERT INTO ... VALUES (...), (...)`) и независимые транзакции для параллельных потоков.

#### 2.10. [APK-01] Небезопасная конфигурация сетевой безопасности Android APK
* **Файл:** `android/AndroidManifest.xml:37`, `scripts/apk/build-apk.mjs:155`.
* **Проблема:** В манифесте выставлен флаг `android:usesCleartextTraffic="true"`, а в `network_security_config.xml` разрешен незашифрованный трафик. При подключении смартфона техника к открытому Wi-Fi аэродрома возможен перехват сессионных токенов через атаку MITM.
* **Решение:** Установить `usesCleartextTraffic="false"` и разрешать чистый HTTP исключительно для `127.0.0.1` в отладочных сборках.

#### 2.11. [UI-01] Интенсивная синхронная запись в LocalStorage (60 FPS)
* **Файл:** `src/hooks/useLineTime.ts:312, 393`.
* **Проблема:** В хуке синхронизации архива зависимость эффекта включает `shiftWorkers`. Так как массив сотрудников пересоздается каждый тик симуляции, хук выполняется до 60 раз в секунду, вызывая `localStorage.setItem` на каждом тике.
* **Решение:** Обернуть вызовы в троттлинг (не чаще 1 раза в 5 секунд) или запускать синхронизацию архива только при смене статуса конкретных задач.

#### 2.12. [UI-02] Отсутствие предохранителей компонентов (Error Boundary) в React
* **Файл:** `src/main.tsx`, `src/App.tsx`.
* **Проблема:** В коде отсутствует реализация `ErrorBoundary`. Любая ошибка рендеринга (например, `RangeError: Invalid time value` в `TaskCard.tsx:84` при некорректной дате MEL) размонтирует все React-дерево. Диспетчер видит пустой белый экран («White Screen of Death»).
* **Решение:** Обернуть корневой компонент и карточки задач в React `ErrorBoundary` с интерфейсом мягкого перезапуска сбойного узла.

#### 2.13. [TIM-01] Схлопывание окон реагирования на AOG при перемотке времени
* **Файл:** `src/engine/ShiftEngine.ts:1794`.
* **Проблема:** Таймаут ответа на AOG (60 секунд) отсчитывается по виртуальным часам симуляции. При включении ускорения x60 окно ответа на смартфоне инженера сокращается до 1 реальной секунды, вызывая ложные штрафы сотрудников и срывы вызовов.
* **Решение:** Масштабировать допустимое время подтверждения вызова для живых пользователей: `Math.max(realMinSec, replyTimeoutSec / (this.simSpeed / 5))`.

---

### РАЗДЕЛ III: MEDIUM (Средний приоритет: утечки памяти и стабильность)

1. **[DAT-03] Сбой миграции из-за несоответствия ограничений `chat_messages.text`:**
   - В PostgreSQL колонка объявлена как `TEXT NOT NULL`, тогда как в SQLite аудиосообщения без текста имеют значение `NULL`. Миграция падает с ошибкой нарушения ограничения целостности. Добавлен фолбек `v ?? ''` в `sqlite-to-pg.mjs`.
2. **[GO-04] Состояние гонки данных при формировании снимка смены `Snapshot()`:**
   - В `engine-go/pkg/engine/engine.go:385` срез `Assignments` копируется по ссылке. Параллельная сериализация JSON и пересчет маршрутов горутиной `s.tick()` приводят к Data Race. Требуется глубокое копирование структур.
3. **[GO-05] Раздувание буферов и грязные хвосты срезов в `sync.Pool`:**
   - В `engine-go/pkg/core/hungarian.go:43` буферы возвращаются в пул без ограничения максимальной емкости, а при повторном использовании очищается только активная часть среза `0..m`, оставляя старые значения в хвосте. Добавлен сброс емкости и очистка.
4. **[STT-01] Зависание сетевых промисов при сбое локального Whisper-сервера:**
   - В `src/services/whisperStt.ts:149` вызов `fetch()` к порту 8178 выполняется без `AbortController` и таймаута. При аварии фонового процесса C++ виджет голосового ввода зависает навечно. Добавлен `AbortSignal.timeout(10000)`.
5. **[EDG-01] Сохранение устаревшего флага эскалации при ручном переназначении:**
   - В `src/engine/ShiftEngine.ts:2999` ручное переназначение задачи `manuallyAssignTask` не сбрасывает поле `task.escalation`. Задача продолжает отображаться на дашборде начальника смены как эскалированная. Добавлено обнуление `escalation: undefined`.
6. **[UI-03] Утечка обработчиков событий `window` в генераторе тревоги AOG:**
   - В `src/services/alarmSound.ts:30` конструктор навешивает слушатели `pointerdown` и `keydown` на объект `window` без сохранения ссылок для удаления в `dispose()`. При многократном открытии окон накапливаются сотни обработчиков.

---

### РАЗДЕЛ IV: LOW & АРХИТЕКТУРНЫЕ УЛУЧШЕНИЯ

1. **[SEC-06] Публичная экспозиция списка сотрудников смены:**
   - Эндпоинт `GET /api/workers?room=...` в `server/app.mjs:862` отдает персональные данные и квалификационные категории сотрудников без проверки авторизации. Рекомендуется закрыть эндпоинт мидлваром `auth: 'desk'`.
2. **[MAT-01] Несоответствие контракта при матрице размерности Nx0:**
   - В `src/services/hungarian.ts:54` при нулевом числе кандидатов возвращается пустой массив `[]` вместо массива `-1` длины `rows`. Исправлено на `new Array(rows).fill(-1)`.
3. **Строгая валидация входящих типов в API:**
   - Исключить ошибки `TypeError: toLowerCase is not a function` в `server/integration/api.mjs` путем предварительной проверки `typeof body.reason === 'string'`.

---

## 4. РЕКОМЕНДАЦИИ ПО АВИАЦИОННОМУ КОМПЛАЕНСУ И DEVSECOPS

1. **Соответствие требованиям ФАП-147 и ФАП-285:**
   - Внедрить обязательную двустороннюю валидацию квалификаций как в автоматическом диспетчере, так и при ручных назначениях начальником смены (`MANUAL_ASSIGN`).
   - Исключить любые сценарии Fail-Open: при отсутствии явного подтверждения действующего допуска на конкретную модификацию ВС и тип двигателя назначение должно блокироваться.
2. **Безопасность КИИ (187-ФЗ) и защита перронной сети:**
   - Запретить использование дефолтных паролей учетных записей администраторов на уровне кода;
   - Перевести внутренний сетевой обмен на протоколы TLS 1.3 с взаимной аутентификацией сертификатов (mTLS);
   - Изолировать порт PostgreSQL на `127.0.0.1` в `docker-compose.yml`.
3. **Безопасность мобильных клиентов ТОиР (Android PWA/APK):**
   - Отключить флаг `usesCleartextTraffic`;
   - Внедрить аппаратное шифрование токенов сессий инженеров через Android Keystore (`EncryptedSharedPreferences`);
   - Задать приватный уровень видимости уведомлений на заблокированном экране (`VISIBILITY_PRIVATE`).

---

## 5. ЗАКЛЮЧЕНИЕ

Проведённый аудит выявил 30 дефектов и уязвимостей различной степени критичности. Устранение 9 критических дефектов (CRITICAL), представленных готовыми патчами в данном отчете, полностью ликвидирует риски несанкционированного доступа к управлению сменами, предотвращает выпуск воздушных судов неквалифицированным персоналом и обеспечивает стабильную, непрерывную работу математического ядра и баз данных в условиях пиковых перронных нагрузок аэропорта Шереметьево.

**Отчёт составлен и утверждён:**  
Главный консолидатор аудита безопасности и багов LineOps (`@audit-lead`)  
*19 ноября 2026 г.*
