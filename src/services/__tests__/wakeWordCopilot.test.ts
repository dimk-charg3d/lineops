/**
 * Слово «Копилот» и устойчивость прослушивания: сбои сети, длинные команды,
 * слово, переписанное распознавателем в финале, зависший распознаватель.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { textAfterWakeWord, WakeWordSession, WAKE_SETTLE_MS, WAKE_STALL_MS } from '../voiceRecognition';

describe('слово «Копилот»', () => {
  it('находится в разных написаниях и искажениях', () => {
    expect(textAfterWakeWord('Копилот')).toBe('');
    expect(textAfterWakeWord('копилот, 104 течь масла')).toBe('104 течь масла');
    expect(textAfterWakeWord('ко-пилот отмена 104')).toBe('отмена 104');
    expect(textAfterWakeWord('ко пилот пауза')).toBe('пауза');
    expect(textAfterWakeWord('копи лот на 7 движок')).toBe('на 7 движок');
    expect(textAfterWakeWord('капилот на 16 шасси')).toBe('на 16 шасси');
    expect(textAfterWakeWord('копайлот продолжить')).toBe('продолжить');
    expect(textAfterWakeWord('copilot пауза')).toBe('пауза');
    expect(textAfterWakeWord('слушай копилот на 104 течь')).toBe('на 104 течь');
  });

  it('полное имя «ЛайнОпс Копилот» целиком не попадает в команду', () => {
    expect(textAfterWakeWord('ЛайнОпс Копилот, отмена 104')).toBe('отмена 104');
    expect(textAfterWakeWord('лайн опс копилот')).toBe('');
  });

  it('старое слово тоже работает, с новыми искажениями', () => {
    expect(textAfterWakeWord('лайнопс 104 течь масла')).toBe('104 течь масла');
    expect(textAfterWakeWord('лайм опс пауза')).toBe('пауза');
    expect(textAfterWakeWord('лайна пс пауза')).toBe('пауза');
  });

  it('не срабатывает на обычную речь', () => {
    for (const s of ['пилот доложил о течи', 'второй пилот на 104', 'копия лота', 'лайнер опора', 'капитан на 16']) {
      expect(textAfterWakeWord(s), s).toBeNull();
    }
  });
});

class FakeRec {
  lang = ''; continuous = false; interimResults = false; maxAlternatives = 1;
  onstart: any; onresult: any; onerror: any; onend: any;
  started = 0; aborted = false;
  start() { this.started++; }
  abort() { this.aborted = true; }
  emit(results: Array<{ text: string; final: boolean; alts?: string[] }>, resultIndex = 0) {
    const list = results.map(r => {
      const arr: any = [{ transcript: r.text }, ...(r.alts ?? []).map(a => ({ transcript: a }))];
      arr.isFinal = r.final;
      return arr;
    });
    this.onresult?.({ resultIndex, results: list });
  }
}

describe('WakeWordSession: устойчивость', () => {
  let rec: FakeRec;
  let made: number;
  let cb: { onWake: any; onCommand: any; onTimeout: any; onError: any };
  let session: WakeWordSession;

  beforeEach(() => {
    vi.useFakeTimers();
    (globalThis as any).window = (globalThis as any).window ?? {};
    (window as any).webkitSpeechRecognition = function () {};
    made = 0;
    cb = { onWake: vi.fn(), onCommand: vi.fn(), onTimeout: vi.fn(), onError: vi.fn() };
    session = new WakeWordSession(cb, () => { made++; return (rec = new FakeRec()); });
    session.start();
  });
  afterEach(() => { session.stop(); vi.useRealTimers(); });

  it('«Копилот» и команда в одной реплике', () => {
    rec.emit([{ text: 'копилот на 104', final: false }]);
    expect(cb.onWake).toHaveBeenCalledTimes(1);
    rec.emit([{ text: 'копилот на 104 течь масла', final: true }]);
    expect(cb.onCommand).toHaveBeenCalledWith('на 104 течь масла', []);
  });

  it('слово только в альтернативной гипотезе распознавателя', () => {
    rec.emit([{ text: 'кто пилот на 104 течь', final: true, alts: ['копилот на 104 течь'] }]);
    expect(cb.onWake).toHaveBeenCalledTimes(1);
    expect(cb.onCommand).toHaveBeenCalledWith('на 104 течь', expect.any(Array));
  });

  it('в финале слово переписано: команда не теряется', () => {
    rec.emit([{ text: 'копилот на 104', final: false }]);
    rec.emit([{ text: 'кто пилот на 104 течь масла', final: true }]);
    expect(cb.onCommand).toHaveBeenCalledWith('пилот на 104 течь масла', []);
  });

  it('длинная команда: окно ожидания продлевается, пока человек говорит', () => {
    rec.emit([{ text: 'копилот', final: false }]);
    let said = 'копилот на 104';
    for (let t = 0; t < 6; t++) {
      vi.advanceTimersByTime(2000);
      said += ` слово${t}`;
      rec.emit([{ text: said, final: false }]);
    }
    expect(cb.onTimeout).not.toHaveBeenCalled();
    expect(cb.onCommand).not.toHaveBeenCalled();
    rec.emit([{ text: said + ' конец', final: true }]);
    expect(cb.onCommand).toHaveBeenCalledTimes(1);
    expect(cb.onCommand.mock.calls[0][0]).toMatch(/^на 104 .* конец$/);
  });

  it('браузер не закрывает фразу (шум): команда принимается, когда текст перестал меняться', () => {
    rec.emit([{ text: 'копилот на 104 течь масла', final: false }]);
    vi.advanceTimersByTime(WAKE_SETTLE_MS - 100);
    expect(cb.onCommand).not.toHaveBeenCalled();
    vi.advanceTimersByTime(200);
    expect(cb.onCommand).toHaveBeenCalledTimes(1);
    expect(cb.onCommand).toHaveBeenCalledWith('на 104 течь масла', []);
    // поздний финал той же фразы не выполняет команду второй раз
    rec.emit([{ text: 'копилот на 104 течь масла', final: true }]);
    expect(cb.onCommand).toHaveBeenCalledTimes(1);
  });

  it('после команды сессия открывается заново, и слово снова слышно в «бесконечной» реплике', () => {
    const first = rec;
    rec.emit([{ text: 'копилот пауза', final: false }]);
    vi.advanceTimersByTime(WAKE_SETTLE_MS + 10);
    expect(cb.onCommand).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(300);
    expect(rec).not.toBe(first);
    expect(first.aborted).toBe(true);
    rec.emit([{ text: 'копилот продолжить', final: true }]);
    expect(cb.onCommand).toHaveBeenCalledTimes(2);
    expect(cb.onCommand).toHaveBeenLastCalledWith('продолжить', []);
  });

  it('одно слово без продолжения не висит дольше предела', () => {
    rec.emit([{ text: 'копилот', final: false }]);
    for (let t = 0; t < 12; t++) { vi.advanceTimersByTime(2000); rec.emit([{ text: 'копилот', final: false }]); }
    expect(cb.onTimeout).toHaveBeenCalledTimes(1);
    expect(cb.onCommand).not.toHaveBeenCalled();
  });

  it('в простое старая сессия меняется на новую', () => {
    const first = rec;
    for (let t = 0; t < 7; t++) { vi.advanceTimersByTime(10_000); rec.onerror({ error: 'no-speech' }); }
    expect(rec).not.toBe(first);
  });

  it('повторённое слово в следующей реплике не попадает в команду', () => {
    rec.emit([{ text: 'копилот', final: true }]);
    rec.emit([{ text: 'копилот', final: true }, { text: 'копилот отмена 104', final: true }], 1);
    expect(cb.onCommand).toHaveBeenCalledWith('отмена 104', []);
  });

  it('сбой сети не выключает прослушивание: перезапуск с паузой', () => {
    rec.onerror({ error: 'network' });
    rec.onend();
    expect(cb.onError).not.toHaveBeenCalled();
    expect(session.isEnabled).toBe(true);
    const before = made;
    vi.advanceTimersByTime(600);
    expect(made).toBe(before + 1);
    // сеть вернулась: снова слышим слово
    rec.emit([{ text: 'копилот пауза', final: true }]);
    expect(cb.onCommand).toHaveBeenCalledWith('пауза', []);
  });

  it('микрофон занят другим приложением: тоже переживаем', () => {
    rec.onerror({ error: 'audio-capture' });
    rec.onend();
    vi.advanceTimersByTime(1000);
    expect(cb.onError).not.toHaveBeenCalled();
    expect(session.isEnabled).toBe(true);
  });

  it('распознаватель завис без событий: открывается заново', () => {
    const before = made;
    vi.advanceTimersByTime(WAKE_STALL_MS + WAKE_STALL_MS / 3 + 10);
    expect(made).toBeGreaterThan(before);
  });

  it('сессия перезапустилась после слова: команда из следующей реплики принимается', () => {
    rec.emit([{ text: 'копилот', final: false }]);
    rec.onend();
    vi.advanceTimersByTime(300);
    rec.emit([{ text: 'на 104 течь масла', final: true }]);
    expect(cb.onCommand).toHaveBeenCalledWith('на 104 течь масла', []);
  });
});
