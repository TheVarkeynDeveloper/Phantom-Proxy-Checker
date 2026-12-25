# Minecraft Texture Studio

A browser-based Minecraft Java resource-pack editor. Draw pixel textures, import PNGs, build a version-aware resource-pack ZIP, and access AI generation only from a VIP account. API keys stay on the server.

## Run

- Node.js 20+
- `npm install`
- Configure `DATABASE_URL` and `SESSION_SECRET`
- `npm start`

AI image generation requires `OPENAI_API_KEY`. Admin bootstrap is a one-time claim flow using `ADMIN_SETUP_TOKEN`.
