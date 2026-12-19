import { fetchIceConfig, HostPeers, ViewerPeer } from './rtc.js';
import { createChat } from './chat.js';
import { createReactions } from './reactions.js';

const $ = (id) => document.getElementById(id);
const els = {
  layout: $('layout'),
  stage: $('stage'),
  video: $('video'),
  placeholder: $('placeholder'),
  phIcon: $('ph-icon'),
  phTitle: $('ph-title'),
  phText: $('ph-text'),
  hostSetup: $('host-setup'),
  shareBtn: $('share-btn'),
  audioTip: $('audio-tip'),
  shareLinkInput: $('share-link-input'),
  shareLinkCopy: $('share-link-copy'),
  retryBtn: $('retry-btn'),
  unmuteBtn: $('unmute-btn'),
  status: $('status'),
  statusText: $('status-text'),
  roomCode: $('room-code'),
  copyLink: $('copy-link'),
  viewerControls: $('viewer-controls'),
  hostControls: $('host-controls'),
  muteBtn: $('mute-btn'),
  volume: $('volume'),
  fullscreenBtn: $('fullscreen-btn'),
  audioChip: $('audio-chip'),
  switchBtn: $('switch-btn'),
  stopBtn: $('stop-btn'),
  reactionButtons: $('reaction-buttons'),
  fatal: $('fatal'),
  fatalTitle: $('fatal-title'),
  fatalText: $('fatal-text'),
};

// ---------------------------------------------------------------- identificação
const code = (location.pathname.split('/').filter(Boolean).pop() || '')
  .toUpperCase()
  .replace(/[^A-Z0-9]/g, '')
  .slice(0, 6);
const hostToken = code ? localStorage.getItem(`cineduo:host:${code}`) : null;
const shareUrl = `${location.origin}/sala/${code}`;

function randomId() {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes); // funciona até fora de HTTPS (ao contrário de randomUUID)
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

function getViewerToken() {
  const key = `cineduo:viewer:${code}`;
  let token = sessionStorage.getItem(key);
  if (!token) {
    token = randomId();
    sessionStorage.setItem(key, token);
  }
  return token;
}
const viewerToken = getViewerToken();

// ---------------------------------------------------------------- estado
const state = {
  role: null,
  fatal: false,
  joinRetryTimer: null,
  // viewer
  hostOnline: false,
  hostSharing: false,
  hadStream: false,
  rtcRetries: 0,
  offerTimer: null,
  disconnectTimer: null,
  retryTimer: null,
  // host
  stream: null,
  viewers: new Set(),
};

let socket;
let hostPeers;
let viewerPeer;

const MAX_RTC_RETRIES = 4;

// ---------------------------------------------------------------- UI básica
function setStatus(kind, text) {
  els.status.className = `status status--${kind}`;
  els.statusText.textContent = text;
  els.status.title = text;
}

function showPlaceholder({ icon = '🍿', title = '', text = '', hostSetup = false, retry = null } = {}) {
  els.phIcon.textContent = icon;
  els.phTitle.textContent = title;
  els.phText.textContent = text;
  els.phText.hidden = !text;
  els.hostSetup.hidden = !hostSetup;
  els.retryBtn.hidden = !retry;
  els.retryBtn.onclick = retry;
  els.placeholder.hidden = false;
}

function hidePlaceholder() {
  els.placeholder.hidden = true;
}

function setVideo(stream, { muted = false } = {}) {
  if (els.video.srcObject !== stream) els.video.srcObject = stream;
  els.video.muted = muted;
  els.stage.classList.add('has-video');
}

function clearVideo() {
  els.video.srcObject = null;
  els.stage.classList.remove('has-video');
  els.unmuteBtn.hidden = true;
}

function showFatal(title, text) {
  state.fatal = true;
  clearTimeout(state.joinRetryTimer);
  els.fatalTitle.textContent = title;
  els.fatalText.textContent = text;
  els.fatal.hidden = false;
  setStatus('error', title);
  if (state.stream) stopShare({ notify: false });
  viewerPeer?.close();
  hostPeers?.closeAll();
}

function isFullscreen() {
  return !!(document.fullscreenElement || document.webkitFullscreenElement);
}

