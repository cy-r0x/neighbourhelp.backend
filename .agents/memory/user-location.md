# User location

- Location is a separate Prisma model (`location.prisma`), required 1:1 with User.
- Fields: `latitude`, `longitude` (required), `label` (optional approximate area name).
- No `notificationRadiusKm` — nearby users use distance math on lat/lng.
- Registration must create Location + User together; User cannot exist without `locationId`.
