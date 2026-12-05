export class CreateUserDto {
  name!: string;
  email!: string;
  phone?: string;
  password!: string;
  latitude!: number;
  longitude!: number;
  label?: string;
}

export class UpdateUserDto {
  name?: string;
  phone?: string;
  latitude?: number;
  longitude?: number;
  label?: string;
}
