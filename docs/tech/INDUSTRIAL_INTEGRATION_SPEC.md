# Спецификация промышленных интеграционных интерфейсов LineOps («Ножки»)

Настоящий документ определяет архитектуру, протоколы, контракты данных (REST, WebSocket, Webhooks) и таблицы трансформации данных для бесшовного встраивания платформы **LineOps** в реальный IT-ландшафт авиакомпаний («Аэрофлот»), провайдеров ТОиР («Аэрофлот Техникс») и аэропортовых комплексов (МАШ Шереметьево).

---

## Архитектурный ландшафт интеграций LineOps

```
 +----------------------------------------------------------------------------------------------------+
 |                                      AIRPORT & FLIGHT OPERATIONS                                    |
 |  [AODB / FIDS: AIDX / SITA AMS / Sabre]           [A-CDM Platform: Eurocontrol / ICAO Doc 9971]   |
 +----------------------------------------------------------------------------------------------------+
                   │ (AIDX XML / JSON HTTP Webhooks)            │ (A-CDM Milestones REST / JSON)
                   ▼                                            ▼
 ┌────────────────────────────────────────────────────────────────────────────────────────────────────┐
 │                                   LINEOPS INTEGRATION GATEWAY                                      │
 │                                                                                                    │
 │  ┌─────────────────────────┐  ┌──────────────────────────┐  ┌───────────────────────────────────┐  │
 │  │      AODB Adapter       │  │       MRO Adapter        │  │           ACARS / ATLB            │  │
 │  │  - AIDX 19.1 Ingestion  │  │  - AMOS Swiss-AS REST    │  │  - ARINC 620 Telex Parser         │  │
 │  │  - SITA AMS Bridge      │  │  - TRAX eMRO QuickMaint  │  │  - ARINC 633 XML Schema Mapper    │  │
 │  │  - A-CDM Milestone FSM  │  │  - 1С:ТОИР 2.0 (OData/HS)│  │  - e-ATLB Bi-directional WSS      │  │
 │  │  - Stand / Gate Tracker │  │  - Галактика EAM RPC     │  │  - BITE / FDE ATA Translator      │  │
 │  └─────────────────────────┘  └──────────────────────────┘  └───────────────────────────────────┘  │
 │                                             │                                                      │
 │                                             ▼                                                      │
 │                    ┌──────────────────────────────────────────────────┐                            │
 │                    │          Canonical Normalizer & Event Bus        │                            │
 │                    └──────────────────────────────────────────────────┘                            │
 └─────────────────────────────────────────────┬──────────────────────────────────────────────────────┘
                                               │
                                               ▼
 +----------------------------------------------------------------------------------------------------+
 |                                          LINEOPS CORE                                              |
 |       [ShiftEngine (TS / Go Core)] ── [LineOps Copilot NLU] ── [Perron Dispatcher / PWA]           |
 +----------------------------------------------------------------------------------------------------+
                   ▲                                            ▲
                   │ (WorkOrders, ЗИП, CRS release)             │ (ACARS Downlink / Cockpit Sign-off)
 +---------------------------------------------------+  +---------------------------------------------+
 |              ENTERPRISE MRO / ТОиР                |  |           FLIGHT DECK / COCKPIT             |
 |   [AMOS]   [TRAX]   [1С:ТОИР]   [Галактика EAM]   |  |   [ACARS VHF/Satcom]   [e-ATLB EFB Tablet]  |
 +---------------------------------------------------+  +---------------------------------------------+
```

---

## 1. Модуль AODB / FIDS и A-CDM (Аэропортовые данные и расписание)

### 1.1. Стандарты и протоколы
* **IATA AIDX (Aviation Information Data Exchange)**: Профиль XML Schema 19.1+ и эквивалентный JSON PADIS. Сообщения: `IATA_AIDX_FlightLegNotifRQ`, `FlightLegChanges`.
* **SITA AMS (Airport Management Solution)**: Интеграционный хаб брокера сообщений Hermes MQ / REST Push Notifications.
* **Sabre AirVision / Movement Manager**: Телетайпные сообщения MVT (`AD`, `AA`, `ED`, `EA`, `DL`) и REST Flight Data Feed.
* **A-CDM (Airport Collaborative Decision Making)**: Синхронизация контрольных точек времени (Milestones 1–8: `SOBT`, `SIBT`, `EOBT`, `EIBT`, `ALDT`, `AIBT`, `TOBT`, `TSAT`, `TTOT`, `ASBT`, `AOBT`, `ATOT`).

