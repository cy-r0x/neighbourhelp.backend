export type ConversationPeerView = {
  id: string;
  name: string;
};

export type ConversationView = {
  id: string;
  peer: ConversationPeerView;
  lastMessage: string;
  updatedAt: Date;
  unread: number;
  youBlocked: boolean;
  blockedByPeer: boolean;
  cursor: string;
};

export type MessageView = {
  id: string;
  conversationId: string;
  senderId: string;
  body: string;
  createdAt: Date;
  cursor: string;
};
