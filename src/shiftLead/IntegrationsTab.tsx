/**
 * Линейный пульт управления / Интеграции:
 * 1. Управление режимом доступа (API-ключи vs Открытый доступ Sandbox).
 * 2. Выпуск и ротация API-ключей внешних систем (ЦУП, ТОиР, MRO-платформы, склады).
 * 3. Полный каталог и документация REST API /api/v1 с cURL-примерами и схемами.
 * 4. Вебхуки с HMAC SHA-256 подписью и Server-Sent Events лента событий.
 */
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Activity,
  Bot,
  Check,
  ChevronDown,
  ChevronRight,
  Code2,
  Copy,
  Cpu,
  ExternalLink,
  Filter,
  Globe,
  HardDrive,
  KeyRound,
  Mic,
  Radio,
  RotateCw,
  Search,
  Server,
  Shield,
  ShieldAlert,
  Sparkles,
  Terminal,
  Trash2,
  Webhook,
  Zap
} from 'lucide-react';
import { apiFetch, type Session } from '../services/serverLink';
import { Inset, Panel } from './ui';

interface ApiKey {
  id: string;
  name: string;
  scopes: string[];
  lastUsedAt?: string;
  expiresAt?: string;
  createdAt?: string;
}

interface Hook {
  id: string;
  url: string;
  events: string[];
  disabled?: boolean;
  lastStatus?: number;
  lastError?: string | null;
}

interface FeedEvent {
  id: number;
  type: string;
  at: string;
  data: { stand?: string; callId?: string; part?: string };
}

interface AccessStatus {
  openAccess: boolean;
  activeKeysCount: number;
  allowedScopes: string[];
}

export type ApiCategory =
  | 'ALL'
  | 'CALLS'
  | 'MCC'
  | 'RESOURCES'
  | 'PARTS'
  | 'EMERGENCY'
  | 'REQUESTS'
  | 'REALTIME'
  | 'SHIFT'
  | 'SESSIONS'
  | 'TELEMATICS';

interface ApiDocItem {
  id: string;
  category: Exclude<ApiCategory, 'ALL'>;
  method: 'GET' | 'POST' | 'PATCH' | 'DELETE' | 'PUT';
  path: string;
  summary: string;
  scope: string;
  description: string;
  queryParams?: { name: string; type: string; desc: string }[];
  requestBody?: Record<string, unknown>;
  responseStatus: number;
  responseBody?: Record<string, unknown> | Array<unknown>;
}

const CATEGORY_LABEL: Record<ApiCategory, string> = {
  ALL: 'Все разделы',
  CALLS: 'Вызовы ОТО',
  MCC: 'Дефектация и MCC',
  RESOURCES: 'Персонал и стоянки',
  PARTS: 'Склад ЗИП',
  EMERGENCY: 'Безопасность и ЧС',
  REQUESTS: 'Заявки с борта',
  REALTIME: 'Realtime и шины',
  SHIFT: 'Аудит и регламент',
  SESSIONS: 'Сессии и устройства',
  TELEMATICS: 'Перрон, радар и МТК'
};

const SCOPE_LABEL: Record<string, string> = {
  read: 'Чтение данных',
  'calls:write': 'Создание и правка вызовов',
  'crew:write': 'Ответы инженеров и осмотр',
  'requests:write': 'Регистрация заявок с борта',
  'workers:write': 'Штат и GPS телеметрия',
  'parts:write': 'Склад и логистика ЗИП',
  'catalog:write': 'Каталог типовых дефектов',
  'emergency:write': 'Объявление и отбой ЧС',
  'shift:write': 'Регламент и автопарки',
  'audit:read': 'Журнал решений и архив',
  webhooks: 'Управление вебхуками',
  override: 'Оверрайд (AOG, ручное назначение, MEL)'
};

const EVENT_LABEL: Record<string, string> = {
  'call.created': 'Вызов создан',
  'call.assigned': 'Назначена бригада',
  'call.crew_arrived': 'Бригада у борта',
  'call.work_started': 'Работы начаты',
  'call.completed': 'Вызов закрыт',
  'emergency.declared': 'Объявлена ЧС',
  'emergency.all_sheltered': 'Все в укрытиях',
  'emergency.cleared': 'Отбой ЧС',
  'call.inspected': 'Осмотр завершён',
  'call.mcc_pending': 'Запрос решения MCC',
  'call.mcc_decided': 'Решение MCC принято',
  'defect.deferred': 'Дефект отложен по MEL',
  'call.cancelled': 'Вызов отменён',
  'call.priority_changed': 'Смена приоритета',
  'sla.risk': 'Риск срыва норматива',
  'sla.breached': 'Норматив превышен',
  'part.planned': 'План доставки детали',
  'part.delivered': 'Деталь у борта',
  'request.created': 'Заявка с борта',
  'request.accepted': 'Заявка принята',
  'request.rejected': 'Заявка отклонена',
  'call.crew_accepted': 'Вызов принят инженером',
  'call.crew_declined': 'Отказ инженера',
  'anomaly.raised': 'Аномалия зафиксирована',
  'anomaly.resolved': 'Аномалия снята'
};

