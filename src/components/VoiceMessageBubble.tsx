import React from 'react';
import { AudioMessagePlayer } from './AudioMessagePlayer';

interface VoiceMessageBubbleProps {
  id?: string;
  audioUrl: string;
  duration?: number | null;
  transcription?: string | null;
  onSaveTranscription?: (id: string, transcription: string) => void;
  senderRole?: string;
  senderName?: string;
}

export const VoiceMessageBubble: React.FC<VoiceMessageBubbleProps> = ({
  audioUrl,
  duration
}) => {
  return (
    <div className="flex flex-col gap-1 mt-0.5" onClick={e => e.stopPropagation()}>
      <AudioMessagePlayer src={audioUrl} duration={duration} />
    </div>
  );
};
