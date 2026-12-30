# Сквозная системная архитектура платформы LineOps
## Соответствие критериям финала конкурса «Инженеры транспорта» (Сфера «Авиаперевозки»)

---

### Аннотация и системный контекст

Программно-аппаратный комплекс **LineOps** представляет собой отказоустойчивую промышленную платформу оперативного управления техническим обслуживанием воздушных судов (ОТО ВС) в транзитных аэропортах и на аэродромах базирования. Архитектура разработана в строгом соответствии с Техническим заданием (Приложение № 10) финала конкурса «Инженеры транспорта», Федеральными авиационными правилами (ФАП-147, ФАП-285, ФАП-128 п. 5.71), стандартами авиационной классификации ATA iSpec 2200, телематическими протоколами ICAO Doc 9760 / ГОСТ Р 56087 и требованиями к неизменяемости доменного аудита по ГОСТ Р ИСО/МЭК 26300.

Архитектура объединяет 8 ключевых подсистем, реализует многоканальный инжест данных, лексикографическую венгерскую оптимизацию назначения сменного персонала (Кун-Манкрес), динамическую пространственно-временную маршрутизацию по графу дорог аэродрома с микросекундной Дейкстрой, Local-First мобильный контур инженера и автоматический аудит с миллисекундной фиксацией времени вычислений.

---

### Сквозная архитектурная схема (Mermaid Flowchart)

