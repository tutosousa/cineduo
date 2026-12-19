'use strict';

const crypto = require('crypto');
const { normalizeCode } = require('./rooms');

const REACTIONS = new Set(['❤️', '😂', '😱']);
const MAX_CHAT_LENGTH = 500;

/**
 * Eventos (cliente -> servidor):
 *   join     {code, hostToken?, viewerToken?, sharing?}  (com ack)
 *   signal   host: {to, data} | viewer: {data}  (sempre vai para o host)
 *   sharing  {active}            (só host)
 *   chat     "texto"
 *   reaction "❤️"
 *
 * Eventos (servidor -> cliente):
 *   signal        {from, data}
 *   viewer-joined {viewerId}     (para o host)
 *   viewer-left   {viewerId}     (para o host)
 *   host-status   {online, sharing}  (para os viewers)
 *   chat          {id, from, role, text, at}
 *   reaction      {emoji}
 *   system        {text}
 *   kicked        {reason}
 */
function registerSignaling(io, rooms) {
  function roomOf(socket) {
    return socket.data.code ? rooms.get(socket.data.code) : null;
  }

  /** Limite simples de frequência por socket. */
  function allow(socket, key, max, windowMs) {
    const now = Date.now();
    const recent = (socket.data[key] || []).filter((t) => now - t < windowMs);
    if (recent.length >= max) {
      socket.data[key] = recent;
      return false;
    }
    recent.push(now);
    socket.data[key] = recent;
    return true;
  }

  /** Remove um membro da sala e avisa os outros. Retorna o papel removido. */
  function detach(room, socketId) {
    if (room.hostSocketId === socketId) {
      room.hostSocketId = null;
      room.sharing = false;
      io.to(room.code).emit('host-status', { online: false, sharing: false });
      return 'host';
    }
    if (room.viewers.delete(socketId)) {
      if (room.hostSocketId) io.to(room.hostSocketId).emit('viewer-left', { viewerId: socketId });
      return 'viewer';
    }
    return null;
  }

  function leaveRoom(socket, { announce = true } = {}) {
    const code = socket.data.code;
    if (!code) return;
    const room = rooms.get(code);
    socket.data.code = null;
    socket.data.role = null;
    socket.leave(code);
    if (!room) return;
    const role = detach(room, socket.id);
    room.touch();
    if (role && announce) {
      io.to(room.code).emit('system', {
        text: role === 'host' ? 'O host saiu da sala.' : 'O convidado saiu da sala.',
      });
    }
  }

  /** Tira um socket antigo da sala (ex.: mesma pessoa reabriu em outra aba). */
  function evict(room, socketId, reason) {
    const old = io.sockets.sockets.get(socketId);
    if (old && old.data.code === room.code) {
      leaveRoom(old, { announce: false });
      old.emit('kicked', { reason });
      old.disconnect(true);
    } else {
      detach(room, socketId);
    }
  }

  io.on('connection', (socket) => {
    socket.data.code = null;
    socket.data.role = null;

    socket.on('join', (payload, ack) => {
      if (typeof ack !== 'function') return;
      payload = payload && typeof payload === 'object' ? payload : {};
      if (socket.data.code) leaveRoom(socket, { announce: false });

      const code = normalizeCode(payload.code);
      const hostToken = typeof payload.hostToken === 'string' ? payload.hostToken : null;

      let room = rooms.get(code);
      if (!room && hostToken) room = rooms.restore(code, hostToken);
      if (!room) {
        return ack({
          ok: false,
          reason: 'not_found',
          error: 'Sala não encontrada. Confira o código ou peça um link novo para o host.',
        });
      }

      // ----- Host -----
      if (hostToken && room.isHostToken(hostToken)) {
        if (room.hostSocketId && room.hostSocketId !== socket.id) {
          evict(room, room.hostSocketId, 'Esta sala foi aberta como host em outra aba ou dispositivo.');
        }
        room.hostSocketId = socket.id;
        room.sharing = !!payload.sharing;
        socket.data.code = room.code;
        socket.data.role = 'host';
        socket.join(room.code);
        room.touch();
        ack({ ok: true, role: 'host', code: room.code, viewers: [...room.viewers.keys()] });
        socket.to(room.code).emit('host-status', { online: true, sharing: room.sharing });
        socket.to(room.code).emit('system', { text: 'O host entrou na sala.' });
        return;
      }

      // ----- Viewer -----
      const viewerToken = typeof payload.viewerToken === 'string' ? payload.viewerToken.slice(0, 64) : '';
      const previous = room.findViewerByToken(viewerToken);
      if (previous) {
        evict(room, previous, 'Você abriu esta sala em outra aba.');
      } else if (room.isFull()) {
        return ack({
          ok: false,
          reason: 'full',
          error: `Esta sala já está cheia (máximo de ${room.maxViewers + 1} pessoas).`,
        });
      }
      room.viewers.set(socket.id, { token: viewerToken });
      socket.data.code = room.code;
      socket.data.role = 'viewer';
      socket.join(room.code);
      room.touch();
      ack({
        ok: true,
        role: 'viewer',
        code: room.code,
        host: { online: !!room.hostSocketId, sharing: room.sharing },
      });
      if (room.hostSocketId) io.to(room.hostSocketId).emit('viewer-joined', { viewerId: socket.id });
      socket.to(room.code).emit('system', { text: 'O convidado entrou na sala. 🍿' });
    });

    // Repasse de offer/answer/candidatos ICE. Viewer só fala com o host; host fala com seus viewers.
    socket.on('signal', (msg) => {
      const room = roomOf(socket);
      if (!room || !msg || typeof msg !== 'object' || !msg.data || typeof msg.data !== 'object') return;
      let target;
      if (socket.data.role === 'host') {
        target = msg.to;
        if (typeof target !== 'string' || !room.viewers.has(target)) return;
      } else {
        target = room.hostSocketId;
        if (!target) return;
      }
      io.to(target).emit('signal', { from: socket.id, data: msg.data });
    });

    socket.on('sharing', (msg) => {
      const room = roomOf(socket);
      if (!room || socket.data.role !== 'host') return;
      room.sharing = !!(msg && msg.active);
      room.touch();
      socket.to(room.code).emit('host-status', { online: true, sharing: room.sharing });
    });

    socket.on('chat', (text) => {
      const room = roomOf(socket);
      if (!room || typeof text !== 'string') return;
      const clean = text.trim().slice(0, MAX_CHAT_LENGTH);
      if (!clean || !allow(socket, 'chatTimes', 5, 3000)) return;
      room.touch();
      io.to(room.code).emit('chat', {
        id: crypto.randomUUID(),
        from: socket.id,
        role: socket.data.role,
        text: clean,
        at: Date.now(),
      });
    });

    socket.on('reaction', (emoji) => {
      const room = roomOf(socket);
      if (!room || !REACTIONS.has(emoji) || !allow(socket, 'reactionTimes', 10, 2000)) return;
      socket.to(room.code).emit('reaction', { emoji });
    });

    socket.on('disconnect', () => leaveRoom(socket));
  });
}

module.exports = { registerSignaling, REACTIONS, MAX_CHAT_LENGTH };
