import type {
  HelpCategory,
  ModerationDecision,
  ReportReason,
  ReportStatus,
  RequestStatus,
  Urgency,
} from '../../../infra/prisma/generated/client.js';

export type ModerationQueueReport = {
  id: string;
  reason: ReportReason;
  details: string | null;
  status: ReportStatus;
  createdAt: Date;
  reporter: {
    id: string;
    name: string;
  };
};

export type ModerationQueueItem = {
  id: string;
  title: string;
  description: string;
  category: HelpCategory;
  urgency: Urgency;
  status: RequestStatus;
  isEmergency: boolean;
  createdAt: Date;
  updatedAt: Date;
  pendingReportCount: number;
  author: {
    id: string;
    name: string;
  };
  reports: ModerationQueueReport[];
  cursor: string;
};

export type ModerationQueuePage = {
  items: ModerationQueueItem[];
  nextCursor: string | null;
};

export type ModerationActionResult = {
  helpRequestId: string;
  status: RequestStatus;
  decision: ModerationDecision;
};