### 1.2. Контракт входящих рейсов AIDX (REST Ingestion)
* **Endpoint**: `POST /api/v1/integrations/aodb/aidx/flight-leg`
* **Content-Type**: `application/xml` или `application/json`
* **Idempotency**: Поддерживается через заголовок `Idempotency-Key` или атрибут AIDX `TransactionIdentifier`.

#### Входящий payload AIDX (JSON-нормализованный)
```json
{
  "$schema": "http://iata.org/aidx/19.1/flight-leg.json",
  "transactionId": "AIDX-SVO-20261122-894721",
  "timestamp": "2026-11-22T18:20:00Z",
  "flightLeg": {
    "legIdentifier": {
      "airline": { "iata": "SU", "icao": "AFL" },
      "flightNumber": "1234",
      "operationalSuffix": null,
      "departureAirport": { "iata": "SVO", "icao": "UUEE" },
      "arrivalAirport": { "iata": "LED", "icao": "ULLI" },
      "originDate": "2026-11-22"
    },
    "legData": {
      "aircraftInfo": {
        "aircraftRegistration": "RA-73001",
        "aircraftType": { "iata": "32A", "icao": "A320" },
        "aircraftSubtype": "A320-214",
        "paxCapacity": 158
      },
      "airportResources": {
        "departureStand": "125",
        "departureTerminal": "B",
        "arrivalStand": "42",
        "arrivalTerminal": "1"
      },
      "operationTimes": [
        { "timeType": "SBT", "operationType": "OFB", "value": "2026-11-22T19:30:00Z" },
        { "timeType": "EST", "operationType": "OFB", "value": "2026-11-22T19:40:00Z" },
        { "timeType": "SBT", "operationType": "INB", "value": "2026-11-22T18:05:00Z" },
        { "timeType": "ACT", "operationType": "INB", "value": "2026-11-22T18:12:00Z" }
      ],
      "flightStatus": "ON_BLOCK",
      "serviceType": "J"
    }
  }
}
```

### 1.3. Контракт интеграции A-CDM (Milestone Exchange)
LineOps выступает провайдером технической готовности ВС (Milestone 5 — TOBT Calculation). Если на борту обнаружен дефект или открыт вызов ОТО, LineOps рассчитывает прогнозируемое время завершения работ (**TRVT — Target Ramp Verification Time**) и пушит уточнённый `TOBT` в шину аэропорта.

* **Endpoint**: `POST /api/v1/integrations/a-cdm/milestone`
* **Заголовки**: `Authorization: Bearer <API_KEY>`, `X-A-CDM-Station: UUEE`

#### Request Body
```json
{
  "flightLegId": "SU1234-20261122-SVO-LED",
  "tailNumber": "RA-73001",
  "stand": "125",
  "milestone": "M05_TOBT",
  "source": "LINEOPS_MRO_DISPATCH",
  "timestamps": {
    "sibt": "2026-11-22T18:05:00Z",
    "aibt": "2026-11-22T18:12:00Z",
    "sobt": "2026-11-22T19:30:00Z",
    "calculatedTobt": "2026-11-22T19:45:00Z",
    "trvt": "2026-11-22T19:35:00Z"
  },
  "technicalStatus": {
    "activeDefectsCount": 1,
    "criticalAog": false,
    "criticalPathCallId": "call-8472",
    "estimatedReleaseSec": 900,
    "confidenceLevel": 0.95
  }
}
```

#### Ответ A-CDM шлюза (HTTP 200 OK)
```json
{
  "status": "ACCEPTED",
  "acknowledgedAt": "2026-11-22T18:20:05Z",
  "assignedTsat": "2026-11-22T19:49:00Z",
  "ttot": "2026-11-22T19:59:00Z",
  "slotStatus": "REVISED_COMPLIANT"
}
```

### 1.4. Таблица маппинга AODB -> LineOps
| Поле AODB / AIDX | Внутреннее поле LineOps (`ShiftEngine`) | Логика валидации и трансформации |
|---|---|---|
| `LegIdentifier.Airline` + `FlightNumber` | `flight` | Нормализация: `SU1234` (IATA) / `AFL1234` (ICAO). |
| `LegData.AircraftInfo.AircraftRegistration` | `tailNumber` | Маппинг на парк ВС (`RA-73001`). Проверка префикса RA/RA-. |
| `LegData.AircraftInfo.AircraftType.ICAO` | `acType` | Проверка каталога типов: A320, A321, B738, B77W, RRJ95. |
| `AirportResources.DepartureStand` | `standId`, `standLabel` | Очистка от строковых префиксов: `125` -> поиск стоянки в графе аэродрома. |
| `OperationTimes[type=ACT,op=INB]` | `onBlockAt` | Фиксация фактического прибытия борта на стоянку (AIBT). |
| `Calculated TOBT` | `turnaroundTarget` | Базовый дедлайн оборотного рейса для таймеров SLA. |