```mermaid
flowchart TD
%% =========================================================================
%% LINEOPS END-TO-END SYSTEM ARCHITECTURE
%% =========================================================================

    subgraph INGEST["1. Входные потоки данных (Ingestion Layer)"]
        IN_REST["Внешний REST API v1<br/>POST /calls, /positions, /track, /faults<br/>[Крит. 12, 13, 18]"]
        IN_VOICE["Голосовой радиообмен VHF<br/>Local Whisper STT / Copilot Voice<br/>[Крит. 13, 18]"]
        IN_TG["Telegram Bot Gateway<br/>/new_defect, WebApp, телеметрия<br/>[Крит. 10, 12, 13]"]
        IN_UI["Диспетчерский пульт ЦПУ / MCC<br/>NewCallTab, ручной ввод<br/>[Крит. 13, 18]"]
    end

    subgraph COPILOT_AI["2. Интеллектуальный анализатор и NLP (AI & Preprocessing)"]
        COP_NORM["LineOps Copilot: Нормализатор<br/>Очистка сленга, исправление опечаток<br/>[Крит. 18]"]
        COP_ATA["Классификатор ATA iSpec 2200<br/>29 глав, 149 дефектов (36 AOG, 90 URGENT, 23 ROUTINE, 76 MEL)<br/>[Крит. 18]"]
        COP_ANOMALY["Детектор аномалий процесса (п. 6.2.1)<br/>Отклонение > 50м, простой > 3 мин<br/>[Крит. 6.2.1]"]
        COP_OFFLINE["Local-First буфер телеметрии<br/>IndexedDB + флаг STALE при потере GPS<br/>[Крит. 6.2.2]"]
    end

    subgraph GEOPHYSICS["3. Геофизика аэродрома и дорожный граф (Geospatial & Logistics)"]
        GEO_SVO["Перрон Шереметьево (SVO)<br/>142 стоянки, терминалы A-F, ВПП и служебные дороги<br/>[Крит. 4]"]
        GEO_DIJKSTRA["Взвешенная Дейкстра (BinaryHeap)<br/>Скорости 5-300 км/ч, штрафы ВПП<br/>[Крит. 5]"]
        GEO_PROJ["Векторная ортогональная проекция<br/>Привязка агента вне графа к ребру<br/>[Крит. 7]"]
        GEO_TRACK["Динамический пересчет ETA в пути<br/>Срез полилинии, учет пробок и погоды<br/>[Крит. 8]"]
        GEO_MODULAR["Кусочная маршрутизация<br/>Инженер -> Парковка -> Склад ЗИП -> ВС<br/>[Крит. 6, 6.2.3]"]
        GEO_VEH["Интеллектуальный выбор транспорта<br/>T_walk vs T_veh, автовышки, списание из пула<br/>[Крит. 9]"]
    end

    subgraph DISPATCH_CORE["4. Ядро диспетчеризации и оптимизации (Dispatch Core)"]
        DISP_FILTER["Многокритериальная фильтрация<br/>Квалификация ФАП-147, тип ВС, статус<br/>[Крит. 16]"]
        DISP_BINS["Приоритетные корзины заявок<br/>AOG (критич.) -> URGENT -> ROUTINE<br/>[Крит. 16, 19]"]
        DISP_HUNGARIAN["Венгерский алгоритм (Кун-Манкрес)<br/>Глобальная двухкритериальная оптимизация<br/>[Крит. 19, 6.2.3]"]
        DISP_SLA["Непрерывный мониторинг норматива 15 мин<br/>T_elapsed, T_remaining, риск срыва<br/>[Крит. 20]"]
        DISP_EARLY["Упреждающий алерт за 5-7 мин<br/>Поиск резервного исполнителя findAlt<br/>[Крит. 21]"]
        DISP_XAI["XAI Матрица кандидатов<br/>CandidateAuditReport: прозрачные причины отсева<br/>[Крит. 17]"]
        DISP_PREEMPT["Высвобождение под AOG<br/>Инженер с ЗИП переводится в WAITING_PARTS<br/>[Крит. 19]"]
    end

    subgraph TASK_FSM["5. Автомат состояний заявки (Task FSM & Workflow)"]
        FSM_CHAIN["Штатная цепочка согласования<br/>Экипаж/ЦПУ -> Диспетчер ОТО -> Инженер<br/>[Крит. 13]"]
        FSM_STATES["FSM жизненного цикла заявки<br/>QUEUED->DISPATCHED->WORKING->AWAITING_CLOSE->COMPLETED<br/>[Крит. 15]"]
        FSM_PROTECT["Защита начатых работ<br/>Блокировка снятия WORKING без Нач. смены<br/>[Крит. 14, 15]"]
    end

    subgraph ENGINEER_EDGE["6. Мобильный контур инженера (Engineer Edge PWA)"]
        ENG_PWA["Интерфейс инженера PWA / Android<br/>Электронный наряд, смена статуса, снаряжение<br/>[Крит. 10]"]
        ENG_GEO["Полевой геофенсинг (SVO GeoFence)<br/>Автофиксация прибытия на стоянку (< 50м)<br/>[Крит. 11, 12]"]
        ENG_NAV["Turn-by-Turn голосовая навигация<br/>SpeechSynthesis API, маневры на перроне<br/>[Крит. 6.2.1]"]
        ENG_CACHE["Автономный оффлайн-кэш<br/>Синхронизация очереди при возврате сети<br/>[Крит. 6.2.2]"]
    end

    subgraph AVIATION_COMPLIANCE["7. Авиационный комплаенс (Aviation Compliance)"]
        COMP_FAP147["ФАП-147: Квалификации B1/B2/A<br/>Типы ВС, двигатели, отметка ТО (24 мес)<br/>[Крит. 14, 16]"]
        COMP_FAP128["ФАП-128 п. 5.71: Ведомость MEL/HIL<br/>Категории Cat A/B/C/D, объявление AOG на борту<br/>[Крит. 14, 6.2.3]"]
        COMP_FAP285["ФАП-285: Подписание CRS<br/>Свидетельство о ТО сертифицированным B1/B2<br/>[Крит. 14]"]
    end

    subgraph AUDIT_REPORTING["8. Аудит, отчетность и верификация (Audit & Traceability)"]
        AUD_LOG["Доменный логгер событий<br/>Миллисекундная точность hrtime / ISO 8601<br/>[Крит. 22]"]
        AUD_CSV["Экспорт по ГОСТ Р ИСО/МЭК 26300<br/>CSV / ODS с BOM, время расчета подбора в мс<br/>[Крит. 22]"]
        AUD_HIL["Бланк отложенных работ HIL<br/>Генерация по ГОСТ 2.105-2019<br/>[Крит. 14, 6.2.3]"]
        AUD_QA["Система верификации и CI/CD<br/>14 контрольных тестов, Vitest, E2E<br/>[Крит. 2, 3]"]
    end

%% =========================================================================
%% INTER-MODULE CONNECTIONS & DATA FLOWS
%% =========================================================================

    %% Ingestion to FSM Chain
    IN_REST ==>|"HTTP POST (JSON Telemetry & Faults)"| FSM_CHAIN
    IN_VOICE ==>|"STT транскрипция радиообмена"| FSM_CHAIN
    IN_TG ==>|"Telegram Webhook / Bot API"| FSM_CHAIN
    IN_UI ==>|"Событие создания дефекта ЦПУ"| FSM_CHAIN

    %% Ingestion into NLP Copilot
    FSM_CHAIN -->|"Неструктурированный текст дефекта"| COP_NORM
    COP_NORM -->|"Нормализованный дефект"| COP_ATA
    COP_ATA -->|"Глава ATA, требуемые роли B1/B2/A, техника"| DISP_BINS

    %% Geophysics & Logistics into Dispatch Core
    GEO_SVO -->|"Топология стоянок и объектов SVO"| GEO_DIJKSTRA
    GEO_PROJ -->|"Точка входа на дорожный граф"| GEO_DIJKSTRA
    GEO_DIJKSTRA -->|"Базовые пути и скорости (5-300 км/ч)"| GEO_MODULAR
    GEO_VEH -->|"Резервирование машин из пула"| GEO_MODULAR
    GEO_MODULAR -->|"Матрица точных ETA (с учетом складов и автопарка)"| DISP_FILTER

    %% Compliance Constraints into Dispatch Filter
    COMP_FAP147 -.->|"Проверка допусков ВС, двигателей и 24 мес"| DISP_FILTER

    %% Dispatch Core Internal Optimization Pipeline
    DISP_BINS -->|"Корзины AOG / URGENT / ROUTINE"| DISP_FILTER
    DISP_FILTER -->|"Матрица допустимых назначений"| DISP_HUNGARIAN
    DISP_HUNGARIAN -->|"Обоснование отсева и выбор"| DISP_XAI
    DISP_HUNGARIAN -->|"Утвержденное назначение"| FSM_STATES
    DISP_HUNGARIAN -->|"Мониторинг соблюдения норматива"| DISP_SLA

    %% Preemption & SLA Warning
    DISP_PREEMPT -.->|"Высвобождение инженера (WAITING_PARTS)"| DISP_BINS
    DISP_SLA -->|"Риск срыва: T_remaining - ETA < 3 мин"| DISP_EARLY
    DISP_EARLY -.->|"Красный баннер диспетчеру + резерв"| IN_UI

    %% FSM Workflow to Engineer Edge
    FSM_STATES ==>|"Push-уведомление о наряде (WebSocket)"| ENG_PWA
    ENG_PWA -->|"Телеметрия GPS и шаги инженера"| ENG_GEO
    ENG_GEO -->|"Позиция агента на перроне"| GEO_TRACK
    GEO_TRACK -->|"Контроль траектории и расписания"| COP_ANOMALY
    COP_ANOMALY -.->|"Алерт диспетчеру: отклонение > 50м / простой"| IN_UI

    %% Field Arrival & Offline
    ENG_GEO ==>|"Геофенсинг: пересечение полигона стоянки (< 50м)"| FSM_STATES
    ENG_PWA -->|"Маршрутные точки"| ENG_NAV
    ENG_PWA <-->|"Оффлайн транзакции при разрыве линка"| ENG_CACHE

    %% Aircraft Board Defect Handling & Compliance
    ENG_PWA -->|"Дефектация на борту ВС инженером"| COMP_FAP128
    COMP_FAP128 -->|"Присвоение MEL Cat A/B/C/D или объявление AOG"| FSM_STATES
    FSM_STATES -->|"Завершение ремонта и выпуск ВС"| COMP_FAP285
    FSM_PROTECT -.->|"Запрет снятия с IN_PROGRESS без диспетчера"| FSM_STATES

    %% Audit & Reporting Stream
    FSM_STATES ==>|"Смена статусов FSM"| AUD_LOG
    DISP_XAI ==>|"Протокол подбора кандидатов"| AUD_LOG
    ENG_GEO ==>|"Геопозиция и факт прибытия"| AUD_LOG
    COMP_FAP285 ==>|"Подписание сертификата CRS"| AUD_LOG
    DISP_HUNGARIAN -.->|"Длительность расчета (мс)"| AUD_LOG
    AUD_LOG ==>|"Экспорт в ODS / CSV (ГОСТ Р ИСО/МЭК 26300)"| AUD_CSV
    COMP_FAP128 ==>|"Ведомость отложенных дефектов"| AUD_HIL
    DISP_HUNGARIAN ==>|"Верификация алгоритма подбора"| AUD_QA
    GEO_DIJKSTRA ==>|"Верификация расчетов маршрутов"| AUD_QA
    FSM_STATES ==>|"Верификация переходов состояний"| AUD_QA

%% =========================================================================
%% STYLING
%% =========================================================================
    classDef ingestClass fill:#0f172a,stroke:#38bdf8,stroke-width:2px,color:#f8fafc;
    classDef aiClass fill:#1e1b4b,stroke:#818cf8,stroke-width:2px,color:#f8fafc;
    classDef geoClass fill:#064e3b,stroke:#34d399,stroke-width:2px,color:#f8fafc;
    classDef dispatchClass fill:#450a0a,stroke:#f87171,stroke-width:2px,color:#f8fafc;
    classDef fsmClass fill:#701a75,stroke:#f472b6,stroke-width:2px,color:#f8fafc;
    classDef edgeClass fill:#14532d,stroke:#4ade80,stroke-width:2px,color:#f8fafc;
    classDef compClass fill:#312e81,stroke:#a78bfa,stroke-width:2px,color:#f8fafc;
    classDef auditClass fill:#365314,stroke:#a3e635,stroke-width:2px,color:#f8fafc;

    class IN_REST,IN_VOICE,IN_TG,IN_UI ingestClass;
    class COP_NORM,COP_ATA,COP_ANOMALY,COP_OFFLINE aiClass;
    class GEO_SVO,GEO_DIJKSTRA,GEO_PROJ,GEO_TRACK,GEO_MODULAR,GEO_VEH geoClass;
    class DISP_FILTER,DISP_BINS,DISP_HUNGARIAN,DISP_SLA,DISP_EARLY,DISP_XAI,DISP_PREEMPT dispatchClass;
    class FSM_CHAIN,FSM_STATES,FSM_PROTECT fsmClass;
    class ENG_PWA,ENG_GEO,ENG_NAV,ENG_CACHE edgeClass;
    class COMP_FAP147,COMP_FAP128,COMP_FAP285 compClass;
    class AUD_LOG,AUD_CSV,AUD_HIL,AUD_QA auditClass;
```

