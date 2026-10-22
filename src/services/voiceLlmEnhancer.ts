/**
 * ============================================================================
 * LINEOPS COPILOT: LLM-разбор свободной речи (бесплатная нейросеть, без ключа)
 * ----------------------------------------------------------------------------
 * Разбирает свободную речь, которую не понял быстрый офлайн-парсер: сленг, пакетные
 * вызовы, нестандартный состав бригады. Бесплатный OpenAI-совместимый эндпоинт
 * Pollinations (anonymous tier): ключ и регистрация не нужны.
 *
 * Свой провайдер (Groq, OpenRouter, локальный Ollama и т. п.) подключается без правки кода:
 *   VITE_LLM_ENDPOINT, VITE_LLM_MODEL, VITE_LLM_API_KEY (необязательный).
 * Если нейросеть недоступна — остаётся офлайн-парсер.
 * ============================================================================
 */

import { DEFECT_TYPES } from '../constants';
import { VoiceAction, parseVoiceCommandOffline, standMatches, pickBestTranscript } from './voiceCommandParser';
import type { CrewRequirement } from '../types';

const DEFAULT_ENDPOINT = 'https://text.pollinations.ai/openai';
const DEFAULT_MODEL = 'openai-fast';
const LLM_TIMEOUT_MS = 20000;   // reasoning-модель отвечает за 3–10 с

interface LlmCrewItem {
  categoryCode: 'B1' | 'B2' | 'A';
  count: number;
}

interface LlmTaskPayload {
  standId: string;
  defectId?: string | null;
  defectName?: string | null;
  priority?: 'AOG' | 'URGENT' | 'ROUTINE' | null;
  crewCount?: number | null;
  teamsCount?: number | null;
  crew?: LlmCrewItem[] | null;
}

interface LlmIntentResponse {
  type: 'CREATE_TASK' | 'BATCH_CREATE_TASKS' | 'PROMOTE_AOG' | 'SET_WEATHER' | 'TOGGLE_PAUSE' | 'RUN_SCENARIO' | 'UNKNOWN';
  standId?: string | null;
  defectId?: string | null;
  defectName?: string | null;
  priority?: 'AOG' | 'URGENT' | 'ROUTINE' | null;
  crewCount?: number | null;
  teamsCount?: number | null;
  crew?: LlmCrewItem[] | null;
  tasks?: LlmTaskPayload[] | null;
  mode?: 'BLIZZARD' | 'RAIN' | 'CLEAR' | 'ICE' | 'FOG' | null;
  paused?: boolean | null;
  scenarioId?: string | null;
  scenarioName?: string | null;
  reason?: string | null;
}

let customApiKey: string | null = null;
/** '' — отключить нейросеть (остаётся офлайн-парсер); строка — ключ для своего провайдера; null — по умолчанию */
export function setCustomApiKey(key: string | null): void {
  customApiKey = key;
}

function env(name: string): string | undefined {
  return (typeof import.meta !== 'undefined' && import.meta.env && (import.meta.env as Record<string, string | undefined>)[name]) || undefined;
}

/** Нейросеть доступна, если её явно не отключили */
export function isLlmVoiceEnhancerAvailable(): boolean {
  return customApiKey !== '';
}

/** Слабые бесплатные модели выдумывают стоянки — отбрасываем всё, чего нет на перроне */
function isKnownStand(standId: string, knownStandIds: string[]): boolean {
  return knownStandIds.length === 0 || knownStandIds.some(id => id === standId || standMatches(standId, { id }));
}

function cleanCrew(crew?: LlmCrewItem[] | null): CrewRequirement[] | undefined {
  const byCat = new Map<string, number>();
  for (const r of crew ?? []) {
    if (!['B1', 'B2', 'A'].includes(r?.categoryCode) || !(r.count > 0)) continue;
    byCat.set(r.categoryCode, (byCat.get(r.categoryCode) ?? 0) + Math.round(r.count));
  }
  return byCat.size ? (['B1', 'B2', 'A'] as const).filter(c => byCat.has(c)).map(c => ({ categoryCode: c, count: byCat.get(c)! })) : undefined;
}

function normalizeStandId(raw: string, knownStandIds: string[]): string {
  const trimmed = raw.trim();
  const match = knownStandIds.find(
    s => s.toLowerCase() === trimmed.toLowerCase() || s.endsWith(trimmed) || s.replace('STAND_', '') === trimmed
  );
  return match || trimmed;
}