---

## 2. Модуль MRO / ТОиР систем (Swiss-AS AMOS, TRAX, 1С:ТОИР, Галактика EAM)

### 2.1. Интеграция с AMOS (Swiss-AS)
AMOS — международный индустриальный стандарт управления ТОиР в авиации (используется крупнейшими операторами и провайдерами). Взаимодействие осуществляется через REST API AMOS Data Integration.

#### Получение наряда на оперативное ТО (WorkOrder Ingestion)
* **Endpoint**: `POST /api/v1/integrations/mro/amos/work-order`
```json
{
  "amosWoNumber": "WO-2026-11-09823",
  "tailNumber": "RA-73001",
  "workOrderType": "LINE_MAINTENANCE",
  "checkType": "TRANSIT_CHECK",
  "airportIata": "SVO",
  "stand": "125",
  "plannedStart": "2026-11-22T18:15:00Z",
  "plannedEnd": "2026-11-22T19:15:00Z",
  "tasks": [
    {
      "taskCardNo": "TC-32-10-01",
      "ataChapter": "32-00",
      "category": "B1",
      "title": "Осмотр основных стоек шасси и давления в пневматиках",
      "estimatedDurationMin": 20
    },
    {
      "taskCardNo": "TC-25-20-04",
      "ataChapter": "25-00",
      "category": "A",
      "title": "Инспекция бытового оборудования и замков аварийных трапов",
      "estimatedDurationMin": 15
    }
  ]
}
```

### 2.2. Интеграция с 1С:ТОИР 2.0 / 1С:ТОИР КОРП (Российский стандарт)
Взаимодействие строится через штатный OData v4 сервис 1С или специализированный HTTP-сервис (`/lineops_exchange/hs/mro/v1/`).

#### 1) Импорт открытых дефектов из 1С:ТОИР в LineOps
* **Метод**: `GET /api/v1/integrations/mro/1c/discrepancies?tail=RA-73001&status=OPEN`
* **Формат данных**: OData v4 JSON
```json
{
  "@odata.context": "http://1c-toir.aero/mro/odata/standard.odata/$metadata#Document_ЗаявкаНаРемонт",
  "value": [
    {
      "Ref_Key": "9f21b720-c81b-11ee-80d1-00155d014401",
      "Number": "ЗНР-0004128",
      "Date": "2026-11-22T18:02:11Z",
      "ОбъектРемонта_Key": "a410b100-c800-11ee-80d1-00155d014401",
      "ОбъектРемонта_Наименование": "ВС RA-73001 (Airbus A320-214)",
      "КодАТА": "32-42-00",
      "ОписаниеНеисправности": "Вибрация тормоза левой тележки шасси при рулении",
      "Критичность": "ВЫСОКАЯ",
      "КатегорияПерсонала": "B1",
      "ПризнакAOG": false
    }
  ]
}
```

#### 2) Списание и резервирование ЗИП в 1С (Требование-накладная М-11)
* **Endpoint**: `POST /api/v1/integrations/mro/1c/parts/demand`
```json
{
  "callId": "call-8472",
  "tailNumber": "RA-73001",
  "partNumber": "32-4210-501",
  "description": "Клапан антиюзового автомата",
  "quantity": 1,
  "unit": "PCE",
  "requestedWarehouse": "SVO_NORTH_MAIN",
  "standTarget": "125",
  "reasonAta": "32-42",
  "requestedByEmployee": "0142"
}
```
* **Ответ 1C**: HTTP 201 Created с подтверждением брони и номером партии:
```json
{
  "reservationId": "RES-1C-2026-99318",
  "status": "RESERVED_READY_FOR_DISPATCH",
  "serialNumber": "SN-7749102",
  "formOneNumber": "EASA-F1-984128-RU",
  "shelfLifeLimit": "2028-12-31T23:59:59Z",
  "storeLocation": "WH-NORTH-BAY-4-SHELF-B"
}
```

### 2.3. Интеграция с Галактика EAM
* **Протокол**: JSON-RPC 2.0 / REST API Галактики.
* **Функционал**: Фиксация фактической наработки агрегатов (СНЭ/ППР — С Начала Эксплуатации / После Последнего Ремонта), закрытие директив летной годности (AD/SB).

