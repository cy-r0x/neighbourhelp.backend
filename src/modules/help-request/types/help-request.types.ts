import type {
  HelpCategory,
  MediaKind,
  RequestStatus,
  Urgency,
} from '../../../infra/prisma/generated/client.js';
import type {
  FeedbackEnrichment,
  OfferEnrichment,
} from './help-offer.types.js';

export type HelpRequestMediaView = {
  id: string;
  objectKey: string;
  url: string;
  mimeType: string;
  kind: MediaKind;
  sizeBytes: number;
  createdAt: Date;
};

export type EmergencySimulationSummary = {
  id: string;
  isTest: boolean;
  createdAt: Date;
};

export type HelpRequestView = {
  id: string;
  title: string;
  description: string;
  category: HelpCategory;
  urgency: Urgency;
  status: RequestStatus;
  isEmergency: boolean;
  authorId: string;
  location: {
    id: string;
    latitude: number;
    longitude: number;
    label: string | null;
  };
  media: HelpRequestMediaView[];
  emergencySimulation: EmergencySimulationSummary | null;
  createdAt: Date;
  updatedAt: Date;
  offerCount: number;
  myOffer: OfferEnrichment['myOffer'];
  acceptedOffer: OfferEnrichment['acceptedOffer'];
  myFeedback: FeedbackEnrichment['myFeedback'];
  feedbackPending: boolean;
};

export type NearbyHelpRequestView = HelpRequestView & {
  distanceKm: number;
  author: {
    id: string;
    name: string;
    isVerified: boolean;
    ratingAvg: number | null;
    ratingCount: number;
  };
  cursor: string;
};