const API_DOCS: ApiDocItem[] = [
  // ── CALLS ──
  {
    id: 'calls-create',
    category: 'CALLS',
    method: 'POST',
    path: '/api/v1/calls',
    summary: 'Создание вызова оперативного ТО ВС',
    scope: 'calls:write',
    description: 'Идемпотентная регистрация вызова бригады ОТО. Повтор с тем же externalRef не создаёт дубликат.',
    requestBody: {
      externalRef: 'REQ-2026-901',
      tail: 'RA-73001',
      flight: 'SU1402',
      stand: '145',
      priority: 'URGENT',
      defect: '29-11-01',
      description: 'Утечка гидрожидкости в районе стойки шасси'
    },
    responseStatus: 201,
    responseBody: {
      id: 'CALL-104',
      status: 'DISPATCHED',
      priority: 'URGENT',
      tail: 'RA-73001',
      stand: '145',
      crew: [{ id: 'w1', name: 'Иванов А.С.', category: 'B1' }],
      etaMinutes: 8,
      reportedAt: '2026-11-11T19:20:00Z'
    }
  },
  {
    id: 'calls-preview',
    category: 'CALLS',
    method: 'POST',
    path: '/api/v1/calls/preview',
    summary: 'What-If симуляция назначения (венгерский алгоритм, dry-run)',
    scope: 'read',
    description: 'Расчёт ETA, оценка состава бригады и SLA до фактического создания вызова.',
    requestBody: {
      tail: 'RA-73001',
      stand: '145',
      priority: 'URGENT',
      defect: '29-11-01'
    },
    responseStatus: 200,
    responseBody: {
      candidates: [
        { workerId: 'w1', workerName: 'Иванов А.С.', categoryCode: 'B1', etaMinutes: 8, transport: 'Газель-2' }
      ],
      slaLimitMinutes: 15,
      slaRisk: 'LOW'
    }
  },
  {
    id: 'calls-list',
    category: 'CALLS',
    method: 'GET',
    path: '/api/v1/calls',
    summary: 'Список вызовов с фильтрацией по статусу, борту и стоянке',
    scope: 'read',
    description: 'Выгрузка массива вызовов с поддержкой постраничной навигации.',
    queryParams: [
      { name: 'state', type: 'string', desc: 'open (по умолчанию), all или статус через запятую' },
      { name: 'tail', type: 'string', desc: 'Бортовой номер (например RA-73001)' },
      { name: 'stand', type: 'string', desc: 'Номер стоянки (например 145)' },
      { name: 'priority', type: 'string', desc: 'ROUTINE, URGENT, AOG' },
      { name: 'limit', type: 'integer', desc: 'Количество записей (1-1000)' }
    ],
    responseStatus: 200,
    responseBody: {
      items: [
        { id: 'CALL-104', status: 'IN_WORK', priority: 'URGENT', tail: 'RA-73001', stand: '145', crew: ['Иванов А.С.'] }
      ],
      total: 1,
      nextCursor: null
    }
  },
  {
    id: 'calls-get',
    category: 'CALLS',
    method: 'GET',
    path: '/api/v1/calls/{id}',
    summary: 'Детальная карточка вызова, состав бригады и хронометраж',
    scope: 'read',
    description: 'Полная телеметрия вызова: время назначения, прибытия, дефектации и завершения.',
    responseStatus: 200,
    responseBody: {
      id: 'CALL-104',
      status: 'IN_WORK',
      tail: 'RA-73001',
      stand: '145',
      defect: '29-11-01',
      crew: [{ id: 'w1', name: 'Иванов А.С.', role: 'LEAD', arrivedAt: '2026-11-11T19:28:00Z' }]
    }
  },
  {
    id: 'calls-decision',
    category: 'CALLS',
    method: 'GET',
    path: '/api/v1/calls/{id}/decision',
    summary: 'Математическое обоснование назначения (матрица венгерского алгоритма)',
    scope: 'audit:read',
    description: 'Аудит венгерского алгоритма: штрафы за дистанцию, допуски, занятость и выбор оптимального инженера.',
    responseStatus: 200,
    responseBody: {
      chosenWorker: 'w1',
      algorithm: 'HUNGARIAN_MIN_COST',
      candidateScores: [
        { workerId: 'w1', name: 'Иванов А.С.', distanceM: 420, etaMin: 8, totalPenalty: 12.4, chosen: true },
        { workerId: 'w2', name: 'Смирнов К.Д.', distanceM: 1180, etaMin: 14, totalPenalty: 31.8, chosen: false }
      ]
    }
  },
  {
    id: 'calls-priority',
    category: 'CALLS',
    method: 'POST',
    path: '/api/v1/calls/{id}/priority',
    summary: 'Смена приоритета вызова (включая перевод в AOG)',
    scope: 'calls:write',
    description: 'Повышение или понижение приоритета. Для установки AOG требуется скоуп override.',
    requestBody: { priority: 'AOG', reason: 'Критический дефект гидронасоса перед вылетом' },
    responseStatus: 200,
    responseBody: { id: 'CALL-104', priority: 'AOG', updatedAt: '2026-11-11T19:30:00Z' }
  },
  {
    id: 'calls-assign',
    category: 'CALLS',
    method: 'POST',
    path: '/api/v1/calls/{id}/assign',
    summary: 'Ручной оверрайд назначения диспетчером',
    scope: 'override',
    description: 'Принудительная замена инженера или добавление в состав бригады с фиксацией причины в аудите.',
    requestBody: { workerId: 'w3', reason: 'Срочный допуск по двигателям CFM56' },
    responseStatus: 200,
    responseBody: { id: 'CALL-104', crew: ['Петров В.И.'], manualOverride: true }
  },
  {
    id: 'calls-cancel',
    category: 'CALLS',
    method: 'POST',
    path: '/api/v1/calls/{id}/cancel',
    summary: 'Отмена вызова диспетчером или авиакомпанией',
    scope: 'calls:write',
    description: 'Снятие вызова (отмена рейса, ложная тревога). Освобождает назначенных инженеров с возвратом на базу.',
    requestBody: { reason: 'Рейс отменён авиакомпанией' },
    responseStatus: 200,
    responseBody: { id: 'CALL-104', status: 'CANCELLED' }
  },
  {
    id: 'calls-complete',
    category: 'CALLS',
    method: 'POST',
    path: '/api/v1/calls/{id}/complete',
    summary: 'Подтверждение закрытия работ по вызову',
    scope: 'calls:write',
    description: 'Фиксация факта завершения ТО. Бригада переводится в статус свободна.',
    requestBody: { result: 'Устранено заменой уплотнительного кольца' },
    responseStatus: 200,
    responseBody: { id: 'CALL-104', status: 'COMPLETED', durationMinutes: 24 }
  },
  {
    id: 'calls-crs',
    category: 'CALLS',
    method: 'GET',
    path: '/api/v1/calls/{id}/crs',
    summary: 'Сертификат готовности ВС к вылету (CRS)',
    scope: 'read',
    description: 'Получение электронного сертификата CRS (Certificate of Release to Service) по завершённому вызову с криптографическим хэшем, подписью исполнителя и начальника смены.',
    responseStatus: 200,
    responseBody: {
      callId: 'CALL-104',
      code: 'CRS-73001-20261118-0941',
      hash: 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855',
      releasedAt: '2026-11-18T19:40:00Z',
      closure: 'RECTIFIED',
      text: 'Дефект устранён в соответствии с AMM 29-11-01. Проведена опрессовка гидросистемы B. Течей нет.',
      certifier: { workerId: 'w1', name: 'Иванов А.С.', category: 'B1', employeeNumber: '10452' },
      shiftLead: { name: 'Смирнов К.Д.', tabNo: '7021' },
      dispatcher: { name: 'Фролов Г.В.', tabNo: '6482' }
    }
  },
  {
    id: 'calls-crs-verify',
    category: 'CALLS',
    method: 'GET',
    path: '/api/v1/crs/{code}',
    summary: 'Публичная верификация сертификата CRS по коду или хэшу',
    scope: 'read',
    description: 'Проверка неизменности и подлинности выданного сертификата CRS внешними системами авиакомпаний и инспекцией лётной годности.',
    responseStatus: 200,
    responseBody: {
      valid: true,
      callId: 'CALL-104',
      tail: 'RA-73001',
      stand: '145',
      code: 'CRS-73001-20261118-0941',
      hash: 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855',
      releasedAt: '2026-11-18T19:40:00Z',
      closure: 'RECTIFIED',
      certifier: { workerId: 'w1', name: 'Иванов А.С.', category: 'B1', employeeNumber: '10452' }
    }
  },
  {
    id: 'calls-crew-remove',
    category: 'CALLS',
    method: 'POST',
    path: '/api/v1/calls/{id}/crew/{worker}/remove',
    summary: 'Снятие сотрудника с вызова начальником смены',
    scope: 'override',
    description: 'Оперативное отстранение инженера от вызова (по болезни, замене смены или переназначению). Система автоматически перезапускает венгерский алгоритм для поиска замены.',
    requestBody: { reason: 'Переназначение на критический AOG-вызов' },
    responseStatus: 200,
    responseBody: { id: 'CALL-104', removedWorkerId: 'w1', reassigned: true }
  },
  {
    id: 'calls-crew-accept',
    category: 'CALLS',
    method: 'POST',
    path: '/api/v1/calls/{id}/crew/{worker}/accept',
    summary: 'Подтверждение принятия вызова инженером',
    scope: 'crew:write',
    description: 'Эмуляция или интеграция ответа мобильного терминала инженера. Останавливает таймер ожидания подтверждения (replySec) в регламенте смены.',
    responseStatus: 200,
    responseBody: { id: 'CALL-104', workerId: 'w1', response: 'ACCEPTED', etaMinutes: 7.2 }
  },
  {
    id: 'calls-crew-aog',
    category: 'CALLS',
    method: 'POST',
    path: '/api/v1/calls/{id}/crew/{worker}/aog',
    summary: 'Объявление тревоги AOG инженером непосредственно у борта',
    scope: 'crew:write',
    description: 'Инженер при первичном осмотре выявил неустранимый дефект, задерживающий вылет. Приоритет вызова мгновенно повышается до наивысшего AOG.',
    requestBody: { note: 'Обнаружено разрушение лопатки компрессора ВВ' },
    responseStatus: 200,
    responseBody: { id: 'CALL-104', priority: 'AOG', alertBroadcasted: true }
  },
  {
    id: 'calls-required-crew',
    category: 'CALLS',
    method: 'PUT',
    path: '/api/v1/calls/{id}/required-crew',
    summary: 'Корректировка требований к составу бригады ОТО',
    scope: 'override',
    description: 'Начальник смены меняет требуемое число инженеров категорий B1, B2 или A для данного вызова.',
    requestBody: { requiredCrew: [{ category: 'B1', count: 2 }, { category: 'B2', count: 1 }] },
    responseStatus: 200,
    responseBody: { id: 'CALL-104', requiredCrew: [{ category: 'B1', count: 2 }, { category: 'B2', count: 1 }] }
  },

  // ── MCC & DEFECTS ──
  {
    id: 'mcc-finding',
    category: 'MCC',
    method: 'POST',
    path: '/api/v1/calls/{id}/finding',
    summary: 'Фиксация первичного осмотра дефекта инженером',
    scope: 'crew:write',
    description: 'Передача вердикта осмотра у борта: дефект подтверждён, опровергнут или критический отказ AOG.',
    requestBody: { finding: 'CONFIRMED', defectCode: '29-11-01', notes: 'Трещина трубки высокого давления' },
    responseStatus: 200,
    responseBody: { id: 'CALL-104', status: 'MCC_DECISION', finding: 'CONFIRMED' }
  },
  {
    id: 'mcc-decide',
    category: 'MCC',
    method: 'POST',
    path: '/api/v1/calls/{id}/mcc',
    summary: 'Решение MCC (устранять на месте, отложить по MEL, AOG, дефект не подтверждён)',
    scope: 'override',
    description: 'Утверждение инженерного решения центром управления ТОиР.',
    requestBody: { decision: 'DEFER', melItem: '29-11-A', dueHours: 72, notes: 'Допустимо до 3 суток по MEL Cat C' },
    responseStatus: 200,
    responseBody: { id: 'CALL-104', mccDecision: 'DEFER', melItem: '29-11-A', dueAt: '2026-11-14T19:00:00Z' }
  },
  {
    id: 'mcc-deferred',
    category: 'MCC',
    method: 'GET',
    path: '/api/v1/deferred',
    summary: 'Реестр отложенных дефектов по MEL с таймерами отсрочки',
    scope: 'read',
    description: 'Список бортов с действующими отсрочками устранения неисправностей.',
    responseStatus: 200,
    responseBody: {
      items: [{ callId: 'CALL-104', tail: 'RA-73001', melItem: '29-11-A', dueAt: '2026-11-14T19:00:00Z', overdue: false }]
    }
  },
  {
    id: 'mcc-faults',
    category: 'MCC',
    method: 'GET',
    path: '/api/v1/faults',
    summary: 'Справочник типовых дефектов по главам ATA',
    scope: 'read',
    description: 'Поиск по кодам ATA (21 СКВ, 24 Электросистема, 29 Гидравлика, 32 Шасси).',
    queryParams: [
      { name: 'ata', type: 'integer', desc: 'Номер главы ATA (например 29)' },
      { name: 'q', type: 'string', desc: 'Поисковый запрос по описанию' }
    ],
    responseStatus: 200,
    responseBody: {
      items: [{ code: '29-11-01', ata: 29, title: 'Течь насоса ГС1', defaultSlaMin: 30 }]
    }
  },
  {
    id: 'mcc-faults-import',
    category: 'MCC',
    method: 'POST',
    path: '/api/v1/faults/import',
    summary: 'Импорт перечня дефектов из внешней системы ТОиР',
    scope: 'catalog:write',
    description: 'Пакетная загрузка или обновление каталога неисправностей авиакомпании.',
    requestBody: {
      items: [{ code: '32-41-05', title: 'Износ пакета тормозов выше допустимого', slaMinutes: 40 }]
    },
    responseStatus: 200,
    responseBody: { imported: 1, total: 152 }
  },

  // ── RESOURCES & APRON ──
  {
    id: 'res-workers',
    category: 'RESOURCES',
    method: 'GET',
    path: '/api/v1/workers',
    summary: 'Список инженеров смены, допуски, категории и статусы',
    scope: 'read',
    description: 'Текущий штат смены: доступность, квалификационные категории (A, B1, B2) и назначенная база.',
    responseStatus: 200,
    responseBody: {
      items: [
        { id: 'w1', name: 'Иванов А.С.', category: 'B1', status: 'BUSY', baseStand: '140', currentStand: '145' }
      ]
    }
  },
  {
    id: 'res-positions',
    category: 'RESOURCES',
    method: 'GET',
    path: '/api/v1/workers/positions',
    summary: 'Перронная GPS-телеметрия персонала в реальном времени',
    scope: 'read',
    description: 'Координаты инженеров с планшетов PWA, скорость движения и статус навигации.',
    responseStatus: 200,
    responseBody: {
      items: [
        { workerId: 'w1', lat: 55.9721, lon: 37.4145, speedKmh: 14.2, heading: 240, stand: '145' }
      ]
    }
  },
  {
    id: 'res-track',
    category: 'RESOURCES',
    method: 'POST',
    path: '/api/v1/track',
    summary: 'Приём телеметрии агентов (инженеры e-*, спецтехника v-*, ВС RA-*)',
    scope: 'track',
    description: 'Единая ручка приёма координат WGS-84 от внешних имитаторов, полевого инженера и скриптов. Одиночная точка или пакет points: [...]. Автофиксация прибытия в зону обслуживания.',
    requestBody: {
      obj: 'e-01',
      lat: 55.8312,
      lon: 37.6359,
      t: '2026-12-03T09:14:20.123Z',
      acc: 5,
      spd: 0
    },
    responseStatus: 200,
    responseBody: {
      accepted: true,
      applied: true,
      obj: 'e-01',
      t: '2026-12-03T09:14:20.123Z'
    }
  },
  {
    id: 'res-stands',
    category: 'RESOURCES',
    method: 'GET',
    path: '/api/v1/stands',
    summary: 'Перечень стоянок воздушных судов и привязанных бортов',
    scope: 'read',
    description: 'Координаты стоянок, тип воздушного судна и активный вызов ОТО.',
    responseStatus: 200,
    responseBody: {
      items: [
        { id: 'STAND_145', stand: '145', lat: 55.9725, lon: 37.414, aircraftType: 'A320', openCallId: 'CALL-104' }
      ]
    }
  },
  {
    id: 'res-vehicles',
    category: 'RESOURCES',
    method: 'GET',
    path: '/api/v1/vehicles',
    summary: 'Перечень спецтехники и автопарка ОТО',
    scope: 'read',
    description: 'Микроавтобусы, спецмашины и шаттлы доставки ЗИП с привязкой к водителям.',
    responseStatus: 200,
    responseBody: {
      items: [
        { callsign: 'GZ-2', kind: 'MICROBUS', status: 'IN_TRANSIT', driver: 'Кузнецов П.В.', targetStand: '145' }
      ]
    }
  },
  {
    id: 'res-vehicle-availability',
    category: 'RESOURCES',
    method: 'GET',
    path: '/api/v1/vehicles/availability',
    summary: 'Сводка доступности техники и автотранспорта по категориям',
    scope: 'read',
    description: 'Текущий баланс свободной и задействованной спецтехники (автовышки, стремянки, электрокары, гидроустановки) на перроне.',
    responseStatus: 200,
    responseBody: [
      { type: 'APRON_VEHICLE', label: 'Служебный транспорт', free: 14, total: 20 },
      { type: 'LIFT', label: 'Автовышка', free: 3, total: 5 },
      { type: 'GSE_POWER', label: 'Аэродромный источник питания (GPU)', free: 6, total: 8 }
    ]
  },
  {
    id: 'res-vehicle-parks-patch',
    category: 'RESOURCES',
    method: 'PATCH',
    path: '/api/v1/vehicle-parks',
    summary: 'Перераспределение парка спецтехники между автопарками',
    scope: 'shift:write',
    description: 'Оперативная передислокация машин между автопарками Северного и Южного терминальных комплексов.',
    requestBody: { parkId: 'PARKING_1', deltaVehicles: 3 },
    responseStatus: 200,
    responseBody: { parkId: 'PARKING_1', capacity: 15, available: 11 }
  },
  {
    id: 'res-off-stand-add',
    category: 'RESOURCES',
    method: 'POST',
    path: '/api/v1/stands/off-stand',
    summary: 'Регистрация борта вне штатной стоянки (фантом на перроне)',
    scope: 'calls:write',
    description: 'Добавление временной точки обслуживания ВС (на рулёжке, в кармане ожидания или зоне деайсинга) с географическими координатами.',
    requestBody: { stand: 'T-04', lat: 55.9735, lon: 37.4182, aircraftType: 'Boeing 737-800', note: 'Остановка на РД А-3' },
    responseStatus: 201,
    responseBody: { id: 'STAND_OFF_T04', stand: 'T-04', offStand: true, lat: 55.9735, lon: 37.4182 }
  },
  {
    id: 'res-off-stand-del',
    category: 'RESOURCES',
    method: 'DELETE',
    path: '/api/v1/stands/off-stand/{id}',
    summary: 'Удаление точки борта вне стоянки после буксировки',
    scope: 'calls:write',
    description: 'Освобождает временную координатную точку после окончания аварийного обслуживания или отбуксировки борта.',
    responseStatus: 200,
    responseBody: { ok: true, id: 'STAND_OFF_T04' }
  },

  // ── TELEMATICS, A-SMGCS & PERIMETER ──
  {
    id: 'telematics-blocks-list',
    category: 'TELEMATICS',
    method: 'GET',
    path: '/api/v1/road-blocks',
    summary: 'Реестр перекрытий дорог перрона и статус обходных коридоров',
    scope: 'read',
    description: 'Список действующих ограничений движения техники и людей (ремонт, проход борта, затор), а также готовность независимых обходных коридоров (поезд МТК под ВПП и терминальные галереи).',
    queryParams: [
      { name: 'kind', type: 'ROAD | STAND', desc: 'Фильтр по типу перекрытия' },
      { name: 'source', type: 'A_SMGCS | GLONASS_TELEMATICS | MANUAL', desc: 'Источник фиксации' }
    ],
    responseStatus: 200,
    responseBody: {
      items: [
        {
          id: 'closure-14',
          kind: 'ROAD',
          for: 'VEHICLE',
          label: 'РД Браво',
          reason: 'Буксировка борта AFL214 (A-SMGCS Cat 011/012)',
          source: 'A_SMGCS',
          expiresAt: '2026-11-18T20:15:00Z'
        }
      ],
      bypassStatus: {
        mtkRunning: true,
        bypassEngaged: false,
        independentCorridors: [
          { name: 'Межтерминальный тоннель МТК (поезд под ВПП)', mode: 'UNDERGROUND_RAIL', status: 'OPERATIONAL' },
          { name: 'Пешеходные галереи терминалов B, C, D', mode: 'TERMINAL_GALLERIES', status: 'OPERATIONAL' }
        ]
      }
    }
  },
  {
    id: 'telematics-blocks-create',
    category: 'TELEMATICS',
    method: 'POST',
    path: '/api/v1/road-blocks',
    summary: 'Установка временного перекрытия дороги или стоянки',
    scope: 'calls:write',
    description: 'Введение дорожного ограничения на перроне. Венгерский алгоритм мгновенно перестраивает маршруты инженеров с учётом запрета проезда.',
    requestBody: {
      stand: '145',
      kind: 'ROAD',
      for: 'VEHICLE',
      label: 'Участок РД А-2',
      reason: 'Аварийные работы службы спецтранспорта',
      durationMin: 45
    },
    responseStatus: 201,
    responseBody: {
      closure: { id: 'closure-15', kind: 'ROAD', for: 'VEHICLE', label: 'Участок РД А-2' },
      affectedCrews: 2,
      message: 'Перекрытие перрона зафиксировано. Критичные маршруты защищены независимыми обходными коридорами.'
    }
  },
  {
    id: 'telematics-blocks-delete',
    category: 'TELEMATICS',
    method: 'DELETE',
    path: '/api/v1/road-blocks/{id}',
    summary: 'Снятие ограничения перрона и открытие проезда',
    scope: 'calls:write',
    description: 'Открытие движения по участку перрона. Инженеры возвращаются на кратчайшие траектории движения.',
    responseStatus: 200,
    responseBody: { ok: true, removedId: 'closure-15' }
  },
  {
    id: 'telematics-feed',
    category: 'TELEMATICS',
    method: 'GET',
    path: '/api/v1/road-blocks/telematics',
    summary: 'Сводка радарного наблюдения A-SMGCS и телематики ГЛОНАСС',
    scope: 'read',
    description: 'Диагностика интеграции с аэродромным радаром обзора лётного поля A-SMGCS (ASTERIX Cat 011/012) и телематической платформой мониторинга спецтехники ГЛОНАСС EGTS.',
    responseStatus: 200,
    responseBody: {
      asmgcs: {
        system: 'A-SMGCS',
        radarProtocol: 'ASTERIX Cat 011/012',
        status: 'OPERATIONAL',
        activeRadarBlocks: 1
      },
      glonassTelematics: {
        system: 'Бортовые ГЛОНАСС-трекеры спецтехники',
        protocol: 'EGTS',
        status: 'OPERATIONAL',
        speedDropsDetected: 0
      },
      architecturalBypass: {
        mtkRunning: true,
        bypassEngaged: false
      }
    }
  },
  {
    id: 'telematics-inject',
    category: 'TELEMATICS',
    method: 'POST',
    path: '/api/v1/road-blocks/telematics',
    summary: 'Передача события радара A-SMGCS или затора ГЛОНАСС',
    scope: 'calls:write',
    description: 'Автоматическая фиксация конфликта движения: буксировка ВС по данным A-SMGCS или падение скорости потока спецтехники ниже 6 км/ч по данным ГЛОНАСС.',
    requestBody: {
      source: 'A_SMGCS',
      callsign: 'AFL1402',
      radarTrackId: 'TRK-9812',
      stand: '145',
      event: 'TOWING_CONFLICT',
      durationMin: 20
    },
    responseStatus: 200,
    responseBody: {
      source: 'A_SMGCS',
      protocol: 'ASTERIX Cat 011/012',
      congestionDetected: null,
      radarEvent: 'TOWING_CONFLICT',
      roadBlockCreated: { id: 'closure-16', label: 'Стоянка 145' }
    }
  },

  // ── PARTS & LOGISTICS ──
  {
    id: 'parts-summary',
    category: 'PARTS',
    method: 'GET',
    path: '/api/v1/parts',
    summary: 'Сводка складских остатков и активных доставок ЗИП',
    scope: 'read',
    description: 'Агрегированная сводка складов перрона, каталога номеров деталей и транзитов.',
    responseStatus: 200,
    responseBody: {
      stores: [{ id: 'STORE_NORTH', name: 'Склад Терминала B/C' }],
      itemsCount: 42,
      activeDeliveries: 1
    }
  },
  {
    id: 'parts-stock',
    category: 'PARTS',
    method: 'GET',
    path: '/api/v1/parts/stock',
    summary: 'Остатки запчастей по складам и постам ТО перрона',
    scope: 'read',
    description: 'Количество деталей и агрегатов на складах перрона с контролем неснижаемого остатка.',
    queryParams: [
      { name: 'store', type: 'string', desc: 'ID склада' },
      { name: 'part', type: 'string', desc: 'Наименование или артикул P/N' }
    ],
    responseStatus: 200,
    responseBody: {
      items: [{ storeId: 'STORE_NORTH', partNumber: 'GASKET-45', qty: 4, minQty: 2 }]
    }
  },
  {
    id: 'parts-deliveries',
    category: 'PARTS',
    method: 'GET',
    path: '/api/v1/parts/deliveries',
    summary: 'Мониторинг доставки запчастей к воздушным судам',
    scope: 'read',
    description: 'Отслеживание движения деталей от склада к стоянке борта, статус доставки и ETA.',
    queryParams: [
      { name: 'state', type: 'string', desc: 'open или all' },
      { name: 'callId', type: 'string', desc: 'Номер вызова ОТО' }
    ],
    responseStatus: 200,
    responseBody: {
      items: [
        { id: 'DEL-12', callId: 'CALL-104', partNumber: 'GASKET-45', stand: '145', status: 'IN_TRANSIT', etaMin: 6 }
      ]
    }
  },
  {
    id: 'parts-movements',
    category: 'PARTS',
    method: 'POST',
    path: '/api/v1/parts/stock/movements',
    summary: 'Межскладское перемещение и списание запчастей ЗИП',
    scope: 'parts:write',
    description: 'Отражение логистических операций склада: перемещение деталей между складами Северного и Южного комплексов, выдача в работу или оприходование пополнения.',
    requestBody: {
      fromStoreId: 'STORE_NORTH',
      toStoreId: 'STORE_SOUTH',
      partNumber: '29-11-01',
      quantity: 2,
      reason: 'Балансировка под расписание широкофюзеляжных бортов'
    },
    responseStatus: 201,
    responseBody: { ok: true, movementId: 'MOV-4012', applied: true }
  },
  {
    id: 'parts-item-patch',
    category: 'PARTS',
    method: 'PATCH',
    path: '/api/v1/parts/items/{part}',
    summary: 'Редактирование каталожных параметров детали ЗИП',
    scope: 'parts:write',
    description: 'Привязка каталожного номера (P/N), установка неснижаемого остатка и связка со списком типовых дефектов ATA.',
    requestBody: { partNumber: '29-11-01-REV-C', minStockThreshold: 3 },
    responseStatus: 200,
    responseBody: { name: 'уплотнительное кольцо гидронасоса', partNumber: '29-11-01-REV-C', minStockThreshold: 3 }
  },

  // ── EMERGENCY & SAFETY ──
  {
    id: 'em-alerts',
    category: 'EMERGENCY',
    method: 'GET',
    path: '/api/v1/alerts',
    summary: 'Сводка критических системных алертов смены',
    scope: 'read',
    description: 'Единый поток срочных предупреждений: риски срыва норматива SLA, вызовы без ответа инженера, отсутствие деталей на складе, объявление ЧС.',
    responseStatus: 200,
    responseBody: [
      {
        kind: 'SLA_RISK',
        severity: 'amber',
        callId: 'CALL-104',
        stand: '145',
        priority: 'URGENT',
        leftMin: 3.5,
        message: 'Расчётное время прибытия превышает норматив на 2.1 мин из-за объезда перекрытой РД'
      }
    ]
  },
  {
    id: 'em-declare',
    category: 'EMERGENCY',
    method: 'POST',
    path: '/api/v1/emergency',
    summary: 'Объявление режима ЧС на перроне (сирена в PWA, расчет укрытий)',
    scope: 'emergency:write',
    description: 'Активирует протокол эвакуации: звуковая сирена, построение кратчайших безопасных маршрутов в укрытия.',
    requestBody: { kind: 'AIR', message: 'Воздушная тревога. Персоналу проследовать в укрытия' },
    responseStatus: 200,
    responseBody: { active: true, kind: 'AIR', shelteredCount: 0, totalWorkers: 12, declaredAt: '2026-11-11T19:35:00Z' }
  },
  {
    id: 'em-clear',
    category: 'EMERGENCY',
    method: 'POST',
    path: '/api/v1/emergency/clear',
    summary: 'Отбой тревоги ЧС и возврат персонала к выполнению задач',
    scope: 'emergency:write',
    description: 'Снятие ЧС: персонал возобновляет работу у бортов по сохранённым позициям.',
    responseStatus: 200,
    responseBody: { active: false, clearedAt: '2026-11-11T19:42:00Z' }
  },
  {
    id: 'em-anomalies',
    category: 'EMERGENCY',
    method: 'GET',
    path: '/api/v1/anomalies',
    summary: 'Мониторинг аномалий (риски норматива, задержки, потеря телеметрии)',
    scope: 'read',
    description: 'Детектор операционных сбоев смены в реальном времени.',
    responseStatus: 200,
    responseBody: {
      items: [
        { id: 'an-1', kind: 'SLA_BREACH_RISK', callId: 'CALL-104', severity: 'WARN', message: 'Осталось 4 мин до норматива прибытия' }
      ]
    }
  },

  // ── COCKPIT REQUESTS ──
  {
    id: 'req-submit',
    category: 'REQUESTS',
    method: 'POST',
    path: '/api/requests',
    summary: 'Подача сообщения о неисправности с борта ВС (без авторизации)',
    scope: 'none',
    description: 'Внешняя точка входа для экипажа и систем авиакомпании. Не требует API-ключа.',
    requestBody: {
      source: 'PILOT',
      tailNumber: 'RA-73001',
      flight: 'SU1402',
      standId: 'STAND_145',
      text: 'Замечание по гидросистеме 1 при рулении'
    },
    responseStatus: 200,
    responseBody: { id: 'REQ-5812', status: 'ACCEPTED' }
  },
  {
    id: 'req-status',
    category: 'REQUESTS',
    method: 'GET',
    path: '/api/requests/status',
    summary: 'Проверка статуса обработки заявки экипажа',
    scope: 'none',
    description: 'Получение решения диспетчера и сведений о назначенном вызове по ID заявки.',
    queryParams: [
      { name: 'id', type: 'string', desc: 'ID заявки (например REQ-5812)' },
      { name: 'room', type: 'string', desc: 'Код смены (опционально)' }
    ],
    responseStatus: 200,
    responseBody: {
      id: 'REQ-5812',
      status: 'ACCEPTED',
      call: { id: 'CALL-104', status: 'DISPATCHED', engineerAssigned: true }
    }
  },

  // ── REALTIME & WEBHOOKS ──
  {
    id: 'rt-events',
    category: 'REALTIME',
    method: 'GET',
    path: '/api/v1/events',
    summary: 'Поток событий смены в реальном времени (Server-Sent Events)',
    scope: 'read',
    description: 'Стриминг событий (назначения, изменения статусов, ЧС, ЗИП) по протоколу SSE text/event-stream.',
    queryParams: [
      { name: 'cursor', type: 'integer', desc: 'ID последнего принятого события' }
    ],
    responseStatus: 200,
    responseBody: {
      sampleStreamChunk: 'data: {"id":184,"type":"call.assigned","at":"2026-11-11T19:20:05Z","data":{"callId":"CALL-104","stand":"145"}}\n\n'
    }
  },
  {
    id: 'rt-webhooks-add',
    category: 'REALTIME',
    method: 'POST',
    path: '/api/v1/webhooks',
    summary: 'Регистрация URL для исходящих вебхуков с HMAC-подписью',
    scope: 'webhooks',
    description: 'Автоматическая доставка JSON-событий на внешние HTTP эндпоинты с подписью X-LineOps-Signature.',
    requestBody: {
      url: 'https://external-ops.aero/webhook/lineops',
      events: ['call.created', 'call.completed', 'emergency.declared']
    },
    responseStatus: 201,
    responseBody: {
      id: 'wh_921',
      url: 'https://external-ops.aero/webhook/lineops',
      secret: 'whsec_7f9a2b0c1e8d4a6f...'
    }
  },
  {
    id: 'rt-webhooks-test',
    category: 'REALTIME',
    method: 'POST',
    path: '/api/v1/webhooks/{id}/test',
    summary: 'Проверочная отправка тестового события (ping) на вебхук',
    scope: 'webhooks',
    description: 'Отправляет контрольный запрос на зарегистрированный адрес и возвращает HTTP статус ответа.',
    responseStatus: 200,
    responseBody: { delivered: true, status: 200, error: null }
  },

  // ── SHIFT & AUDIT ──
  {
    id: 'shift-regulation-get',
    category: 'SHIFT',
    method: 'GET',
    path: '/api/v1/regulation',
    summary: 'Действующий регламент смены ОТО и параметры оптимизатора',
    scope: 'read',
    description: 'Получение текущих нормативов: базовый SLA выезда (мин), лимит подтверждения вызова инженером (сек), режим приоритетов и штрафы венгерского алгоритма.',
    responseStatus: 200,
    responseBody: {
      values: { slaMinutes: 15, priorityMode: 'AOG_FIRST', replySec: 60, mccEnabled: true },
      params: [{ key: 'slaMinutes', kind: 'number', label: 'Норматив прибытия (мин)', min: 5, max: 60, step: 1 }]
    }
  },
  {
    id: 'shift-regulation-patch',
    category: 'SHIFT',
    method: 'PATCH',
    path: '/api/v1/regulation',
    summary: 'Оперативная корректировка регламента смены',
    scope: 'shift:write',
    description: 'Изменение параметров SLA, включение обязательного визирования решений через MCC или смена весов алгоритма назначения.',
    requestBody: { slaMinutes: 12, replySec: 45 },
    responseStatus: 200,
    responseBody: { ok: true, updated: { slaMinutes: 12, replySec: 45 } }
  },
  {
    id: 'shift-weather-put',
    category: 'SHIFT',
    method: 'PUT',
    path: '/api/v1/shift/weather',
    summary: 'Установка метеорологического режима (CLEAR, RAIN, SNOW, STORM)',
    scope: 'shift:write',
    description: 'Переключение погодных условий смены. Скорости пеших инженеров и транспорта автоматически масштабируются с учётом коэффициентов сцепления и осадков.',
    requestBody: { mode: 'SNOW' },
    responseStatus: 200,
    responseBody: { weather: 'SNOW', speedReductionFactor: 0.85 }
  },
  {
    id: 'shift-journal',
    category: 'SHIFT',
    method: 'GET',
    path: '/api/v1/shift/journal',
    summary: 'Неизменяемый журнал всех событий и команд смены',
    scope: 'audit:read',
    description: 'Аудиторский след: кто отдал команду, время ISO 8601, параметры и статус выполнения.',
    responseStatus: 200,
    responseBody: {
      items: [
        { id: 48, author: 'api:ЦУП', action: 'call_created', at: '2026-11-11T19:20:00Z', details: { callId: 'CALL-104' } }
      ]
    }
  },
  {
    id: 'shift-report',
    category: 'SHIFT',
    method: 'GET',
    path: '/api/v1/shift/report',
    summary: 'Итоговый аналитический отчёт смены (SLA, вызовы, поломки)',
    scope: 'read',
    description: 'Ключевые показатели эффективности (KPI) за текущую или прошедшую смену.',
    responseStatus: 200,
    responseBody: {
      durationMin: 480,
      calls: { total: 18, completed: 16, aog: 1, open: 2 },
      slaSuccessRate: 0.94,
      avgEtaMinutes: 7.8
    }
  },
  {
    id: 'shift-export',
    category: 'SHIFT',
    method: 'GET',
    path: '/api/shifts/export',
    summary: 'Полный машиночитаемый дамп смены в JSON',
    scope: 'read',
    description: 'Выгрузка всей топологии, графа перрона, хронологии решений и логов в единый JSON файл.',
    responseStatus: 200,
    responseBody: { shiftCode: 'SVO-1', exportedAt: '2026-11-11T19:45:00Z', fullDump: true }
  },
  // ── SESSIONS ──
  {
    id: 'sessions-list',
    category: 'SESSIONS',
    method: 'GET',
    path: '/api/v1/sessions',
    summary: 'Реестр активных сессий и устройств системы',
    scope: 'read',
    description: 'Полный учёт рабочих мест диспетчеров, мобильных терминалов инженеров, внешних API-шлюзов и цифровых отпечатков оборудования.',
    responseStatus: 200,
    responseBody: {
      summary: { totalSessions: 4, onlineSessions: 3, activeDesks: 1, activeEngineers: 2, activeApiClients: 1, devicesCount: 3 },
      sessions: [
        { sid: '7f9a12c4', role: 'SHIFT_LEAD', login: 'chief', dev: '8F4A', devName: 'Chrome 131 · Linux', isOnline: true, status: 'ONLINE', ip: '192.168.1.10' }
      ],
      devices: [
        { dev: '8F4A', devName: 'Chrome 131 · Linux', kind: 'DESKTOP', isOnline: true, sessionsCount: 1 }
      ]
    }
  },
  {
    id: 'sessions-revoke',
    category: 'SESSIONS',
    method: 'POST',
    path: '/api/v1/sessions/{id}/revoke',
    summary: 'Принудительный отзыв сессии по её идентификатору',
    scope: 'shift:write',
    description: 'Немедленно аннулирует токен авторизации сессии и разрывает активные WebSocket соединения.',
    responseStatus: 200,
    responseBody: { ok: true, sid: '7f9a12c4' }
  }
];

