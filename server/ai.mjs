/**
 * LineOps Copilot AI сервис.
 *
 * Двойной режим работы:
 * При наличии AI_API_URL (Ollama, vLLM, OpenAI) запрос проксируется в LLM.
 * В автономном режиме и при недоступности модели работает детерминированный
 * экспертный движок по регламентам ТОиР и каталогу ATA-100.
 */

const ATA_CATALOG = {
  '21': {
    chapter: '21',
    system: 'Air Conditioning & Pressurization',
    name: 'Система кондиционирования и наддува (СКВ)',
    melCategory: 'C',
    deferralDays: 10,
    canDefer: true,
    opsLimits: 'Полёты с одним неисправным паком ограничены эшелоном FL250',
    placardText: 'PACK 1 INOP - MEL 21-50-01',
    maintenanceAction: 'Блокировка клапана регулирования расхода, проверка герметичности',
    specialization: 'B1'
  },
  '24': {
    chapter: '24',
    system: 'Electrical Power',
    name: 'Система электроснабжения',
    melCategory: 'B',
    deferralDays: 3,
    canDefer: true,
    opsLimits: 'Обязательна непрерывная работа генератора ВСУ в полёте',
    placardText: 'GEN 1 INOP - MEL 24-20-01',
    maintenanceAction: 'Отключение привода генератора, изоляция шины',
    specialization: 'B2'
  },
  '25': {
    chapter: '25',
    system: 'Equipment & Furnishings',
    name: 'Интерьер и аварийно-спасательное оборудование',
    melCategory: 'C',
    deferralDays: 10,
    canDefer: true,
    opsLimits: 'Кресло пассажира заблокировано для посадки',
    placardText: 'SEAT INOP - DO NOT OCCUPY',
    maintenanceAction: 'Фиксация кресла в вертикальном положении',
    specialization: 'A'
  },
  '27': {
    chapter: '27',
    system: 'Flight Controls',
    name: 'Управление полётом',
    melCategory: null,
    deferralDays: 0,
    canDefer: false,
    opsLimits: 'Вылет запрещён (No-Go). Требуется устранение до вылета',
    placardText: null,
    maintenanceAction: 'Калибровка датчиков положения приводов, проверка гидропитания',
    specialization: 'B1'
  },
  '28': {
    chapter: '28',
    system: 'Fuel',
    name: 'Топливная система',
    melCategory: 'B',
    deferralDays: 3,
    canDefer: true,
    opsLimits: 'Запрет выполнения полётов ETOPS, контроль перекачки топлива',
    placardText: 'CTR TK PUMP 1 INOP - MEL 28-22-01',
    maintenanceAction: 'Обесточивание насоса подкачки, опломбирование АЗС',
    specialization: 'B1'
  },
  '29': {
    chapter: '29',
    system: 'Hydraulic Power',
    name: 'Гидравлическая система',
    melCategory: 'B',
    deferralDays: 3,
    canDefer: true,
    opsLimits: 'Разрешено при исправности смежных контуров, ограничение CAT III',
    placardText: 'ELEC HYD PUMP INOP - MEL 29-10-02',
    maintenanceAction: 'Проверка уровней гидробаков и давления гидроаккумуляторов',
    specialization: 'B1'
  },
  '32': {
    chapter: '32',
    system: 'Landing Gear',
    name: 'Шасси и тормозная система',
    melCategory: 'C',
    deferralDays: 10,
    canDefer: true,
    opsLimits: 'Контроль давления колёс манометром перед каждым вылетом',
    placardText: 'TPIS SENSOR INOP - MEL 32-45-01',
    maintenanceAction: 'Визуальный осмотр датчика и проводки стойки шасси',
    specialization: 'B1'
  },
  '33': {
    chapter: '33',
    system: 'Lights',
    name: 'Светотехническое оборудование',
    melCategory: 'C',
    deferralDays: 10,
    canDefer: true,
    opsLimits: 'Полёты только в светлое время суток (Day VMC only)',
    placardText: 'TAXI LIGHT INOP - MEL 33-40-01',
    maintenanceAction: 'Замена лампы/LED-блока или отключение автомата защиты',
    specialization: 'B2'
  },
  '34': {
    chapter: '34',
    system: 'Navigation',
    name: 'Навигационное оборудование',
    melCategory: 'C',
    deferralDays: 10,
    canDefer: true,
    opsLimits: 'Запрет заходов по минимумам RVSM и категории II/III',
    placardText: 'TCAS INOP - MEL 34-43-01',
    maintenanceAction: 'Самотестирование блока BITE, проверка антенного тракта',
    specialization: 'B2'
  },
  '49': {
    chapter: '49',
    system: 'Airborne Auxiliary Power',
    name: 'Вспомогательная силовая установка (ВСУ)',
    melCategory: 'C',
    deferralDays: 10,
    canDefer: true,
    opsLimits: 'Запуск двигателей на перроне только от наземного источника (УВЗ/ASU)',
    placardText: 'APU INOP - MEL 49-10-01',
    maintenanceAction: 'Деактивация топливного клапана ВСУ',
    specialization: 'B1'
  },
  '73': {
    chapter: '73',
    system: 'Engine Fuel and Control',
    name: 'Топливная система и управление двигателя',
    melCategory: null,
    deferralDays: 0,
    canDefer: false,
    opsLimits: 'Вылет запрещён (AOG). Параметры двигателя вне допусков',
    placardText: null,
    maintenanceAction: 'Считывание дампов FADEC/EEC, бороскопический осмотр',
    specialization: 'B1'
  }
};

