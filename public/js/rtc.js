// WebRTC: o host sempre cria a "offer" (evita colisões de negociação).
// Cada conexão tem um "sid" (id de sessão); mensagens de sessões antigas são descartadas.

const FALLBACK_ICE = {
  iceServers: [{ urls: ['stun:stun.l.google.com:19302', 'stun:stun1.l.google.com:19302'] }],
};

export const VIDEO_MAX_BITRATE = 8_000_000; // 8 Mbps: 1080p30 com folga
export const AUDIO_MAX_BITRATE = 256_000; // Opus estéreo em alta qualidade
const CONNECT_TIMEOUT_MS = 20_000;

export async function fetchIceConfig() {
  try {
    const res = await fetch('/api/ice', { cache: 'no-store' });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const cfg = await res.json();
    if (!Array.isArray(cfg.iceServers)) throw new Error('resposta inválida');
    return cfg;
  } catch (err) {
    console.warn('[rtc] Não deu para buscar /api/ice, usando só STUN do Google:', err);
    return FALLBACK_ICE;
  }
}

/** Liga estéreo e bitrate alto no Opus (edita o SDP). */
export function tuneOpus(sdp) {
  const lines = sdp.split('\r\n');
  const rtpmapIdx = lines.findIndex((l) => /^a=rtpmap:\d+ opus\/48000/i.test(l));
  if (rtpmapIdx === -1) return sdp;
  const pt = lines[rtpmapIdx].match(/^a=rtpmap:(\d+)/)[1];
  const prefix = `a=fmtp:${pt} `;
  const wanted = {
    stereo: '1',
    'sprop-stereo': '1',
    maxaveragebitrate: String(AUDIO_MAX_BITRATE),
    useinbandfec: '1',
  };
  const fmtpIdx = lines.findIndex((l) => l.startsWith(prefix));
  const params = {};
  if (fmtpIdx !== -1) {
    for (const part of lines[fmtpIdx].slice(prefix.length).split(';')) {
      const p = part.trim();
      if (!p) continue;
      const i = p.indexOf('=');
      if (i === -1) params[p] = '';
      else params[p.slice(0, i)] = p.slice(i + 1);
    }
  }
  Object.assign(params, wanted);
  const line = prefix + Object.entries(params).map(([k, v]) => (v === '' ? k : `${k}=${v}`)).join(';');
  if (fmtpIdx === -1) lines.splice(rtpmapIdx + 1, 0, line);
  else lines[fmtpIdx] = line;
  return lines.join('\r\n');
}

async function setLocal(pc, desc) {
  try {
    await pc.setLocalDescription({ type: desc.type, sdp: tuneOpus(desc.sdp) });
  } catch (err) {
    console.warn('[rtc] SDP ajustado recusado, usando o original:', err);
    await pc.setLocalDescription(desc);
  }
}

function newSid() {
  const rnd = new Uint32Array(2);
  crypto.getRandomValues(rnd);
  return `${rnd[0].toString(36)}${rnd[1].toString(36)}`;
}

/**
 * Lado do host: uma RTCPeerConnection por viewer.
 * Pronto para vários viewers (o limite fica só no servidor).
 */
export class HostPeers {
  constructor({ socket, iceConfig, onChange }) {
    this.socket = socket;
    this.iceConfig = iceConfig;
    this.onChange = onChange || (() => {});
    this.stream = null;
    /** @type {Map<string, {pc: RTCPeerConnection, sid: string, pending: RTCIceCandidateInit[]}>} */
    this.peers = new Map();
  }

  setStream(stream) {
    this.stream = stream;
  }

  send(viewerId, data) {
    this.socket.emit('signal', { to: viewerId, data });
  }

  state(viewerId) {
    return this.peers.get(viewerId)?.pc.connectionState || 'none';
  }

  isHealthy(viewerId) {
    return ['new', 'connecting', 'connected'].includes(this.state(viewerId));
  }

  states() {
    return [...this.peers.values()].map((p) => p.pc.connectionState);
  }

  async connect(viewerId) {
    this.close(viewerId, true);
    if (!this.stream) return;

    const sid = newSid();
    const pc = new RTCPeerConnection(this.iceConfig);
    const peer = { pc, sid, pending: [] };
    this.peers.set(viewerId, peer);
    const current = () => this.peers.get(viewerId) === peer;

    for (const track of this.stream.getTracks()) {
      const encoding =
        track.kind === 'video'
          ? { maxBitrate: VIDEO_MAX_BITRATE, maxFramerate: 30 }
          : { maxBitrate: AUDIO_MAX_BITRATE };
      try {
        pc.addTransceiver(track, { direction: 'sendonly', streams: [this.stream], sendEncodings: [encoding] });
      } catch {
        pc.addTrack(track, this.stream);
      }
    }

    pc.onicecandidate = (e) => {
      if (e.candidate && current()) this.send(viewerId, { type: 'candidate', sid, candidate: e.candidate.toJSON() });
    };
    pc.onconnectionstatechange = () => {
      if (!current()) return;
      if (pc.connectionState === 'connected') this.applySenderParams(pc);
      this.onChange(viewerId, pc.connectionState);
    };

    try {
      await setLocal(pc, await pc.createOffer());
      if (!current()) return;
      this.send(viewerId, { type: 'offer', sid, sdp: pc.localDescription.sdp });
      this.onChange(viewerId, 'connecting');
    } catch (err) {
      console.error('[host] Erro ao criar offer:', err);
      if (current()) {
        this.close(viewerId, true);
        this.onChange(viewerId, 'failed');
      }
    }
  }

