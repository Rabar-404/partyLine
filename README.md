# Partyline

A lightweight, account-free gaming chat app. The React frontend and Express backend run as separate services. Players can create a room, share its six-character code, chat with text and images, and talk over a peer-to-peer voice channel.

Chat messages support anonymous like and dislike reactions. Room admins can transfer the role, force-mute or kick members, and lock or unlock the room. If an admin leaves, the role passes to the earliest remaining member.

## Run locally

Requires Node.js 20.19 or later (or 22.12 or later). Install each service's dependencies in its own folder:

```sh
cd backend && npm install
cd ../frontend && npm install
```

Copy `backend/.env.example` to `backend/.env`, then start the API server in one terminal:

```sh
cd backend && cp .env.example .env && npm start
```

Start the React development server in another:

```sh
cd frontend && cp .env.example .env.local && npm run dev
```

Open [http://localhost:5173](http://localhost:5173). Set `VITE_API_URL` in `frontend/.env.local` to the public API base URL before building/deploying the frontend. Set `PORT` and `CORS_ORIGIN` on the backend; `CORS_ORIGIN` should include the frontend's public origin. The API does not serve frontend files. Room data is held in backend memory and disappears when the backend restarts or everyone leaves a room.

For production, build the frontend with `npm run build` inside `frontend` and host the generated `frontend/dist` directory as a static site. Deploy `backend` as a Node service. Configure the static host to serve `index.html` for `/room/<code>` routes so invite links open directly.

## Voice

Allow microphone access when prompted. Voice is sent directly between players using WebRTC; the API only forwards room and connection setup messages. Microphone access works on `localhost` and HTTPS sites. Some networks may require a TURN relay for voice connections.

The Voice Channel card can capture audio from a shared browser tab or window. Choose a source that offers audio sharing, enable its audio option in the browser prompt, then turn on your mic to send the mixed audio to the room. Browser and operating-system support for window audio varies.

## Images

Use the plus button next to the message field to attach a PNG, JPG, GIF, or WebP image up to 1.5 MB. Images are held in backend memory while the room is active.
