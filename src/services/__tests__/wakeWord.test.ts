/**
 * Слово-активатор «ЛайнОпс»: поиск слова в реплике и автомат ожидания команды.
 * Распознаватель подменён: тест подаёт события так же, как Web Speech в непрерывном режиме.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { textAfterWakeWord, WakeWordSession, WAKE_COMMAND_WINDOW_MS } from '../voiceRecognition';

describe('textAfterWakeWord', () => {
  it('находит слово в разных написаниях и отдаёт остаток', () => {
    expect(textAfterWakeWord('ЛайнОпс')).toBe('');
    expect(textAfterWakeWord('лайн опс 104 течь масла')).toBe('104 течь масла');
    expect(textAfterWakeWord('Лайн-опс, отмена 104')).toBe('отмена 104');
    expect(textAfterWakeWord('line ops пауза')).toBe('пауза');
    expect(textAfterWakeWord('ляйнопс вызов на 16')).toBe('вызов на 16');
    expect(textAfterWakeWord('лайн обс на 7 движок')).toBe('на 7 движок');
  });

  it('новые искажения слова тоже находятся', () => {
    expect(textAfterWakeWord('копелот пауза')).toBe('пауза');
    expect(textAfterWakeWord('капилод на 16 шасси')).toBe('на 16 шасси');
    expect(textAfterWakeWord('компилот отмена 104')).toBe('отмена 104');
    expect(textAfterWakeWord('ко пайлот продолжить')).toBe('продолжить');
    expect(textAfterWakeWord('co-pilot пауза')).toBe('пауза');
    expect(textAfterWakeWord('kopilot пауза')).toBe('пауза');
    expect(textAfterWakeWord('лаин опс пауза')).toBe('пауза');
    expect(textAfterWakeWord('лэйн опс пауза')).toBe('пауза');
    expect(textAfterWakeWord('line ops пауза')).toBe('пауза');
    expect(textAfterWakeWord('лайнэпс 104 течь')).toBe('104 течь');
  });

  it('не срабатывает на обычную речь', () => {
    for (const s of ['на 104 течь масла', 'лайнер опсовый', 'пауза', 'политика опс', 'обслуживание лайнера']) {
      expect(textAfterWakeWord(s), s).toBeNull();
    }
  });
});

/** Подменный распознаватель: тест вызывает emit как браузер */
class FakeRec {
  lang = ''; continuous = false; interimResults = false; maxAlternatives = 1;
  onresult: any; onerror: any; onend: any;
  started = 0; aborted = false;
  start() { this.started++; }
  abort() { this.aborted = true; }
  /** results: [{ text, final, alts? }] от resultIndex */
  emit(results: Array<{ text: string; final: boolean; alts?: string[] }>, resultIndex = 0) {
    const list = results.map(r => {
      const arr: any = [{ transcript: r.text }, ...(r.alts ?? []).map(a => ({ transcript: a }))];
      arr.isFinal = r.final;
      return arr;
    });
    this.onresult?.({ resultIndex, results: list });
  }
}

describe('WakeWordSession', () => {
  let rec: FakeRec;
  let cb: { onWake: any; onCommand: any; onTimeout: any; onError: any };
  let session: WakeWordSession;

  beforeEach(() => {
    vi.useFakeTimers();
    (globalThis as any).window = (globalThis as any).window ?? {};
    (window as any).webkitSpeechRecognition = function () {};
    cb = { onWake: vi.fn(), onCommand: vi.fn(), onTimeout: vi.fn(), onError: vi.fn() };
    session = new WakeWordSession(cb, () => (rec = new FakeRec()));
    session.start();
  });
  afterEach(() => { session.stop(); vi.useRealTimers(); });

  it('открывает непрерывное распознавание', () => {
    expect(rec.started).toBe(1);
    expect(rec.continuous).toBe(true);
    expect(rec.interimResults).toBe(true);
  });

  it('слово и команда в одной реплике', () => {
    rec.emit([{ text: 'лайнопс', final: false }]);
    expect(cb.onWake).toHaveBeenCalledTimes(1);            // анимация сразу, по промежуточному результату
    rec.emit([{ text: 'лайнопс 104 течь масла', final: true, alts: ['лайн опс 104 течь масла'] }]);
    expect(cb.onCommand).toHaveBeenCalledWith('104 течь масла', ['104 течь масла']);
    expect(cb.onWake).toHaveBeenCalledTimes(1);
  });

  it('слово отдельно, команда следующей репликой', () => {
    rec.emit([{ text: 'лайнопс', final: true }]);
    expect(cb.onWake).toHaveBeenCalledTimes(1);
    expect(cb.onCommand).not.toHaveBeenCalled();
    rec.emit([{ text: 'лайнопс', final: true }, { text: 'отмена 104', final: true }], 1);
    expect(cb.onCommand).toHaveBeenCalledWith('отмена 104', []);
  });

  it('без команды за отведённое время: таймаут', () => {
    rec.emit([{ text: 'лайнопс', final: true }]);
    vi.advanceTimersByTime(WAKE_COMMAND_WINDOW_MS + 10);
    expect(cb.onTimeout).toHaveBeenCalledTimes(1);
    // после таймаута обычная речь снова игнорируется
    rec.emit([{ text: 'лайнопс', final: true }, { text: 'на 104 течь масла', final: true }], 1);
    expect(cb.onCommand).not.toHaveBeenCalled();
  });

  it('обычная речь без слова не считается командой', () => {
    rec.emit([{ text: 'на 104 течь масла', final: true }]);
    expect(cb.onWake).not.toHaveBeenCalled();
    expect(cb.onCommand).not.toHaveBeenCalled();
  });

  it('после команды снова ждёт слово', () => {
    rec.emit([{ text: 'лайнопс пауза', final: true }]);
    rec.emit([{ text: 'лайнопс пауза', final: true }, { text: 'продолжить', final: true }], 1);
    expect(cb.onCommand).toHaveBeenCalledTimes(1);
    rec.emit([{ text: 'лайнопс пауза', final: true }, { text: 'продолжить', final: true }, { text: 'лайнопс продолжить', final: true }], 2);
    expect(cb.onCommand).toHaveBeenCalledTimes(2);
  });

  it('браузер закрыл сессию: перезапуск, пока включено', () => {
    const first = rec;
    first.onend();
    vi.advanceTimersByTime(400);
    expect(rec).not.toBe(first);
    expect(rec.started).toBe(1);
  });

  it('отказ в доступе к микрофону выключает прослушивание и сообщает об ошибке', () => {
    rec.onerror({ error: 'not-allowed' });
    expect(cb.onError).toHaveBeenCalled();
    rec.onend();
    vi.advanceTimersByTime(1000);
    expect(session.isEnabled).toBe(false);
  });

  it('тишина и штатный abort не считаются ошибкой', () => {
    rec.onerror({ error: 'no-speech' });
    rec.onerror({ error: 'aborted' });
    expect(cb.onError).not.toHaveBeenCalled();
  });

  it('stop закрывает распознавание и больше не перезапускает', () => {
    const r = rec;
    session.stop();
    expect(r.aborted).toBe(true);
    vi.advanceTimersByTime(2000);
    expect(rec).toBe(r);
  });
});
