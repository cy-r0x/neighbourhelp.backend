import type { NotificationType } from '../../../infra/prisma/generated/client.js';

export type NotificationView = {
  id: string;
  type: NotificationType;
  title: string;
  body: string;
  helpRequestId: string | null;
  actorId: string | null;
  actorName: string | null;
  readAt: Date | null;
  createdAt: Date;
  cursor: string;
};

export type NotificationPage = {
  items: NotificationView[];
  nextCursor: string | null;
};