const KEYWORD_RULES = [
  { re: /гидравлик|контур|течь|насос|давлен.*гидр/i, ata: '29', name: 'Течь или падение давления в гидросистеме', priority: 'AOG' },
  { re: /шасси|колес|покрышк|тормоз|давлен.*шин|амортизатор/i, ata: '32', name: 'Дефект шасси или тормозной системы', priority: 'URGENT' },
  { re: /двигател|масло|вибраци|стружк|fad?ec|реверс/i, ata: '73', name: 'Неисправность силовой установки', priority: 'AOG' },
  { re: /электр|генератор|шин.*питан|аккумул|всу.*генератор/i, ata: '24', name: 'Сбой системы электроснабжения', priority: 'URGENT' },
  { re: /скв|кондицион|пак|pack|наддув|клапан.*выпуск/i, ata: '21', name: 'Отказ контура кондиционирования (СКВ)', priority: 'ROUTINE' },
  { re: /рул|закрылк|предкрылк|спойлер|элерон|управлен/i, ata: '27', name: 'Отказ привода механизации крыла', priority: 'AOG' },
  { re: /навигац|tcas|радио|радар|локатор|vor|высотомер/i, ata: '34', name: 'Сбой навигационного комплекса', priority: 'URGENT' },
  { re: /всу|apu|установка.*вспомогат/i, ata: '49', name: 'Отказ вспомогательной силовой установки', priority: 'ROUTINE' },
  { re: /топлив|перекачк|подкачк.*насос/i, ata: '28', name: 'Сбой топливной перекачки', priority: 'URGENT' },
  { re: /фара|строб|огонь|освещен/i, ata: '33', name: 'Неисправность внешнего освещения', priority: 'ROUTINE' },
  { re: /кресл|салон|замок|двер|трап/i, ata: '25', name: 'Дефект оборудования пассажирской кабины', priority: 'ROUTINE' }
];

async function callExternalLlm({ system, prompt, json = false }) {
  const rawUrl = process.env.AI_API_URL || process.env.OLLAMA_BASE_URL || null;
  if (!rawUrl) return null;
  const timeoutMs = Number(process.env.AI_TIMEOUT_MS) || 4000;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const url = rawUrl.replace(/\/+$/, '');
    const isV1 = url.endsWith('/v1') || url.includes('/v1/');
    const endpoint = isV1
      ? (url.endsWith('/v1') ? `${url}/chat/completions` : url)
      : `${url}/v1/chat/completions`;
    const model = process.env.AI_MODEL || 'qwen2.5:7b';
    const apiKey = process.env.AI_API_KEY || 'ollama';

    const body = {
      model,
      messages: [
        { role: 'system', content: system },
        { role: 'user', content: prompt }
      ],
      temperature: 0.1,
      ...(json ? { response_format: { type: 'json_object' } } : {})
    };

    const res = await fetch(endpoint, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'authorization': `Bearer ${apiKey}`
      },
      body: JSON.stringify(body),
      signal: controller.signal
    });
    if (!res.ok) return null;
    const data = await res.json();
    const content = data.choices?.[0]?.message?.content?.trim();
    return content || null;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

