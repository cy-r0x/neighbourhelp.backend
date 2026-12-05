# Auth

- Routes: `POST /auth/register`, `POST /auth/login`, `POST /auth/refresh` (all `@Public()`).
- Access token: JWT (`sub`, `email`, `role`), short-lived.
- Refresh token: opaque random token; SHA-256 hash stored in `RefreshToken` table; rotated on refresh.
- Login: email + password only.
- Infra JWT/guard/decorators live in `src/infra/auth` (`JwtAuthModule`).
- Feature auth lives in `src/modules/auth` (`AuthModule`).