### 2.4. Выгрузка сертификата допуска к эксплуатации (CRS Sign-Off Export)
По завершении работ инженер подписывает акт, и LineOps формирует юридически значимый пакет **CRS (Certificate of Release to Service)**, отправляемый в MRO/ТОиР.
* **Webhook**: `POST https://mro.aeroflot.ru/api/v1/crs/ingest`
* **Заголовки**: `X-LineOps-Signature: sha256=...`, `X-LineOps-Event-Id: evt-109241`

```json
{
  "eventId": "evt-109241",
  "type": "crs.released",
  "timestamp": "2026-11-22T19:14:32Z",
  "data": {
    "crsCode": "CRS-SVO-125-call-8472-F9A1B2",
    "hash": "F9A1B24E",
    "tailNumber": "RA-73001",
    "stand": "125",
    "closure": "RECTIFIED",
    "ataChapter": "32-42",
    "statement": "Работы по оперативному ТО выполнены в полном объёме в соответствии с AMM 32-42-01, ВС допущено к эксплуатации (CRS)",
    "certifier": {
      "workerId": "worker-104",
      "name": "Иванов В.С.",
      "category": "B1",
      "employeeNumber": "0412",
      "licenseNumber": "FAP147-B1-004918",
      "digitalSignature": "MEYCIQC3J...signature...p7s"
    },
    "mroReferences": {
      "amosWoNumber": "WO-2026-11-09823",
      "oneCDefectNumber": "ЗНР-0004128"
    },
    "consumedParts": [
      {
        "partNumber": "32-4210-501",
        "serialNumber": "SN-7749102",
        "offPartNumber": "32-4210-501",
        "offSerialNumber": "SN-6510091"
      }
    ]
  }
}
```

---

## 3. Модуль Flight Deck и Бортовых журналов (ACARS, ARINC 633, e-ATLB)

### 3.1. Интеграция ACARS (ARINC 620 Downlink Ingestion)
* **Транспорт**: VHF (VDL Mode 2) / SATCOM -> Наземный провайдер передачи данных (SITA / Collins Aerospace / АО «Информтехтранс») -> Защищенный шлюз LineOps (mTLS + TCP/HTTP stream).
* **Стандарт сообщений**: **ARINC 620 Spec** (Data Link Ground-Ground Interface).

#### 1) Входящий ACARS Downlink Telex (Сырая телеграмма)
```
QU SVOMOSU
.MOWDA7X 221808
AGM
AN RA-73001
- /FLT SU1234/DEP SVO/ARR LED
- /POS 5558N03725E/ALT 0/SPD 0
- /FDE ATA 32-42-01 BSCU CH 1 FAULT
- /FAULT CODE BITE-32-4219 BRAKE PRESS SENSOR SIGNAL LOSS
- /REMARK CREW: VIBRATION DURING TAXI TO STAND 125
```

#### 2) Нормализованный JSON ACARS парсера LineOps
* **Endpoint**: `POST /api/v1/integrations/acars/downlink`
```json
{
  "acarsMessageId": "ACARS-20261122-1808-RA73001",
  "receivedAt": "2026-11-22T18:08:14Z",
  "dspProvider": "SITA_AIRCOM",
  "tailNumber": "RA-73001",
  "flightNumber": "SU1234",
  "flightPhase": "TAXI_IN",
  "subsystem": "BSCU",
  "ataChapter": "32-42",
  "fdeCode": "32-42-01",
  "biteCode": "BITE-32-4219",
  "diagnosticFaultText": "BSCU CH 1 FAULT: BRAKE PRESS SENSOR SIGNAL LOSS",
  "pilotRemark": "VIBRATION DURING TAXI TO STAND 125",
  "recommendedAction": {
    "requiredCategory": "B2",
    "suggestedParts": [
      { "partNumber": "32-4210-501", "name": "Brake Pressure Transducer" }
    ],
    "estimatedTroubleshootingMin": 15
  }
}
```

*Обратите внимание:* На основе кода отказа BITE/FDE ядро LineOps автоматически определяет главу ATA и назначает квалифицированную категорию **B2 (Авион)**, подготавливая резервирование датчика до постановки ВС на колодки.

### 3.2. Интеграция e-ATLB (Electronic Aircraft Technical Logbook / планшет экипажа)
Интерфейс обеспечивает онлайн-синхронизацию между планшетом КВС (iPad EFB) и пультом оперативного обслуживания LineOps.
* **Протокол**: Двунаправленный WebSocket (`WSS`) по стандарту **ARINC 633-3** (Electronic Flight Folder).
* **URL подключения**: `wss://lineops.aero/api/v1/integrations/atlb/live`
* **Аутентификация**: Sub-protocol `Bearer <JWT_TOKEN>` с правами `flightdeck:sync`.