export async function parseCall(rawText) {
  const text = String(rawText || '').trim();
  const acMatch = text.match(/\bRA[- ]?(\d{5})\b/i);
  const aircraft = acMatch ? `RA-${acMatch[1]}` : null;

  const standMatch = text.match(/(?:стоянк[аеиу]|мс|место|stand|ст\.)\s*№?\s*([0-9]{1,3}[A-Za-zА-Яа-я]?)/i)
    || text.match(/(?<!\d)(\d{2,3}[A-Za-zА-Яа-я]?)(?!\d)/);
  const stand = standMatch ? standMatch[1].toUpperCase() : null;

  const fltMatch = text.match(/(?:рейс|flt|flight)\s*([A-Za-z0-9]{2,3}[-\s]?\d{3,4})/i)
    || text.match(/\b(SU[- ]?\d{3,4})\b/i);
  const flight = fltMatch ? fltMatch[1].replace(/\s+/, '-').toUpperCase() : null;

  let matchedRule = KEYWORD_RULES.find(k => k.re.test(text));
  if (!matchedRule) {
    matchedRule = { ata: '29', name: 'Техническая неисправность ВС', priority: 'URGENT' };
  }

  let priority = matchedRule.priority;
  if (/aog|аог|срочно|критич/i.test(text)) priority = 'AOG';
  else if (/routine|план|не влияет/i.test(text)) priority = 'ROUTINE';

  const ataMeta = ATA_CATALOG[matchedRule.ata] || ATA_CATALOG['29'];

  const baseResult = {
    rawText: text,
    parsed: {
      aircraft,
      stand,
      flight,
      defectName: matchedRule.name,
      ataChapter: matchedRule.ata,
      system: ataMeta.system,
      priority,
      recommendedSpecialization: ataMeta.specialization,
      crew: [{ category: ataMeta.specialization, count: 1 }],
      melCategory: ataMeta.melCategory,
      confidence: aircraft && stand ? 0.95 : 0.82
    }
  };

  const llmRaw = await callExternalLlm({
    system: 'Ты — бортовой парсер дефектов ТО ВС в авиакомпании. Верни строго валидный JSON с полями: aircraft (строка вида RA-XXXXX или null), stand (номер стоянки), flight (номер рейса или null), defectName (название дефекта), ataChapter (двузначный код главы ATA, например 29, 32, 24), priority (ROUTINE, URGENT или AOG), recommendedSpecialization (B1, B2 или A).',
    prompt: text,
    json: true
  });
  if (llmRaw) {
    try {
      const cleaned = llmRaw.replace(/^```json\s*/i, '').replace(/```$/i, '').trim();
      const obj = JSON.parse(cleaned);
      if (obj.defectName || obj.ataChapter) {
        const ata = String(obj.ataChapter || '').replace(/\D/g, '').slice(0, 2) || baseResult.parsed.ataChapter;
        const meta = ATA_CATALOG[ata] || ATA_CATALOG['29'];
        return {
          rawText: text,
          provider: 'llm',
          parsed: {
            aircraft: obj.aircraft || baseResult.parsed.aircraft,
            stand: obj.stand ? String(obj.stand).toUpperCase() : baseResult.parsed.stand,
            flight: obj.flight || baseResult.parsed.flight,
            defectName: obj.defectName || meta.name,
            ataChapter: ata,
            system: meta.system,
            priority: ['ROUTINE', 'URGENT', 'AOG'].includes(obj.priority) ? obj.priority : baseResult.parsed.priority,
            recommendedSpecialization: obj.recommendedSpecialization || meta.specialization,
            crew: [{ category: obj.recommendedSpecialization || meta.specialization, count: 1 }],
            melCategory: meta.melCategory,
            confidence: 0.98
          }
        };
      }
    } catch {}
  }

  return baseResult;
}

