/**
 * ============================================================================
 * LLM-NLU ГОЛОСОВОГО ДИСПЕТЧЕРА LINEOPS (Gemini Flash NLU)
 * ----------------------------------------------------------------------------
 * Основной движок распознавания естественной речи диспетчера (Уровень 1).
 * Вызывается ВСЕГДА для извлечения намерений, дефектов, стоянок, приоритетов,
 * пакетных вызовов и нестандартного состава бригад.
 * 
 * Если API недоступен (сбой сети, таймаут, нет ключа, HTTP ошибка) —
 * управление автоматически передается алгоритмическому офлайн-парсеру.
 * 
 * 100% бесплатно: Google AI Studio Free Tier.
 * ============================================================================
 */

import { DEFECT_TYPES } from '../constants';
import { VoiceAction, parseVoiceCommandOffline } from './voiceCommandParser';

const GEMINI_MODEL = 'gemini-flash-latest';

interface LlmTaskPayload {
  standId: string;
  defectId?: string | null;
  defectName?: string | null;
  priority?: 'AOG' | 'URGENT' | 'ROUTINE' | null;
  crewCount?: number | null;
  teamsCount?: number | null;
}

interface LlmIntentResponse {
  type: 'CREATE_TASK' | 'BATCH_CREATE_TASKS' | 'PROMOTE_AOG' | 'SET_WEATHER' | 'TOGGLE_PAUSE' | 'RUN_SCENARIO' | 'UNKNOWN';
  standId?: string | null;
  defectId?: string | null;
  defectName?: string | null;
  priority?: 'AOG' | 'URGENT' | 'ROUTINE' | null;
  crewCount?: number | null;
  teamsCount?: number | null;
  tasks?: LlmTaskPayload[] | null;
  mode?: 'BLIZZARD' | 'RAIN' | 'CLEAR' | null;
  paused?: boolean | null;
  scenarioId?: string | null;
  scenarioName?: string | null;
  reason?: string | null;
}

// Публичный Free-Tier ключ демонстрационного стенда LineOps (Google AI Studio Free Tier)
const DEFAULT_GEMINI_KEY = 'AQ.Ab8RN6IuUGZuOPkE7_RVullU98aO24mouQzN0LL1A-Xsu05fug';

let customApiKey: string | null = null;
export function setCustomApiKey(key: string | null): void {
  customApiKey = key;
}

/** Проверяет, настроен ли API-ключ Gemini */
export function isLlmVoiceEnhancerAvailable(): boolean {
  const key = getApiKey();
  return Boolean(key && key.trim().length > 10);
}

