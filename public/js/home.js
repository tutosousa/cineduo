const createBtn = document.getElementById('create-btn');
const joinForm = document.getElementById('join-form');
const codeInput = document.getElementById('code-input');
const joinBtn = document.getElementById('join-btn');
const errorBox = document.getElementById('home-error');

function showError(text) {
  errorBox.textContent = text || '';
}

/** Aceita o código puro ou o link inteiro colado. */
function extractCode(value) {
  const match = String(value).match(/sala\/([A-Za-z0-9]+)/);
  const raw = match ? match[1] : value;
  return String(raw).toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 6);
}

createBtn.addEventListener('click', async () => {
  showError('');
  createBtn.disabled = true;
  const label = createBtn.textContent;
  createBtn.textContent = 'Criando sala...';
  try {
    const res = await fetch('/api/salas', { method: 'POST' });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || 'Não foi possível criar a sala.');
    localStorage.setItem(`cineduo:host:${data.code}`, data.hostToken);
    location.href = `/sala/${data.code}`;
  } catch (err) {
    showError(err instanceof TypeError ? 'Sem conexão com o servidor. Tente de novo.' : err.message);
    createBtn.disabled = false;
    createBtn.textContent = label;
  }
});

codeInput.addEventListener('input', () => {
  const pos = codeInput.value.length;
  if (!codeInput.value.includes('/')) codeInput.value = codeInput.value.toUpperCase();
  codeInput.setSelectionRange(pos, pos);
  showError('');
});

joinForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  const code = extractCode(codeInput.value);
  if (code.length !== 6) {
    showError('O código tem 6 caracteres (ex.: ABC123).');
    return;
  }
  joinBtn.disabled = true;
  try {
    const res = await fetch(`/api/salas/${code}`);
    if (res.status === 404) throw new Error('Sala não encontrada. Confira o código com quem te convidou.');
    const info = await res.json();
    if (info.full && !localStorage.getItem(`cineduo:host:${code}`)) throw new Error('Essa sala já está cheia.');
    location.href = `/sala/${code}`;
  } catch (err) {
    showError(err instanceof TypeError ? 'Sem conexão com o servidor. Tente de novo.' : err.message);
    joinBtn.disabled = false;
  }
});