function normalizeDefect(rawDefectId?: string | null, rawDefectName?: string | null) {
  const defectId = rawDefectId || 'ATA72';
  const def = DEFECT_TYPES.find(d => d.id === defectId) || DEFECT_TYPES[0];
  const defectName = rawDefectName || def.name;
  return { defectId: def.id, defectName };
}

/**
 * Отправляет нераспознанный транскрипт в нейросеть для извлечения намерений
 */
export async function parseVoiceCommandWithLlm(
  rawText: string,
  knownStandIds: string[] = []
): Promise<VoiceAction | null> {
  if (!isLlmVoiceEnhancerAvailable()) return null;

  const trimmed = rawText.trim();
  if (!trimmed) return null;

  const systemInstruction = (`Ты — LineOps Copilot, голосовой помощник начальника смены линейного ТО в аэропорту Шереметьево (SVO).
Твоя задача — извлечь структурированные параметры команды начальника смены / диспетчера из естественной речи и вернуть JSON.
Обрати внимание: в микрофон диспетчера попадает шум перрона, поэтому Web Speech API может допускать фонетические ошибки:
- "а ок", "ауг", "а ог" -> это AOG (Aircraft On Ground, наивысший приоритет)
- "д 24", "дэ двадцать четыре" -> это стоянка D24
- "сто четырнадцатая", "114-я" -> это стоянка 114
- "стоянка 7", "седьмая" -> это стоянка 7
- "104", "115", "133" -> это реальные стоянки терминалов B и C Шереметьево

Допустимые типы действий:
1. CREATE_TASK: одиночный вызов бригады ОТО.
   - standId: номер или ID стоянки (например "104", "115", "133", "7", "16", "D24").
   - defectId: один из ["ATA72", "ATA32", "ATA49", "ATA34", "ATA24"]:
     - "ATA72": Двигатель, мотор, турбина, реверс, пилон, масло, стружка в масле, утечка топлива из мотора.
     - "ATA32": Шасси, колеса, стойка, тормоза, пневматик, давление шин, гидравлика выпуска/уборки.
     - "ATA49": ВСУ, вспомогательная силовая установка, APU.
     - "ATA34": Авионика, радио, TCAS, радар, навигация, FMS, погас дисплей/экран.
     - "ATA24": Электрика, генератор, шина электропитания, аккумулятор, сеть.
   - defectName: краткое человекочитаемое наименование неисправности на русском.
   - priority: "AOG" (слова «срочно», «срочный», «тревога», «экстренно», «критично», «срыв вылета», «немедленно» — любое из них означает AOG), "URGENT" (только «быстро», «поскорее»), "ROUTINE" (плановый, обычный, без признака срочности).
   - crewCount: целое число требуемых специалистов (1..8), если диспетчер явно запросил нестандартный состав (например: "отправь 5 человек на 114", "усиленная бригада 4 человека"). Иначе null.
   - teamsCount: целое число бригад/команд (1..5), если сказано «две команды», «3 бригады» без точного числа людей. Иначе null.

2. BATCH_CREATE_TASKS: пакетный вызов на НЕСКОЛЬКО стоянок или дефектов в одной фразе.
   - Используй, если перечислено 2 или более стоянок (например: "создай вызовы на 105 двигатель и на 114 шасси", "плановый осмотр на стоянки 101, 102 и 103").
   - tasks: массив объектов [{ standId, defectId, defectName, priority, crewCount, teamsCount }]. crewCount/teamsCount у каждой стоянки свои: «на 105 два человека, на 114 четыре» -> 2 и 4.

3. PROMOTE_AOG: перевод борта в статус AOG.
   - standId: номер стоянки (если указан).

4. SET_WEATHER:
   - mode: "BLIZZARD" (снег, метель, буран), "RAIN" (дождь, ливень), "CLEAR" (ясно, солнце), "ICE" (гололед, обледенение, скользкая полоса), "FOG" (туман, нулевая видимость).

5. TOGGLE_PAUSE:
   - paused: true (пауза, стоп, задержи) или false (пуск, продолжить, старт).

6. RUN_SCENARIO:
   - scenarioId: "aog", "part", "snow", "deficit", "hellish", "reset".
   - scenarioName: название сценария на русском.

7. UNKNOWN: если команда не относится к аэропорту или неясна.
   - reason: краткая причина.

Правила: не выдумывай стоянки, дефекты и числа, которых нет в речи. Допустимые стоянки перрона: {{STANDS}}. Верни только JSON, без пояснений.
Примеры:
- «на е38 движок, на д18 шасси» -> {"type":"BATCH_CREATE_TASKS","tasks":[{"standId":"E38","defectId":"ATA72","defectName":"Двигатель","priority":"URGENT"},{"standId":"D18","defectId":"ATA32","defectName":"Шасси","priority":"URGENT"}]}
- «4 Б1 на е38 и 2 А на е38» -> {"type":"CREATE_TASK","standId":"E38","crew":[{"categoryCode":"B1","count":4},{"categoryCode":"A","count":2}]}

Верни строго JSON объект формата:
{
  "type": "CREATE_TASK" | "BATCH_CREATE_TASKS" | "PROMOTE_AOG" | "SET_WEATHER" | "TOGGLE_PAUSE" | "RUN_SCENARIO" | "UNKNOWN",
  "standId": string | null,
  "defectId": string | null,
  "defectName": string | null,
  "priority": "AOG" | "URGENT" | "ROUTINE" | null,
  "crewCount": number | null,
  "teamsCount": number | null,
  "crew": [{ "categoryCode": "B1" | "B2" | "A", "count": number }] | null,
  "tasks": [
    {
      "standId": string,
      "defectId": string | null,
      "defectName": string | null,
      "priority": "AOG" | "URGENT" | "ROUTINE" | null,
      "crewCount": number | null,
      "teamsCount": number | null,
      "crew": [{ "categoryCode": "B1" | "B2" | "A", "count": number }] | null
    }
  ] | null,
  "mode": "BLIZZARD" | "RAIN" | "CLEAR" | "ICE" | "FOG" | null,
  "paused": boolean | null,
  "scenarioId": string | null,
  "scenarioName": string | null,
  "reason": string | null
}`).replace('{{STANDS}}', knownStandIds.join(', ') || 'любые');

  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), LLM_TIMEOUT_MS);

  try {
    const key = customApiKey || env('VITE_LLM_API_KEY');
    const response = await fetch(env('VITE_LLM_ENDPOINT') || DEFAULT_ENDPOINT, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...(key ? { Authorization: `Bearer ${key}` } : {}) },
      signal: controller.signal,
      body: JSON.stringify({
        model: env('VITE_LLM_MODEL') || DEFAULT_MODEL,
        messages: [
          { role: 'system', content: systemInstruction },
          { role: 'user', content: trimmed }
        ],
        response_format: { type: 'json_object' },
        temperature: 0.1
      })
    });

    clearTimeout(timeoutId);

    if (!response.ok) {
      console.warn('[LineOps LLM] HTTP error from LLM API:', response.status);
      return null;
    }

    const data = await response.json();
    const candidateText: string | undefined = data?.choices?.[0]?.message?.content;
    if (!candidateText) return null;

    // модель может обернуть JSON в ```json ... ```
    const jsonText = candidateText.trim().replace(/^```(?:json)?\s*|\s*```$/g, '');
    const parsed: LlmIntentResponse = JSON.parse(jsonText);

    // 1. Пакетное создание вызовов (Batch)
    if (parsed.type === 'BATCH_CREATE_TASKS' && parsed.tasks && parsed.tasks.length > 0) {
      const validTasks = parsed.tasks.filter(t => t?.standId && isKnownStand(normalizeStandId(t.standId, knownStandIds), knownStandIds)).map(t => {
        const standId = normalizeStandId(t.standId, knownStandIds);
        const { defectId, defectName } = normalizeDefect(t.defectId, t.defectName);
        const priority = t.priority || 'URGENT';
        const crewCount = typeof t.crewCount === 'number' && t.crewCount > 0 ? t.crewCount : undefined;
        const teamsCount = typeof t.teamsCount === 'number' && t.teamsCount > 0 ? t.teamsCount : undefined;
        return {
          standId,
          defectId,
          defectName,
          priority,
          crewCount,
          teamsCount,
          crew: cleanCrew(t.crew)
        };
      });

      if (validTasks.length === 0) return null;

      if (validTasks.length === 1) {
        // Если вернулась одна задача, возвращаем как CREATE_TASK
        const single = validTasks[0];
        return {
          type: 'CREATE_TASK',
          standId: single.standId,
          defectId: single.defectId,
          defectName: single.defectName,
          priority: single.priority,
          crewCount: single.crewCount,
          teamsCount: single.teamsCount,
          crew: single.crew,
          description: `Голосовая команда диспетчера (AI): ${trimmed}`,
          rawText: trimmed,
          isAiEnhanced: true
        };
      }

      return {
        type: 'BATCH_CREATE_TASKS',
        tasks: validTasks,
        description: `Пакетное создание ${validTasks.length} вызовов ОТО`,
        rawText: trimmed,
        isAiEnhanced: true
      };
    }

    // 2. Одиночное создание вызова (с поддержкой кастомного размера бригады crewCount)
    if (parsed.type === 'CREATE_TASK' && parsed.standId) {
      const standId = normalizeStandId(parsed.standId, knownStandIds);
      if (!isKnownStand(standId, knownStandIds)) return null;
      const { defectId, defectName } = normalizeDefect(parsed.defectId, parsed.defectName);
      const priority = parsed.priority || 'URGENT';
      const crewCount = typeof parsed.crewCount === 'number' && parsed.crewCount > 0 ? parsed.crewCount : undefined;
      const teamsCount = typeof parsed.teamsCount === 'number' && parsed.teamsCount > 0 ? parsed.teamsCount : undefined;

      return {
        type: 'CREATE_TASK',
        standId,
        defectId,
        defectName,
        priority,
        crewCount,
        teamsCount,
        crew: cleanCrew(parsed.crew),
        description: `Голосовая команда диспетчера (AI): ${trimmed}`,
        rawText: trimmed,
        isAiEnhanced: true
      };
    }

    // 3. Перевод в AOG
    if (parsed.type === 'PROMOTE_AOG') {
      const targetStand = parsed.standId?.trim();
      let standId: string | undefined = undefined;
      if (targetStand) {
        standId = normalizeStandId(targetStand, knownStandIds);
      }
      return {
        type: 'PROMOTE_AOG',
        standId,
        rawText: trimmed,
        isAiEnhanced: true
      };
    }

    // 4. Погода
    if (parsed.type === 'SET_WEATHER' && parsed.mode) {
      return {
        type: 'SET_WEATHER',
        mode: parsed.mode,
        rawText: trimmed,
        isAiEnhanced: true
      };
    }

    // 5. Пауза / Пуск
    if (parsed.type === 'TOGGLE_PAUSE' && typeof parsed.paused === 'boolean') {
      return {
        type: 'TOGGLE_PAUSE',
        paused: parsed.paused,
        rawText: trimmed,
        isAiEnhanced: true
      };
    }

    // 6. Сценарии
    if (parsed.type === 'RUN_SCENARIO' && parsed.scenarioId) {
      return {
        type: 'RUN_SCENARIO',
        scenarioId: parsed.scenarioId,
        scenarioName: parsed.scenarioName || 'Сценарий',
        rawText: trimmed,
        isAiEnhanced: true
      };
    }

    return null;
  } catch (err: unknown) {
    clearTimeout(timeoutId);
    console.warn('[LineOps LLM] Failed to parse voice command with LLM:', err);
    return null;
  }
}