const chat = createChat({
  layout: els.layout,
  list: $('chat-messages'),
  form: $('chat-form'),
  input: $('chat-input'),
  toggle: $('chat-toggle'),
  close: $('chat-close'),
  badge: $('chat-badge'),
  toasts: $('toasts'),
  getSelfId: () => socket?.id,
  onSend: (text) => {
    if (!socket?.connected) return chat.showToast('Sem conexão com o servidor. A mensagem não foi enviada.', 'warn');
    socket.emit('chat', text);
  },
  isFullscreen,
});

const reactions = createReactions($('reaction-layer'));

els.reactionButtons.addEventListener('click', (e) => {
  const btn = e.target.closest('[data-emoji]');
  if (!btn) return;
  reactions.spawn(btn.dataset.emoji);
  socket?.emit('reaction', btn.dataset.emoji);
});

async function copyShareLink() {
  try {
    if (navigator.clipboard && window.isSecureContext) {
      await navigator.clipboard.writeText(shareUrl);
    } else {
      els.shareLinkInput.select();
      if (!document.execCommand('copy')) throw new Error('copy');
    }
    chat.showToast('Link copiado! Mande para quem vai assistir com você. 💌');
  } catch {
    chat.showToast(`Não deu para copiar automaticamente. Link: ${shareUrl}`, 'warn');
  }
}

// Esconde os controles depois de alguns segundos sem mexer (estilo player de cinema).
let idleTimer;
function wakeControls() {
  els.stage.classList.remove('idle');
  clearTimeout(idleTimer);
  idleTimer = setTimeout(() => {
    if (els.stage.classList.contains('has-video') && !els.stage.matches(':focus-within')) els.stage.classList.add('idle');
  }, 3000);
}
['mousemove', 'touchstart', 'click', 'keydown'].forEach((ev) => els.stage.addEventListener(ev, wakeControls, { passive: true }));

// ================================================================= HOST
function audioTipHtml() {
  const ua = navigator.userAgent;
  const isMac = /Macintosh|Mac OS X/.test(ua);
  const isFirefox = /Firefox\//.test(ua);
  const isSafari = /Safari\//.test(ua) && !/Chrome|Chromium|Edg\//.test(ua);
  if (isFirefox || isSafari) {
    return `<strong>⚠️ Seu navegador não transmite áudio.</strong> Para ela ouvir o filme, use o <strong>Google Chrome</strong> ou o <strong>Microsoft Edge</strong>.`;
  }
  if (isMac) {
    return `<strong>🔊 Para ter som (Mac):</strong> o Mac só permite enviar o áudio de uma <strong>aba</strong> do navegador.
      <ul><li>Abra o filme em uma aba do Chrome/Edge.</li>
      <li>Clique em <em>Compartilhar tela</em>, escolha <strong>Aba do Chrome</strong>, selecione a aba do filme e deixe <strong>“Compartilhar áudio da aba”</strong> ligado.</li></ul>`;
  }
  return `<strong>🔊 Importante para ela ouvir o som:</strong>
    <ul><li>Na janela que abrir, escolha <strong>Aba do Chrome</strong> (melhor opção) ou <strong>Tela inteira</strong>.</li>
    <li>Marque <strong>“Compartilhar áudio da aba”</strong> / <strong>“Compartilhar áudio do sistema”</strong>.</li>
    <li>“Janela” de um programa <strong>não envia áudio</strong>.</li></ul>`;
}

function screenShareSupport() {
  if (!window.isSecureContext) return 'Compartilhar tela só funciona em HTTPS ou em http://localhost. Abra o site pelo endereço seguro.';
  if (!navigator.mediaDevices?.getDisplayMedia) return 'Este navegador não permite compartilhar a tela (celulares não suportam). Use Chrome ou Edge em um computador.';
  return null;
}

function setupHostUI() {
  els.copyLink.hidden = false;
  els.shareLinkInput.value = shareUrl;
  els.audioTip.innerHTML = audioTipHtml();
  els.copyLink.addEventListener('click', copyShareLink);
  els.shareLinkCopy.addEventListener('click', copyShareLink);
  els.shareBtn.addEventListener('click', () => startShare());
  els.switchBtn.addEventListener('click', () => startShare());
  els.stopBtn.addEventListener('click', () => stopShare());

  hostPeers = new HostPeers({ socket, iceConfig: state.iceConfig, onChange: () => updateHostStatus() });

  const problem = screenShareSupport();
  if (problem) {
    els.shareBtn.disabled = true;
    els.audioTip.innerHTML = `<strong>⚠️ ${problem}</strong>`;
  }
  showHostIdle();
}

