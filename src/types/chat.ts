export type ChatRole = 'DISPATCHER' | 'SHIFT_LEAD' | 'ENGINEER' | 'PILOT';

export interface ChatMessage {
  id: string;
  room: string;
  senderId: string;
  senderName: string;
  senderRole: ChatRole;
  stand?: string | null;
  tail?: string | null;
  recipientId: string; // workerId, 'desk', 'all', or pilot id
  text: string;
  photoUrl?: string | null;
  timestamp: number;
  read?: boolean;
}

export interface ChatContact {
  id: string;
  name: string;
  role: ChatRole;
  stand?: string | null;
  tail?: string | null;
  specialization?: string | null;
  isOnline: boolean;
  unreadCount: number;
  lastMessage?: ChatMessage | null;
  lastSeenAt?: number;
}