#### Формат обмена сообщениями в WebSocket:

##### А) Событие КВС: Создание замечания в полете / на рулении
```json
{
  "action": "ATLB_DISCREPANCY_RECORDED",
  "payload": {
    "logbookPageNo": "TLB-73001-09418",
    "itemNo": 1,
    "tailNumber": "RA-73001",
    "flightNumber": "SU1234",
    "reportedAt": "2026-11-22T18:10:00Z",
    "captainName": "Волков С.А.",
    "captainId": "CPT-0912",
    "defectDescription": "Периодическое залипание замка багажной полки 12F",
    "systemAta": "25-24",
    "deferralEligibility": "MEL_POSSIBLE"
  }
}
```

##### Б) Ответ LineOps в кабину: Назначение инженера и ETA
```json
{
  "event": "LINEOPS_CREW_ASSIGNED",
  "correlationId": "TLB-73001-09418-1",
  "payload": {
    "callId": "call-8473",
    "stand": "125",
    "assignedTechnicians": [
      {
        "name": "Петров А.Н.",
        "category": "A",
        "tabNo": "0219",
        "etaMinutes": 7,
        "contactPhone": "+79990001122"
      }
    ],
    "slaDeadlineAt": "2026-11-22T18:25:00Z",
    "dispatchStatus": "EN_ROUTE"
  }
}
```

##### В) Передача подписанного CRS в планшет КВС
```json
{
  "event": "LINEOPS_CRS_SUBMITTED",
  "correlationId": "TLB-73001-09418-1",
  "payload": {
    "crsCode": "CRS-SVO-125-call-8473-B8C1D4",
    "actionTaken": "Замок багажной полки 12F отрегулирован, смазан, тест открывания/закрывания успешен по AMM 25-24-03.",
    "releasedBy": "Петров А.Н. (Кат. А, таб. 0219)",
    "signOffTimestamp": "2026-11-22T18:21:40Z",
    "status": "AIRCRAFT_ACCEPTED_TO_SERVICE"
  }
}
```

---

## 4. Комплексная матрица маппинга данных

| Источник данных | Входящий идентификатор | Канонический объект LineOps | Результат обработки в ядре LineOps |
|---|---|---|---|
| **AIDX XML** | `FlightLeg.AirportResources.DepartureStand` | `stand` (Граф перрона) | Автоматическая привязка стоянки, расчет изохрон и маршрутов спецтранспорта. |
| **A-CDM** | `TOBT` / `TSAT` | `SLA.deadlineAt` | Динамический расчет запаса времени до срыва слота вылета. |
| **AMOS** | `WorkOrder.TaskCard` | `Task` (Категория A/B1/B2) | Формирование наряда, венгерский алгоритм распределения смены 3:6:2. |
| **1С:ТОИР** | `Document_ЗаявкаНаРемонт.КодАТА` | `defect.ataChapter` | Фильтрация допуска инженера по ФАП-147, проверка наличия ЗИП на складах Север/Юг. |
| **ACARS** | `BITE / FDE Code` | `call.faultId` | Предиктивный подбор запчастей и инструмента до заруливания ВС. |
| **e-ATLB** | `TLB Item Number` | `externalRef` | Сквозная трассировка от планшета экипажа до сертификата CRS. |

---

## 5. Отказоустойчивость, безопасность и граничные режимы

1. **Гарантии доставки и идемпотентность**:
   * Все вызовы REST API поддерживают заголовок `Idempotency-Key` (UUIDv4). Повторная отправка того же ключа возвращает сохраненный результат без повторного создания наряда.
   * Очередь исходящих вебхуков использует алгоритм экспоненциального отката: повтор через 1 с, 5 с, 30 с, 2 мин, 15 мин с сохранением в Dead Letter Queue (DLQ) при исчерпании 20 попыток.
2. **Безопасность периметра (Zero Trust & mTLS)**:
   * Промышленное взаимодействие с AODB и шинами ТОиР осуществляется по выделенным VPN-каналам с взаимной TLS-аутентификацией (**mTLS x509v3**).
   * Webhook payloads подписываются HMAC SHA-256 (`X-LineOps-Signature: sha256=<hex>`), предотвращая подделку сообщений.
3. **Автономность при деградации сети (Offline-Resilience)**:
   * При разрыве связи с центральной MRO (AMOS / 1C) шлюз LineOps переходит в режим автономного буферирования (Local SQLite Journal / WAL).
   * Вызовы и сертификаты CRS подписываются локально и синхронизируются пачкой при восстановлении коннекта без остановки оперативного обслуживания рейсов.