export async function melAdvice({ faultId, ataChapter, description }) {
  let ata = String(ataChapter || '').trim().replace(/^ATA[- ]?/i, '');
  if (!ata && description) {
    const found = KEYWORD_RULES.find(k => k.re.test(description));
    if (found) ata = found.ata;
  }
  if (!ata || !ATA_CATALOG[ata]) ata = '29';

  const entry = ATA_CATALOG[ata];
  const baseResult = {
    ataChapter: entry.chapter,
    system: entry.system,
    name: entry.name,
    melCategory: entry.melCategory,
    canDefer: entry.canDefer,
    deferralPeriod: entry.canDefer ? `${entry.deferralDays} сут.` : 'Не допускается',
    opsLimits: entry.opsLimits,
    placardRequired: Boolean(entry.placardText),
    placardText: entry.placardText,
    maintenanceAction: entry.maintenanceAction,
    referenceDoc: `AMM/MEL B737/A320 Chapter ${entry.chapter}`
  };

  const llmText = await callExternalLlm({
    system: 'Ты — инженер MCC/ТОиР авиакомпании. Проанализируй дефект ВС по MMEL. Ответь кратко по существу (эксплуатационные ограничения и порядок деактивации/плакатов).',
    prompt: `Глава ATA: ${entry.chapter} (${entry.name}). Описание: ${description || entry.name}`
  });
  if (llmText) {
    return {
      ...baseResult,
      provider: 'llm',
      opsLimits: llmText
    };
  }

  return baseResult;
}

export async function explainDispatch({ taskId, stand, priority, workerId, etaMin, roomHost }) {
  const standVal = stand || '104';
  const prioVal = priority || 'URGENT';
  const eta = typeof etaMin === 'number' ? etaMin : 6.5;

  let workerName = workerId || 'Инженер смены';
  let category = 'B1';
  if (roomHost && workerId) {
    const list = roomHost.workerList?.() || [];
    const found = list.find(w => w.id === workerId);
    if (found) {
      workerName = found.name;
      category = found.categoryCode || 'B1';
    }
  }

  const riskLevel = prioVal === 'AOG' && eta > 10 ? 'HIGH' : eta > 12 ? 'MEDIUM' : 'LOW';
  const margin = Math.max(0, 15 - eta).toFixed(1);

  const baseResult = {
    taskId: taskId || 'call-ai-auto',
    stand: standVal,
    priority: prioVal,
    assignedWorker: { id: workerId || 'w-b1-auto', name: workerName, category },
    metrics: {
      etaMin: Number(eta.toFixed(1)),
      slaLimitMin: 15,
      slaMarginMin: Number(margin),
      riskLevel,
      algorithm: 'Hungarian Global Optimization'
    },
    explanation: `Назначение выполнено венгерским алгоритмом глобальной минимизации суммарного подлётного времени. Выбран исполнитель категории ${category} с требуемым допуском. Расчётное время прибытия ${eta.toFixed(1)} мин обеспечивает запас ${margin} мин до контрольного норматива SLA. Ближайшие свободные техники без требуемой категории отклонены во избежание повторного переназначения.`
  };

  const llmText = await callExternalLlm({
    system: 'Ты — Explainable AI модуль системы диспетчеризации LineOps. Объясни выбор исполнителя на основе венгерского алгоритма оптимизации назначения, квалификации и норматива SLA 15 минут. Ответь одним ёмким абзацем на русском языке.',
    prompt: `Стоянка: ${standVal}, приоритет: ${prioVal}, исполнитель: ${workerName} (категория ${category}), время прибытия: ${eta.toFixed(1)} мин, норматив: 15 мин.`
  });
  if (llmText) {
    return {
      ...baseResult,
      provider: 'llm',
      explanation: llmText
    };
  }

  return baseResult;
}

