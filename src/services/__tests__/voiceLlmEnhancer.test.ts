import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
  parseVoiceCommandWithLlm,
  isLlmVoiceEnhancerAvailable,
  setCustomApiKey,
  resolveVoiceCommand
} from '../voiceLlmEnhancer';

describe('Voice LLM Enhancer (бесплатная нейросеть)', () => {
  const origFetch = global.fetch;

  beforeEach(() => {
    vi.restoreAllMocks();
    setCustomApiKey(null);
  });

  afterEach(() => {
    global.fetch = origFetch;
    setCustomApiKey(null);
  });

  it('correctly parses complex natural language command via mocked LLM response', async () => {
    const mockLlmResponse = {
      choices: [{ message: { content: JSON.stringify({
                  type: 'CREATE_TASK',
                  standId: '105',
                  defectId: 'ATA72',
                  defectName: 'Течь топлива из правого двигателя',
                  priority: 'AOG'
                }) } }]
    };

    global.fetch = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => mockLlmResponse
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
    const mockLlmResponse = {
      choices: [{ message: { content: JSON.stringify({
                  type: 'CREATE_TASK',
                  standId: '114',
                  defectId: 'ATA72',
                  defectName: 'Отказ двигателя',
                  priority: 'URGENT',
                  crewCount: 5
                }) } }]
    };

    global.fetch = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => mockLlmResponse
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
    const mockLlmResponse = {
      choices: [{ message: { content: JSON.stringify({
                  type: 'BATCH_CREATE_TASKS',
                  tasks: [
                    { standId: '101', defectId: 'ATA32', priority: 'ROUTINE' },
                    { standId: '102', defectId: 'ATA32', priority: 'ROUTINE' }
                  ]
                }) } }]
    };

    global.fetch = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => mockLlmResponse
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

  it('шлёт OpenAI-совместимый запрос без ключа и понимает JSON в ```-обёртке с составом по квалификациям', async () => {
    const body = '```json\n' + JSON.stringify({
      type: 'CREATE_TASK', standId: 'E38', defectId: 'ATA72', defectName: 'Двигатель', priority: 'URGENT',
      crew: [{ categoryCode: 'B1', count: 4 }, { categoryCode: 'A', count: 2 }, { categoryCode: 'X', count: 9 }]
    }) + '\n```';
    global.fetch = vi.fn().mockResolvedValue({ ok: true, json: async () => ({ choices: [{ message: { content: body } }] }) } as Response);

    const action = await parseVoiceCommandWithLlm('отправь шестерых на сорок восьмую', ['E38', 'D18']);

    const [url, init] = (global.fetch as ReturnType<typeof vi.fn>).mock.calls[0];
    expect(String(url)).toContain('pollinations');
    expect((init as RequestInit).headers).not.toHaveProperty('Authorization');
    const sent = JSON.parse((init as RequestInit).body as string);
    expect(sent.messages[0].content).toContain('E38, D18');
    expect(sent.messages[1]).toEqual({ role: 'user', content: 'отправь шестерых на сорок восьмую' });
    if (action?.type !== 'CREATE_TASK') throw new Error('ожидался CREATE_TASK');
    expect(action.standId).toBe('E38');
    expect(action.crew).toEqual([{ categoryCode: 'B1', count: 4 }, { categoryCode: 'A', count: 2 }]);
  });

  describe('resolveVoiceCommand (офлайн-парсер первым, нейросеть для непонятного)', () => {
    it('понятную команду разбирает офлайн, не обращаясь к нейросети', async () => {
      global.fetch = vi.fn();
      const thinking: boolean[] = [];
      const action = await resolveVoiceCommand('на е38 движок, на д18 шасси', ['E38', 'D18'], t => thinking.push(t));
      expect(action.type).toBe('BATCH_CREATE_TASKS');
      expect(global.fetch).not.toHaveBeenCalled();
      expect(thinking).toEqual([]);
    });

    it('непонятную фразу отдаёт нейросети', async () => {
      global.fetch = vi.fn().mockResolvedValue({
        ok: true,
        json: async () => ({ choices: [{ message: { content: JSON.stringify({ type: 'SET_WEATHER', mode: 'RAIN' }) } }] })
      } as Response);
      const thinking: boolean[] = [];
      const action = await resolveVoiceCommand('кажись, морось начинается', [], t => thinking.push(t));
      expect(global.fetch).toHaveBeenCalledTimes(1);
      expect(action.type).toBe('SET_WEATHER');
      expect((action as any).isAiEnhanced).toBe(true);
      expect(thinking).toEqual([true, false]);
    });

    it('если нейросеть недоступна — остаётся UNKNOWN, без исключений', async () => {
      global.fetch = vi.fn().mockRejectedValue(new Error('Connection reset by peer'));
      const action = await resolveVoiceCommand('кажись, морось начинается', []);
      expect(action.type).toBe('UNKNOWN');
    });

    it('берёт лучшую гипотезу распознавания, не вызывая нейросеть', async () => {
      global.fetch = vi.fn();
      const action = await resolveVoiceCommand('на е 99 движок', ['E38', 'D18'], undefined, ['на е 38 движок']);
      expect(global.fetch).not.toHaveBeenCalled();
      expect(action.type).toBe('CREATE_TASK');
      if (action.type === 'CREATE_TASK') expect(action.standId).toBe('E38');
    });

    it('нейросеть можно отключить', async () => {
      setCustomApiKey('');
      global.fetch = vi.fn();
      const action = await resolveVoiceCommand('кажись, морось начинается', []);
      expect(action.type).toBe('UNKNOWN');
      expect(global.fetch).not.toHaveBeenCalled();
    });
  });
});
