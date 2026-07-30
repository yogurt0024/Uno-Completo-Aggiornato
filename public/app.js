'use strict';

const $ = (id) => document.getElementById(id);
const homeScreen = $('homeScreen');
const roomScreen = $('roomScreen');
const nameInput = $('nameInput');
const roomInput = $('roomInput');
const homeError = $('homeError');
const connectionBadge = $('connectionBadge');
const roomCode = $('roomCode');
const copyBtn = $('copyBtn');
const leaveBtn = $('leaveBtn');
const soundBtn = $('soundBtn');
const lobbyPanel = $('lobbyPanel');
const lobbyPlayers = $('lobbyPlayers');
const lobbyCount = $('lobbyCount');
const lobbyText = $('lobbyText');
const lobbyOptions = $('lobbyOptions');
const startBtn = $('startBtn');
const gamePanel = $('gamePanel');
const playersBar = $('playersBar');
const turnText = $('turnText');
const directionText = $('directionText');
const penaltyBanner = $('penaltyBanner');
const topCard = $('topCard');
const currentColor = $('currentColor');
const gameMessage = $('gameMessage');
const drawBtn = $('drawBtn');
const drawPile = $('drawPile');
const passBtn = $('passBtn');
const unoBtn = $('unoBtn');
const catchBtn = $('catchBtn');
const hand = $('hand');
const handCount = $('handCount');
const handHint = $('handHint');
const selectionActions = $('selectionActions');
const selectionText = $('selectionText');
const playSelectedBtn = $('playSelectedBtn');
const clearSelectionBtn = $('clearSelectionBtn');
const winnerPanel = $('winnerPanel');
const winnerTitle = $('winnerTitle');
const winnerText = $('winnerText');
const restartBtn = $('restartBtn');
const colorModal = $('colorModal');
const cancelColorBtn = $('cancelColorBtn');
const toast = $('toast');

let session = null;
let state = null;
let events = null;
let pendingWildCardIds = [];
let selectedCardIds = new Set();
let toastTimer = null;
let actionBusy = false;
let firstStateReceived = false;
let lastEventId = null;
let audioContext = null;
let localMuted = localStorage.getItem('uno:muted') === '1';

const COLOR_NAMES = { red: 'Rosso', yellow: 'Giallo', green: 'Verde', blue: 'Blu', wild: 'Jolly' };
const VALUE_LABELS = { skip: '⊘', reverse: '↺', draw2: '+2', wild: 'W', wild4: '+4' };
const OPTION_LABELS = {
  stackDraw2: 'Catena +2',
  stackWild4: 'Catena +4',
  drawUntilPlayable: 'Pesca a strascico',
  multiPlay: 'Carte identiche insieme',
  sounds: 'Effetti sonori'
};

function delay(ms) { return new Promise((resolve) => setTimeout(resolve, ms)); }

function showToast(message) {
  toast.textContent = message;
  toast.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toast.classList.remove('show'), 3000);
}

function setConnection(online) {
  connectionBadge.textContent = online ? 'Online' : 'Offline';
  connectionBadge.className = `connection ${online ? 'online' : 'offline'}`;
}

function showScreen(name) {
  homeScreen.classList.toggle('active', name === 'home');
  roomScreen.classList.toggle('active', name === 'room');
}

function saveSession(nextSession) {
  session = nextSession;
  firstStateReceived = false;
  lastEventId = null;
  localStorage.setItem('uno:session', JSON.stringify(nextSession));
  localStorage.setItem('uno:name', nextSession.name);
  history.replaceState({}, '', `/?room=${nextSession.code}`);
  connectEvents();
}

function clearSession() {
  if (events) events.close();
  events = null;
  session = null;
  state = null;
  selectedCardIds.clear();
  localStorage.removeItem('uno:session');
  history.replaceState({}, '', '/');
  showScreen('home');
}

