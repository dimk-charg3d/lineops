import { describe, it, expect } from 'vitest';
import { parseVoiceCommandOffline, resolveSpokenAirport } from '../voiceCommandParser';

const parse = (t: string) => parseVoiceCommandOffline(t, ['104', '115', '16']);

describe('копилот: окна и аэропорты', () => {
  it('параметры и закрытие окон', () => {
    expect(parse('открой параметры').type).toBe('OPEN_SETTINGS');
    expect(parse('Копилот, покажи настройки смены').type).toBe('OPEN_SETTINGS');
    expect(parse('закрой окно').type).toBe('CLOSE_WINDOWS');
    expect(parse('закрой').type).toBe('CLOSE_WINDOWS');
  });

  it('аэропорты: по слову «аэропорт» — любой, без него — известные, в любом падеже', () => {
    expect(parse('открой аэропорт Пулково')).toMatchObject({ type: 'OPEN_AIRPORT', query: 'пулково' });
    expect(parse('загрузи аэропорт Магадан')).toMatchObject({ type: 'OPEN_AIRPORT', query: 'магадан' });
    expect(parse('перейди в Казань')).toMatchObject({ type: 'OPEN_AIRPORT', query: 'казань' });
    expect(resolveSpokenAirport('казани')).toBe('UWKD');
    expect(resolveSpokenAirport('пулкове')).toBe('ULLI');
    expect(parse('вернись в Шереметьево').type).toBe('OPEN_SVO');
    expect(parse('открой свой полигон').type).toBe('OPEN_CUSTOM');
  });

  it('вызовы и прежние команды не задеты', () => {
    expect(parse('открой вызов на 104 течь масла').type).not.toBe('OPEN_AIRPORT');
    expect(parse('покажи вызовы').type).not.toBe('OPEN_AIRPORT');
    expect(parse('пауза').type).toBe('TOGGLE_PAUSE');
    expect(parse('включи метель').type).toBe('SET_WEATHER');
  });
});