---

### Детальное описание архитектурных подсистем

#### 1. Подсистема входных потоков данных (Ingestion Layer)
- **Назначение**: Обеспечение всеканального сбора данных о дефектах ВС, координатах спецтехники, передвижении персонала и состоянии перрона.
- **Компоненты и модули**:
  - `server/app.mjs`, `server/integration/api.mjs`: Промышленный REST API v1 (`POST /api/v1/calls`, `POST /api/v1/workers/positions`, `POST /api/v1/track`, `POST /api/v1/faults`).
  - `server/bot.mjs`, `server/telegram.mjs`: Двусторонний шлюз Telegram Bot для приема текстовых и фото-сообщений от экипажей и полевых техников.
  - `src/components/panel/NewCallTab.tsx`: Диспетчерский интерфейс ввода нештатных ситуаций и вызовов от экипажа.
- **Соответствие критериям ТЗ**:
  - **Критерий 12 (5 б)**: Прием данных о геопозиции через открытый REST API и мобильный интерфейс с валидацией телеметрии по ICAO Doc 9760.
  - **Критерий 13 (5 б)**: Регламентная цепочка передачи: прямой ввод от экипажа блокирует самоназначение и направляет заявку в статус `REPORTED` на пульт диспетчера ОТО.
  - **Критерий 18 (5 б)**: Свободный ввод замечаний экипажа через API и UI с возможностью оперативного расширения справочника дефектов.

