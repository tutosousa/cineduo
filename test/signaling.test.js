'use strict';

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { io: connectClient } = require('socket.io-client');
const { createApp } = require('../server');

let ctx;
let base;

before(async () => {
  ctx = createApp({ roomSecret: 'segredo-de-teste', env: {} });
  await new Promise((resolve) => ctx.server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${ctx.server.address().port}`;
});

after(async () => {
  await new Promise((resolve) => ctx.io.close(() => resolve()));
});

// ---------- helpers ----------
function connect(t) {
  return new Promise((resolve, reject) => {
    const s = connectClient(base, { transports: ['websocket'], forceNew: true, reconnection: false });
    t.after(() => s.disconnect());
    s.once('connect', () => resolve(s));
    s.once('connect_error', reject);
  });
}

function join(socket, payload) {
  return new Promise((resolve) => socket.emit('join', payload, resolve));
}

function waitFor(socket, event, ms = 2000) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`timeout esperando "${event}"`)), ms);
    socket.once(event, (data) => {
      clearTimeout(timer);
      resolve(data);
    });
  });
}

function expectNothing(socket, event, ms = 300) {
  return new Promise((resolve, reject) => {
    const handler = (data) => reject(new Error(`não esperava "${event}": ${JSON.stringify(data)}`));
    socket.once(event, handler);
    setTimeout(() => {
      socket.off(event, handler);
      resolve();
    }, ms);
  });
}

async function createRoom() {
  const res = await fetch(`${base}/api/salas`, { method: 'POST' });
  assert.equal(res.status, 201);
  return res.json();
}

/** Cria sala com host + viewer já conectados. */
async function setupPair(t) {
  const room = await createRoom();
  const host = await connect(t);
  const hostJoin = await join(host, { code: room.code, hostToken: room.hostToken });
  assert.equal(hostJoin.role, 'host');
  const viewer = await connect(t);
  const joinedEvt = waitFor(host, 'viewer-joined');
  const viewerJoin = await join(viewer, { code: room.code, viewerToken: 'viewer-1' });
  assert.equal(viewerJoin.role, 'viewer');
  const { viewerId } = await joinedEvt;
  assert.equal(viewerId, viewer.id);
  return { room, host, viewer };
}

// ---------- HTTP ----------
test('GET /api/ice devolve STUN do Google', async () => {
  const cfg = await (await fetch(`${base}/api/ice`)).json();
  assert.ok(cfg.iceServers[0].urls.some((u) => u.includes('stun.l.google.com')));
  assert.equal(cfg.iceTransportPolicy, 'all');
});

test('TURN estático do .env aparece em /api/ice', async () => {
  const { createIceProvider } = require('../src/ice');
  const ice = createIceProvider({ TURN_URL: 'turn:a.com:3478, turns:a.com:443', TURN_USER: 'u', TURN_PASS: 'p', FORCE_TURN: 'true' });
  const cfg = await ice.getIceConfig();
  assert.deepEqual(cfg.iceServers[1], { urls: ['turn:a.com:3478', 'turns:a.com:443'], username: 'u', credential: 'p' });
  assert.equal(cfg.iceTransportPolicy, 'relay');
});

test('POST /api/salas gera código de 6 caracteres e GET /sala/:code serve a página', async () => {
  const room = await createRoom();
  assert.match(room.code, /^[A-Z0-9]{6}$/);
  assert.ok(room.hostToken.length >= 20);
  const info = await (await fetch(`${base}/api/salas/${room.code.toLowerCase()}`)).json();
  assert.deepEqual(info, { exists: true, full: false, hostOnline: false });
  const page = await fetch(`${base}/sala/${room.code}`);
  assert.equal(page.status, 200);
  assert.match(await page.text(), /<html/i);
  assert.equal((await fetch(`${base}/api/salas/ZZZZZZ`)).status, 404);
});

// ---------- Socket.IO ----------
test('sala inexistente devolve erro em português', async (t) => {
  const s = await connect(t);
  const res = await join(s, { code: 'XXXXXX' });
  assert.equal(res.ok, false);
  assert.equal(res.reason, 'not_found');
  assert.match(res.error, /Sala não encontrada/);
});

test('host e viewer entram; terceiro é recusado (sala cheia)', async (t) => {
  const { room } = await setupPair(t);
  const third = await connect(t);
  const res = await join(third, { code: room.code, viewerToken: 'outro' });
  assert.equal(res.ok, false);
  assert.equal(res.reason, 'full');
  assert.match(res.error, /cheia/);
});

test('sinalização: host -> viewer (com "to") e viewer -> host (sempre o host)', async (t) => {
  const { host, viewer } = await setupPair(t);

  const gotOffer = waitFor(viewer, 'signal');
  host.emit('signal', { to: viewer.id, data: { type: 'offer', sid: 's1', sdp: 'v=0...' } });
  const offer = await gotOffer;
  assert.equal(offer.from, host.id);
  assert.deepEqual(offer.data, { type: 'offer', sid: 's1', sdp: 'v=0...' });

  const gotAnswer = waitFor(host, 'signal');
  viewer.emit('signal', { to: 'qualquer-um', data: { type: 'answer', sid: 's1', sdp: 'v=0 answer' } });
  const answer = await gotAnswer;
  assert.equal(answer.from, viewer.id);
  assert.equal(answer.data.type, 'answer');

  // host não pode mandar para quem não está na sala
  const stranger = await connect(t);
  const quiet = expectNothing(stranger, 'signal');
  host.emit('signal', { to: stranger.id, data: { type: 'offer' } });
  await quiet;
});

test('status de compartilhamento chega ao viewer', async (t) => {
  const { host, viewer } = await setupPair(t);
  let evt = waitFor(viewer, 'host-status');
  host.emit('sharing', { active: true });
  assert.deepEqual(await evt, { online: true, sharing: true });
  evt = waitFor(viewer, 'host-status');
  host.emit('sharing', { active: false });
  assert.deepEqual(await evt, { online: true, sharing: false });

  // viewer não consegue mudar o status
  const quiet = expectNothing(host, 'host-status');
  viewer.emit('sharing', { active: true });
  await quiet;
});

test('chat chega para os dois, com limite de tamanho e sem mensagens vazias', async (t) => {
  const { host, viewer } = await setupPair(t);
  const a = waitFor(host, 'chat');
  const b = waitFor(viewer, 'chat');
  viewer.emit('chat', '  oi amor  ');
  const [m1, m2] = await Promise.all([a, b]);
  assert.equal(m1.text, 'oi amor');
  assert.equal(m1.role, 'viewer');
  assert.equal(m1.from, viewer.id);
  assert.equal(m1.id, m2.id);

  const quiet = expectNothing(host, 'chat');
  viewer.emit('chat', '    ');
  await quiet;

  const long = waitFor(host, 'chat');
  host.emit('chat', 'x'.repeat(2000));
  assert.equal((await long).text.length, 500);
});

test('reações válidas são repassadas ao outro; inválidas são ignoradas', async (t) => {
  const { host, viewer } = await setupPair(t);
  const got = waitFor(viewer, 'reaction');
  host.emit('reaction', '😂');
  assert.deepEqual(await got, { emoji: '😂' });

  const quiet = expectNothing(viewer, 'reaction');
  host.emit('reaction', '<script>');
  await quiet;
});

test('host cai e volta: viewer é avisado e host recebe a lista de viewers', async (t) => {
  const { room, host, viewer } = await setupPair(t);
  host.emit('sharing', { active: true });
  await waitFor(viewer, 'host-status');

  const offline = waitFor(viewer, 'host-status');
  host.disconnect();
  assert.deepEqual(await offline, { online: false, sharing: false });

  const host2 = await connect(t);
  const online = waitFor(viewer, 'host-status');
  const res = await join(host2, { code: room.code, hostToken: room.hostToken, sharing: true });
  assert.equal(res.role, 'host');
  assert.deepEqual(res.viewers, [viewer.id]);
  assert.deepEqual(await online, { online: true, sharing: true });
});

test('viewer reabrindo (mesmo viewerToken) substitui a conexão antiga em vez de lotar a sala', async (t) => {
  const { room, host, viewer } = await setupPair(t);
  const oldViewerId = viewer.id; // o id some quando o servidor desconecta o socket
  const kicked = waitFor(viewer, 'kicked');
  const left = waitFor(host, 'viewer-left');
  const joined = waitFor(host, 'viewer-joined');

  const viewer2 = await connect(t);
  const res = await join(viewer2, { code: room.code, viewerToken: 'viewer-1' });
  assert.equal(res.ok, true);
  assert.equal((await left).viewerId, oldViewerId);
  assert.equal((await joined).viewerId, viewer2.id);
  assert.match((await kicked).reason, /outra aba/);
});

test('host abrindo em outra aba derruba a aba antiga', async (t) => {
  const room = await createRoom();
  const tab1 = await connect(t);
  await join(tab1, { code: room.code, hostToken: room.hostToken });
  const kicked = waitFor(tab1, 'kicked');
  const tab2 = await connect(t);
  const res = await join(tab2, { code: room.code, hostToken: room.hostToken });
  assert.equal(res.role, 'host');
  assert.match((await kicked).reason, /outra aba/);
});

test('sala é recriada pelo host após reinício do servidor (token assinado)', async (t) => {
  const room = await createRoom();
  ctx.rooms.rooms.clear(); // simula reinício

  const viewer = await connect(t);
  assert.equal((await join(viewer, { code: room.code })).reason, 'not_found');

  const fake = await connect(t);
  assert.equal((await join(fake, { code: room.code, hostToken: 'token-falso' })).reason, 'not_found');

  const host = await connect(t);
  const res = await join(host, { code: room.code, hostToken: room.hostToken });
  assert.equal(res.ok, true);
  assert.equal(res.role, 'host');
  assert.equal((await join(viewer, { code: room.code })).role, 'viewer');
});

test('viewer que sai libera a vaga e o host é avisado', async (t) => {
  const { room, host, viewer } = await setupPair(t);
  const left = waitFor(host, 'viewer-left');
  const viewerId = viewer.id; // o id some depois do disconnect
  viewer.disconnect();
  assert.equal((await left).viewerId, viewerId);
  const another = await connect(t);
  assert.equal((await join(another, { code: room.code, viewerToken: 'v2' })).role, 'viewer');
});
