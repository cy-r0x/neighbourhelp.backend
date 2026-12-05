export type UserRole = 'MEMBER' | 'MODERATOR' | 'ADMIN';

export type PublicUser = {
  id: string;
  name: string;
  email: string;
  phone: string | null;
  role: UserRole;
  isVerified: boolean;
  locationId: string;
  ratingAvg: number | null;
  ratingCount: number;
  notifyNearbyPosts: boolean;
  notifyOffers: boolean;
  notifyMessages: boolean;
  location?: {
    id: string;
    latitude: number;
    longitude: number;
    label: string | null;
  };
  createdAt: Date;
  updatedAt: Date;
};

export type AuthorPublicView = {
  id: string;
  name: string;
  isVerified: boolean;
  ratingAvg: number | null;
  ratingCount: number;
};