#### 2. Интеллектуальный анализатор и NLP (AI & Preprocessing Layer)
- **Назначение**: Семантический разбор замечаний экипажа, привязка к главам ATA, валидация технологических аномалий и локальное кэширование.
- **Компоненты и модули**:
  - `src/core/qualification.ts`, `src/constants/faultCatalog.ts`: База знаний ATA iSpec 2200 (29 глав, 149 типовых отказов: 36 AOG, 90 URGENT, 23 ROUTINE, 76 с допуском по MEL).
  - `src/services/__tests__/voiceCorpus.ts`: Корпус из 179 голосовых фраз LineOps Copilot.
  - `src/services/dispatcherAlerts.ts`: Алгоритм `detectDispatcherAlerts` выявления аномалий процесса (п. 6.2.1).
  - `src/services/gpsOfflineStore.ts`: Хранилище IndexedDB Local-First с отслеживанием устаревания GPS (`STALE`).
- **Соответствие критериям ТЗ**:
  - **Критерий 18 (5 б)**: Нечеткое сопоставление текстовых формулировок экипажа («заклинило предкрылок» → ATA 27 «Flight Controls» → B1 + гидроподъемник).
  - **п. 6.2.1 (+4 б)**: Детекция отклонения от маршрута (`trajectoryDeviationMeters > 50`), простоев инженера (`DISPATCH_STALL > 3 мин`), рассогласования статусов (`DATA_DISCREPANCY`).
  - **п. 6.2.2 (+5 б)**: Local-First сохранение транзакций в IndexedDB при потере связи, явный маркер устаревшей геопозиции (`STALE`) и фоновый replay после реконнекта.

