import { describe, it, expect } from 'vitest';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { VoiceMessageBubble } from '../VoiceMessageBubble';

describe('VoiceMessageBubble', () => {
  it('рендерит кнопку «Перевести» для голосового сообщения', () => {
    const html = renderToStaticMarkup(
      <VoiceMessageBubble
        id="msg-1"
        audioUrl="data:audio/webm;base64,GkXfo59ChoEBQveBAULygQ8="
        duration={5}
        transcription="Принято, направляемся к воздушному судну"
      />
    );

    expect(html).toContain('Перевести');
    expect(html).toContain('Голосовое');
  });

  it('содержит разметку аудиоплеера с длительностью', () => {
    const html = renderToStaticMarkup(
      <VoiceMessageBubble
        id="msg-2"
        audioUrl="data:audio/webm;base64,GkXfo59ChoEBQveBAULygQ8="
        duration={12}
      />
    );

    expect(html).toContain('0:12');
  });
});
