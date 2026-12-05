export class RegisterDto {
  email!: string;
  phone?: string;
  password!: string;
  latitude!: number;
  longitude!: number;
  label?: string;
}

export class LoginDto {
  email!: string;
  password!: string;
}

export class RefreshTokenDto {
  refreshToken!: string;
}