/**
 * Основная точка входа обработки голосовых команд:
 * 1. Быстрый офлайн-парсер (мгновенно, детерминированно): понимает вызовы на одну и несколько стоянок,
 *    состав «4 Б1 и 2 А», погоду, паузу, сценарии.
 * 2. Если офлайн-парсер не понял фразу — нейросеть (свободная речь, сленг).
 *    Бесплатная модель отвечает за несколько секунд и может ошибаться, поэтому она не стоит перед парсером.
 */
export async function resolveVoiceCommand(
  text: string,
  knownStandIds: string[] = [],
  onAiThinkingChange?: (thinking: boolean) => void,
  alternatives: string[] = []
): Promise<VoiceAction> {
  // из гипотез распознавания берём ту, где все названные стоянки существуют
  text = pickBestTranscript([text, ...alternatives], knownStandIds);
  const offline = parseVoiceCommandOffline(text, knownStandIds);
  if (offline.type !== 'UNKNOWN') return offline;

  if (isLlmVoiceEnhancerAvailable()) {
    onAiThinkingChange?.(true);
    try {
      const llmAction = await parseVoiceCommandWithLlm(text, knownStandIds);
      if (llmAction && llmAction.type !== 'UNKNOWN') return llmAction;
    } catch (err) {
      console.warn('[LineOps LLM] Ошибка при вызове нейросети:', err);
    } finally {
      onAiThinkingChange?.(false);
    }
  }
  return offline;
}
