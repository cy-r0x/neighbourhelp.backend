export class RegisterDto {
  name!: string;
  email!: string;
  phone?: string;
  password!: string;
  latitude!: number;
  longitude!: number;
  label?: string;
  /** Capstone fixed OTP — no SMS/email provider. */
  otp!: string;
}

export class LoginDto {
  email!: string;
  password!: string;
}

export class RefreshTokenDto {
  refreshToken!: string;
}