async function api(path, data, attempts = 4) {
  let lastError = 'Connessione al server non disponibile.';
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    try {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 15000);
      const response = await fetch(path, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(data),
        signal: controller.signal
      });
      clearTimeout(timeout);
      const text = await response.text();
      let payload;
      try { payload = JSON.parse(text); }
      catch { payload = { ok: false, error: 'Il server ha restituito una risposta non valida.' }; }
      if (response.ok || response.status < 500) return payload;
      lastError = payload.error || lastError;
    } catch {
      lastError = attempt === 1
        ? 'Connessione instabile: nuovo tentativo…'
        : 'Il server non risponde. Attendi qualche secondo e riprova.';
    }
    if (attempt < attempts) await delay(650 * attempt);
  }
  return { ok: false, error: lastError };
}

function requestId() {
  if (window.crypto?.randomUUID) return window.crypto.randomUUID();
  return `${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

function withSession(action, extra = {}) {
  return { ...session, action, requestId: requestId(), ...extra };
}

async function sendAction(action, extra = {}) {
  if (!session || actionBusy) return { ok: false, error: 'Attendi un momento.' };
  actionBusy = true;
  unlockAudio();
  const response = await api('/api/action', withSession(action, extra));
  actionBusy = false;
  if (!response.ok) showToast(response.error);
  render();
  return response;
}

function connectEvents() {
  if (!session) return;
  if (events) events.close();
  const params = new URLSearchParams({ code: session.code, playerId: session.playerId, token: session.token });
  events = new EventSource(`/api/events?${params}`);
  events.addEventListener('open', () => setConnection(true));
  events.addEventListener('state', (event) => {
    const nextState = JSON.parse(event.data);
    processSoundEvent(nextState);
    state = nextState;
    cleanSelection();
    setConnection(true);
    render();
  });
  events.addEventListener('error', () => setConnection(false));
}

function unlockAudio() {
  const AudioCtx = window.AudioContext || window.webkitAudioContext;
  if (!AudioCtx) return;
  if (!audioContext) audioContext = new AudioCtx();
  if (audioContext.state === 'suspended') audioContext.resume().catch(() => {});
}

document.addEventListener('pointerdown', unlockAudio, { passive: true });

function soundAllowed(nextState = state) {
  return Boolean(nextState?.options?.sounds) && !localMuted;
}

function tone(frequency, duration = 0.12, delaySeconds = 0, type = 'sine', volume = 0.12) {
  if (!soundAllowed() || !audioContext) return;
  const start = audioContext.currentTime + delaySeconds;
  const oscillator = audioContext.createOscillator();
  const gain = audioContext.createGain();
  oscillator.type = type;
  oscillator.frequency.setValueAtTime(frequency, start);
  gain.gain.setValueAtTime(0.0001, start);
  gain.gain.exponentialRampToValueAtTime(volume, start + 0.015);
  gain.gain.exponentialRampToValueAtTime(0.0001, start + duration);
  oscillator.connect(gain);
  gain.connect(audioContext.destination);
  oscillator.start(start);
  oscillator.stop(start + duration + 0.03);
}

function soundPlay() {
  tone(520, 0.08, 0, 'triangle', 0.09);
  tone(760, 0.09, 0.06, 'triangle', 0.08);
}

function soundDraw(amount = 1) {
  tone(260, 0.11, 0, 'sine', 0.08);
  if (amount > 1) tone(210, 0.14, 0.09, 'sine', 0.08);
}

function soundOneCard() {
  tone(660, 0.11, 0, 'square', 0.08);
  tone(880, 0.11, 0.12, 'square', 0.08);
  tone(1100, 0.18, 0.24, 'square', 0.08);
}

function soundPenalty() {
  tone(420, 0.14, 0, 'sawtooth', 0.08);
  tone(310, 0.17, 0.12, 'sawtooth', 0.08);
  tone(190, 0.22, 0.26, 'sawtooth', 0.08);
}

function soundWin() {
  [523, 659, 784, 1047].forEach((frequency, index) => tone(frequency, 0.25, index * 0.12, 'triangle', 0.11));
}

function speakUno() {
  if (!soundAllowed() || !('speechSynthesis' in window)) return;
  window.speechSynthesis.cancel();
  const utterance = new SpeechSynthesisUtterance('UNO!');
  utterance.lang = 'it-IT';
  utterance.rate = 0.9;
  utterance.pitch = 1.15;
  utterance.volume = 0.9;
  window.speechSynthesis.speak(utterance);
}

function processSoundEvent(nextState) {
  const gameEvent = nextState.lastEvent;
  if (!firstStateReceived) {
    firstStateReceived = true;
    lastEventId = gameEvent?.id || null;
    return;
  }
  if (!gameEvent || gameEvent.id === lastEventId) return;
  lastEventId = gameEvent.id;
  if (!soundAllowed(nextState)) return;
  unlockAudio();

  if (gameEvent.type === 'play') {
    soundPlay();
    if (gameEvent.oneCard) setTimeout(soundOneCard, 220);
  } else if (gameEvent.type === 'draw') {
    soundDraw(gameEvent.amount);
  } else if (gameEvent.type === 'penalty' || gameEvent.type === 'catch') {
    soundPenalty();
  } else if (gameEvent.type === 'uno') {
    soundOneCard();
    setTimeout(speakUno, 150);
  } else if (gameEvent.type === 'win') {
    soundWin();
  } else if (gameEvent.type === 'start') {
    tone(440, 0.15, 0, 'triangle', 0.09);
    tone(660, 0.2, 0.12, 'triangle', 0.09);
  }
}

function updateSoundButton() {
  if (!state?.options?.sounds) {
    soundBtn.textContent = '🔇 Suoni stanza OFF';
    soundBtn.disabled = true;
    return;
  }
  soundBtn.disabled = false;
  soundBtn.textContent = localMuted ? '🔇 Suoni disattivati' : '🔊 Suoni attivi';
}

function labelForCard(card) { return VALUE_LABELS[card.value] || card.value; }
function cardKey(card) { return `${card.color}:${card.value}`; }

function createCardElement(card, options = {}) {
  const element = document.createElement(options.button ? 'button' : 'div');
  element.className = `uno-card ${card.color}`;
  if (options.playable) element.classList.add('playable');
  if (options.selected) element.classList.add('selected');
  if (options.button) {
    element.type = 'button';
    element.disabled = !options.playable;
    element.setAttribute('aria-label', `${COLOR_NAMES[card.color]} ${labelForCard(card)}`);
    element.setAttribute('aria-pressed', options.selected ? 'true' : 'false');
  }
  const inner = document.createElement('div');
  inner.className = 'card-inner';
  const label = document.createElement('span');
  label.textContent = labelForCard(card);
  inner.append(label);
  element.append(inner);
  return element;
}

function isPlayable(card) {
  if (!state?.isMyTurn || state.status !== 'playing') return false;
  if (state.pendingDraw) return card.value === state.pendingDraw.type;
  if (state.drawnCardId && card.id !== state.drawnCardId) return false;
  if (card.value === 'wild4') {
    const hasCurrentColor = state.ownHand.some((other) => other.id !== card.id && other.color === state.currentColor);
    if (hasCurrentColor) return false;
  }
  if (card.color === 'wild') return true;
  return card.color === state.currentColor || card.value === state.topCard?.value;
}

function cleanSelection() {
  if (!state) return;
  const existing = new Set(state.ownHand.map((card) => card.id));
  for (const id of selectedCardIds) if (!existing.has(id)) selectedCardIds.delete(id);
  if (!state.isMyTurn || !state.options?.multiPlay) selectedCardIds.clear();
}

function selectedCards() {
  if (!state) return [];
  return state.ownHand.filter((card) => selectedCardIds.has(card.id));
}

function renderPlayers(target, lobby = false) {
  target.innerHTML = '';
  for (const player of state.players) {
    const card = document.createElement('article');
    card.className = lobby ? 'lobby-player' : 'player-chip';
    if (!lobby && player.id === state.currentPlayerId && state.status === 'playing') card.classList.add('current');
    const avatar = document.createElement('div');
    avatar.className = 'avatar';
    avatar.textContent = player.name.charAt(0).toUpperCase();
    const info = document.createElement('div');
    info.className = 'player-info';
    const name = document.createElement('div');
    name.className = 'player-name';
    name.textContent = `${player.name}${player.id === state.viewerId ? ' (tu)' : ''}`;
    const meta = document.createElement('div');
    meta.className = 'player-meta';
    meta.innerHTML = `<span class="dot ${player.connected ? 'online' : ''}"></span>${player.connected ? 'Online' : 'Offline'}${player.isHost ? ' · Host' : ''}${player.calledUno ? ' · UNO!' : ''}`;
    info.append(name, meta);
    card.append(avatar, info);
    if (!lobby) {
      const count = document.createElement('div');
      count.className = 'cards-count';
      count.textContent = player.cardCount;
      card.append(count);
    }
    target.append(card);
  }
}

function renderOptions() {
  lobbyOptions.innerHTML = '';
  for (const [key, label] of Object.entries(OPTION_LABELS)) {
    const badge = document.createElement('span');
    badge.className = `rule-badge ${state.options[key] ? 'enabled' : 'disabled'}`;
    badge.textContent = `${state.options[key] ? '✓' : '×'} ${label}`;
    lobbyOptions.append(badge);
  }
}

function renderLobby() {
  lobbyPanel.classList.remove('hidden');
  gamePanel.classList.add('hidden');
  renderPlayers(lobbyPlayers, true);
  renderOptions();
  lobbyCount.textContent = `${state.players.length}/4`;
  const me = state.players.find((player) => player.id === state.viewerId);
  const allOnline = state.players.every((player) => player.connected);
  const isHost = me?.isHost;
  startBtn.classList.toggle('hidden', !isHost);
  startBtn.disabled = state.players.length < 2 || !allOnline || actionBusy;
  lobbyText.textContent = state.players.length < 2
    ? 'Invia il codice o il link a un amico.'
    : isHost
      ? allOnline ? 'Tutti pronti: puoi iniziare.' : 'Aspetta che tutti siano online.'
      : 'Aspetta che l’host inizi la partita.';
}

function renderTopCard() {
  topCard.className = `uno-card ${state.topCard?.color || 'red'}`;
  topCard.innerHTML = '';
  if (state.topCard) topCard.append(createCardElement(state.topCard).firstChild);
  currentColor.className = `current-color ${state.currentColor || 'red'}`;
  currentColor.textContent = `Colore attuale: ${COLOR_NAMES[state.currentColor] || ''}`;
}

function renderSelectionActions() {
  const cards = selectedCards();
  const show = state.options?.multiPlay && state.isMyTurn && cards.length > 0;
  selectionActions.classList.toggle('hidden', !show);
  if (!show) return;
  selectionText.textContent = `${cards.length} ${cards.length === 1 ? 'carta selezionata' : 'carte identiche selezionate'}`;
  playSelectedBtn.textContent = cards.length === 1 ? 'Gioca carta' : `Gioca ${cards.length} carte`;
  playSelectedBtn.disabled = actionBusy;
}

function renderHand() {
  hand.innerHTML = '';
  handCount.textContent = `${state.ownHand.length} ${state.ownHand.length === 1 ? 'carta' : 'carte'}`;

  if (state.isMyTurn) {
    if (state.pendingDraw) {
      handHint.textContent = `Ribatti con ${state.pendingDraw.type === 'draw2' ? '+2' : '+4'} o pesca ${state.pendingDraw.amount}`;
    } else if (state.drawnCardId) {
      handHint.textContent = 'Gioca la carta pescata oppure passa';
    } else if (state.options?.multiPlay) {
      handHint.textContent = 'Tocca una o più carte identiche, poi premi Gioca';
    } else {
      handHint.textContent = 'Scegli una carta o pesca';
    }
  } else {
    handHint.textContent = `Aspetta ${state.currentPlayerName}`;
  }

  if (state.ownHand.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'hand-empty';
    empty.textContent = 'Nessuna carta.';
    hand.append(empty);
    renderSelectionActions();
    return;
  }

  for (const card of state.ownHand) {
    const playable = isPlayable(card);
    const selected = selectedCardIds.has(card.id);
    const element = createCardElement(card, { button: true, playable, selected });
    element.addEventListener('click', () => chooseCard(card));
    hand.append(element);
  }
  renderSelectionActions();
}

function renderPenalty() {
  const visible = Boolean(state.pendingDraw);
  penaltyBanner.classList.toggle('hidden', !visible);
  if (!visible) return;
  const symbol = state.pendingDraw.type === 'draw2' ? '+2' : '+4';
  penaltyBanner.textContent = `${symbol} in catena: penalità totale ${state.pendingDraw.amount}. Solo un altro ${symbol} può ribattere.`;
}

function renderGame() {
  lobbyPanel.classList.add('hidden');
  gamePanel.classList.remove('hidden');
  renderPlayers(playersBar, false);
  renderTopCard();
  renderPenalty();
  renderHand();
  turnText.textContent = state.status === 'finished'
    ? 'Partita terminata'
    : state.isMyTurn ? 'È il tuo turno' : `Turno di ${state.currentPlayerName}`;
  directionText.textContent = state.direction === 1 ? 'Giro ↻' : 'Giro ↺';
  gameMessage.textContent = state.message || '';

  const playing = state.status === 'playing';
  const canDraw = playing && state.isMyTurn && (!state.drawnCardId || Boolean(state.pendingDraw));
  drawBtn.disabled = !canDraw || actionBusy;
  drawPile.disabled = drawBtn.disabled;
  drawBtn.textContent = state.pendingDraw
    ? `Pesca ${state.pendingDraw.amount} e passa`
    : state.options?.drawUntilPlayable
      ? 'Pesca a strascico'
      : 'Pesca';
  passBtn.classList.toggle('hidden', !state.canPass);
  passBtn.disabled = actionBusy;
  unoBtn.classList.toggle('hidden', !state.pendingUno?.canCall);
  unoBtn.disabled = actionBusy;
  catchBtn.classList.toggle('hidden', !state.pendingUno?.canCatch);
  catchBtn.disabled = actionBusy;
  if (state.pendingUno?.canCatch) catchBtn.textContent = `Segnala ${state.pendingUno.playerName}`;

  winnerPanel.classList.toggle('hidden', state.status !== 'finished');
  if (state.status === 'finished') {
    winnerTitle.textContent = state.winnerId === state.viewerId ? 'Hai vinto! 🎉' : `${state.winnerName} ha vinto!`;
    winnerText.textContent = state.message;
    restartBtn.classList.toggle('hidden', state.hostId !== state.viewerId);
    restartBtn.disabled = actionBusy;
  }
}

function render() {
  if (!state) return;
  showScreen('room');
  roomCode.textContent = state.code;
  history.replaceState({}, '', `/?room=${state.code}`);
  updateSoundButton();
  if (state.status === 'lobby') renderLobby(); else renderGame();
}

function chooseCard(card) {
  if (!isPlayable(card) || actionBusy) return;
  unlockAudio();

  if (!state.options?.multiPlay) {
    preparePlay([card]);
    return;
  }

  if (selectedCardIds.has(card.id)) {
    selectedCardIds.delete(card.id);
    renderHand();
    return;
  }

  const cards = selectedCards();
  if (cards.length > 0 && cardKey(cards[0]) !== cardKey(card)) {
    selectedCardIds.clear();
    showToast('Selezione cambiata: puoi unire solo carte identiche.');
  }
  selectedCardIds.add(card.id);
  renderHand();
}

function preparePlay(cards) {
  if (!cards.length) return;
  if (cards[0].color === 'wild') {
    pendingWildCardIds = cards.map((card) => card.id);
    colorModal.classList.remove('hidden');
    return;
  }
  submitCards(cards.map((card) => card.id));
}

async function submitCards(cardIds, chosenColor) {
  selectedCardIds.clear();
  const response = await sendAction('play-card', { cardIds, chosenColor });
  if (!response.ok) renderHand();
}

async function playWild(color) {
  if (!pendingWildCardIds.length) return;
  colorModal.classList.add('hidden');
  const ids = [...pendingWildCardIds];
  pendingWildCardIds = [];
  await submitCards(ids, color);
}

async function createRoom() {
  homeError.textContent = '';
  const name = nameInput.value.trim();
  if (!name) return homeError.textContent = 'Scrivi il tuo nome.';
  unlockAudio();
  const options = {
    stackDraw2: $('optStackDraw2').checked,
    stackWild4: $('optStackWild4').checked,
    drawUntilPlayable: $('optDrawUntil').checked,
    multiPlay: $('optMultiPlay').checked,
    sounds: $('optSounds').checked
  };
  const response = await api('/api/create', { name, options, requestId: requestId() });
  if (!response.ok) return homeError.textContent = response.error;
  saveSession(response.session);
}

async function joinRoom() {
  homeError.textContent = '';
  const name = nameInput.value.trim();
  const code = roomInput.value.trim().toUpperCase();
  if (!name) return homeError.textContent = 'Scrivi il tuo nome.';
  if (code.length !== 5) return homeError.textContent = 'Inserisci un codice di 5 caratteri.';
  unlockAudio();
  const response = await api('/api/join', { name, code, requestId: requestId() });
  if (!response.ok) return homeError.textContent = response.error;
  saveSession(response.session);
}

async function resume() {
  const raw = localStorage.getItem('uno:session');
  if (!raw) return;
  try {
    const saved = JSON.parse(raw);
    const response = await api('/api/resume', saved, 2);
    if (response.ok) {
      session = saved;
      firstStateReceived = false;
      lastEventId = null;
      showScreen('room');
      connectEvents();
    } else {
      localStorage.removeItem('uno:session');
      showToast(response.error);
    }
  } catch {
    localStorage.removeItem('uno:session');
  }
}

$('createBtn').addEventListener('click', createRoom);
$('joinBtn').addEventListener('click', joinRoom);
nameInput.addEventListener('keydown', (event) => { if (event.key === 'Enter') createRoom(); });
roomInput.addEventListener('input', () => { roomInput.value = roomInput.value.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 5); });
roomInput.addEventListener('keydown', (event) => { if (event.key === 'Enter') joinRoom(); });

startBtn.addEventListener('click', () => sendAction('start-game'));
drawBtn.addEventListener('click', () => sendAction('draw-card'));
drawPile.addEventListener('click', () => drawBtn.click());
passBtn.addEventListener('click', () => sendAction('pass-turn'));
unoBtn.addEventListener('click', () => sendAction('call-uno'));
catchBtn.addEventListener('click', () => sendAction('catch-uno'));
restartBtn.addEventListener('click', () => sendAction('restart-game'));

playSelectedBtn.addEventListener('click', () => preparePlay(selectedCards()));
clearSelectionBtn.addEventListener('click', () => {
  selectedCardIds.clear();
  renderHand();
});

soundBtn.addEventListener('click', () => {
  localMuted = !localMuted;
  localStorage.setItem('uno:muted', localMuted ? '1' : '0');
  unlockAudio();
  updateSoundButton();
  if (!localMuted) {
    tone(660, 0.1, 0, 'triangle', 0.08);
    showToast('Effetti sonori attivati.');
  } else {
    showToast('Effetti sonori disattivati su questo dispositivo.');
  }
});

copyBtn.addEventListener('click', async () => {
  const invite = `${location.origin}/?room=${state.code}`;
  try {
    await navigator.clipboard.writeText(invite);
    showToast('Link copiato!');
  } catch {
    showToast(`Codice stanza: ${state.code}`);
  }
});

leaveBtn.addEventListener('click', async () => {
  if (!session) return clearSession();
  const response = await sendAction('leave-room');
  if (!response.ok && state?.status === 'playing') return;
  clearSession();
});

for (const button of document.querySelectorAll('.color-choice')) {
  button.addEventListener('click', () => playWild(button.dataset.color));
}
cancelColorBtn.addEventListener('click', () => {
  pendingWildCardIds = [];
  colorModal.classList.add('hidden');
});

window.addEventListener('online', () => {
  setConnection(false);
  if (session) connectEvents();
});
window.addEventListener('offline', () => setConnection(false));

const savedName = localStorage.getItem('uno:name');
if (savedName) nameInput.value = savedName;
const urlRoom = new URLSearchParams(location.search).get('room');
if (urlRoom) roomInput.value = urlRoom.toUpperCase().slice(0, 5);
resume();
