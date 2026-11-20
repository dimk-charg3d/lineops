export type ChatRole = 'DISPATCHER' | 'SHIFT_LEAD' | 'ENGINEER' | 'PILOT';

export interface ChatMessage {
  id: string;
  room: string;
  senderId: string;
  senderName: string;
  senderRole: ChatRole;
  stand?: string | null;
  tail?: string | null;
  taskLabel?: string | null;
  recipientId: string; // workerId, 'desk', 'lead', 'crew_*', 'all', or pilot id
  text: string;
  photoUrl?: string | null;
  videoUrl?: string | null;
  fileUrl?: string | null;
  fileName?: string | null;
  fileSize?: number | null;
  audioUrl?: string | null;
  audioDuration?: number | null;
  transcription?: string | null;
  timestamp: number;
  simTime?: number | null;
  read?: boolean;
  edited?: boolean;
  editedAt?: number | null;
  deletedForEveryone?: boolean;
  reactions?: Record<string, string[]>;
}

export interface ChatAttachmentPayload {
  photoUrl?: string | null;
  videoUrl?: string | null;
  fileUrl?: string | null;
  fileName?: string | null;
  fileSize?: number | null;
  audioUrl?: string | null;
  audioDuration?: number | null;
  transcription?: string | null;
}

export interface ChatContact {
  id: string;
  name: string;
  role: ChatRole;
  stand?: string | null;
  tail?: string | null;
  currentTaskLabel?: string | null;
  currentTaskId?: string | null;
  isBrigade?: boolean;
  specialization?: string | null;
  isOnline: boolean;
  unreadCount: number;
  lastMessage?: ChatMessage | null;
  lastSeenAt?: number;
}

export interface ArchivedChatSummary {
  id: string;
  title: string;
  subtitle?: string;
  role: ChatRole;
  stand?: string | null;
  tail?: string | null;
  taskLabel?: string | null;
  lastMessageText?: string;
  timestamp: number;
  messageCount: number;
}
