import 'dotenv/config';
import express from 'express';
import { randomBytes } from 'node:crypto';

const rooms = new Map();
const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

function code() {
  let value;
  do { value = Array.from(randomBytes(6), byte => alphabet[byte % alphabet.length]).join(''); } while (rooms.has(value));
  return value;
}
function send(res, status, data) {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
  res.end(JSON.stringify(data));
}
function emit(room, event, data, except) {
  const payload = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
  for (const [id, client] of room.clients) if (id !== except && client.res && !client.res.destroyed) client.res.write(payload);
}
function getReactions(room, messageId) {
  if (!room.reactions.has(messageId)) room.reactions.set(messageId, { like: new Set(), dislike: new Set() });
  return room.reactions.get(messageId);
}
function messageView(room, message, userId) {
  const votes = getReactions(room, message.id);
  const myReaction = votes.like.has(userId) ? 'like' : votes.dislike.has(userId) ? 'dislike' : null;
  return { ...message, reactions: { like: votes.like.size, dislike: votes.dislike.size }, myReaction };
}
function emitReaction(room, messageId) {
  const votes = getReactions(room, messageId);
  const base = { messageId, reactions: { like: votes.like.size, dislike: votes.dislike.size } };
  for (const [id, client] of room.clients) {
    if (!client.res || client.res.destroyed) continue;
    const myReaction = votes.like.has(id) ? 'like' : votes.dislike.has(id) ? 'dislike' : null;
    client.res.write(`event: reaction\ndata: ${JSON.stringify({ ...base, myReaction })}\n\n`);
  }
}
function emitAdmin(room) {
  const admin = room.clients.get(room.adminId);
  emit(room, 'admin', { adminId: room.adminId, adminName: admin?.name || '' });
}
function removeClient(room, client, roomCode) {
  room.clients.delete(client.id);
  room.mutedUsers.delete(client.id);
  emit(room, 'presence', { participants: [...room.clients.values()].map(({ id, name }) => ({ id, name })) });
  emit(room, 'left', { id: client.id, name: client.name });
  if (room.adminId === client.id) {
    const next = [...room.clients.values()].sort((a, b) => a.joinOrder - b.joinOrder)[0];
    room.adminId = next?.id || null;
    emitAdmin(room);
  }
  if (!room.clients.size) rooms.delete(roomCode);
}
function body(req) { return req.body || {}; }
function cleanName(name) {
  return String(name ?? '').trim().slice(0, 24);
}
const app = express();
const allowedOrigins = String(process.env.CORS_ORIGIN || '*').split(',').map(value => value.trim()).filter(Boolean);
app.use((req, res, next) => {
  const origin = req.headers.origin;
  if (allowedOrigins.includes('*')) res.setHeader('access-control-allow-origin', '*');
  else if (origin && allowedOrigins.includes(origin)) { res.setHeader('access-control-allow-origin', origin); res.setHeader('vary', 'Origin'); }
  res.setHeader('access-control-allow-methods', 'GET,POST,DELETE,OPTIONS');
  res.setHeader('access-control-allow-headers', 'content-type');
  if (req.method === 'OPTIONS') return res.status(204).end();
  next();
});
app.use(express.json({ limit: '2.1mb' }));
app.use(async (req, res) => {
  const url = new URL(req.originalUrl, `http://${req.headers.host || 'localhost'}`);
  try {
    if (req.method === 'POST' && url.pathname === '/api/rooms') {
      const data = await body(req);
      const name = cleanName(data.name);
      const user = cleanName(data.user);
      if (!name || !user) return send(res, 400, { error: 'Add a room name and your name to continue.' });
      const roomCode = code();
      const hostId = String(data.id || '').slice(0, 80);
      if (!hostId) return send(res, 400, { error: 'Could not identify the room host.' });
      const room = { code: roomCode, name, clients: new Map(), messages: [], images: new Map(), reactions: new Map(), adminId: hostId, locked: false, mutedUsers: new Set(), bannedUsers: new Set(), nextJoinOrder: 1 };
      rooms.set(roomCode, room);
      return send(res, 201, { code: roomCode });
    }
    const imageRoute = url.pathname.match(/^\/api\/rooms\/([A-Z0-9]+)\/images\/([a-f0-9]{16})$/);
    if (req.method === 'GET' && imageRoute) {
      const room = rooms.get(imageRoute[1]);
      const image = room?.images.get(imageRoute[2]);
      if (!image) return send(res, 404, { error: 'That image is no longer available.' });
      res.writeHead(200, { 'content-type': image.type, 'cache-control': 'private, max-age=3600', 'x-content-type-options': 'nosniff' });
      return res.end(image.data);
    }
    const route = url.pathname.match(/^\/api\/rooms\/([A-Z0-9]+)(?:\/(events|messages|signal|reactions|admin))?$/);
    if (route) {
      const [, roomCode, action] = route;
      const room = rooms.get(roomCode);
      if (!room) return send(res, 404, { error: 'That room code was not found. Check it and try again.' });
      if (req.method === 'GET' && !action) {
        const userId = url.searchParams.get('id') || '';
        return send(res, 200, { code: room.code, name: room.name, adminId: room.adminId, locked: room.locked, participants: [...room.clients.values()].map(({ id, name }) => ({ id, name })), messages: room.messages.map(message => messageView(room, message, userId)) });
      }
      if (req.method === 'POST' && !action) {
        const data = await body(req);
        const id = String(data.id || '').slice(0, 80);
        const name = cleanName(data.name);
        if (!id || !name) return send(res, 400, { error: 'Add your name to join the room.' });
        const existing = room.clients.get(id);
        if (room.bannedUsers.has(id)) return send(res, 403, { error: 'You were removed from this room by an administrator.' });
        if (room.locked && id !== room.adminId && !existing) return send(res, 423, { error: 'This room is locked by its administrator.' });
        if (existing) { existing.name = name; existing.res?.end(); }
        clearTimeout(existing?.cleanupTimer);
        const client = { id, name, res: null, cleanupTimer: null, pending: [], joinOrder: existing?.joinOrder ?? room.nextJoinOrder++ };
        room.clients.set(id, client);
        const others = [...room.clients.values()].filter(item => item.id !== id).map(({ id, name }) => ({ id, name }));
        emit(room, 'presence', { participants: [...room.clients.values()].map(({ id, name }) => ({ id, name })) });
        const joinText = `${name} joined ${room.name}`;
        const lastMessage = room.messages.at(-1);
        if (!existing && !(lastMessage?.system && lastMessage.text === joinText)) {
          const joinRecord = { id: randomBytes(8).toString('hex'), userId: id, user: name, text: joinText, time: Date.now(), system: true };
          room.messages.push(joinRecord);
          if (room.messages.length > 150) room.messages.shift();
          getReactions(room, joinRecord.id);
          emit(room, 'message', messageView(room, joinRecord, ''), id);
        }
        return send(res, 200, { code: room.code, name: room.name, adminId: room.adminId, locked: room.locked, forcedMuted: room.mutedUsers.has(id), mutedUsers: [...room.mutedUsers], participants: others, messages: room.messages.map(message => messageView(room, message, id)) });
      }
      if (req.method === 'GET' && action === 'events') {
        const id = url.searchParams.get('id');
        const client = room.clients.get(id);
        if (!client) return send(res, 404, { error: 'Join the room again to reconnect.' });
        client.res?.end();
        res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache, no-transform', 'connection': 'keep-alive', 'access-control-allow-origin': '*' });
        res.write(`event: ready\ndata: ${JSON.stringify({ participants: [...room.clients.values()].filter(item => item.id !== id).map(({ id, name }) => ({ id, name })), adminId: room.adminId, locked: room.locked, mutedUsers: [...room.mutedUsers] })}\n\n`);
        client.res = res;
        for (const signal of client.pending.splice(0)) res.write(`event: signal\ndata: ${JSON.stringify(signal)}\n\n`);
        req.on('close', () => {
          if (client.res !== res) return;
          client.res = null;
          client.cleanupTimer = setTimeout(() => {
            if (client.res || room.clients.get(id) !== client) return;
            removeClient(room, client, roomCode);
          }, 15000);
        });
        return;
      }
      if (req.method === 'POST' && action === 'messages') {
        const data = await body(req, 2_100_000);
        const client = room.clients.get(String(data.id));
        const message = String(data.text ?? '').trim().slice(0, 1000);
        const imageData = String(data.image ?? '');
        if (!client || (!message && !imageData)) return send(res, 400, { error: 'Add a message or image before sending.' });
        let imageUrl;
        let imageBuffer;
        let imageType;
        if (imageData) {
          const match = imageData.match(/^data:(image\/(?:png|jpeg|gif|webp));base64,([A-Za-z0-9+/]+={0,2})$/);
          if (!match) return send(res, 400, { error: 'Use a PNG, JPG, GIF, or WebP image.' });
          imageBuffer = Buffer.from(match[2], 'base64');
          imageType = match[1];
        }
        if (imageBuffer) {
          if (imageBuffer.length > 1_500_000) return send(res, 413, { error: 'Images must be 1.5 MB or smaller.' });
          if (room.images.size >= 30) return send(res, 409, { error: 'This room has reached its image limit.' });
          const imageId = randomBytes(8).toString('hex');
          room.images.set(imageId, { type: imageType, data: imageBuffer });
          imageUrl = `/api/rooms/${roomCode}/images/${imageId}`;
        }
        const record = { id: randomBytes(8).toString('hex'), userId: client.id, user: client.name, text: message, image: imageUrl, time: Date.now() };
        room.messages.push(record);
        if (room.messages.length > 150) room.messages.shift();
        getReactions(room, record.id);
        emit(room, 'message', messageView(room, record, ''), client.id);
        return send(res, 201, { message: messageView(room, record, client.id) });
      }
      if (req.method === 'POST' && action === 'reactions') {
        const data = await body(req);
        const client = room.clients.get(String(data.id));
        const message = room.messages.find(item => item.id === String(data.messageId));
        const reaction = String(data.reaction);
        if (!client || !message || !['like', 'dislike', 'none'].includes(reaction)) return send(res, 400, { error: 'That reaction could not be applied.' });
        const votes = getReactions(room, message.id);
        const current = votes.like.has(client.id) ? 'like' : votes.dislike.has(client.id) ? 'dislike' : null;
        votes.like.delete(client.id); votes.dislike.delete(client.id);
        if (reaction !== 'none' && reaction !== current) votes[reaction].add(client.id);
        emitReaction(room, message.id);
        return send(res, 200, { messageId: message.id, reactions: { like: votes.like.size, dislike: votes.dislike.size }, myReaction: votes.like.has(client.id) ? 'like' : votes.dislike.has(client.id) ? 'dislike' : null });
      }
      if (req.method === 'POST' && action === 'admin') {
        const data = await body(req);
        const actor = room.clients.get(String(data.id));
        const target = room.clients.get(String(data.targetId));
        if (!actor || room.adminId !== actor.id) return send(res, 403, { error: 'Only the room administrator can do that.' });
        if (data.action === 'lock' || data.action === 'unlock') {
          room.locked = data.action === 'lock';
          emit(room, 'room-state', { locked: room.locked });
          return send(res, 200, { locked: room.locked });
        }
        if (!target) return send(res, 404, { error: 'That user is no longer in the room.' });
        if (data.action === 'transfer') {
          room.adminId = target.id;
          emitAdmin(room);
          return send(res, 200, { adminId: room.adminId });
        }
        if (data.action === 'mute' || data.action === 'unmute') {
          if (target.id === actor.id) return send(res, 400, { error: 'You cannot moderate your own microphone.' });
          const muted = data.action === 'mute';
          if (muted) room.mutedUsers.add(target.id); else room.mutedUsers.delete(target.id);
          const moderation = { userId: target.id, muted };
          emit(room, 'moderation', moderation, target.id);
          if (target.res) target.res.write(`event: moderation\ndata: ${JSON.stringify({ ...moderation, self: true })}\n\n`);
          return send(res, 200, moderation);
        }
        if (data.action === 'kick') {
          room.bannedUsers.add(target.id);
          target.res?.write(`event: moderation\ndata: ${JSON.stringify({ userId: target.id, kicked: true, self: true })}\n\n`);
          target.res?.end();
          removeClient(room, target, roomCode);
          return send(res, 200, { kicked: true });
        }
        return send(res, 400, { error: 'Unknown administrator action.' });
      }
      if (req.method === 'POST' && action === 'signal') {
        const data = await body(req);
        const sender = room.clients.get(String(data.from));
        const recipient = room.clients.get(String(data.to));
        if (!sender || !recipient) return send(res, 404, { error: 'That player is no longer connected.' });
        if (room.mutedUsers.has(sender.id) && (data.kind === 'mic-state' && data.enabled || /(^|\n)a=(sendrecv|sendonly)(\r?$)/m.test(data.description?.sdp || ''))) return send(res, 403, { error: 'An administrator has muted your microphone.' });
        const signal = { from: sender.id, fromName: sender.name, description: data.description, candidate: data.candidate, kind: data.kind, enabled: data.enabled };
        if (recipient.res) recipient.res.write(`event: signal\ndata: ${JSON.stringify(signal)}\n\n`);
        else recipient.pending.push(signal);
        return send(res, 204, {});
      }
      if (req.method === 'DELETE' && !action) {
        const data = await body(req);
        const client = room.clients.get(String(data.id));
        if (client) {
          client.res?.end();
          removeClient(room, client, roomCode);
        }
        return send(res, 200, { ok: true });
      }
    }
    send(res, 404, { error: 'Not found' });
  } catch (error) {
    if (!res.headersSent) send(res, error.status || 500, { error: error.status ? error.message : 'Something went wrong. Please try again.' });
    else res.end();
    console.error(error);
  }
});

app.use((error, req, res, next) => {
  const status = error.status || (error.type === 'entity.too.large' ? 413 : 400);
  res.status(status).json({ error: status === 413 ? 'Request is too large.' : 'Invalid request body.' });
});

const port = Number(process.env.PORT || 3001);
app.listen(port, '0.0.0.0', () => console.log(`Partyline API is listening on port ${port}`));
