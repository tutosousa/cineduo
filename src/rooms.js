'use strict';

const crypto = require('crypto');

// Sem 0/O, 1/I/L para evitar confusão ao ditar o código.
const CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
const CODE_LENGTH = 6;

function generateCode() {
  let code = '';
  for (let i = 0; i < CODE_LENGTH; i++) code += CODE_ALPHABET[crypto.randomInt(CODE_ALPHABET.length)];
  return code;
}

function normalizeCode(value) {
  return String(value ?? '')
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '')
    .slice(0, CODE_LENGTH);
}

function safeEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  const ba = Buffer.from(a);
  const bb = Buffer.from(b);
  return ba.length === bb.length && crypto.timingSafeEqual(ba, bb);
}

class Room {
  constructor(code, hostToken, maxViewers) {
    this.code = code;
    this.hostToken = hostToken;
    this.maxViewers = maxViewers;
    this.hostSocketId = null;
    this.sharing = false;
    /** @type {Map<string, { token: string }>} socketId -> dados do viewer */
    this.viewers = new Map();
    this.lastActivity = Date.now();
  }

  touch() {
    this.lastActivity = Date.now();
  }

  get memberCount() {
    return (this.hostSocketId ? 1 : 0) + this.viewers.size;
  }

  isEmpty() {
    return this.memberCount === 0;
  }

  isFull() {
    return this.viewers.size >= this.maxViewers;
  }

  isHostToken(token) {
    return safeEqual(token, this.hostToken);
  }

  findViewerByToken(token) {
    if (!token) return null;
    for (const [socketId, viewer] of this.viewers) if (viewer.token === token) return socketId;
    return null;
  }
}

/**
 * Guarda as salas em memória.
 * O token de host é um HMAC do código: se o servidor reiniciar (ex.: Render dormindo),
 * o host consegue "recriar" a mesma sala só por apresentar o token válido.
 */
class RoomManager {
  constructor({ maxViewers = 1, secret, idleTtlMs = 6 * 60 * 60 * 1000 } = {}) {
    this.maxViewers = maxViewers;
    this.secret = secret || crypto.randomBytes(32).toString('hex');
    this.idleTtlMs = idleTtlMs;
    /** @type {Map<string, Room>} */
    this.rooms = new Map();
  }

  signCode(code) {
    return crypto.createHmac('sha256', this.secret).update(code).digest('base64url').slice(0, 32);
  }

  create() {
    let code;
    do code = generateCode();
    while (this.rooms.has(code));
    const room = new Room(code, this.signCode(code), this.maxViewers);
    this.rooms.set(code, room);
    return room;
  }

  get(code) {
    return this.rooms.get(normalizeCode(code)) || null;
  }

  /** Recria uma sala que sumiu (servidor reiniciou), se o token de host for válido. */
  restore(code, hostToken) {
    code = normalizeCode(code);
    if (code.length !== CODE_LENGTH) return null;
    if (this.rooms.has(code)) return this.rooms.get(code);
    const expected = this.signCode(code);
    if (!safeEqual(hostToken, expected)) return null;
    const room = new Room(code, expected, this.maxViewers);
    this.rooms.set(code, room);
    return room;
  }

  cleanup(now = Date.now()) {
    for (const [code, room] of this.rooms) {
      if (room.isEmpty() && now - room.lastActivity > this.idleTtlMs) this.rooms.delete(code);
    }
  }
}

module.exports = { RoomManager, Room, normalizeCode, CODE_LENGTH };
