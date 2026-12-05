export class CreateUserDto {
  email!: string;
  phone?: string;
  password!: string;
  latitude!: number;
  longitude!: number;
  label?: string;
  notificationRadiusKm?: number;
}

export class UpdateUserDto {
  phone?: string;
  latitude?: number;
  longitude?: number;
  label?: string;
  notificationRadiusKm?: number;
}
