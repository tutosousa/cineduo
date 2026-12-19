'use strict';

require('dotenv').config({ quiet: true });

const path = require('path');
const http = require('http');
const express = require('express');
const { Server } = require('socket.io');
const { RoomManager } = require('./src/rooms');
const { registerSignaling } = require('./src/signaling');
const { createIceProvider } = require('./src/ice');

const PUBLIC_DIR = path.join(__dirname, 'public');

// v1: host + 1 viewer. Para permitir mais pessoas, basta aumentar este número
// (o host já mantém uma conexão WebRTC separada para cada viewer).
const MAX_VIEWERS_PER_ROOM = 1;

/** Limite simples por IP para criação de salas. */
function rateLimiter(max, windowMs) {
  const hits = new Map();
  return (key) => {
    const now = Date.now();
    const entry = hits.get(key);
    if (!entry || now > entry.resetAt) {
      hits.set(key, { count: 1, resetAt: now + windowMs });
      if (hits.size > 5000) for (const [k, v] of hits) if (now > v.resetAt) hits.delete(k);
      return true;
    }
    entry.count++;
    return entry.count <= max;
  };
}

function createApp(options = {}) {
  const env = options.env || process.env;
  const rooms = new RoomManager({
    maxViewers: options.maxViewers ?? MAX_VIEWERS_PER_ROOM,
    secret: options.roomSecret ?? env.ROOM_SECRET,
  });
  const ice = createIceProvider(env);

  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', 1); // Render/Railway ficam atrás de proxy
  app.use(express.static(PUBLIC_DIR));

  app.get('/health', (req, res) => res.json({ ok: true }));

  app.get('/api/ice', async (req, res) => {
    res.set('Cache-Control', 'no-store');
    res.json(await ice.getIceConfig());
  });

  const canCreate = rateLimiter(20, 60_000);
  app.post('/api/salas', (req, res) => {
    if (!canCreate(req.ip)) {
      return res.status(429).json({ error: 'Muitas salas criadas em pouco tempo. Espere um minuto.' });
    }
    const room = rooms.create();
    res.status(201).json({ code: room.code, hostToken: room.hostToken });
  });

  app.get('/api/salas/:code', (req, res) => {
    const room = rooms.get(req.params.code);
    if (!room) return res.status(404).json({ exists: false });
    res.json({ exists: true, full: room.isFull(), hostOnline: !!room.hostSocketId });
  });

  app.get('/sala/:code', (req, res) => res.sendFile(path.join(PUBLIC_DIR, 'sala.html')));

  app.use((req, res) => res.status(404).type('text').send('Página não encontrada.'));

  const server = http.createServer(app);
  const io = new Server(server, {
    maxHttpBufferSize: 200_000,
    // Detecta mais rápido quem caiu (útil para liberar a vaga da sala)
    pingInterval: 10_000,
    pingTimeout: 8_000,
  });
  registerSignaling(io, rooms);

  const cleanupTimer = setInterval(() => rooms.cleanup(), 10 * 60 * 1000);
  cleanupTimer.unref();

  return { app, server, io, rooms, ice };
}

if (require.main === module) {
  const PORT = Number(process.env.PORT) || 3000;
  const { server, ice } = createApp();
  server.listen(PORT, () => {
    console.log(`🎬 CineDuo rodando em http://localhost:${PORT}`);
    const turn = ice.describe();
    console.log(turn ? `🔁 ${turn} configurado.` : 'ℹ️  Sem TURN configurado: entre redes muito restritas (4G, NAT) a conexão pode falhar. Veja o README.');
    if (!process.env.ROOM_SECRET) {
      console.log('ℹ️  ROOM_SECRET não definido: se o servidor reiniciar, o host precisará criar uma sala nova.');
    }
  });
}

module.exports = { createApp };