function showHostIdle() {
  els.hostControls.hidden = true;
  clearVideo();
  showPlaceholder({
    icon: '🎬',
    title: 'Pronto para começar a sessão',
    text: 'Abra o filme ou série, clique em “Compartilhar tela” e mande o link para ela.',
    hostSetup: true,
  });
}

function updateHostStatus() {
  if (state.fatal || state.role !== 'host') return;
  if (!socket.connected) return setStatus('connecting', 'Sem conexão com o servidor. Reconectando...');
  const n = state.viewers.size;
  if (!state.stream) {
    return setStatus('idle', n ? 'Convidado(a) na sala · você ainda não compartilhou' : 'Aguardando você compartilhar');
  }
  if (!n) return setStatus('waiting', 'Compartilhando · aguardando alguém entrar');
  const states = [...state.viewers].map((id) => hostPeers.state(id));
  if (states.includes('connected')) return setStatus('connected', 'Conectado · transmitindo');
  if (states.every((s) => s === 'failed')) return setStatus('error', 'Falha na conexão com o convidado. Tentando de novo...');
  setStatus('connecting', 'Conectando ao convidado...');
}

async function captureScreen() {
  const preferred = {
    video: {
      width: { ideal: 1920, max: 1920 },
      height: { ideal: 1080, max: 1080 },
      frameRate: { ideal: 30, max: 30 },
    },
    audio: {
      echoCancellation: false,
      noiseSuppression: false,
      autoGainControl: false,
      channelCount: { ideal: 2 },
      sampleRate: { ideal: 48000 },
      suppressLocalAudioPlayback: false,
    },
    systemAudio: 'include',
    windowAudio: 'system',
    surfaceSwitching: 'include',
    selfBrowserSurface: 'exclude', // não mostra a própria aba da sala na lista
    monitorTypeSurfaces: 'include',
  };
  try {
    return await navigator.mediaDevices.getDisplayMedia(preferred);
  } catch (err) {
    // Navegadores mais antigos podem recusar as opções avançadas.
    if (err.name === 'TypeError' || err.name === 'OverconstrainedError') {
      return navigator.mediaDevices.getDisplayMedia({ video: true, audio: true });
    }
    throw err;
  }
}

function describeShareError(err) {
  switch (err.name) {
    case 'NotAllowedError':
      return 'Compartilhamento cancelado ou bloqueado. Clique de novo e escolha o que compartilhar.';
    case 'NotFoundError':
      return 'Nenhuma tela disponível para compartilhar.';
    case 'NotReadableError':
      return 'O sistema não deixou capturar a tela. Feche outros apps que estejam gravando a tela e tente de novo.';
    case 'NotSupportedError':
      return 'Seu navegador não suporta compartilhar a tela. Use Chrome ou Edge no computador.';
    default:
      return `Não foi possível compartilhar a tela (${err.message || err.name}).`;
  }
}

async function startShare() {
  let stream;
  try {
    stream = await captureScreen();
  } catch (err) {
    console.warn('[host] getDisplayMedia:', err);
    chat.showToast(describeShareError(err), 'warn');
    return;
  }

  const [videoTrack] = stream.getVideoTracks();
  const [audioTrack] = stream.getAudioTracks();
  if (videoTrack) {
    videoTrack.contentHint = 'motion'; // filmes: prioriza fluidez
    videoTrack.addEventListener('ended', () => {
      // Usuário clicou em "Parar compartilhamento" na barra do navegador
      if (state.stream === stream) stopShare();
    });
  }
  if (audioTrack) audioTrack.contentHint = 'music';

  const previous = state.stream;
  state.stream = stream;
  hostPeers.setStream(stream);
  if (previous) previous.getTracks().forEach((t) => t.stop());

  els.audioChip.textContent = audioTrack ? '🔊 Áudio ativo' : '🔇 Sem áudio';
  els.audioChip.classList.toggle('chip--warn', !audioTrack);
  els.audioChip.title = audioTrack ? 'O áudio está sendo transmitido.' : 'Compartilhe de novo marcando “Compartilhar áudio”.';
  if (!audioTrack) {
    chat.showToast('Atenção: sem áudio! Clique em “Trocar o que compartilho” e marque “Compartilhar áudio”.', 'warn');
  }

  setVideo(stream, { muted: true }); // prévia local sempre muda (evita eco)
  els.video.play().catch(() => {});
  hidePlaceholder();
  els.hostControls.hidden = false;
  wakeControls();

  socket.emit('sharing', { active: true });
  for (const id of state.viewers) hostPeers.connect(id);
  updateHostStatus();
}