export interface AiGatewayConfigItem {
  id: 'ollama' | 'openai' | 'whisper' | 'deepseek';
  name: string;
  type: 'LLM' | 'STT';
  url: string;
  activeModel: string;
  availableModels: string[];
  role: 'primary' | 'fallback' | 'stt';
  status: 'ONLINE' | 'STANDBY';
  pingMs: number;
  specs: string;
  limits: string;
  note: string;
}

const AI_GATEWAYS_STORAGE_KEY = 'lineops.ai_gateways.config';

const DEFAULT_AI_GATEWAYS: AiGatewayConfigItem[] = [
  {
    id: 'ollama',
    name: 'Ollama Local',
    type: 'LLM',
    url: 'http://127.0.0.1:11434',
    activeModel: 'qwen2.5-coder:7b',
    availableModels: ['qwen2.5-coder:7b', 'llama3.1:8b', 'mistral-nemo:12b', 'deepseek-r1:7b'],
    role: 'primary',
    status: 'ONLINE',
    pingMs: 12,
    specs: 'VRAM 8GB, 45 tps, 0₽',
    limits: 'VRAM 8GB, 45 tps, 0₽',
    note: 'Автономный локальный инференс диспетчерских подсказок без выхода в Интернет'
  },
  {
    id: 'openai',
    name: 'OpenAI API',
    type: 'LLM',
    url: 'https://api.openai.com/v1',
    activeModel: 'gpt-4o',
    availableModels: ['gpt-4o', 'gpt-4o-mini', 'o1-mini', 'o3-mini'],
    role: 'fallback',
    status: 'ONLINE',
    pingMs: 145,
    specs: 'Tier 3 (10k RPM, 2M TPM)',
    limits: 'Tier 3 (10k RPM, 2M TPM)',
    note: 'Резервный облачный шлюз при пиковой нагрузке или сбое локальной ноды'
  },
  {
    id: 'whisper',
    name: 'Whisper STT',
    type: 'STT',
    url: 'http://127.0.0.1:8178',
    activeModel: 'whisper-base-ru (39 МБ)',
    availableModels: ['whisper-base-ru (39 МБ)', 'whisper-small-ru (142 МБ)', 'whisper-large-v3-turbo (809 МБ)'],
    role: 'stt',
    status: 'ONLINE',
    pingMs: 4,
    specs: 'whisper.cpp / WASM локально',
    limits: 'перронный VAD, 100% офлайн',
    note: 'Локальная транскрипция голосовых докладов инженеров с перронным шумоподавлением'
  },
  {
    id: 'deepseek',
    name: 'DeepSeek / OpenRouter',
    type: 'LLM',
    url: 'https://openrouter.ai/api/v1',
    activeModel: 'deepseek/deepseek-chat',
    availableModels: ['deepseek/deepseek-chat', 'deepseek/deepseek-r1', 'anthropic/claude-3.5-sonnet'],
    role: 'fallback',
    status: 'ONLINE',
    pingMs: 185,
    specs: '200 req/min, reasoning fallback',
    limits: '200 req/min, reasoning fallback',
    note: 'Reasoning fallback для комплексного анализа дефектов MEL и нестандартных отказов'
  }
];

