import type { OfferStatus, RequestStatus } from '../../../infra/prisma/generated/client.js';

export type OfferHelperView = {
  id: string;
  name: string;
};

export type OfferSummaryView = {
  id: string;
  status: OfferStatus;
  helperId: string;
  helperName?: string;
};

export type HelpOfferView = {
  id: string;
  helpRequestId: string;
  status: OfferStatus;
  helper: OfferHelperView;
  post: {
    id: string;
    title: string;
    status: RequestStatus;
    feedbackPending?: boolean;
  };
  createdAt: Date;
  updatedAt: Date;
  cursor: string;
};

export type OfferEnrichment = {
  offerCount: number;
  myOffer: OfferSummaryView | null;
  acceptedOffer: OfferSummaryView | null;
};

export type FeedbackSummaryView = {
  id: string;
  rating: number;
  comment: string | null;
};

export type FeedbackEnrichment = {
  myFeedback: FeedbackSummaryView | null;
  feedbackPending: boolean;
};