function stopShare({ notify = true } = {}) {
  const stream = state.stream;
  state.stream = null;
  hostPeers?.setStream(null);
  hostPeers?.closeAll();
  stream?.getTracks().forEach((t) => t.stop());
  if (notify && socket?.connected) socket.emit('sharing', { active: false });
  if (!state.fatal) {
    showHostIdle();
    updateHostStatus();
  }
}

function onHostJoined(res) {
  const current = new Set(res.viewers);
  for (const id of state.viewers) if (!current.has(id)) hostPeers.close(id, true);
  state.viewers = current;
  if (state.stream) {
    for (const id of current) if (!hostPeers.isHealthy(id)) hostPeers.connect(id);
  }
  updateHostStatus();
}

function bindHostEvents() {
  socket.on('viewer-joined', ({ viewerId }) => {
    state.viewers.add(viewerId);
    if (state.stream) hostPeers.connect(viewerId);
    updateHostStatus();
  });
  socket.on('viewer-left', ({ viewerId }) => {
    state.viewers.delete(viewerId);
    hostPeers.close(viewerId, true);
    updateHostStatus();
  });
}

// ================================================================= VIEWER
function setupViewerUI() {
  els.viewerControls.hidden = false;
  viewerPeer = new ViewerPeer({
    socket,
    iceConfig: state.iceConfig,
    onStream: handleRemoteStream,
    onState: handleViewerRtcState,
  });

  // Volume (o iPhone não permite controlar o volume por código: usa os botões do aparelho)
  const probe = document.createElement('video');
  probe.volume = 0.5;
  if (probe.volume !== 0.5) els.volume.hidden = true;
  const savedVolume = Number(localStorage.getItem('cineduo:volume'));
  if (localStorage.getItem('cineduo:volume') !== null && savedVolume >= 0 && savedVolume <= 1) {
    els.volume.value = String(savedVolume);
  }
  els.video.volume = Number(els.volume.value);
  els.volume.addEventListener('input', () => {
    els.video.volume = Number(els.volume.value);
    if (els.video.volume > 0 && els.video.muted) unmute();
    localStorage.setItem('cineduo:volume', els.volume.value);
  });
  els.muteBtn.addEventListener('click', () => (els.video.muted ? unmute() : setMuted(true)));
  els.unmuteBtn.addEventListener('click', unmute);
  els.video.addEventListener('volumechange', renderMute);

  els.fullscreenBtn.addEventListener('click', toggleFullscreen);
  els.video.addEventListener('dblclick', toggleFullscreen);

  // Celular: ao voltar para o app/aba, garante que a transmissão continua.
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && state.hostSharing && !viewerPeer.hasActivePeer()) {
      state.rtcRetries = 0;
      viewerPeer.requestOffer();
    }
  });

  showPlaceholder({ icon: '🍿', title: 'Entrando na sala...' });
}

function renderMute() {
  const muted = els.video.muted || els.video.volume === 0;
  els.muteBtn.classList.toggle('is-muted', muted);
  els.muteBtn.setAttribute('aria-label', muted ? 'Ativar som' : 'Silenciar');
}

function setMuted(muted) {
  els.video.muted = muted;
  renderMute();
}

function unmute() {
  els.video.muted = false;
  if (els.video.volume === 0) {
    els.video.volume = 1;
    els.volume.value = '1';
  }
  els.video.play().catch(() => {});
  els.unmuteBtn.hidden = true;
  renderMute();
}

