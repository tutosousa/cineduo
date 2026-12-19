'use strict';

/**
 * Monta a configuração ICE (STUN/TURN) entregue ao navegador em /api/ice.
 *
 * - STUN público do Google sempre.
 * - TURN estático (TURN_URL / TURN_USER / TURN_PASS), ex.: Metered Open Relay.
 * - TURN do Cloudflare (CF_TURN_KEY_ID / CF_TURN_API_TOKEN): as credenciais são
 *   temporárias, então o servidor gera e guarda em cache, renovando antes de expirar.
 */

const GOOGLE_STUN = {
  urls: ['stun:stun.l.google.com:19302', 'stun:stun1.l.google.com:19302'],
};

const CF_TTL_SECONDS = 24 * 60 * 60; // credencial válida por 24h
const CF_REFRESH_MS = 12 * 60 * 60 * 1000; // renova a cada 12h (cliente sempre recebe >= 12h de validade)

function createIceProvider(env = process.env, fetchImpl = globalThis.fetch) {
  let cfCache = null; // { servers, fetchedAt }
  let cfPending = null;

  function staticTurn() {
    if (!env.TURN_URL) return [];
    const urls = env.TURN_URL.split(',').map((u) => u.trim()).filter(Boolean);
    if (!urls.length) return [];
    return [{ urls, username: env.TURN_USER || '', credential: env.TURN_PASS || '' }];
  }

  async function cloudflareTurn() {
    if (!env.CF_TURN_KEY_ID || !env.CF_TURN_API_TOKEN) return [];
    if (cfCache && Date.now() - cfCache.fetchedAt < CF_REFRESH_MS) return cfCache.servers;
    if (!cfPending) {
      cfPending = (async () => {
        const url = `https://rtc.live.cloudflare.com/v1/turn/keys/${encodeURIComponent(env.CF_TURN_KEY_ID)}/credentials/generate-ice-servers`;
        const res = await fetchImpl(url, {
          method: 'POST',
          headers: { Authorization: `Bearer ${env.CF_TURN_API_TOKEN}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({ ttl: CF_TTL_SECONDS }),
          signal: AbortSignal.timeout(5000),
        });
        if (!res.ok) throw new Error(`Cloudflare TURN respondeu ${res.status}`);
        const data = await res.json();
        const list = Array.isArray(data.iceServers) ? data.iceServers : [data.iceServers];
        // Navegadores bloqueiam a porta 53: remove essas URLs para não atrasar a conexão.
        const servers = list
          .map((s) => {
            const urls = (Array.isArray(s.urls) ? s.urls : [s.urls]).filter((u) => !/:53(\?|$)/.test(u));
            return { ...s, urls };
          })
          .filter((s) => s.urls.length && s.username); // só TURN (o STUN do Google já está incluso)
        cfCache = { servers, fetchedAt: Date.now() };
        return servers;
      })().finally(() => {
        cfPending = null;
      });
    }
    try {
      return await cfPending;
    } catch (err) {
      console.error('[ice] Falha ao gerar credenciais TURN do Cloudflare:', err.message);
      return cfCache ? cfCache.servers : [];
    }
  }

  async function getIceConfig() {
    const iceServers = [GOOGLE_STUN, ...staticTurn(), ...(await cloudflareTurn())];
    const hasTurn = iceServers.length > 1;
    return {
      iceServers,
      iceTransportPolicy: env.FORCE_TURN === 'true' && hasTurn ? 'relay' : 'all',
    };
  }

  function describe() {
    const parts = [];
    if (staticTurn().length) parts.push('TURN estático');
    if (env.CF_TURN_KEY_ID && env.CF_TURN_API_TOKEN) parts.push('TURN Cloudflare');
    return parts.length ? parts.join(' + ') : null;
  }

  return { getIceConfig, describe };
}

module.exports = { createIceProvider };
