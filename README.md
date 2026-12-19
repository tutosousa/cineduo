# 🎬 CineDuo

Assistam filmes e séries juntos, cada um na sua casa. Você (**host**) compartilha a tela **com áudio** e a outra pessoa (**convidado**) assiste em tempo real só abrindo um link — sem instalar nada e sem cadastro.

- Vídeo até **1080p / 30 fps** e áudio **estéreo** (Opus até 256 kbps)
- Transmissão **direta entre os navegadores** (WebRTC peer-to-peer); o servidor só faz a "apresentação" (sinalização)
- Chat lateral, reações flutuantes (❤️ 😂 😱), tela cheia e controle de volume
- Reconexão automática: se o host parar e voltar a compartilhar, ou se a internet piscar, o vídeo volta sozinho
- Funciona no celular como convidado

---

## ▶️ Rodando localmente

Requisitos: [Node.js](https://nodejs.org) 18 ou mais novo.

```bash
npm install
npm start
```

Abra **http://localhost:3000**, clique em **Criar sala** e depois em **Compartilhar tela**.

Para testar sozinho: abra o link da sala em **outra janela anônima** (ela vira o convidado).

> **Importante:** o navegador só permite compartilhar a tela em `https://` ou em `http://localhost`.
> Em casa, pela rede local, sua namorada até consegue *assistir* por `http://SEU-IP:3000`, mas para usar de fora da sua casa faça o deploy (abaixo), que já vem com HTTPS.

Outros comandos:

```bash
npm run dev   # reinicia o servidor sozinho quando você edita o código
npm test      # testes automáticos da sinalização (salas, chat, reações, reconexão)
```

### Configuração (.env)

Copie `.env.example` para `.env` e preencha o que precisar:

| Variável | Para quê |
|---|---|
| `PORT` | Porta (padrão 3000; Render/Railway definem sozinhos) |
| `ROOM_SECRET` | Segredo fixo: permite ao host reabrir a mesma sala depois que o servidor reiniciar |
| `TURN_URL`, `TURN_USER`, `TURN_PASS` | Servidor TURN com usuário/senha fixos (ex.: Metered). Várias URLs separadas por vírgula |
| `CF_TURN_KEY_ID`, `CF_TURN_API_TOKEN` | TURN do Cloudflare (o servidor gera as credenciais temporárias sozinho) |
| `FORCE_TURN` | `true` força todo o tráfego pelo TURN; use só para testar se o TURN funciona |

---

## 🎥 Como usar (host)

1. **Use Chrome ou Edge no computador.**
2. Crie a sala e mande o link (botão **Copiar link**).
3. Clique em **Compartilhar tela** e, na janela do navegador:
   - escolha **Aba do Chrome** (melhor qualidade e áudio garantido) **ou Tela inteira** (no Windows);
   - **marque "Compartilhar áudio da aba" / "Compartilhar áudio do sistema"**. Sem isso, ela vê, mas não ouve!
4. O selo **🔊 Áudio ativo** aparece embaixo; se aparecer **🔇 Sem áudio**, clique em **Trocar o que compartilho** e marque o áudio.

Dica: compartilhando uma **aba**, você pode deixar a aba da sala (com o chat) aberta em outra janela, ao lado.

---

## ☁️ Deploy grátis (para usar fora da sua rede)

Você precisa do código num repositório no GitHub (crie um repositório e envie esta pasta; o `.gitignore` já evita enviar `node_modules` e `.env`).

### Opção 1: Render (recomendado)

1. Crie uma conta em [render.com](https://render.com) e conecte seu GitHub.
2. Clique em **New → Blueprint** e escolha o repositório. O arquivo `render.yaml` já configura tudo (inclusive um `ROOM_SECRET` aleatório).
   *Ou:* **New → Web Service**, com Build Command `npm install` e Start Command `npm start`.
3. Em **Environment**, preencha as variáveis de TURN (veja a próxima seção).
4. Pronto: o site fica em `https://cineduo-xxxx.onrender.com`.

⚠️ No plano grátis, o Render **"dorme" após ~15 min sem uso**, e o primeiro acesso depois disso leva uns 30–60 s. Abra o site uns minutos antes da sessão. Se o servidor dormir no meio do caminho, o host só precisa abrir o link da sala de novo (graças ao `ROOM_SECRET`) e o convidado reconecta sozinho.

### Opção 2: Railway

1. Em [railway.app](https://railway.app), crie um projeto: **Deploy from GitHub repo**.
2. Ele detecta Node.js e usa `npm start` automaticamente.
3. Em **Variables**, adicione `ROOM_SECRET` (qualquer texto longo e aleatório) e as variáveis de TURN.
4. Em **Settings → Networking**, clique em **Generate Domain** para ter a URL `https://...`.

O Railway não tem plano gratuito permanente (dá créditos de teste). O Render é a opção sem custo.

---

## 🔁 Servidor TURN grátis (por que e como)

Na maioria das casas a conexão direta funciona só com STUN (já incluso). Mas se um de vocês estiver no **4G** ou numa rede com **NAT restrito** (Wi-Fi de empresa ou de faculdade, alguns provedores), a conexão direta falha. Nesse caso, o vídeo passa por um servidor **TURN**.

O TURN só é usado quando a conexão direta falha. Mas, quando é usado, **todo o vídeo passa por ele**: um filme de 2h a ~5 Mbps dá **~4–5 GB**. Escolha o plano pensando nisso.

### Opção A: Cloudflare (1.000 GB/mês grátis, recomendado)

1. Crie uma conta grátis no [Cloudflare](https://dash.cloudflare.com).
2. No painel, vá em **Realtime → TURN Server** e crie uma chave (**Create**).
3. Copie o **Turn Token ID** e o **API Token**.
4. No `.env` (ou nas variáveis do Render):
   ```env
   CF_TURN_KEY_ID=seu_token_id
   CF_TURN_API_TOKEN=seu_api_token
   ```
O servidor gera credenciais temporárias automaticamente (válidas por 24h e renovadas a cada 12h). Seu token nunca vai para o navegador.

### Opção B: Metered Open Relay (20 GB/mês grátis)

1. Crie uma conta em [metered.ca](https://www.metered.ca/tools/openrelay/) e crie um app TURN.
2. No painel, copie as URLs, o usuário e a senha mostrados (ex.: `turn:global.relay.metered.ca:80`, `turns:global.relay.metered.ca:443?transport=tcp`).
3. No `.env`:
   ```env
   TURN_URL=turn:global.relay.metered.ca:80,turn:global.relay.metered.ca:443,turns:global.relay.metered.ca:443?transport=tcp
   TURN_USER=seu_usuario
   TURN_PASS=sua_senha
   ```

20 GB dá para uns 4 filmes por mês **se** todos precisarem de TURN.

**Testar se o TURN funciona:** coloque `FORCE_TURN=true`, reinicie e faça uma sessão. Se o vídeo aparecer, o TURN está ok. Depois volte para `false`.

Você pode conferir a configuração entregue ao navegador em `/api/ice`.

---

## ⚠️ Limitações

- **Mac:** o navegador **não captura o áudio do sistema**, só o **áudio de uma aba** do Chrome/Edge. Abra o filme numa aba e compartilhe essa aba.
- **Windows:** o áudio funciona compartilhando uma **aba** ou a **tela inteira**. Compartilhar uma **janela** de programa não envia áudio.
- **Firefox e Safari** não transmitem áudio de tela. O host deve usar Chrome ou Edge.
- **Celular não pode ser host** (navegadores móveis não compartilham a tela). Como convidado funciona bem.
- **iPhone:** o volume é controlado pelos botões do aparelho (o iOS não deixa sites mudarem o volume), e a tela cheia usa o player nativo, sem mostrar as reações.
- **Autoplay:** os navegadores bloqueiam som automático; o convidado precisa tocar em **"Toque para ativar o som"** uma vez.
- **Streaming com DRM** (Netflix, Prime, Disney+ etc.) pode aparecer como **tela preta** ao ser compartilhado. Isso é proteção do serviço, não um erro do app. Às vezes ajuda desativar a "aceleração de hardware" do navegador, mas não há garantia.
- A qualidade depende do **upload** da internet do host: 1080p fica bom a partir de ~6–8 Mbps de upload. Com menos, o WebRTC reduz a resolução sozinho.
- Salas ficam **em memória**: reiniciar o servidor apaga as salas (o host reabre a dele com o mesmo link se `ROOM_SECRET` estiver definido).
- v1: **2 pessoas por sala**. Para mais convidados, aumente `MAX_VIEWERS_PER_ROOM` no `server.js` (o host já abre uma conexão por convidado, mas cada convidado extra consome mais upload do host).

---

## 🗂️ Estrutura

```
server.js            Express + Socket.IO (rotas HTTP, inicialização)
src/rooms.js         Salas em memória, códigos e token de host assinado (HMAC)
src/signaling.js     Eventos: join, signal, sharing, chat, reaction
src/ice.js           Configuração STUN/TURN (/api/ice), incluindo Cloudflare
public/index.html    Página inicial
public/sala.html     Sala (host e convidado)
public/css/style.css Tema
public/js/home.js    Criar/entrar
public/js/sala.js    Lógica da sala: papéis, status, controles, reconexão
public/js/rtc.js     WebRTC (HostPeers / ViewerPeer, ajuste de áudio estéreo)
public/js/chat.js    Chat e avisos
public/js/reactions.js Reações flutuantes
test/                Testes da sinalização
```

### Como funciona a conexão
1. Host e convidado entram na sala via Socket.IO.
2. Quando o host compartilha, ele cria uma *offer* WebRTC para cada convidado; o servidor só repassa a offer, a *answer* e os candidatos ICE.
3. O vídeo e o áudio vão direto de um navegador ao outro (ou pelo TURN, se necessário).
4. Se a conexão cair, o convidado pede uma nova *offer* automaticamente (até 4 tentativas, depois mostra uma mensagem explicando).