async function playWithSound() {
  try {
    els.video.muted = false;
    await els.video.play();
    els.unmuteBtn.hidden = true;
  } catch {
    // Navegadores bloqueiam autoplay com som até a pessoa tocar na tela.
    els.video.muted = true;
    els.video.play().catch(() => {});
    els.unmuteBtn.hidden = false;
  }
  renderMute();
}

function handleRemoteStream(stream) {
  const isNew = els.video.srcObject !== stream;
  setVideo(stream);
  hidePlaceholder();
  state.hadStream = true;
  if (isNew) playWithSound();
  wakeControls();
}

function handleViewerRtcState(rtcState) {
  clearTimeout(state.disconnectTimer);
  if (!state.hostSharing) return;
  switch (rtcState) {
    case 'connecting':
    case 'new':
      setStatus('connecting', 'Conectando...');
      break;
    case 'connected':
      state.rtcRetries = 0;
      setStatus('connected', 'Conectado');
      if (els.video.srcObject) hidePlaceholder();
      break;
    case 'disconnected':
      setStatus('connecting', 'Conexão instável... aguarde');
      state.disconnectTimer = setTimeout(() => {
        if (viewerPeer.state === 'disconnected') reconnectRtc();
      }, 5000);
      break;
    case 'failed':
      reconnectRtc();
      break;
  }
}

function reconnectRtc() {
  clearTimeout(state.retryTimer);
  if (!state.hostSharing) return;
  viewerPeer.close();
  state.rtcRetries++;
  if (state.rtcRetries > MAX_RTC_RETRIES) {
    clearVideo();
    setStatus('error', 'Não foi possível conectar');
    showPlaceholder({
      icon: '⚠️',
      title: 'Não foi possível receber o vídeo',
      text: 'Isso costuma acontecer quando vocês estão em redes diferentes e restritas (ex.: 4G ou Wi-Fi corporativo) sem um servidor TURN configurado. O host pode configurar um TURN grátis (veja o README).',
      retry: () => {
        state.rtcRetries = 0;
        setStatus('connecting', 'Tentando de novo...');
        showPlaceholder({ icon: '📡', title: 'Conectando à transmissão...' });
        viewerPeer.requestOffer();
        watchForOffer();
      },
    });
    return;
  }
  setStatus('connecting', `Reconectando... (tentativa ${state.rtcRetries} de ${MAX_RTC_RETRIES})`);
  state.retryTimer = setTimeout(() => {
    if (!state.hostSharing) return;
    viewerPeer.requestOffer();
    watchForOffer();
  }, 1500);
}

/** Se a offer não chegar em alguns segundos, pede de novo ao host. */
function watchForOffer() {
  clearTimeout(state.offerTimer);
  state.offerTimer = setTimeout(() => {
    if (state.hostSharing && !viewerPeer.hasActivePeer() && state.rtcRetries <= MAX_RTC_RETRIES) {
      viewerPeer.requestOffer();
    }
  }, 6000);
}

function applyHostStatus({ online, sharing }) {
  state.hostOnline = online;
  state.hostSharing = online && sharing;
  clearTimeout(state.offerTimer);
  clearTimeout(state.retryTimer);
  clearTimeout(state.disconnectTimer);

  if (!online) {
    viewerPeer.close();
    clearVideo();
    setStatus('idle', 'Host fora da sala');
    showPlaceholder({
      icon: '🚪',
      title: state.hadStream ? 'O host saiu da sala' : 'Aguardando o host entrar',
      text: 'Pode deixar esta página aberta: o vídeo volta sozinho quando o host voltar.',
    });
    return;
  }

  if (!sharing) {
    viewerPeer.close();
    clearVideo();
    if (state.hadStream) {
      setStatus('stopped', 'Host parou de compartilhar');
      showPlaceholder({ icon: '⏸️', title: 'Host parou de compartilhar', text: 'Assim que voltar, o vídeo reaparece aqui automaticamente.' });
    } else {
      setStatus('idle', 'Aguardando o host compartilhar');
      showPlaceholder({ icon: '🍿', title: 'Aguardando o host compartilhar a tela', text: 'Pegue a pipoca! O vídeo aparece aqui automaticamente.' });
    }
    return;
  }

  // Host está compartilhando
  if (viewerPeer.state === 'connected') {
    setStatus('connected', 'Conectado');
    return;
  }
  state.rtcRetries = 0;
  setStatus('connecting', 'Conectando...');
  if (!els.video.srcObject) showPlaceholder({ icon: '📡', title: 'Conectando à transmissão...' });
  watchForOffer();
}

