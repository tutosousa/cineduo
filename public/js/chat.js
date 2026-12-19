const ROLE_LABEL = { host: 'Host', viewer: 'Convidado(a)' };
const OPEN_KEY = 'cineduo:chat-open';

function time(ts) {
  return new Date(ts).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });
}

/** Chat lateral com badge de não lidas e avisos (toasts) sobre o vídeo. */
export function createChat({ layout, list, form, input, toggle, close, badge, toasts, getSelfId, onSend, isFullscreen }) {
  let unread = 0;
  const saved = localStorage.getItem(OPEN_KEY);
  let open = saved === null ? true : saved === '1';

  function renderBadge() {
    badge.hidden = unread === 0;
    badge.textContent = unread > 9 ? '9+' : String(unread);
  }

  function nearBottom() {
    return list.scrollHeight - list.scrollTop - list.clientHeight < 80;
  }

  function scrollToEnd() {
    list.scrollTop = list.scrollHeight;
  }

  function apply() {
    layout.classList.toggle('chat-hidden', !open);
    toggle.setAttribute('aria-pressed', String(open));
    if (open) {
      unread = 0;
      renderBadge();
      requestAnimationFrame(scrollToEnd);
    }
  }

  function setOpen(value) {
    open = value;
    localStorage.setItem(OPEN_KEY, open ? '1' : '0');
    apply();
  }

  function append(li) {
    const stick = nearBottom();
    list.append(li);
    while (list.children.length > 300) list.firstElementChild.remove();
    if (stick) scrollToEnd();
  }

  function showToast(text, kind = '') {
    const el = document.createElement('div');
    el.className = `toast ${kind ? `toast--${kind}` : ''}`;
    el.textContent = text.length > 160 ? `${text.slice(0, 160)}…` : text;
    toasts.append(el);
    setTimeout(() => el.remove(), kind === 'warn' ? 8000 : 5000);
    if (kind === 'warn') el.style.setProperty('--toast-life', '7.7s');
    while (toasts.children.length > 3) toasts.firstElementChild.remove();
  }

  function addMessage(msg) {
    const mine = msg.from === getSelfId();
    const author = mine ? 'Você' : ROLE_LABEL[msg.role] || 'Alguém';
    const li = document.createElement('li');
    li.className = `msg ${mine ? 'msg--mine' : ''}`;
    const meta = document.createElement('span');
    meta.className = 'msg__meta';
    meta.textContent = `${author} · ${time(msg.at)}`;
    const bubble = document.createElement('span');
    bubble.className = 'msg__bubble';
    bubble.textContent = msg.text;
    li.append(meta, bubble);
    append(li);

    if (!mine) {
      if (!open) {
        unread++;
        renderBadge();
      }
      if (!open || isFullscreen()) showToast(`${author}: ${msg.text}`);
    }
  }

  function addSystem(text) {
    const li = document.createElement('li');
    li.className = 'msg msg--system';
    li.textContent = text;
    append(li);
  }

  toggle.addEventListener('click', () => setOpen(!open));
  close.addEventListener('click', () => setOpen(false));
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    const text = input.value.trim();
    if (!text) return;
    onSend(text);
    input.value = '';
  });

  apply();
  return { addMessage, addSystem, showToast, setOpen };
}