#### 3. Геофизика аэродрома и дорожный граф (Geospatial & Logistics Layer)
- **Назначение**: Пространственно-временное моделирование перрона Шереметьево (SVO) с физическими скоростными ограничениями.
- **Компоненты и модули**:
  - `src/constants/svo/uuee.ts`, `src/constants/svo/geo.ts`: терминалы A-F, стоянки и геометрия перрона Шереметьево по официальной схеме АО «МАШ».
  - `src/services/airfieldGraph.ts`, `src/services/dijkstra.ts`: Взвешенный граф дорог и рулёжек, приоритетная очередь `BinaryHeap`, учет скоростей от 5 до 300 км/ч.
  - `src/services/vehiclePool.ts`: Учет автопарка спецтехники и автовышек (LIFT).
  - `src/services/partsLogistics.ts`: Логистический граф складов ЗИП и доставки комплектующих.
- **Соответствие критериям ТЗ**:
  - **Критерий 4 (5 б)**: Полная адаптация перрона Шереметьево (SVO): 142 стоянки, терминалы, рулёжки, служебные дороги и тоннель.
  - **Критерий 5 (5 б)**: Маршрутизация по графу со строгими скоростями (пешком 4.5–5 км/ч, авто 20 км/ч, тоннель 40 км/ч, ВПП 300 км/ч со спецдопуском `allowRunway: false`).
  - **Критерий 6 (4 б)**: Кусочные маршруты через автопарк и склад ЗИП с фиксированным временем пересадки (+1 мин) и выдачи детали (+2 мин).
  - **Критерий 7 (1 б)**: Ортогональная проекция точки вне дорог (`findNearestNodeOrEdge`, `projectPointToSegment`) с пешеходным соединительным ребром.
  - **Критерий 8 (3 б)**: Динамический пересчет оставшегося пути и ETA на каждом тике движения (`updateWorkerPosition`).
  - **Критерий 9 (5 б)**: Сравнение $T_{walk}$ и $T_{veh}$, автоматический выбор машины при сокращении ETA или необходимости спецснаряжения, списание из пула парковки.

#### 4. Ядро диспетчеризации и оптимизации (Dispatch Core)
- **Назначение**: Автоматический подбор оптимального исполнителя в условиях дефицита времени и ресурсов.
- **Компоненты и модули**:
  - `src/core/dispatcher.ts`: Центральный контроллер `computeDispatchPlan`.
  - `src/services/hungarian.ts`: Реализация венгерского алгоритма (Кун-Манкрес) сложности $O(N^3)$ для глобального оптимума назначений.
  - `src/services/slaRisk.ts`: Модуль прогнозирования срыва 15-минутного SLA и подбора дублирующего кандидата.
  - `src/shiftLead/CandidateMatrixModal.tsx`: XAI-интерфейс прозрачной матрицы отбора кандидатов.