function bindViewerEvents() {
  socket.on('host-status', applyHostStatus);
}

function toggleFullscreen() {
  if (isFullscreen()) {
    (document.exitFullscreen || document.webkitExitFullscreen).call(document);
    return;
  }
  const request = els.stage.requestFullscreen || els.stage.webkitRequestFullscreen;
  const fallback = () => {
    // iPhone: só o próprio <video> pode ir para tela cheia
    if (els.video.webkitEnterFullscreen) els.video.webkitEnterFullscreen();
  };
  if (!request) return fallback();
  try {
    const result = request.call(els.stage);
    if (result?.then) {
      result
        .then(() => screen.orientation?.lock?.('landscape').catch(() => {}))
        .catch(fallback);
    }
  } catch {
    fallback();
  }
}

// ================================================================= CONEXÃO COM O SERVIDOR
function handleJoinError(res) {
  const error = res?.error || 'Não foi possível entrar na sala.';
  clearTimeout(state.joinRetryTimer);
  if (res?.reason === 'not_found') {
    setStatus('error', 'Sala não encontrada');
    showPlaceholder({
      icon: '🔎',
      title: 'Sala não encontrada',
      text: 'Confira o link. Se o servidor acabou de reiniciar, a sala volta quando o host abrir o link dele de novo. Tentando novamente a cada 5 segundos...',
    });
    state.joinRetryTimer = setTimeout(join, 5000);
    return;
  }
  if (res?.reason === 'full') {
    setStatus('error', 'Sala cheia');
    showPlaceholder({ icon: '🚫', title: 'Esta sala já está cheia', text: error, retry: join });
    return;
  }
  showFatal('Não foi possível entrar', error);
}

function join() {
  if (state.fatal || !socket.connected) return;
  clearTimeout(state.joinRetryTimer);
  socket.emit('join', { code, hostToken, viewerToken, sharing: !!state.stream }, (res) => {
    if (!res?.ok) return handleJoinError(res);
    const firstTime = !state.role;
    state.role = res.role;
    if (firstTime) {
      document.body.classList.add(`role-${res.role}`);
      if (res.role === 'host') {
        bindHostEvents();
        setupHostUI();
      } else {
        bindViewerEvents();
        setupViewerUI();
      }
    }
    if (res.role === 'host') onHostJoined(res);
    else applyHostStatus(res.host);
  });
}

async function main() {
  if (code.length !== 6) {
    showFatal('Link inválido', 'O código da sala deve ter 6 caracteres. Confira o link que você recebeu.');
    return;
  }
  els.roomCode.textContent = code;
  document.title = `Sala ${code} · CineDuo`;
  setStatus('connecting', 'Conectando...');

  if (typeof window.io !== 'function') {
    showFatal('Servidor indisponível', 'Não foi possível carregar a conexão com o servidor. Verifique sua internet e recarregue a página.');
    return;
  }

  state.iceConfig = await fetchIceConfig();
  socket = window.io({ reconnectionDelayMax: 5000 });

  socket.on('connect', join);
  socket.on('disconnect', (reason) => {
    if (state.fatal || reason === 'io server disconnect') return;
    setStatus('connecting', 'Sem conexão com o servidor. Reconectando...');
  });
  socket.on('connect_error', () => {
    if (!state.fatal) setStatus('error', 'Servidor fora do ar. Tentando reconectar...');
  });
  socket.on('kicked', ({ reason }) => showFatal('Sessão aberta em outro lugar', reason));
  socket.on('system', ({ text }) => chat.addSystem(text));
  socket.on('chat', (msg) => chat.addMessage(msg));
  socket.on('reaction', ({ emoji }) => reactions.spawn(emoji));
  socket.on('signal', ({ from, data }) => {
    if (state.role === 'host') hostPeers.handleSignal(from, data);
    else if (state.role === 'viewer') {
      if (data?.type === 'offer') clearTimeout(state.offerTimer);
      viewerPeer.handleSignal(data);
    }
  });
}

main();
