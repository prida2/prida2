// Native Node server for the hosted V42 game. The game and rooms share an origin.
import http from 'node:http';
import { withWatermark } from './page-credit.mjs';
import { readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { acceptsMatch, applyRoom, createRoom, makeCode, GRACE_MS, MAX_PLAYERS, ROOM_TTL, RoomError } from './room.mjs';

const BODY_LIMIT = 4096;
const ROOM_ROUTE = /^\/api\/rooms\/([a-z0-9]{6})\/(join|sync|ready|start|rescue|reset|leave)$/i;

async function readAsset(name, type) {
  const raw = await readFile(new URL(name, import.meta.url));
  const bytes = name === 'index.html' ? Buffer.from(withWatermark(raw.toString('utf8'))) : raw;
  const tag = '"' + createHash('sha256').update(bytes).digest('base64url') + '"';
  return { bytes, type, tag };
}

function sendAsset(req, res, asset, filename) {
  res.setHeader('Cache-Control', 'public, no-cache');
  res.setHeader('ETag', asset.tag);
  if (req.headers['if-none-match'] === asset.tag) {
    res.writeHead(304);
    return res.end();
  }
  if (filename) res.setHeader('Content-Disposition', 'attachment; filename="' + filename + '"');
  res.writeHead(200, { 'Content-Type': asset.type, 'Content-Length': asset.bytes.length });
  res.end(req.method === 'HEAD' ? undefined : asset.bytes);
}

function json(res, status, data) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(data));
}

async function readBody(req) {
  if (req.headers['content-type']?.split(';')[0].trim().toLowerCase() !== 'application/json') {
    throw new RoomError(415, 'Use the application/json content type.');
  }
  let size = 0;
  const chunks = [];
  for await (const chunk of req) {
    size += chunk.length;
    if (size > BODY_LIMIT) throw new RoomError(413, 'This request is too large.');
    chunks.push(chunk);
  }
  try {
    const data = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    if (data && typeof data === 'object' && !Array.isArray(data)) return data;
  } catch { /* Send one consistent validation error for malformed bodies. */ }
  throw new RoomError(400, 'Send a JSON object.');
}

function checkOrigin(req, serviceOrigin) {
  const origin = req.headers.origin;
  if (!origin || origin === serviceOrigin) return;
  if (URL.canParse(origin)) {
    const url = new URL(origin);
    if (['https:', 'http:'].includes(url.protocol) && url.origin === origin && url.host === req.headers.host) return;
  }
  throw new RoomError(403, 'Open the game from this server’s address.');
}

export async function createServer({ now = Date.now, externalURL = process.env.RENDER_EXTERNAL_URL } = {}) {
  const [page, lanKit, watermark] = await Promise.all([
    readAsset('index.html', 'text/html; charset=utf-8'),
    readAsset('horizon-coast-lan.zip', 'application/zip'),
    readAsset('watermark.js', 'text/javascript; charset=utf-8')
  ]);
  const serviceOrigin = externalURL ? new URL(externalURL).origin : null;
  const rooms = new Map();
  const recentCreates = new Map();

  function openRoom(body, time, publicMatch) {
    for (const [code, room] of rooms) {
      const expired = time - room.updatedAt > ROOM_TTL;
      const occupied = room.players.some(p => !p.left && (room.phase !== 'lobby' || time - p.seenAt <= GRACE_MS));
      if (expired || !occupied) rooms.delete(code);
    }
    for (const [key, entry] of recentCreates) {
      if (time - entry.at > 90000 || !rooms.has(entry.code)) recentCreates.delete(key);
    }
    const key = typeof body.clientKey === 'string' && /^[a-zA-Z0-9_-]{22,128}$/.test(body.clientKey) ? body.clientKey : null;
    const entry = recentCreates.get(key);
    if (entry) {
      const existing = rooms.get(entry.code);
      if (existing.publicMatch === publicMatch && existing.players.some(p => p.id === entry.playerId && !p.left && time - p.seenAt <= GRACE_MS)) {
        return applyRoom(existing, 'join', { clientKey: key }, time);
      }
    }
    if (publicMatch) {
      for (const room of rooms.values()) {
        if (!acceptsMatch(room, time)) continue;
        const joined = applyRoom(room, 'join', body, time);
        if (key) recentCreates.set(key, { code: room.code, playerId: joined.playerId, at: time });
        return joined;
      }
    }
    if (rooms.size >= 256) throw new RoomError(429, 'The server is full. Try again later.');
    let code = makeCode();
    while (rooms.has(code)) code = makeCode();
    const { room, response } = createRoom(code, body, time, publicMatch);
    rooms.set(code, room);
    if (key) recentCreates.set(key, { code, playerId: response.playerId, at: time });
    return response;
  }

  return http.createServer({ requestTimeout: 10000, headersTimeout: 10000 }, async (req, res) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    try {
      const path = new URL(req.url, 'http://localhost').pathname;
      if (req.method === 'GET' || req.method === 'HEAD') {
        if (path === '/' || path === '/index.html') return sendAsset(req, res, page);
        if (path === '/watermark.js') return sendAsset(req, res, watermark);
        if (path === '/horizon-coast-lan.zip') return sendAsset(req, res, lanKit, 'Horizon-Coast-LAN-V42.zip');
        if (path === '/healthz') return json(res, 200, { status: 'ok' });
        if (path === '/api/info') return json(res, 200, { version: 42, hosted: true, lan: false, maxPlayers: MAX_PLAYERS, urls: [] });
        if (path === '/favicon.ico') { res.writeHead(204); return res.end(); }
      }
      const match = ROOM_ROUTE.exec(path);
      const publicMatch = path === '/api/rooms/match';
      if (req.method !== 'POST' || (path !== '/api/rooms/create' && !publicMatch && !match)) {
        throw new RoomError(404, 'Address not found.');
      }
      checkOrigin(req, serviceOrigin);
      const body = await readBody(req);
      const time = now();
      if (!match) return json(res, 201, openRoom(body, time, publicMatch));
      const code = match[1].toUpperCase();
      const room = rooms.get(code);
      if (!room) throw new RoomError(404, 'Room not found. Check the room code.');
      if (time - room.updatedAt > ROOM_TTL) {
        rooms.delete(code);
        throw new RoomError(410, 'This room has closed.');
      }
      const reply = applyRoom(room, match[2].toLowerCase(), body, time);
      if (!room.players.some(p => !p.left)) rooms.delete(code);
      return json(res, 200, reply);
    } catch (err) {
      if (!(err instanceof RoomError)) console.error(err.message);
      if (!res.headersSent) {
        const known = err instanceof RoomError;
        json(res, known ? err.status : 500, { error: known ? err.message : 'The server could not process this request.' });
      }
    }
  });
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const port = Number(process.env.PORT || 8080);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('PORT must be an integer from 1 to 65535.');
  const server = await createServer();
  server.listen(port, '0.0.0.0', () => console.log('Horizon Coast V42 listening on 0.0.0.0:' + port));
  const stop = () => server.close();
  process.once('SIGTERM', stop);
  process.once('SIGINT', stop);
}
