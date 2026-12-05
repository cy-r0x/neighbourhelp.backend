import type {
  ModerationDecision,
  Role,
} from '../../../infra/prisma/generated/client.js';

export type AdminStats = {
  users: number;
  postsByStatus: Record<string, number>;
  pendingReports: number;
  emergencySimulations: number;
  moderationAudits: number;
};

export type AdminUserRow = {
  id: string;
  name: string;
  email: string;
  role: Role;
  isVerified: boolean;
  createdAt: Date;
  cursor: string;
};

export type AdminUserPage = {
  items: AdminUserRow[];
  nextCursor: string | null;
};

export type AdminEmergencyRow = {
  id: string;
  isTest: boolean;
  notes: string | null;
  createdAt: Date;
  helpRequest: {
    id: string;
    title: string;
    status: string;
  };
  reporter: {
    id: string;
    name: string;
    email: string;
  };
  cursor: string;
};

export type AdminEmergencyPage = {
  items: AdminEmergencyRow[];
  nextCursor: string | null;
};

export type AdminAuditRow = {
  id: string;
  decision: ModerationDecision;
  note: string | null;
  createdAt: Date;
  helpRequest: {
    id: string;
    title: string;
    status: string;
  };
  actor: {
    id: string;
    name: string;
    email: string;
  };
  cursor: string;
};

export type AdminAuditPage = {
  items: AdminAuditRow[];
  nextCursor: string | null;
};