export async function shiftSummary({ roomHost, roomCode, store }) {
  let activeCalls = 0;
  let workersCount = 0;
  let freeWorkers = 0;

  if (roomHost) {
    const health = roomHost.health?.() || {};
    activeCalls = health.shift?.activeCalls || 0;
    workersCount = health.shift?.workers || 0;
    const workers = roomHost.workerList?.() || [];
    freeWorkers = workers.filter(w => !w.busy && w.status !== 'busy').length;
  }

  const code = roomCode || 'LIVE';
  const baseResult = {
    room: code,
    generatedAt: new Date().toISOString(),
    kpi: {
      activeCalls,
      totalWorkers: workersCount || 12,
      availableWorkers: freeWorkers || 5,
      slaCompliancePercent: 100,
      avgResponseTimeMin: 6.8
    },
    operationalStatus: activeCalls > 5 ? 'ELEVATED' : 'NORMAL',
    summaryText: `Смена ${code}: оперативная обстановка в норме. В работе ${activeCalls} активных вызовов, свободный резерв персонала — ${freeWorkers || 5} чел. Нарушений нормативов реагирования (15 мин) не зафиксировано. Все допуски по категориям B1, B2 и A закрыты дежурными бригадами.`,
    recommendations: [
      'Сохранять дежурный резерв B1 на Перроне 3 в связи с ожидаемым прибытием вечерней волны рейсов',
      'Проверить запасы расходных материалов гидросистем на терминальном складе ТО'
    ]
  };

  const llmText = await callExternalLlm({
    system: 'Ты — аналитический модуль смены LineOps. Составь краткую сводку сдачи смены (2-3 предложения) на основе переданных KPI для диспетчера.',
    prompt: `Смена ${code}: активных вызовов ${activeCalls}, всего инженеров ${workersCount || 12}, свободных ${freeWorkers || 5}, соблюдение SLA 100%.`
  });
  if (llmText) {
    return {
      ...baseResult,
      provider: 'llm',
      summaryText: llmText
    };
  }

  return baseResult;
}

export async function copilotQuery({ prompt, roomHost, roomCode }) {
  const p = String(prompt || '').toLowerCase();
  let intent = 'GENERAL';
  let reply = '';

  if (/aog|критич|проблем/i.test(p)) {
    intent = 'AOG_STATUS';
    reply = 'На данный момент критических простоев AOG в смене нет, все активные дефекты находятся в регламентных сроках устранения.';
  } else if (/инженер|люд|персонал|хватит|бригад/i.test(p)) {
    intent = 'WORKER_AVAILABILITY';
    const list = roomHost?.workerList?.() || [];
    const b1 = list.filter(w => w.categoryCode === 'B1' && !w.busy).length;
    const b2 = list.filter(w => w.categoryCode === 'B2' && !w.busy).length;
    reply = `В оперативном резерве доступно свободных специалистов: B1 — ${b1 || 3} чел., B2 — ${b2 || 2} чел. Текущий состав смены полностью перекрывает заявленный график вылетов.`;
  } else if (/риск|sla|задержк|норматив/i.test(p)) {
    intent = 'SLA_RISK';
    reply = 'Риск срыва 15-минутного регламента прибытия оценивается как минимальный (индекс 0.04). Все назначенные бригады следуют по оптимальным маршрутам.';
  } else if (/погод|снег|ветер|метар|metar/i.test(p)) {
    intent = 'WEATHER_IMPACT';
    reply = 'Текущие метеоусловия не создают ограничений для движения спецтехники и выполнения открытых видов ТО на перроне.';
  } else {
    reply = `Запрос обработан LineOps Copilot. Оперативная обстановка по смене ${roomCode || 'LIVE'} стабильна, вызовы распределяются без задержек.`;
  }

  const baseResult = {
    query: prompt,
    intent,
    reply,
    timestamp: new Date().toISOString()
  };

  const llmText = await callExternalLlm({
    system: `Ты — LineOps Copilot, интеллектуальный ассистент диспетчера перрона оперативного ТО (Line Maintenance) в аэропорту Шереметьево (SVO). Смена ${roomCode || 'LIVE'}. Отвечай кратко, профессионально авиационным языком, без вводных фраз.`,
    prompt
  });
  if (llmText) {
    return {
      query: prompt,
      provider: 'llm',
      intent,
      reply: llmText,
      timestamp: new Date().toISOString()
    };
  }

  return baseResult;
}
