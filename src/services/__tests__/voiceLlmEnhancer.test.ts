import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
  parseVoiceCommandWithLlm,
  isLlmVoiceEnhancerAvailable,
  setCustomApiKey,
  resolveVoiceCommand
} from '../voiceLlmEnhancer';

describe('Voice LLM Enhancer (Gemini Flash)', () => {
  const origFetch = global.fetch;

  beforeEach(() => {
    vi.restoreAllMocks();
    setCustomApiKey(null);
  });

  afterEach(() => {
    global.fetch = origFetch;
    setCustomApiKey(null);
  });

  it('correctly parses complex natural language command via mocked Gemini response', async () => {
    const mockGeminiResponse = {
      candidates: [
        {
          content: {
            parts: [
              {
                text: JSON.stringify({
                  type: 'CREATE_TASK',
                  standId: '105',
                  defectId: 'ATA72',
                  defectName: 'Течь топлива из правого двигателя',
                  priority: 'AOG'
                })
              }
            ]
          }
        }
      ]
    };

    global.fetch = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => mockGeminiResponse
    } as Response);

    const action = await parseVoiceCommandWithLlm(
      'на сто пятой течет керосин из правого движка а ог',
      ['STAND_105', 'STAND_114']
    );

    expect(action).not.toBeNull();
    expect(action?.type).toBe('CREATE_TASK');
    if (action && action.type === 'CREATE_TASK') {
      expect(action.standId).toBe('STAND_105');
      expect(action.defectId).toBe('ATA72');
      expect(action.priority).toBe('AOG');
      expect(action.isAiEnhanced).toBe(true);
    }
  });

  it('gracefully returns null if network fails or API returns error', async () => {
    global.fetch = vi.fn().mockRejectedValue(new Error('Network error'));

    const action = await parseVoiceCommandWithLlm('вызов на 105', ['STAND_105']);
    expect(action).toBeNull();
  });

  it('gracefully returns null if API key is empty', async () => {
    setCustomApiKey('');
    const action = await parseVoiceCommandWithLlm('вызов на 105', ['STAND_105']);
    expect(action).toBeNull();
  });

  it('correctly parses custom crewCount for reinforced brigade', async () => {
    const mockGeminiResponse = {
      candidates: [
        {
          content: {
            parts: [
              {
                text: JSON.stringify({
                  type: 'CREATE_TASK',
                  standId: '114',
                  defectId: 'ATA72',
                  defectName: 'Отказ двигателя',
                  priority: 'URGENT',
                  crewCount: 5
                })
              }
            ]
          }
        }
      ]
    };

    global.fetch = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => mockGeminiResponse
    } as Response);

    const action = await parseVoiceCommandWithLlm(
      'на 114 срочно отправь 5 человек по двигателю',
      ['STAND_114']
    );

    expect(action).not.toBeNull();
    expect(action?.type).toBe('CREATE_TASK');
    if (action && action.type === 'CREATE_TASK') {
      expect(action.crewCount).toBe(5);
    }
  });

  it('correctly parses batch orders across multiple stands', async () => {
    const mockGeminiResponse = {
      candidates: [
        {
          content: {
            parts: [
              {
                text: JSON.stringify({
                  type: 'BATCH_CREATE_TASKS',
                  tasks: [
                    { standId: '101', defectId: 'ATA32', priority: 'ROUTINE' },
                    { standId: '102', defectId: 'ATA32', priority: 'ROUTINE' }
                  ]
                })
              }
            ]
          }
        }
      ]
    };

    global.fetch = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => mockGeminiResponse
    } as Response);

    const action = await parseVoiceCommandWithLlm(
      'плановый осмотр шасси на стоянки 101 и 102',
      ['STAND_101', 'STAND_102']
    );

    expect(action).not.toBeNull();
    expect(action?.type).toBe('BATCH_CREATE_TASKS');
    if (action && action.type === 'BATCH_CREATE_TASKS') {
      expect(action.tasks.length).toBe(2);
      expect(action.tasks[0].standId).toBe('STAND_101');
      expect(action.tasks[1].standId).toBe('STAND_102');
    }
  });

  it('checks availability of LLM enhancer when key is present', () => {
    expect(typeof isLlmVoiceEnhancerAvailable()).toBe('boolean');
  });

  describe('resolveVoiceCommand (LLM first, offline fallback)', () => {
    it('always prefers LLM if API is available (even for standard keywords)', async () => {
      const mockGeminiResponse = {
        candidates: [
          {
            content: {
              parts: [
                {
                  text: JSON.stringify({
                    type: 'CREATE_TASK',
                    standId: '114',
                    defectId: 'ATA72',
                    defectName: 'Отказ двигателя',
                    priority: 'AOG'
                  })
                }
              ]
            }
          }
        ]
      };

      global.fetch = vi.fn().mockResolvedValue({
        ok: true,
        json: async () => mockGeminiResponse
      } as Response);

      const thinkingStates: boolean[] = [];
      const action = await resolveVoiceCommand(
        'Срочный вызов на стоянку 114 тревога AOG отказ двигателя',
        ['STAND_114'],
        state => thinkingStates.push(state)
      );

      // LLM должен был вызваться первым, а не офлайн-парсер
      expect(global.fetch).toHaveBeenCalledTimes(1);
      expect(action.type).toBe('CREATE_TASK');
      expect((action as any).isAiEnhanced).toBe(true);
      expect(thinkingStates).toEqual([true, false]);
    });

    it('gracefully falls back to offline algorithm if LLM network fails', async () => {
      global.fetch = vi.fn().mockRejectedValue(new Error('Connection reset by peer'));

      const thinkingStates: boolean[] = [];
      const action = await resolveVoiceCommand(
        'Срочный вызов на стоянку 114 тревога AOG отказ двигателя',
        ['STAND_114', '114'],
        state => thinkingStates.push(state)
      );

      // При ошибке API команда всё равно успешно разобрана через офлайн-алгоритм
      expect(action.type).toBe('CREATE_TASK');
      if (action.type === 'CREATE_TASK') {
        expect(action.standId).toBe('114');
        expect(action.priority).toBe('AOG');
        expect(action.defectId).toBe('ATA72');
      }
      expect((action as any).isAiEnhanced).toBeUndefined();
      expect(thinkingStates).toEqual([true, false]);
    });

    it('falls back to offline algorithm when API key is not configured', async () => {
      setCustomApiKey('');

      const action = await resolveVoiceCommand('Погода метель', []);

      expect(action.type).toBe('SET_WEATHER');
      if (action.type === 'SET_WEATHER') {
        expect(action.mode).toBe('BLIZZARD');
      }
      expect((action as any).isAiEnhanced).toBeUndefined();
    });
  });
});