function getApiKey(): string | null {
  if (customApiKey !== null) return customApiKey;
  return (
    (typeof import.meta !== 'undefined' && import.meta.env && import.meta.env.VITE_GEMINI_API_KEY) ||
    (typeof window !== 'undefined' && (window as unknown as { __LINEOPS_GEMINI_KEY__?: string }).__LINEOPS_GEMINI_KEY__) ||
    DEFAULT_GEMINI_KEY
  );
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
 * Отправляет нераспознанный транскрипт в Gemini Flash для извлечения намерений
 */
export async function parseVoiceCommandWithLlm(
  rawText: string,
  knownStandIds: string[] = []
): Promise<VoiceAction | null> {
  const apiKey = getApiKey();
  if (!apiKey) return null;

  const trimmed = rawText.trim();
  if (!trimmed) return null;

  const systemInstruction = `Ты — NLU-парсер авиационного голосового диспетчера LineOps в аэропорту Шереметьево (SVO).
Твоя задача — извлечь структурированные параметры команды начальника смены / диспетчера из естественной речи и вернуть JSON.
Обрати внимание: в микрофон диспетчера попадает шум перрона, поэтому Web Speech API может допускать фонетические ошибки:
- "а ок", "ауг", "а ог" -> это AOG (Aircraft On Ground, наивысший приоритет)
- "д 24", "дэ двадцать четыре" -> это стоянка D24
- "сто четырнадцатая", "114-я" -> это стоянка 114

Допустимые типы действий:
1. CREATE_TASK: одиночный вызов бригады ОТО.
   - standId: номер или ID стоянки (например "114", "105", "103", "D24").
   - defectId: один из ["ATA72", "ATA32", "ATA49", "ATA34", "ATA24"]:
     - "ATA72": Двигатель, мотор, турбина, реверс, пилон, масло, стружка в масле, утечка топлива из мотора.
     - "ATA32": Шасси, колеса, стойка, тормоза, пневматик, давление шин, гидравлика выпуска/уборки.
     - "ATA49": ВСУ, вспомогательная силовая установка, APU.
     - "ATA34": Авионика, радио, TCAS, радар, навигация, FMS, погас дисплей/экран.
     - "ATA24": Электрика, генератор, шина электропитания, аккумулятор, сеть.
   - defectName: краткое человекочитаемое наименование неисправности на русском.
   - priority: "AOG" (критично, тревога, срыв вылета), "URGENT" (срочно, экстренно, быстро), "ROUTINE" (плановый, обычный).
   - crewCount: целое число требуемых специалистов (1..8), если диспетчер явно запросил нестандартный состав (например: "отправь 5 человек на 114", "усиленная бригада 4 человека"). Иначе null.
   - teamsCount: целое число бригад/команд (1..5), если сказано «две команды», «3 бригады» без точного числа людей. Иначе null.

2. BATCH_CREATE_TASKS: пакетный вызов на НЕСКОЛЬКО стоянок или дефектов в одной фразе.
   - Используй, если перечислено 2 или более стоянок (например: "создай вызовы на 105 двигатель и на 114 шасси", "плановый осмотр на стоянки 101, 102 и 103").
   - tasks: массив объектов [{ standId, defectId, defectName, priority, crewCount, teamsCount }]. crewCount/teamsCount у каждой стоянки свои: «на 105 два человека, на 114 четыре» -> 2 и 4.

3. PROMOTE_AOG: перевод борта в статус AOG.
   - standId: номер стоянки (если указан).

4. SET_WEATHER:
   - mode: "BLIZZARD" (снег, метель, буран), "RAIN" (дождь, ливень), "CLEAR" (ясно, солнце).

5. TOGGLE_PAUSE:
   - paused: true (пауза, стоп, задержи) или false (пуск, продолжить, старт).

6. RUN_SCENARIO:
   - scenarioId: "aog", "part", "snow", "deficit", "hellish", "reset".
   - scenarioName: название сценария на русском.

7. UNKNOWN: если команда не относится к аэропорту или неясна.
   - reason: краткая причина.

Верни строго JSON объект формата:
{
  "type": "CREATE_TASK" | "BATCH_CREATE_TASKS" | "PROMOTE_AOG" | "SET_WEATHER" | "TOGGLE_PAUSE" | "RUN_SCENARIO" | "UNKNOWN",
  "standId": string | null,
  "defectId": string | null,
  "defectName": string | null,
  "priority": "AOG" | "URGENT" | "ROUTINE" | null,
  "crewCount": number | null,
  "teamsCount": number | null,
  "tasks": [
    {
      "standId": string,
      "defectId": string | null,
      "defectName": string | null,
      "priority": "AOG" | "URGENT" | "ROUTINE" | null,
      "crewCount": number | null,
      "teamsCount": number | null
    }
  ] | null,
  "mode": "BLIZZARD" | "RAIN" | "CLEAR" | null,
  "paused": boolean | null,
  "scenarioId": string | null,
  "scenarioName": string | null,
  "reason": string | null
}`;

  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), 3500);

  try {
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${GEMINI_MODEL}:generateContent?key=${apiKey}`;
    const response = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      signal: controller.signal,
      body: JSON.stringify({
        contents: [{ parts: [{ text: trimmed }] }],
        systemInstruction: { parts: [{ text: systemInstruction }] },
        generationConfig: {
          responseMimeType: 'application/json',
          temperature: 0.1
        }
      })
    });

    clearTimeout(timeoutId);

    if (!response.ok) {
      console.warn('[LineOps LLM] HTTP error from Gemini API:', response.status);
      return null;
    }

    const data = await response.json();
    const candidateText = data?.candidates?.[0]?.content?.parts?.[0]?.text;
    if (!candidateText) return null;

    const parsed: LlmIntentResponse = JSON.parse(candidateText.trim());

    // 1. Пакетное создание вызовов (Batch)
    if (parsed.type === 'BATCH_CREATE_TASKS' && parsed.tasks && parsed.tasks.length > 0) {
      const validTasks = parsed.tasks.map(t => {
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
          teamsCount
        };
      });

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
 * 1. ВСЕГДА сначала пытается вызвать Gemini Flash LLM (Уровень 1).
 * 2. Если API недоступен (нет ключа, сбой сети, ошибка HTTP или таймаут) или вернул null/UNKNOWN —
 *    вызывает алгоритмический офлайн-парсер как надежный Fallback (Уровень 2).
 */
export async function resolveVoiceCommand(
  text: string,
  knownStandIds: string[] = [],
  onAiThinkingChange?: (thinking: boolean) => void
): Promise<VoiceAction> {
  if (isLlmVoiceEnhancerAvailable()) {
    onAiThinkingChange?.(true);
    try {
      const llmAction = await parseVoiceCommandWithLlm(text, knownStandIds);
      if (llmAction && llmAction.type !== 'UNKNOWN') {
        return llmAction;
      }
    } catch (err) {
      console.warn('[LineOps LLM] Ошибка при вызове Gemini API, переключаемся на офлайн-алгоритм:', err);
    } finally {
      onAiThinkingChange?.(false);
    }
  }

  // Fallback: алгоритмический парсер
  return parseVoiceCommandOffline(text, knownStandIds);
}

