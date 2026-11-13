import { describe, it, expect } from 'vitest';
import { cleanWhisperText, DEFAULT_STT_URL, sttUrl, whisperPrompt, BASE_PROMPT } from '../whisperStt';
import { parseVoiceCommandOffline } from '../voiceCommandParser';

describe('локальное распознавание (Whisper)', () => {
  it('служебные пометки Whisper убираются, речь остаётся', () => {
    expect(cleanWhisperText(' [BLANK_AUDIO] ')).toBe('');
    expect(cleanWhisperText('(музыка) Копилот, открой параметры.')).toBe('Копилот, открой параметры.');
  });

  it('текст Whisper с пунктуацией и заглавными разбирается как обычно', () => {
    expect(parseVoiceCommandOffline('Копилот, открой аэропорт Пулково.', []).type).toBe('OPEN_AIRPORT');
    expect(parseVoiceCommandOffline('На 104 течь масла.', ['104'])).toMatchObject({ type: 'CREATE_TASK', standId: '104' });
  });

  it('по умолчанию — эта машина, порт 8178', () => {
    expect(sttUrl()).toBe(DEFAULT_STT_URL);
  });

  it('подсказка whisperPrompt автоматически подтягивает добавленные типы заявок', () => {
    expect(whisperPrompt()).toBe(BASE_PROMPT);
    expect(whisperPrompt([])).toBe(BASE_PROMPT);
    const custom = [{ name: 'Стук в районе грузового люка' }, { name: 'Замена фары подсветки крыла' }];
    const prompt = whisperPrompt(custom);
    expect(prompt).toContain('Стук в районе грузового люка');
    expect(prompt).toContain('Замена фары подсветки крыла');
  });
});
