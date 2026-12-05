export type UserRole = 'MEMBER' | 'MODERATOR' | 'ADMIN';

export type PublicUser = {
  id: string;
  email: string;
  phone: string | null;
  role: UserRole;
  isVerified: boolean;
  notificationRadiusKm: number;
  locationId: string;
  createdAt: Date;
  updatedAt: Date;
};
