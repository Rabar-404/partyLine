# Partyline (combined Next.js app)

This folder runs the Partyline interface and API together as one service. The React UI is served by Next.js, and the API is mounted on the same HTTP server at `/api`.

## Local development

Requires Node.js 20.19+ or 22.12+.

```sh
cd combined
npm install
cp .env.example .env
npm run dev
```

Open [http://localhost:3000](http://localhost:3000). Room invite routes are handled by Next.js, and the API is served from the same origin. For production, run `npm run build` and then `npm start`.

Room data is held in memory and disappears when the server restarts or everyone leaves a room.