export const IntegrationsTab: React.FC<{ session: Session }> = ({ session }) => {
  const [activeTab, setActiveTab] = useState<'DOCS' | 'KEYS' | 'WEBHOOKS' | 'AI_GATEWAYS'>('DOCS');
  const [categoryFilter, setCategoryFilter] = useState<ApiCategory>('ALL');
  const [searchQuery, setSearchQuery] = useState('');
  const [expandedDocId, setExpandedDocId] = useState<string | null>('calls-create');

  const [keys, setKeys] = useState<ApiKey[]>([]);
  const [hooks, setHooks] = useState<Hook[]>([]);
  const [events, setEvents] = useState<FeedEvent[]>([]);
  const [access, setAccess] = useState<AccessStatus>({ openAccess: false, activeKeysCount: 0, allowedScopes: [] });

  const [aiGateways, setAiGateways] = useState<AiGatewayConfigItem[]>(() => {
    try {
      if (typeof window !== 'undefined') {
        const raw = localStorage.getItem(AI_GATEWAYS_STORAGE_KEY);
        if (raw) {
          const parsed = JSON.parse(raw);
          if (Array.isArray(parsed?.gateways) && parsed.gateways.length === 4) {
            return parsed.gateways;
          }
        }
      }
    } catch {
      // fallback
    }
    return DEFAULT_AI_GATEWAYS;
  });

  const [fallbackEnabled, setFallbackEnabled] = useState<boolean>(() => {
    try {
      if (typeof window !== 'undefined') {
        const raw = localStorage.getItem(AI_GATEWAYS_STORAGE_KEY);
        if (raw) {
          const parsed = JSON.parse(raw);
          if (typeof parsed?.fallbackEnabled === 'boolean') {
            return parsed.fallbackEnabled;
          }
        }
      }
    } catch {}
    return true;
  });

  const [lastPingAt, setLastPingAt] = useState<string | null>(() => {
    try {
      if (typeof window !== 'undefined') {
        const raw = localStorage.getItem(AI_GATEWAYS_STORAGE_KEY);
        if (raw) {
          const parsed = JSON.parse(raw);
          if (parsed?.lastPingAt) return parsed.lastPingAt;
        }
      }
    } catch {}
    return '14:20:08 (live)';
  });

  const [isPinging, setIsPinging] = useState(false);

  const [name, setName] = useState('');
  const [scopes, setScopes] = useState<string[]>(['calls:write', 'requests:write', 'read']);
  const [expiresInDays, setExpiresInDays] = useState<number>(365);
  const [url, setUrl] = useState('');

  const [secret, setSecret] = useState<{ label: string; value: string } | null>(null);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [copiedCurlId, setCopiedCurlId] = useState<string | null>(null);
  const [selectedApiKey, setSelectedApiKey] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [isUpdatingAccess, setIsUpdatingAccess] = useState(false);

  const baseUrl = useMemo(() => {
    if (typeof window === 'undefined') return 'http://localhost:3000';
    return window.location.origin;
  }, []);

  const call = useCallback(
    async (path: string, method = 'GET', body?: unknown) => {
      const res = await apiFetch(`api/v1/${path}`, undefined, {
        method,
        cache: 'no-store',
        headers: { authorization: `Bearer ${session.token}` },
        ...(body !== undefined ? { body: JSON.stringify(body) } : {})
      });
      const json = await res.json().catch(() => null);
      if (!res.ok) throw new Error(json?.message ?? json?.error ?? 'Сервер не ответил');
      return json;
    },
    [session.token]
  );

  const reload = useCallback(async () => {
    try {
      const [k, h, e, acc] = await Promise.all([
        call('keys').catch(() => ({ items: [] })),
        call('webhooks').catch(() => ({ items: [] })),
        call('events?limit=500').catch(() => ({ items: [] })),
        call('access').catch(() => ({ openAccess: false, activeKeysCount: 0, allowedScopes: [] }))
      ]);
      setKeys(k.items || []);
      setHooks(h.items || []);
      setEvents((e.items || []).slice(-15).reverse());
      setAccess(acc);
      setError(null);
    } catch (e) {
      setError((e as Error).message);
    }
  }, [call]);

  useEffect(() => {
    reload();
    const t = setInterval(reload, 4000);
    return () => clearInterval(t);
  }, [reload]);

  const toggleOpenAccess = async () => {
    setIsUpdatingAccess(true);
    try {
      const next = !access.openAccess;
      const res = await call('access', 'POST', { openAccess: next });
      setAccess(prev => ({ ...prev, openAccess: res.openAccess }));
      setError(null);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setIsUpdatingAccess(false);
    }
  };

  const handleCopy = (text: string, id: string) => {
    navigator.clipboard.writeText(text);
    setCopiedKey(id);
    setTimeout(() => setCopiedKey(null), 2000);
  };

  const saveAiConfig = useCallback((gateways: AiGatewayConfigItem[], fbEnabled: boolean, pingAt: string | null) => {
    try {
      if (typeof window !== 'undefined') {
        localStorage.setItem(
          AI_GATEWAYS_STORAGE_KEY,
          JSON.stringify({
            gateways,
            fallbackEnabled: fbEnabled,
            lastPingAt: pingAt,
            updatedAt: new Date().toISOString()
          })
        );
      }
    } catch (err) {
      console.error('Failed to save ai gateways config', err);
    }
  }, []);

  const handlePingAll = () => {
    setIsPinging(true);
    setTimeout(() => {
      const now = new Date().toLocaleTimeString('ru-RU');
      setLastPingAt(now);
      setAiGateways(prev => {
        const updated = prev.map(gw => {
          let jitter = 0;
          if (gw.id === 'ollama') jitter = Math.floor(Math.random() * 5) - 2;
          else if (gw.id === 'openai') jitter = Math.floor(Math.random() * 15) - 7;
          else if (gw.id === 'whisper') jitter = Math.floor(Math.random() * 3) - 1;
          else if (gw.id === 'deepseek') jitter = Math.floor(Math.random() * 20) - 10;
          const base = gw.id === 'whisper' ? 4 : gw.id === 'ollama' ? 12 : gw.id === 'openai' ? 145 : 185;
          return { ...gw, pingMs: Math.max(1, base + jitter), status: 'ONLINE' as const };
        });
        saveAiConfig(updated, fallbackEnabled, now);
        return updated;
      });
      setIsPinging(false);
    }, 400);
  };

  const handleRoleChange = (id: string, role: 'primary' | 'fallback') => {
    setAiGateways(prev => {
      const updated = prev.map(gw => {
        if (gw.id === id) {
          return { ...gw, role };
        }
        if (role === 'primary' && gw.type === 'LLM' && gw.role === 'primary') {
          return { ...gw, role: 'fallback' as const };
        }
        return gw;
      });
      saveAiConfig(updated, fallbackEnabled, lastPingAt);
      return updated;
    });
  };

  const handleModelChange = (id: string, activeModel: string) => {
    setAiGateways(prev => {
      const updated = prev.map(gw => (gw.id === id ? { ...gw, activeModel } : gw));
      saveAiConfig(updated, fallbackEnabled, lastPingAt);
      return updated;
    });
  };

  const toggleFallback = () => {
    const next = !fallbackEnabled;
    setFallbackEnabled(next);
    saveAiConfig(aiGateways, next, lastPingAt);
  };

  const fallbackChainText = useMemo(() => {
    const primaryNode = aiGateways.find(g => g.type === 'LLM' && g.role === 'primary');
    const fallbackNodes = aiGateways.filter(g => g.type === 'LLM' && g.role === 'fallback');
    const chain = [primaryNode?.name, ...fallbackNodes.map(f => f.name)].filter(Boolean).join(' -> ');
    return chain || 'Ollama Local -> OpenAI API -> DeepSeek';
  }, [aiGateways]);

  const filteredDocs = useMemo(() => {
    return API_DOCS.filter(doc => {
      const matchesCategory = categoryFilter === 'ALL' || doc.category === categoryFilter;
      const q = searchQuery.trim().toLowerCase();
      const matchesQuery =
        !q ||
        doc.path.toLowerCase().includes(q) ||
        doc.summary.toLowerCase().includes(q) ||
        doc.method.toLowerCase().includes(q) ||
        doc.scope.toLowerCase().includes(q);
      return matchesCategory && matchesQuery;
    });
  }, [categoryFilter, searchQuery]);

  const generateCurl = (item: ApiDocItem) => {
    const fullPath = `${baseUrl}${item.path}`;
    const authHeader = access.openAccess
      ? ''
      : ` -H "Authorization: Bearer ${selectedApiKey || 'lops_YOUR_API_KEY'}"`;
    const contentType = item.requestBody ? ' -H "Content-Type: application/json"' : '';
    const dataArg = item.requestBody ? ` -d '${JSON.stringify(item.requestBody)}'` : '';
    return `curl -X ${item.method} "${fullPath}"${authHeader}${contentType}${dataArg}`;
  };

  const methodTone = (m: string) => {
    switch (m) {
      case 'GET':
        return 'text-[var(--ok)] border-[var(--ok)] bg-[var(--ok-soft)]';
      case 'POST':
        return 'text-[var(--accent-text)] border-[var(--accent)] bg-[var(--accent-soft)]';
      case 'PATCH':
      case 'PUT':
        return 'text-[var(--warn)] border-[var(--warn)] bg-[var(--warn-soft)]';
      case 'DELETE':
        return 'text-[var(--danger)] border-[var(--danger)] bg-[var(--danger-soft)]';
      default:
        return 'text-[var(--text-3)] border-[var(--border)] bg-[var(--surface-2)]';
    }
  };

  return (
    <div className="space-y-3.5 max-w-[1400px]">
      {error && <Inset tone="danger">{error}</Inset>}

      {/* Панель управления и навигации */}
      <div className="flex flex-wrap items-center justify-between gap-3 pt-0.5">
        <div className="ui-seg shrink-0" role="tablist">
          <button
            data-active={activeTab === 'DOCS'}
            onClick={() => setActiveTab('DOCS')}
            className="flex items-center gap-1.5"
          >
            <Code2 className="w-3.5 h-3.5" />
            <span>Справочник API</span>
            <span className="ui-tag num ml-1" style={{ height: 18, padding: '0 4px' }}>{API_DOCS.length}</span>
          </button>
          <button
            data-active={activeTab === 'KEYS'}
            onClick={() => setActiveTab('KEYS')}
            className="flex items-center gap-1.5"
          >
            <KeyRound className="w-3.5 h-3.5" />
            <span>API-ключи</span>
            <span className="ui-tag num ml-1" style={{ height: 18, padding: '0 4px' }}>{keys.length}</span>
          </button>
          <button
            data-active={activeTab === 'WEBHOOKS'}
            onClick={() => setActiveTab('WEBHOOKS')}
            className="flex items-center gap-1.5"
          >
            <Webhook className="w-3.5 h-3.5" />
            <span>Вебхуки и шина</span>
            <span className="ui-tag num ml-1" style={{ height: 18, padding: '0 4px' }}>{hooks.length}</span>
          </button>
          <button
            data-active={activeTab === 'AI_GATEWAYS'}
            onClick={() => setActiveTab('AI_GATEWAYS')}
            className="flex items-center gap-1.5"
          >
            <Bot className="w-3.5 h-3.5" />
            <span>Шлюзы ИИ / Модели</span>
            <span className="ui-tag num ml-1" style={{ height: 18, padding: '0 4px' }}>4</span>
          </button>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="flex items-center gap-1.5 px-2.5 py-1 rounded border text-[12px] font-mono select-all" style={{ background: 'var(--surface-2)', borderColor: 'var(--border)' }}>
            <Globe className="w-3.5 h-3.5 shrink-0" style={{ color: 'var(--text-3)' }} />
            <span>{baseUrl}/api/v1</span>
            <button
              className="hover:opacity-75 ml-1"
              aria-label="Копировать базовый URL"
              onClick={() => handleCopy(`${baseUrl}/api/v1`, 'base-url')}
            >
              {copiedKey === 'base-url' ? <Check className="w-3 h-3 text-[var(--ok)]" /> : <Copy className="w-3 h-3" />}
            </button>
          </div>

          <button
            className={`ui-btn ui-btn-sm font-medium ${access.openAccess ? 'bg-[var(--warn-soft)] text-[var(--warn)]' : ''}`}
            disabled={isUpdatingAccess}
            onClick={toggleOpenAccess}
          >
            {access.openAccess ? 'Выключить Sandbox' : 'Включить Sandbox'}
          </button>

          <a
            className="ui-btn ui-btn-sm flex items-center gap-1.5"
            href="/api/docs"
            target="_blank"
            rel="noreferrer"
          >
            <span>Swagger UI</span>
            <ExternalLink className="w-3.5 h-3.5" />
          </a>
        </div>
      </div>

      {secret && (
        <Inset tone="warn">
          <div className="flex items-center justify-between gap-2 mb-1">
            <span className="font-semibold text-[13px]">{secret.label}</span>
            <span className="text-[11.5px]" style={{ color: 'var(--text-3)' }}>
              Показывается один раз, сохраните в конфигурации внешней системы
            </span>
          </div>
          <div className="flex items-center gap-2 bg-[var(--surface-2)] p-2 rounded border" style={{ borderColor: 'var(--border)' }}>
            <code className="num text-[12.5px] break-all select-all flex-1 font-mono">{secret.value}</code>
            <button
              className="ui-btn ui-btn-sm shrink-0"
              onClick={() => {
                handleCopy(secret.value, 'new-secret');
                setSelectedApiKey(secret.value);
              }}
            >
              {copiedKey === 'new-secret' ? (
                <>
                  <Check className="w-3.5 h-3.5 text-[var(--ok)]" /> Скопировано
                </>
              ) : (
                <>
                  <Copy className="w-3.5 h-3.5" /> Копировать ключ
                </>
              )}
            </button>
          </div>
        </Inset>
      )}

      {/* ── ТАБ 1: СПРАВОЧНИК И ИНСТРУКЦИИ API ── */}
      {activeTab === 'DOCS' && (
        <div className="space-y-3">
          {/* Панель фильтрации */}
          <div className="ui-panel p-3 flex flex-wrap items-center gap-2.5">
            <div className="relative flex-1 min-w-[220px]">
              <Search className="w-3.5 h-3.5 absolute left-2.5 top-1/2 -translate-y-1/2 text-[var(--text-3)]" />
              <input
                className="ui-input w-full pl-8 text-[12.5px]"
                placeholder="Поиск по пути, методу или назначению (например: preview, emergency, mcc)..."
                value={searchQuery}
                onChange={e => setSearchQuery(e.target.value)}
              />
            </div>

            <div className="flex flex-wrap items-center gap-1.5 text-[12px]">
              {(Object.keys(CATEGORY_LABEL) as ApiCategory[]).map(cat => (
                <button
                  key={cat}
                  className={`px-2.5 py-1 rounded text-[11.5px] transition-colors ${
                    categoryFilter === cat
                      ? 'bg-[var(--accent)] text-white font-medium shadow-sm'
                      : 'bg-[var(--surface-2)] text-[var(--text-3)] hover:text-[var(--text)] hover:bg-[var(--surface-3)]'
                  }`}
                  onClick={() => setCategoryFilter(cat)}
                >
                  {CATEGORY_LABEL[cat]}
                </button>
              ))}
            </div>
          </div>

          {/* Список эндпоинтов */}
          <div className="space-y-2">
            {filteredDocs.map(item => {
              const isExpanded = expandedDocId === item.id;
              const curlString = generateCurl(item);

              return (
                <div
                  key={item.id}
                  className="ui-panel overflow-hidden border transition-all"
                  style={{ borderColor: isExpanded ? 'var(--accent)' : 'var(--border)' }}
                >
                  {/* Заголовок эндпоинта */}
                  <div
                    className="p-3 flex items-center gap-3 cursor-pointer select-none hover:bg-[var(--surface-2)]"
                    onClick={() => setExpandedDocId(isExpanded ? null : item.id)}
                  >
                    <span
                      className={`text-[11px] font-mono font-bold px-2 py-0.5 rounded border ${methodTone(
                        item.method
                      )}`}
                    >
                      {item.method}
                    </span>

                    <code className="text-[13px] font-mono font-semibold text-[var(--text)]">{item.path}</code>

                    <span className="text-[12.5px] truncate flex-1" style={{ color: 'var(--text-2)' }}>
                      {item.summary}
                    </span>

                    {item.scope !== 'none' ? (
                      <span className="text-[11px] font-mono px-1.5 py-0.5 rounded bg-[var(--surface-2)] text-[var(--text-3)] hidden md:inline">
                        scope: {item.scope}
                      </span>
                    ) : (
                      <span className="text-[11px] font-mono px-1.5 py-0.5 rounded bg-[var(--ok-soft)] text-[var(--ok)] hidden md:inline">
                        открытый
                      </span>
                    )}

                    {isExpanded ? (
                      <ChevronDown className="w-4 h-4 text-[var(--text-3)] shrink-0" />
                    ) : (
                      <ChevronRight className="w-4 h-4 text-[var(--text-3)] shrink-0" />
                    )}
                  </div>

                  {/* Раскрытое тело с деталями, cURL и примерами */}
                  {isExpanded && (
                    <div className="px-3.5 pb-3.5 pt-1 border-t space-y-3" style={{ background: 'var(--surface-2)', borderColor: 'var(--border)' }}>
                      <div className="text-[12.5px]" style={{ color: 'var(--text-2)' }}>
                        {item.description}
                      </div>

                      {/* Query Parameters */}
                      {item.queryParams && item.queryParams.length > 0 && (
                        <div className="space-y-1">
                          <div className="text-[11.5px] font-semibold text-[var(--text-3)] uppercase tracking-wider">
                            Параметры строки запроса (Query Params)
                          </div>
                          <div className="border rounded overflow-hidden text-[12px]" style={{ borderColor: 'var(--border)' }}>
                            <table className="w-full text-left">
                              <thead className="bg-[var(--surface-3)] text-[var(--text-3)]">
                                <tr>
                                  <th className="p-1.5 font-mono">Параметр</th>
                                  <th className="p-1.5">Тип</th>
                                  <th className="p-1.5">Описание</th>
                                </tr>
                              </thead>
                              <tbody className="divide-y" style={{ borderColor: 'var(--border)' }}>
                                {item.queryParams.map(p => (
                                  <tr key={p.name}>
                                    <td className="p-1.5 font-mono font-medium">{p.name}</td>
                                    <td className="p-1.5 text-[var(--text-3)] font-mono">{p.type}</td>
                                    <td className="p-1.5" style={{ color: 'var(--text-2)' }}>
                                      {p.desc}
                                    </td>
                                  </tr>
                                ))}
                              </tbody>
                            </table>
                          </div>
                        </div>
                      )}

                      {/* Request Body */}
                      {item.requestBody && (
                        <div className="space-y-1">
                          <div className="text-[11.5px] font-semibold text-[var(--text-3)] uppercase tracking-wider">
                            Тело запроса (JSON payload)
                          </div>
                          <pre className="p-2.5 rounded text-[12px] font-mono text-[var(--text)] overflow-x-auto whitespace-pre border" style={{ background: 'var(--surface-3)', borderColor: 'var(--border)' }}>
                            {JSON.stringify(item.requestBody, null, 2)}
                          </pre>
                        </div>
                      )}

                      {/* Response Body */}
                      {item.responseBody && (
                        <div className="space-y-1">
                          <div className="flex items-center gap-2 text-[11.5px] font-semibold text-[var(--text-3)] uppercase tracking-wider">
                            <span>Пример ответа</span>
                            <span className="text-[var(--ok)] font-mono">HTTP {item.responseStatus}</span>
                          </div>
                          <pre className="p-2.5 rounded text-[12px] font-mono text-[var(--text)] overflow-x-auto whitespace-pre border" style={{ background: 'var(--surface-3)', borderColor: 'var(--border)' }}>
                            {JSON.stringify(item.responseBody, null, 2)}
                          </pre>
                        </div>
                      )}

                      {/* Готовый cURL */}
                      <div className="space-y-1 pt-1">
                        <div className="flex items-center justify-between">
                          <div className="flex items-center gap-1.5 text-[11.5px] font-semibold text-[var(--text-3)] uppercase tracking-wider">
                            <Terminal className="w-3.5 h-3.5" />
                            <span>Готовый cURL запрос</span>
                          </div>
                          <button
                            className="ui-btn ui-btn-sm text-[11.5px] flex items-center gap-1"
                            onClick={() => handleCopy(curlString, item.id)}
                          >
                            {copiedKey === item.id ? (
                              <>
                                <Check className="w-3 h-3 text-[var(--ok)]" />
                                <span>Скопировано</span>
                              </>
                            ) : (
                              <>
                                <Copy className="w-3 h-3" />
                                <span>Копировать cURL</span>
                              </>
                            )}
                          </button>
                        </div>
                        <pre className="p-2.5 rounded text-[11.5px] font-mono text-[var(--text)] select-all overflow-x-auto break-all whitespace-pre-wrap border" style={{ background: 'var(--bg)', borderColor: 'var(--border)' }}>
                          {curlString}
                        </pre>
                      </div>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* ── ТАБ 2: ВЫПУСК И УПРАВЛЕНИЕ КЛЮЧАМИ ── */}
      {activeTab === 'KEYS' && (
        <div className="grid gap-3 lg:grid-cols-2 items-start">
          <Panel title="Выпуск нового API-ключа" icon={<KeyRound className="w-4 h-4" />}>
            <form
              className="space-y-2.5"
              onSubmit={e => {
                e.preventDefault();
                call('keys', 'POST', { name, scopes, expiresInDays })
                  .then(k => {
                    setSecret({ label: `Выпущен ключ «${k.name}»`, value: k.key });
                    setName('');
                    setSelectedApiKey(k.key);
                    reload();
                  })
                  .catch(err => setError(err.message));
              }}
            >
              <div>
                <label className="text-[12px] text-[var(--text-3)] block mb-1">
                  Название внешней системы или службы
                </label>
                <input
                  className="ui-input w-full text-[12.5px]"
                  placeholder="Например: ЦУП Аэрофлот, MRO ТОиР, Склад Север"
                  value={name}
                  onChange={e => setName(e.target.value)}
                />
              </div>

              <div>
                <div className="flex items-center justify-between mb-1">
                  <label className="text-[12px] text-[var(--text-3)]">Права доступа (Scopes)</label>
                  <div className="flex gap-2 text-[11.5px]">
                    <button
                      type="button"
                      className="text-[var(--accent)] hover:underline"
                      onClick={() => setScopes(Object.keys(SCOPE_LABEL))}
                    >
                      Выбрать все
                    </button>
                    <button
                      type="button"
                      className="text-[var(--text-3)] hover:underline"
                      onClick={() => setScopes(['read', 'calls:write'])}
                    >
                      Базовые
                    </button>
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5 p-2 rounded bg-[var(--surface-2)] text-[12px]">
                  {Object.entries(SCOPE_LABEL).map(([s, label]) => (
                    <label key={s} className="flex items-center gap-1.5 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={scopes.includes(s)}
                        onChange={e =>
                          setScopes(e.target.checked ? [...scopes, s] : scopes.filter(x => x !== s))
                        }
                      />
                      <span className="truncate">
                        {label}
                      </span>
                    </label>
                  ))}
                </div>
              </div>

              <div>
                <label className="text-[12px] text-[var(--text-3)] block mb-1">Срок действия</label>
                <select
                  className="ui-input w-full text-[12.5px]"
                  value={expiresInDays}
                  onChange={e => setExpiresInDays(Number(e.target.value))}
                >
                  <option value={30}>30 суток</option>
                  <option value={90}>90 суток</option>
                  <option value={365}>1 год (365 суток)</option>
                  <option value={3650}>Бессрочный (10 лет)</option>
                </select>
              </div>

              <button className="ui-btn ui-btn-sm w-full justify-center" disabled={name.trim().length < 2}>
                Выпустить API-ключ
              </button>
            </form>
          </Panel>

          <Panel title="Активные ключи доступа" icon={<Shield className="w-4 h-4" />} count={keys.length}>
            {keys.length === 0 ? (
              <div className="text-[12.5px] p-4 text-center" style={{ color: 'var(--text-3)' }}>
                Активных ключей нет. Выпустите ключ в форме слева или включите открытый доступ.
              </div>
            ) : (
              <div className="space-y-2">
                {keys.map(k => (
                  <div
                    key={k.id}
                    className="p-2.5 rounded border border-[var(--border)] bg-[var(--surface-2)] space-y-1.5"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-semibold text-[13px]">{k.name}</span>
                      <div className="flex items-center gap-1.5">
                        <button
                          className="ui-btn ui-btn-sm text-[11px]"
                          onClick={() => {
                            call(`keys/${k.id}/rotate`, 'POST')
                              .then(r => {
                                setSecret({
                                  label: `Новый секрет ключа «${k.name}» (старый отозван)`,
                                  value: r.key
                                });
                                reload();
                              })
                              .catch(err => setError(err.message));
                          }}
                        >
                          <RotateCw className="w-3 h-3" />
                          <span>Ротировать</span>
                        </button>
                        <button
                          className="ui-btn ui-btn-sm text-[11px] text-[var(--danger)]"
                          onClick={() => {
                            call(`keys/${k.id}`, 'DELETE')
                              .then(() => reload())
                              .catch(err => setError(err.message));
                          }}
                        >
                          <Trash2 className="w-3 h-3" />
                          <span>Отозвать</span>
                        </button>
                      </div>
                    </div>

                    <div className="text-[11.5px] flex items-center gap-3" style={{ color: 'var(--text-3)' }}>
                      <span>ID: {k.id}</span>
                      <span>
                        Обращение:{' '}
                        {k.lastUsedAt ? new Date(k.lastUsedAt).toLocaleTimeString('ru-RU') : 'ещё не использовался'}
                      </span>
                    </div>

                    <div className="flex flex-wrap gap-1 pt-0.5">
                      {k.scopes.map(s => (
                        <span
                          key={s}
                          className="px-1.5 py-0.5 rounded text-[10.5px] font-mono bg-[var(--surface-1)] text-[var(--text-2)]"
                        >
                          {s}
                        </span>
                      ))}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </Panel>
        </div>
      )}

      {/* ── ТАБ 3: ВЕБХУКИ И СОБЫТИЯ ── */}
      {activeTab === 'WEBHOOKS' && (
        <div className="grid gap-3 lg:grid-cols-2 items-start">
          <Panel title="Исходящие вебхуки (HTTP callbacks)" icon={<Webhook className="w-4 h-4" />}>
            <form
              className="space-y-2 mb-3"
              onSubmit={e => {
                e.preventDefault();
                call('webhooks', 'POST', { url })
                  .then(h => {
                    setSecret({ label: 'Секрет HMAC SHA-256 подписи вебхука', value: h.secret });
                    setUrl('');
                    reload();
                  })
                  .catch(err => setError(err.message));
              }}
            >
              <div className="flex gap-2">
                <input
                  className="ui-input flex-1 text-[12.5px]"
                  placeholder="https://адрес-вашей-системы/webhook/lineops"
                  value={url}
                  onChange={e => setUrl(e.target.value)}
                />
                <button className="ui-btn ui-btn-sm shrink-0" disabled={!url.trim()}>
                  Добавить
                </button>
              </div>
              <div className="text-[11.5px]" style={{ color: 'var(--text-3)' }}>
                Каждый запрос подписывается заголовком X-LineOps-Signature (HMAC SHA-256).
              </div>
            </form>

            <div className="space-y-1.5">
              {hooks.length === 0 ? (
                <div className="text-[12.5px]" style={{ color: 'var(--text-3)' }}>
                  Вебхуки не настроены. События можно читать через Server-Sent Events /api/v1/events.
                </div>
              ) : (
                hooks.map(h => (
                  <div
                    key={h.id}
                    className="flex items-center gap-2 p-2 rounded bg-[var(--surface-2)] text-[12px]"
                  >
                    <span className="font-mono truncate flex-1">{h.url}</span>
                    <span
                      className={`px-1.5 py-0.5 rounded text-[11px] ${
                        h.disabled || h.lastError
                          ? 'bg-[var(--danger-soft)] text-[var(--danger)]'
                          : 'bg-[var(--ok-soft)] text-[var(--ok)]'
                      }`}
                    >
                      {h.disabled ? 'выключен' : h.lastError ? h.lastError : h.lastStatus ? `HTTP ${h.lastStatus}` : 'активен'}
                    </span>
                    <button
                      className="ui-btn ui-btn-sm text-[11px]"
                      onClick={() => call(`webhooks/${h.id}/test`, 'POST').then(() => reload())}
                    >
                      Тест
                    </button>
                    <button
                      className="ui-btn ui-btn-sm text-[11px] text-[var(--danger)]"
                      onClick={() => call(`webhooks/${h.id}`, 'DELETE').then(() => reload())}
                    >
                      Удалить
                    </button>
                  </div>
                ))
              )}
            </div>
          </Panel>

          <Panel title="Лента исходящих событий смены" icon={<Radio className="w-4 h-4" />}>
            {events.length === 0 ? (
              <div className="text-[12.5px]" style={{ color: 'var(--text-3)' }}>
                Событий пока нет.
              </div>
            ) : (
              <div className="space-y-1 text-[12px]">
                {events.map(e => (
                  <div key={e.id} className="flex items-center gap-2.5 py-1 border-b border-[var(--border)]">
                    <span className="num shrink-0 text-[var(--text-3)] font-mono">
                      {new Date(e.at).toLocaleTimeString('ru-RU')}
                    </span>
                    <span className="font-semibold shrink-0">{EVENT_LABEL[e.type] ?? e.type}</span>
                    <span className="truncate text-[var(--text-3)]">
                      {[e.data.callId, e.data.stand, e.data.part].filter(Boolean).join(' · ')}
                    </span>
                  </div>
                ))}
              </div>
            )}
          </Panel>
        </div>
      )}

      {/* ── ТАБ 4: ШЛЮЗЫ ИИ / МОДЕЛИ ── */}
      {activeTab === 'AI_GATEWAYS' && (
        <div className="space-y-3.5">
          {/* Сверху панель общего статуса */}
          <div className="ui-panel p-3.5 border" style={{ borderColor: 'var(--border)' }}>
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="space-y-1">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="w-2.5 h-2.5 rounded-full bg-[var(--ok)] animate-pulse" />
                  <span className="font-semibold text-[13.5px]">
                    Автоматический Fallback:{' '}
                    <span style={{ color: fallbackEnabled ? 'var(--ok)' : 'var(--warn)' }}>
                      {fallbackEnabled ? 'ВКЛЮЧЕН' : 'ОТКЛЮЧЕН'}
                    </span>
                  </span>
                  <span className="text-[12px] text-[var(--text-3)] font-mono">
                    ({fallbackChainText})
                  </span>
                </div>
                <div className="text-[12px] flex flex-wrap items-center gap-2 text-[var(--text-3)]">
                  <span>Время последнего замера RTT: <strong className="font-mono text-[var(--text)]">{lastPingAt || 'не проводился'}</strong></span>
                  <span>•</span>
                  <span>Подключено контуров: <strong className="font-mono text-[var(--text)]">4 из 4</strong></span>
                  <span>•</span>
                  <span>Отказоустойчивость: <strong className="text-[var(--ok)]">Готов к сбоям</strong></span>
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  className={`ui-btn ui-btn-sm text-[12px] ${fallbackEnabled ? '' : 'bg-[var(--warn-soft)] text-[var(--warn)]'}`}
                  onClick={toggleFallback}
                >
                  {fallbackEnabled ? 'Выключить Fallback' : 'Включить Fallback'}
                </button>
                <button
                  type="button"
                  className="ui-btn ui-btn-sm text-[12px] flex items-center gap-1.5"
                  disabled={isPinging}
                  onClick={handlePingAll}
                >
                  <RotateCw className={`w-3.5 h-3.5 ${isPinging ? 'animate-spin text-[var(--accent)]' : ''}`} />
                  <span>{isPinging ? 'Замер RTT...' : 'Тест соединения всех шлюзов (Ping)'}</span>
                </button>
              </div>
            </div>
          </div>

          {/* 4 карточки подключенных ног */}
          <div className="grid gap-3.5 lg:grid-cols-2 items-start">
            {aiGateways.map(gw => {
              const isPrimary = gw.role === 'primary';
              const isFallback = gw.role === 'fallback';
              const isStt = gw.type === 'STT';

              return (
                <Panel
                  key={gw.id}
                  title={
                    <div className="flex items-center gap-2 min-w-0">
                      <span className="font-semibold truncate">{gw.name}</span>
                      <span
                        className="ui-tag text-[11px] font-mono flex items-center gap-1 shrink-0"
                        style={{
                          background: 'var(--ok-soft)',
                          color: 'var(--ok)'
                        }}
                      >
                        <span className="w-1.5 h-1.5 rounded-full bg-[var(--ok)]" />
                        онлайн / Live Ping ~{gw.pingMs} мс
                      </span>
                    </div>
                  }
                  icon={
                    isStt ? (
                      <Mic className="w-4 h-4 text-[var(--accent)]" />
                    ) : gw.id === 'ollama' ? (
                      <Cpu className="w-4 h-4 text-[var(--accent)]" />
                    ) : gw.id === 'openai' ? (
                      <Sparkles className="w-4 h-4 text-[var(--ok)]" />
                    ) : (
                      <Bot className="w-4 h-4 text-[var(--warn)]" />
                    )
                  }
                  right={
                    !isStt ? (
                      <div className="ui-seg shrink-0" role="group" aria-label="Роль шлюза">
                        <button
                          type="button"
                          data-active={isPrimary}
                          onClick={() => handleRoleChange(gw.id, 'primary')}
                          className="px-2 py-0.5 text-[11px] font-medium"
                          title="Сделать основным LLM-шлюзом"
                        >
                          Primary
                        </button>
                        <button
                          type="button"
                          data-active={isFallback}
                          onClick={() => handleRoleChange(gw.id, 'fallback')}
                          className="px-2 py-0.5 text-[11px] font-medium"
                          title="Сделать резервным Fallback-шлюзом"
                        >
                          Fallback
                        </button>
                      </div>
                    ) : (
                      <span
                        className="ui-tag text-[11px] font-mono shrink-0"
                        style={{ background: 'var(--ok-soft)', color: 'var(--ok)' }}
                      >
                        100% Офлайн
                      </span>
                    )
                  }
                >
                  <div className="space-y-3 pt-1">
                    {/* URL эндпоинт */}
                    <div>
                      <div className="text-[11.5px] font-medium text-[var(--text-3)] mb-1">
                        Эндпоинт шлюза (URL)
                      </div>
                      <div
                        className="flex items-center justify-between gap-2 px-2.5 py-1.5 rounded border text-[12px] font-mono"
                        style={{ background: 'var(--surface-2)', borderColor: 'var(--border)' }}
                      >
                        <span className="truncate select-all text-[var(--text)]">{gw.url}</span>
                        <button
                          type="button"
                          className="hover:opacity-75 shrink-0"
                          title="Копировать URL"
                          onClick={() => handleCopy(gw.url, `ai-url-${gw.id}`)}
                        >
                          {copiedKey === `ai-url-${gw.id}` ? (
                            <Check className="w-3.5 h-3.5 text-[var(--ok)]" />
                          ) : (
                            <Copy className="w-3.5 h-3.5 text-[var(--text-3)]" />
                          )}
                        </button>
                      </div>
                    </div>

                    {/* Выбор активной модели */}
                    <div>
                      <div className="flex items-center justify-between text-[11.5px] font-medium text-[var(--text-3)] mb-1">
                        <span>Активная модель</span>
                        <span className="text-[11px] font-normal" style={{ color: 'var(--text-3)' }}>
                          {isStt ? 'whisper.cpp / WASM локально' : isPrimary ? 'Основной шлюз' : 'Резервный Fallback'}
                        </span>
                      </div>
                      <select
                        className="ui-input w-full text-[12.5px] font-mono cursor-pointer"
                        value={gw.activeModel}
                        onChange={e => handleModelChange(gw.id, e.target.value)}
                      >
                        {gw.availableModels.map(m => (
                          <option key={m} value={m}>
                            {m}
                          </option>
                        ))}
                      </select>
                    </div>

                    {/* Лимиты и спецификации */}
                    <div
                      className="p-2.5 rounded border text-[12px] space-y-1.5"
                      style={{ background: 'var(--surface-1)', borderColor: 'var(--border)' }}
                    >
                      <div className="flex flex-wrap items-center justify-between gap-1.5">
                        <span className="text-[var(--text-3)]">Лимиты и квоты:</span>
                        <span className="font-mono font-medium text-[var(--text)]">
                          {gw.specs}
                        </span>
                      </div>
                      <div className="flex flex-wrap items-center justify-between gap-1.5">
                        <span className="text-[var(--text-3)]">Спецификация:</span>
                        <span className="font-medium" style={{ color: 'var(--text-2)' }}>
                          {gw.limits}
                        </span>
                      </div>
                      <div className="text-[11.5px] pt-1 border-t" style={{ borderColor: 'var(--border)', color: 'var(--text-3)' }}>
                        {gw.note}
                      </div>
                    </div>
                  </div>
                </Panel>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
};
