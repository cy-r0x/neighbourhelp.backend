import type {
  HelpCategory,
  MediaKind,
  RequestStatus,
  Urgency,
} from '../../../infra/prisma/generated/client.js';

export type HelpRequestMediaView = {
  id: string;
  objectKey: string;
  url: string;
  mimeType: string;
  kind: MediaKind;
  sizeBytes: number;
  createdAt: Date;
};

export type HelpRequestView = {
  id: string;
  title: string;
  description: string;
  category: HelpCategory;
  urgency: Urgency;
  status: RequestStatus;
  authorId: string;
  location: {
    id: string;
    latitude: number;
    longitude: number;
    label: string | null;
  };
  media: HelpRequestMediaView[];
  createdAt: Date;
  updatedAt: Date;
};

export type NearbyHelpRequestView = HelpRequestView & {
  distanceKm: number;
  author: {
    id: string;
    name: string;
  };
  cursor: string;
};