  async handleSignal(from, data) {
    if (!data || typeof data !== 'object') return;
    if (data.type === 'request-offer') {
      if (this.stream) this.connect(from);
      return;
    }
    const peer = this.peers.get(from);
    if (!peer || data.sid !== peer.sid) return; // sessão antiga
    try {
      if (data.type === 'answer') {
        await peer.pc.setRemoteDescription({ type: 'answer', sdp: data.sdp });
        for (const c of peer.pending) await peer.pc.addIceCandidate(c).catch(() => {});
        peer.pending = [];
        this.applySenderParams(peer.pc);
      } else if (data.type === 'candidate' && data.candidate) {
        if (peer.pc.remoteDescription) await peer.pc.addIceCandidate(data.candidate);
        else peer.pending.push(data.candidate);
      }
    } catch (err) {
      console.warn('[host] Erro ao processar sinal:', err);
    }
  }

  /** Garante bitrate/fps máximos (alguns navegadores ignoram sendEncodings). */
  async applySenderParams(pc) {
    for (const sender of pc.getSenders()) {
      if (!sender.track) continue;
      try {
        const params = sender.getParameters();
        if (!params.encodings || !params.encodings.length) continue;
        const enc = params.encodings[0];
        if (sender.track.kind === 'video') {
          enc.maxBitrate = VIDEO_MAX_BITRATE;
          enc.maxFramerate = 30;
        } else {
          enc.maxBitrate = AUDIO_MAX_BITRATE;
        }
        await sender.setParameters(params);
      } catch (err) {
        console.debug('[host] setParameters não suportado:', err);
      }
    }
  }

  close(viewerId, silent = false) {
    const peer = this.peers.get(viewerId);
    if (!peer) return;
    this.peers.delete(viewerId);
    peer.pc.onicecandidate = null;
    peer.pc.onconnectionstatechange = null;
    peer.pc.close();
    if (!silent) this.onChange(viewerId, 'closed');
  }

  closeAll() {
    for (const id of [...this.peers.keys()]) this.close(id, true);
  }
}

/** Lado do viewer: recebe a offer do host e responde. */
export class ViewerPeer {
  constructor({ socket, iceConfig, onStream, onState }) {
    this.socket = socket;
    this.iceConfig = iceConfig;
    this.onStream = onStream || (() => {});
    this.onState = onState || (() => {});
    this.pc = null;
    this.sid = null;
    this.pending = [];
    this.connectTimer = null;
  }

  get state() {
    return this.pc ? this.pc.connectionState : 'none';
  }

  hasActivePeer() {
    return ['new', 'connecting', 'connected'].includes(this.state);
  }

  requestOffer() {
    this.socket.emit('signal', { data: { type: 'request-offer' } });
  }

  close() {
    clearTimeout(this.connectTimer);
    if (this.pc) {
      this.pc.ontrack = null;
      this.pc.onicecandidate = null;
      this.pc.onconnectionstatechange = null;
      this.pc.close();
    }
    this.pc = null;
    this.sid = null;
    this.pending = [];
  }

  async handleSignal(data) {
    if (!data || typeof data !== 'object') return;
    if (data.type === 'offer') return this.acceptOffer(data);
    if (data.type === 'candidate' && this.pc && data.sid === this.sid && data.candidate) {
      if (this.pc.remoteDescription) {
        await this.pc.addIceCandidate(data.candidate).catch((err) => console.warn('[viewer] candidato ICE:', err));
      } else {
        this.pending.push(data.candidate);
      }
    }
  }

  async acceptOffer({ sid, sdp }) {
    this.close();
    this.sid = sid;
    const pc = new RTCPeerConnection(this.iceConfig);
    this.pc = pc;
    const current = () => this.pc === pc;
    const fallbackStream = new MediaStream();

    pc.ontrack = (e) => {
      if (!current()) return;
      let stream = e.streams[0];
      if (!stream) {
        fallbackStream.addTrack(e.track);
        stream = fallbackStream;
      }
      this.onStream(stream);
    };
    pc.onicecandidate = (e) => {
      if (e.candidate && current()) {
        this.socket.emit('signal', { data: { type: 'candidate', sid, candidate: e.candidate.toJSON() } });
      }
    };
    pc.onconnectionstatechange = () => {
      if (!current()) return;
      if (pc.connectionState === 'connected') clearTimeout(this.connectTimer);
      this.onState(pc.connectionState);
    };

    try {
      await pc.setRemoteDescription({ type: 'offer', sdp });
      for (const c of this.pending) await pc.addIceCandidate(c).catch(() => {});
      this.pending = [];
      await setLocal(pc, await pc.createAnswer());
      if (!current()) return;
      this.socket.emit('signal', { data: { type: 'answer', sid, sdp: pc.localDescription.sdp } });
      this.onState('connecting');
      this.connectTimer = setTimeout(() => {
        if (current() && pc.connectionState !== 'connected') this.onState('failed');
      }, CONNECT_TIMEOUT_MS);
    } catch (err) {
      console.error('[viewer] Erro ao aceitar offer:', err);
      if (current()) this.onState('failed');
    }
  }
}