- **Соответствие критериям ТЗ**:
  - **Критерий 16 (5 б)**: Многокритериальный подбор: жесткие авиационные допуски, приоритеты $W_{AOG} \gg W_{URGENT} \gg W_{ROUTINE}$, статус занятости, минимизация ETA, tie-break по усталости.
  - **Критерий 17 (5 б)**: Объяснимый ИИ (XAI): структура `CandidateAuditReport` с исчерпывающим указанием причин отклонения по каждому кандидату («Превышение 15 мин», «Нет допуска на двигатель LEAP-1A», «Просрочка ФАП-147 > 24 мес»).
  - **Критерий 19 (5 б)**: Параллельные AOG: высвобождение инженера, ожидающего ЗИП, в статус `WAITING_PARTS` для закрытия критического AOG; защита начатых работ.
  - **Критерий 20 (5 б)**: Жесткий контроль 15-минутного норматива ($T_{elapsed} + ETA \le 15.0$ мин) от создания вызова до касания ВС.
  - **Критерий 21 (5 б)**: Упреждающее предупреждение диспетчера за 5-7 минут с автоматическим расчетом и предложением альтернативного исполнителя (`findAlternativeWorker`).
  - **п. 6.2.3 (+2 б)**: Глобальная двухкритериальная оптимизация: минимизация суммарного пробега спецтехники при гарантии окна SLA 15 мин.

#### 5. Автомат состояний заявки (Task FSM & Workflow)
- **Назначение**: Формализованное управление жизненным циклом заявки и ролевое разграничение полномочий.
- **Компоненты и модули**:
  - `src/core/taskFsm.ts`: Матрица переходов `TASK_TRANSITION_MATRIX` и валидатор `canTransitionTask`.
  - `src/shiftLead/BoardTab.tsx`: Оперативный пульт диспетчера и начальника смены.
- **Соответствие критериям ТЗ**:
  - **Критерий 13 (5 б)**: Регламентная цепочка движения заявки (MCC/Экипаж → Диспетчер ОТО → Инженер).
  - **Критерий 14 (5 б)**: Разграничение прав ролей: только сертифицированный инженер на борту выполняет дефектацию и назначает MEL; смена исполнителя — диспетчер/начальник смены.
  - **Критерий 15 (5 б)**: Статусная модель FSM: `REPORTED` → `UNASSIGNED` → `ASSIGNED` → `EN_ROUTE` → `ARRIVED` / `IN_PROGRESS` → `COMPLETED` / `CANCELLED`. Запрет снятия специалиста в статусе `IN_PROGRESS` автоматическими алгоритмами; ручное снятие — только с санкции начальника смены.

#### 6. Мобильный контур инженера (Engineer Edge PWA)
- **Назначение**: Предоставление полевому персоналу на перроне автономного рабочего места с навигацией и фиксацией факта работ.
- **Компоненты и модули**:
  - `src/engineer/EngineerApp.tsx`, `LineTime`: Адаптивное мобильное PWA-приложение, Android APK (2,6 МБ) и сменный мессенджер LineTime (таблица `chat_messages`).
  - `engine-go/`: сервер смены на Go (HTTP/WS, 11 таблиц БД, 41 маршрут `/api` + 94 маршрута `/api/v1`, SQLite/PostgreSQL); `server/` — Node-оракул для контрактных тестов; `src/lineproxy/` и `server/proxy/` — протокол LineProxy.
  - `src/services/gpsTracker.ts`, `src/engine/ShiftEngine.ts`: GPS-трекинг инженера и геозона прибытия к стоянке.
  - `src/components/RouteNavigator.tsx`: Визуальный и речевой навигатор (SpeechSynthesis).
- **Соответствие критериям ТЗ**:
  - **Критерий 10 (5 б)**: Полнофункциональный мобильный UI (прием/отказ наряда, маршрут на карте, чеклист инструмента, статус SLA).
  - **Критерий 11 (5 б)**: Полевые испытания: фоновый стриминг координат, автоматический переход в статус «Прибыл / В работе» при пересечении полигона стоянки ВС (< 50м) с фиксацией соблюдения 15-мин норматива.
  - **п. 6.2.1 (+4 б)**: Turn-by-Turn голосовые подсказки маневров по рулежным дорожкам.
  - **п. 6.2.2 (+5 б)**: Local-First оффлайн-режим с буферизацией в IndexedDB и автосинхронизацией.

#### 7. Авиационный комплаенс и регулирование (Aviation Compliance)
- **Назначение**: Гарантия легитимности всех назначений и процедур согласно воздушному законодательству РФ.
- **Нормативная база и модули**:
  - `src/core/qualification.ts`: Квалификационная модель ФАП-147 (категории B1 — планер и силовые установки, B2 — авионика и приборное оборудование, A — базовое оперативное ТО; допуски на конкретные типы ВС и типы двигателей: CFM56, LEAP-1A, PW1100G, SaM146, ПД-14; контроль срока проверки квалификации — не более 24 месяцев).
  - `src/services/melHilService.ts`: Ведомость отложенных дефектов HIL по ФАП-128 п. 5.71 с жесткими категориями MEL (Cat A: по спецификации, Cat B: 72 часа, Cat C: 120 часов, Cat D: 120 дней).
  - ФАП-285 п. 64: Оформление свидетельства о техническом обслуживании (Certificate of Release to Service, CRS) с персональной электронной подписью инженера категории B1/B2.
- **Соответствие критериям ТЗ**:
  - **Критерии 14, 16 (10 б)**: Исключение назначения специалистов без действующего допуска на тип ВС или при просрочке квалификации (> 24 мес). Исключение подмены квалификаций B1 ↔ B2.
  - **п. 6.2.3 (+2 б)**: Интегрированная ведомость HIL/MEL с контролем сроков устранения дефектов и автоматическим формированием бланка.

#### 8. Аудит, отчетность и верификация (Audit & Traceability Layer)
- **Назначение**: Непрерывная фиксация всех событий с микросекундной точностью, экспорт в государственные стандарты и регрессионный контроль качества.
- **Компоненты и модули**:
  - `src/domain/auditLog.ts`, `server/timeline.mjs`: Неизменяемый журнал событий с метками времени `process.hrtime.bigint()` / `toISOString()` с 3 знаками миллисекунд и длительностью расчета назначения (`duration_ms`).
  - `src/services/odsExport.ts`: Генерация структурированных отчетов по ГОСТ Р ИСО/МЭК 26300 (ODS) и CSV с UTF-8 BOM и точкой с запятой по п. 3.2 ТЗ.
  - `src/components/scenarioList.tsx`: Встроенный раннер 14 контрольных тестов ядра на перроне SVO (`npm run report`).
- **Соответствие критериям ТЗ**:
  - **Критерий 1 (3 б)**: Сквозная архитектура с полным описанием стека и связей.
  - **Критерий 2 (3 б)**: 100% подтверждение заявленного функционала 14 контрольными тестами без сбоев.
  - **Критерий 3 (3 б)**: CI/CD пайплайн (GitHub Actions, 143 файла Vitest — 120 в `src` и 23 в `server`, 244 Go-теста в `engine-go/`, Playwright E2E) и прозрачный журнал AI/Human авторства (`AI_LOG.md`).
  - **Критерий 22 (5 б)**: Журнал аудита с точностью до мс, фиксация времени расчета каждого назначения (`candidate_selection_computed`), экспорт в CSV/ODS по стандарту.

---

### Сводная матрица трассируемости: Критерий ТЗ → Модули → Узлы схемы

| № Критерия ТЗ | Баллы | Формулировка ТЗ | Модули в репозитории LineOps | Узел диаграммы Mermaid |
|---|---|---|---|---|
| **Критерий 1** | 3 | Схема архитектуры разработанного решения | `docs/contest/АРХИТЕКТУРА_СИСТЕМЫ_LINEOPS.md`, `docs/contest/architecture.html` | Вся схема (8 слоев) |
| **Критерий 2** | 3 | Соответствие фактически разработанного функционала заявленному | `src/components/scenarioList.tsx`, `docs/contest/Результаты_контрольных_тестов.md` | `AUD_QA` |
| **Критерий 3** | 3 | Процесс разработки, CI/CD, QA и авторство кода | `.github/workflows/desktop.yml`, `docs/contest/AI_LOG.md`, `package.json` | `AUD_QA` |
| **Критерий 4** | 5 | Адаптация решения под перрон Шереметьево (142 стоянки) | `src/constants/svo/uuee.ts`, `src/services/__tests__/svoGraph.test.ts` | `GEO_SVO` |
| **Критерий 5** | 5 | Маршрутизация по графу дорог со скоростными режимами | `src/services/airfieldGraph.ts`, `src/services/dijkstra.ts` | `GEO_DIJKSTRA` |
| **Критерий 6** | 4 | Маршруты через промежуточные точки (склад ЗИП, автопарк) | `src/services/airfieldGraph.ts`, `src/services/partsLogistics.ts` | `GEO_MODULAR` |
| **Критерий 7** | 1 | Адаптация маршрута для точек за пределами графа | `src/services/airfieldGraph.ts` (`findNearestNodeOrEdge`) | `GEO_PROJ` |
| **Критерий 8** | 3 | Динамическое обновление маршрута и остаточного ETA | `src/engine/ShiftEngine.ts`, `src/services/navigation.ts` | `GEO_TRACK` |
| **Критерий 9** | 5 | Применение спецтранспорта и выбор пешком/машина | `src/services/vehiclePool.ts`, `src/services/airfieldGraph.ts` | `GEO_VEH` |
| **Критерий 10** | 5 | Мобильный интерфейс инженера | `src/engineer/EngineerApp.tsx`, `src/components/EngineerPhone.tsx` | `ENG_PWA` |
| **Критерий 11** | 5 | Полевые испытания интерфейса и автофиксация прибытия | `src/services/gpsTracker.ts`, `server/host.mjs` | `ENG_GEO` |
| **Критерий 12** | 5 | Прием данных геопозиции (интерфейс + REST API) | `server/integration/api.mjs`, `server/app.mjs` | `IN_REST`, `ENG_GEO` |
| **Критерий 13** | 5 | Штатная цепочка передачи заявки (ЦПУ → Диспетчер → Инженер) | `src/core/taskFsm.ts`, `src/components/panel/NewCallTab.tsx` | `FSM_CHAIN` |
| **Критерий 14** | 5 | Права и полномочия ролей (MEL, AOG, CRS, согласование) | `src/services/melHilService.ts`, `src/core/taskFsm.ts`, `src/core/qualification.ts` | `COMP_FAP128`, `COMP_FAP285`, `FSM_PROTECT` |
| **Критерий 15** | 5 | Статусная модель работ FSM и защита IN_PROGRESS | `src/core/taskFsm.ts`, `src/shiftLead/BoardTab.tsx` | `FSM_STATES`, `FSM_PROTECT` |
| **Критерий 16** | 5 | Многокритериальный подбор исполнителя | `src/core/dispatcher.ts`, `src/services/hungarian.ts`, `src/core/qualification.ts` | `DISP_FILTER`, `DISP_BINS` |
| **Критерий 17** | 5 | Объяснимость назначения (XAI матрица кандидатов) | `src/shiftLead/CandidateMatrixModal.tsx`, `src/core/dispatcher.ts` | `DISP_XAI` |
| **Критерий 18** | 5 | Открытый классификатор неисправностей (ATA 2200) | `src/constants/faultCatalog.ts`, `src/components/panel/NewCallTab.tsx` | `COP_NORM`, `COP_ATA`, `IN_REST` |
| **Критерий 19** | 5 | Несколько срочных заявок / AOG и высвобождение с ЗИП | `src/core/dispatcher.ts`, `src/services/partsLogistics.ts` | `DISP_HUNGARIAN`, `DISP_PREEMPT` |
| **Критерий 20** | 5 | Расчет и контроль норматива 15 минут | `src/services/slaRisk.ts`, `src/components/SlaRiskBanner.tsx` | `DISP_SLA` |
| **Критерий 21** | 5 | Упреждающее оповещение о риске срыва SLA (за 5-7 мин) | `src/services/slaRisk.ts` (`calculateSlaRisk`, `findAlternativeWorker`) | `DISP_EARLY` |
| **Критерий 22** | 5 | Журнал событий с миллисекундной точностью (п. 3.2 ТЗ) | `src/domain/auditLog.ts`, `src/services/odsExport.ts`, `server/timeline.mjs` | `AUD_LOG`, `AUD_CSV` |
| **п. 6.2.1** | +4 | Подсказки диспетчеру об аномалиях и подсказки инженеру | `src/services/dispatcherAlerts.ts`, `src/components/RouteNavigator.tsx` | `COP_ANOMALY`, `ENG_NAV` |
| **п. 6.2.2** | +5 | Работа при нестабильной связи, потере GPS и оффлайн | `src/services/gpsOfflineStore.ts`, `src/engineer/EngineerApp.tsx` | `COP_OFFLINE`, `ENG_CACHE` |
| **п. 6.2.3** | +2 | Оригинальность: двухкритериальная оптимизация, MEL/HIL | `src/services/hungarian.ts`, `src/services/melHilService.ts` | `DISP_HUNGARIAN`, `COMP_FAP128`, `AUD_HIL` |
