'use strict';

const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { URL } = require('url');

const PORT = Number(process.env.PORT) || 3000;
const PUBLIC_DIR = path.join(__dirname, 'public');
const ROOM_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const ROOM_TTL_MS = 2 * 60 * 60 * 1000;
const UNO_WINDOW_MS = 5000;
const COLORS = ['red', 'yellow', 'green', 'blue'];
const MAX_MULTI_CARDS = 8;
const rooms = new Map();
const entryRequestCache = new Map();

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon'
};

function safeName(value) {
  return String(value || '').trim().replace(/\s+/g, ' ').slice(0, 20) || 'Giocatore';
}

function sanitizeOptions(value = {}) {
  return {
    stackDraw2: value.stackDraw2 !== false,
    stackWild4: value.stackWild4 !== false,
    drawUntilPlayable: Boolean(value.drawUntilPlayable),
    multiPlay: value.multiPlay !== false,
    sounds: value.sounds !== false
  };
}

function randomCode(length = 5) {
  let code = '';
  for (let i = 0; i < length; i += 1) {
    code += ROOM_ALPHABET[Math.floor(Math.random() * ROOM_ALPHABET.length)];
  }
  return code;
}

function uniqueRoomCode() {
  let code;
  do code = randomCode(); while (rooms.has(code));
  return code;
}

function shuffle(items) {
  const result = [...items];
  for (let i = result.length - 1; i > 0; i -= 1) {
    const j = Math.floor(Math.random() * (i + 1));
    [result[i], result[j]] = [result[j], result[i]];
  }
  return result;
}

function createDeck() {
  const cards = [];
  let serial = 0;
  const add = (color, value, type = 'number') => cards.push({ id: `c${serial++}`, color, value, type });

  for (const color of COLORS) {
    add(color, '0');
    for (let number = 1; number <= 9; number += 1) {
      add(color, String(number));
      add(color, String(number));
    }
    for (let copy = 0; copy < 2; copy += 1) {
      add(color, 'skip', 'action');
      add(color, 'reverse', 'action');
      add(color, 'draw2', 'action');
    }
  }

  for (let copy = 0; copy < 4; copy += 1) {
    add('wild', 'wild', 'wild');
    add('wild', 'wild4', 'wild');
  }
  return shuffle(cards);
}

function nextIndex(room, steps = 1, fromIndex = room.turnIndex) {
  const count = room.players.length;
  let index = fromIndex;
  for (let i = 0; i < steps; i += 1) index = (index + room.direction + count) % count;
  return index;
}

function refillDeck(room) {
  if (room.deck.length > 0 || room.discard.length <= 1) return;
  const top = room.discard.pop();
  room.deck = shuffle(room.discard);
  room.discard = top ? [top] : [];
}

function drawCards(room, player, amount) {
  const drawn = [];
  for (let i = 0; i < amount; i += 1) {
    refillDeck(room);
    const card = room.deck.pop();
    if (!card) break;
    player.hand.push(card);
    drawn.push(card);
  }
  return drawn;
}

function getPlayer(room, playerId) {
  return room.players.find((player) => player.id === playerId) || null;
}

function stackingEnabled(room, type) {
  return type === 'draw2' ? room.options.stackDraw2 : type === 'wild4' ? room.options.stackWild4 : false;
}

function cardCanPlay(room, card, ignoreDrawRestriction = false) {
  const top = room.discard[room.discard.length - 1];
  if (!top) return true;

  if (room.pendingDraw) {
    return stackingEnabled(room, room.pendingDraw.type) && card.value === room.pendingDraw.type;
  }

  if (!ignoreDrawRestriction && room.drawnCardId && card.id !== room.drawnCardId) return false;
  if (card.color === 'wild') return true;
  return card.color === room.currentColor || card.value === top.value;
}

function canLegallyPlayWild4(room, player, selectedCards) {
  if (!selectedCards.some((card) => card.value === 'wild4')) return true;
  if (room.pendingDraw?.type === 'wild4') return true;
  const selectedIds = new Set(selectedCards.map((card) => card.id));
  return !player.hand.some((card) => !selectedIds.has(card.id) && card.color === room.currentColor);
}

function canActuallyPlay(room, player, card, ignoreDrawRestriction = false) {
  return cardCanPlay(room, card, ignoreDrawRestriction) && canLegallyPlayWild4(room, player, [card]);
}

function clearUnoIfExpired(room) {
  if (room.pendingUno && Date.now() > room.pendingUno.expiresAt) room.pendingUno = null;
}

function resetTurnFlags(room) {
  room.drawnCardId = null;
}

function advanceTurn(room, steps = 1) {
  room.turnIndex = nextIndex(room, steps);
  resetTurnFlags(room);
}

function setRoomEvent(room, type, data = {}) {
  room.eventSeq += 1;
  room.lastEvent = { id: room.eventSeq, type, at: Date.now(), ...data };
}

function publicState(room, viewerId) {
  clearUnoIfExpired(room);
  const viewer = getPlayer(room, viewerId);
  const topCard = room.discard[room.discard.length - 1] || null;
  const currentPlayer = room.players[room.turnIndex] || null;

  return {
    code: room.code,
    status: room.status,
    hostId: room.hostId,
    viewerId,
    options: room.options,
    players: room.players.map((player) => ({
      id: player.id,
      name: player.name,
      cardCount: player.hand.length,
      connected: player.connected,
      isHost: player.id === room.hostId,
      calledUno: player.calledUno
    })),
    ownHand: viewer ? viewer.hand : [],
    topCard,
    currentColor: room.currentColor,
    currentPlayerId: currentPlayer?.id || null,
    currentPlayerName: currentPlayer?.name || '',
    direction: room.direction,
    drawnCardId: room.drawnCardId,
    pendingDraw: room.pendingDraw,
    canPass: room.status === 'playing' && currentPlayer?.id === viewerId && Boolean(room.drawnCardId) && !room.pendingDraw,
    isMyTurn: room.status === 'playing' && currentPlayer?.id === viewerId,
    winnerId: room.winnerId,
    winnerName: room.winnerId ? getPlayer(room, room.winnerId)?.name || '' : '',
    message: room.message,
    lastEvent: room.lastEvent,
    pendingUno: room.pendingUno ? {
      playerId: room.pendingUno.playerId,
      playerName: getPlayer(room, room.pendingUno.playerId)?.name || '',
      expiresAt: room.pendingUno.expiresAt,
      canCall: room.pendingUno.playerId === viewerId,
      canCatch: room.pendingUno.playerId !== viewerId
    } : null
  };
}

function writeSse(res, event, data) {
  if (!res || res.writableEnded) return false;
  try {
    res.write(`event: ${event}\n`);
    res.write(`data: ${JSON.stringify(data)}\n\n`);
    return true;
  } catch {
    return false;
  }
}

function emitState(room) {
  room.updatedAt = Date.now();
  for (const player of room.players) {
    if (player.sse) writeSse(player.sse, 'state', publicState(room, player.id));
  }
}

function armUnoWindow(room, player) {
  room.pendingUno = { playerId: player.id, expiresAt: Date.now() + UNO_WINDOW_MS };
  setTimeout(() => {
    const activeRoom = rooms.get(room.code);
    if (!activeRoom) return;
    if (activeRoom.pendingUno?.playerId === player.id && Date.now() >= activeRoom.pendingUno.expiresAt) {
      activeRoom.pendingUno = null;
      emitState(activeRoom);
    }
  }, UNO_WINDOW_MS + 150);
}

function initializeGame(room) {
  room.deck = createDeck();
  room.discard = [];
  room.direction = 1;
  room.turnIndex = Math.floor(Math.random() * room.players.length);
  room.winnerId = null;
  room.pendingUno = null;
  room.pendingDraw = null;
  room.drawnCardId = null;
  room.status = 'playing';
  room.message = 'La partita è iniziata.';

  for (const player of room.players) {
    player.hand = [];
    player.calledUno = false;
    drawCards(room, player, 7);
  }

  let firstIndex = room.deck.findIndex((card) => card.color !== 'wild');
  if (firstIndex < 0) firstIndex = 0;
  const [firstCard] = room.deck.splice(firstIndex, 1);
  room.discard.push(firstCard);
  room.currentColor = firstCard.color;

  if (firstCard.value === 'skip') {
    advanceTurn(room, 1);
    room.message = 'La prima carta salta il primo turno.';
  } else if (firstCard.value === 'reverse') {
    if (room.players.length === 2) advanceTurn(room, 1);
    else room.direction *= -1;
    room.message = 'La prima carta cambia il giro.';
  } else if (firstCard.value === 'draw2') {
    const victim = room.players[room.turnIndex];
    drawCards(room, victim, 2);
    advanceTurn(room, 1);
    room.message = `${victim.name} pesca 2 carte e salta il turno.`;
  }
  setRoomEvent(room, 'start');
}

function applyCardEffect(room, cards, player, previousPenalty = 0) {
  const card = cards[cards.length - 1];
  const count = cards.length;

  if (card.value === 'skip') {
    advanceTurn(room, count + 1);
    room.message = count === 1
      ? `${player.name} ha giocato Salta.`
      : `${player.name} ha giocato ${count} Salta consecutivi.`;
    return;
  }

  if (card.value === 'reverse') {
    if (room.players.length === 2) {
      advanceTurn(room, count + 1);
      room.message = `${player.name} ha giocato ${count === 1 ? 'Inverti' : `${count} Inverti`}: con due giocatori vale come Salta.`;
    } else {
      if (count % 2 === 1) room.direction *= -1;
      advanceTurn(room, 1);
      room.message = count === 1
        ? `${player.name} ha invertito il giro.`
        : `${player.name} ha giocato ${count} Inverti.`;
    }
    return;
  }

  if (card.value === 'draw2' || card.value === 'wild4') {
    const unit = card.value === 'draw2' ? 2 : 4;
    const amount = previousPenalty + (unit * count);

    if (stackingEnabled(room, card.value)) {
      room.pendingDraw = { type: card.value, amount };
      advanceTurn(room, 1);
      const victim = room.players[room.turnIndex];
      room.message = `${victim.name} deve ribattere con ${card.value === 'draw2' ? '+2' : '+4'} oppure pescare ${amount}.`;
    } else {
      const victimIndex = nextIndex(room, 1);
      const victim = room.players[victimIndex];
      drawCards(room, victim, amount);
      room.pendingDraw = null;
      advanceTurn(room, 2);
      room.message = `${victim.name} pesca ${amount} carte e salta il turno.`;
    }
    return;
  }

  room.pendingDraw = null;
  advanceTurn(room, 1);
  room.message = count === 1
    ? `${player.name} ha giocato una carta.`
    : `${player.name} ha giocato ${count} carte uguali insieme.`;
}

function validateSession(payload) {
  const code = String(payload?.code || '').toUpperCase();
  const room = rooms.get(code);
  if (!room) return { error: 'Stanza non trovata. Potrebbe essere scaduta dopo un riavvio del server.' };
  const player = getPlayer(room, payload?.playerId);
  if (!player || player.token !== payload?.token) return { error: 'Sessione non valida.' };
  return { room, player };
}

function json(res, status, body) {
  const data = JSON.stringify(body);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(data),
    'Cache-Control': 'no-store'
  });
  res.end(data);
}

async function readJson(req) {
  return new Promise((resolve, reject) => {
    let body = '';
    req.on('data', (chunk) => {
      body += chunk;
      if (body.length > 200000) req.destroy();
    });
    req.on('end', () => {
      try { resolve(body ? JSON.parse(body) : {}); }
      catch (error) { reject(error); }
    });
    req.on('error', reject);
  });
}

function serveStatic(urlPath, res) {
  let relativePath = decodeURIComponent(urlPath.split('?')[0]);
  if (relativePath === '/') relativePath = '/index.html';
  const filePath = path.normalize(path.join(PUBLIC_DIR, relativePath));
  if (!filePath.startsWith(PUBLIC_DIR)) return false;

  let finalPath = filePath;
  if (!fs.existsSync(finalPath) || fs.statSync(finalPath).isDirectory()) finalPath = path.join(PUBLIC_DIR, 'index.html');
  if (!fs.existsSync(finalPath)) return false;

  const extension = path.extname(finalPath).toLowerCase();
  res.writeHead(200, {
    'Content-Type': MIME_TYPES[extension] || 'application/octet-stream',
    'Cache-Control': extension === '.html' ? 'no-store' : 'public, max-age=60'
  });
  fs.createReadStream(finalPath).pipe(res);
  return true;
}

function createPlayer(name) {
  return {
    id: crypto.randomUUID(),
    token: crypto.randomUUID(),
    name: safeName(name),
    hand: [],
    calledUno: false,
    connected: false,
    sse: null,
    lastSeen: Date.now(),
    requestCache: new Map()
  };
}


function getEntryCache(type, payload) {
  const requestId = String(payload?.requestId || '').slice(0, 80);
  if (!requestId) return null;
  return entryRequestCache.get(`${type}:${requestId}`)?.result || null;
}

function setEntryCache(type, payload, result) {
  const requestId = String(payload?.requestId || '').slice(0, 80);
  if (requestId) entryRequestCache.set(`${type}:${requestId}`, { result, at: Date.now() });
  return result;
}

function handleCreate(payload) {
  const cached = getEntryCache('create', payload);
  if (cached) return cached;
  const code = uniqueRoomCode();
  const player = createPlayer(payload.name);
  const room = {
    code,
    hostId: player.id,
    players: [player],
    options: sanitizeOptions(payload.options),
    deck: [],
    discard: [],
    currentColor: null,
    turnIndex: 0,
    direction: 1,
    status: 'lobby',
    winnerId: null,
    pendingUno: null,
    pendingDraw: null,
    drawnCardId: null,
    message: 'Stanza creata. Invia il codice agli amici.',
    eventSeq: 0,
    lastEvent: null,
    updatedAt: Date.now()
  };
  rooms.set(code, room);
  return setEntryCache('create', payload, { ok: true, session: { code, playerId: player.id, token: player.token, name: player.name } });
}

function handleJoin(payload) {
  const cached = getEntryCache('join', payload);
  if (cached) return cached;
  const code = String(payload.code || '').trim().toUpperCase();
  const room = rooms.get(code);
  if (!room) return { ok: false, error: 'Stanza non trovata.' };
  if (room.status !== 'lobby') return { ok: false, error: 'La partita è già iniziata.' };
  if (room.players.length >= 4) return { ok: false, error: 'La stanza è piena.' };

  const player = createPlayer(payload.name);
  room.players.push(player);
  room.message = `${player.name} è entrato nella stanza.`;
  setRoomEvent(room, 'join', { playerId: player.id });
  emitState(room);
  return setEntryCache('join', payload, { ok: true, session: { code, playerId: player.id, token: player.token, name: player.name } });
}

function handleResume(payload) {
  const auth = validateSession(payload);
  if (auth.error) return { ok: false, error: auth.error };
  auth.player.lastSeen = Date.now();
  return { ok: true };
}

function cacheActionResult(player, requestId, result) {
  if (!requestId) return result;
  player.requestCache.set(requestId, result);
  while (player.requestCache.size > 60) {
    const oldestKey = player.requestCache.keys().next().value;
    player.requestCache.delete(oldestKey);
  }
  return result;
}

function selectedCardsFromPayload(player, payload) {
  const rawIds = Array.isArray(payload.cardIds) ? payload.cardIds : payload.cardId ? [payload.cardId] : [];
  const ids = [...new Set(rawIds.map((id) => String(id)))].slice(0, MAX_MULTI_CARDS);
  if (ids.length === 0) return { error: 'Seleziona almeno una carta.' };
  const cards = ids.map((id) => player.hand.find((card) => card.id === id));
  if (cards.some((card) => !card)) return { error: 'Una delle carte selezionate non è più disponibile.' };
  return { cards };
}

function handleAction(payload) {
  const auth = validateSession(payload);
  if (auth.error) return { ok: false, error: auth.error };
  const { room, player } = auth;
  const action = String(payload.action || '');
  const requestId = String(payload.requestId || '').slice(0, 80);
  player.lastSeen = Date.now();

  if (requestId && player.requestCache.has(requestId)) return player.requestCache.get(requestId);
  const finish = (result, shouldEmit = false) => {
    if (shouldEmit && rooms.has(room.code)) emitState(room);
    return cacheActionResult(player, requestId, result);
  };
  const fail = (error) => finish({ ok: false, error });
  const ok = (shouldEmit = true) => finish({ ok: true }, shouldEmit);

  if (action === 'start-game') {
    if (player.id !== room.hostId) return fail('Solo l’host può iniziare.');
    if (room.players.length < 2) return fail('Servono almeno due giocatori.');
    if (room.players.some((item) => !item.connected)) return fail('Tutti i giocatori devono essere online.');
    initializeGame(room);
    return ok();
  }

  if (action === 'play-card') {
    if (room.status !== 'playing') return fail('La partita non è attiva.');
    if (room.players[room.turnIndex]?.id !== player.id) return fail('Non è il tuo turno.');

    const selection = selectedCardsFromPayload(player, payload);
    if (selection.error) return fail(selection.error);
    const cards = selection.cards;
    if (cards.length > 1 && !room.options.multiPlay) return fail('In questa stanza non si possono giocare più carte insieme.');
    if (room.drawnCardId && (cards.length !== 1 || cards[0].id !== room.drawnCardId)) return fail('Dopo aver pescato puoi giocare soltanto la carta appena pescata.');

    const first = cards[0];
    if (cards.some((card) => card.color !== first.color || card.value !== first.value)) {
      return fail('Puoi giocare insieme soltanto carte identiche per colore e simbolo.');
    }
    if (!cardCanPlay(room, first)) {
      if (room.pendingDraw) return fail(`Devi ribattere con ${room.pendingDraw.type === 'draw2' ? '+2' : '+4'} oppure pescare ${room.pendingDraw.amount}.`);
      return fail('Questa carta non può essere giocata.');
    }
    if (!canLegallyPlayWild4(room, player, cards)) return fail('Puoi usare +4 solo se non hai carte del colore attuale.');

    let chosenColor = first.color;
    if (first.color === 'wild') {
      chosenColor = String(payload.chosenColor || '');
      if (!COLORS.includes(chosenColor)) return fail('Scegli un colore.');
    }

    const previousPenalty = room.pendingDraw?.amount || 0;
    const selectedIds = new Set(cards.map((card) => card.id));
    player.hand = player.hand.filter((card) => !selectedIds.has(card.id));
    player.calledUno = false;
    room.pendingUno = null;
    room.discard.push(...cards);
    room.currentColor = chosenColor;

    if (player.hand.length === 0) {
      room.status = 'finished';
      room.winnerId = player.id;
      room.pendingDraw = null;
      room.message = `${player.name} ha vinto la partita!`;
      resetTurnFlags(room);
      setRoomEvent(room, 'win', { playerId: player.id, count: cards.length });
      return ok();
    }

    const oneCard = player.hand.length === 1;
    if (oneCard) armUnoWindow(room, player);
    applyCardEffect(room, cards, player, previousPenalty);
    setRoomEvent(room, 'play', {
      playerId: player.id,
      cardValue: first.value,
      count: cards.length,
      oneCard,
      pendingAmount: room.pendingDraw?.amount || 0
    });
    return ok();
  }

  if (action === 'draw-card') {
    if (room.status !== 'playing') return fail('La partita non è attiva.');
    if (room.players[room.turnIndex]?.id !== player.id) return fail('Non è il tuo turno.');

    if (room.pendingDraw) {
      const amount = room.pendingDraw.amount;
      const drawn = drawCards(room, player, amount);
      room.pendingDraw = null;
      player.calledUno = false;
      room.pendingUno = null;
      room.message = `${player.name} pesca ${drawn.length} carte e salta il turno.`;
      setRoomEvent(room, 'penalty', { playerId: player.id, amount: drawn.length });
      advanceTurn(room, 1);
      return ok();
    }

    if (room.drawnCardId) return fail('Hai già pescato. Gioca la carta oppure passa.');

    if (room.options.drawUntilPlayable) {
      const drawn = [];
      let playable = null;
      while (!playable) {
        const [card] = drawCards(room, player, 1);
        if (!card) break;
        drawn.push(card);
        if (canActuallyPlay(room, player, card, true)) playable = card;
      }
      if (drawn.length === 0) return fail('Il mazzo è vuoto.');
      if (playable) {
        room.drawnCardId = playable.id;
        room.message = `${player.name} pesca ${drawn.length} ${drawn.length === 1 ? 'carta' : 'carte'} e trova una carta giocabile.`;
      } else {
        room.message = `${player.name} ha pescato ${drawn.length} carte senza trovare una giocabile e passa.`;
        advanceTurn(room, 1);
      }
      setRoomEvent(room, 'draw', { playerId: player.id, amount: drawn.length, playable: Boolean(playable) });
      return ok();
    }

    const [drawn] = drawCards(room, player, 1);
    if (!drawn) return fail('Il mazzo è vuoto.');
    if (canActuallyPlay(room, player, drawn, true)) {
      room.drawnCardId = drawn.id;
      room.message = `${player.name} ha pescato una carta giocabile.`;
    } else {
      room.message = `${player.name} ha pescato e passa il turno.`;
      advanceTurn(room, 1);
    }
    setRoomEvent(room, 'draw', { playerId: player.id, amount: 1, playable: Boolean(room.drawnCardId) });
    return ok();
  }

  if (action === 'pass-turn') {
    if (room.players[room.turnIndex]?.id !== player.id || !room.drawnCardId || room.pendingDraw) return fail('Non puoi passare adesso.');
    room.message = `${player.name} passa il turno.`;
    setRoomEvent(room, 'pass', { playerId: player.id });
    advanceTurn(room, 1);
    return ok();
  }

  if (action === 'call-uno') {
    clearUnoIfExpired(room);
    if (!room.pendingUno || room.pendingUno.playerId !== player.id || player.hand.length !== 1) return fail('Non puoi chiamare UNO adesso.');
    player.calledUno = true;
    room.pendingUno = null;
    room.message = `${player.name} ha chiamato UNO!`;
    setRoomEvent(room, 'uno', { playerId: player.id });
    return ok();
  }

  if (action === 'catch-uno') {
    clearUnoIfExpired(room);
    const pending = room.pendingUno;
    if (!pending || pending.playerId === player.id) return fail('Non c’è nessuno da segnalare.');
    const target = getPlayer(room, pending.playerId);
    if (!target || target.hand.length !== 1) {
      room.pendingUno = null;
      return fail('Segnalazione non valida.');
    }
    drawCards(room, target, 2);
    target.calledUno = false;
    room.pendingUno = null;
    room.message = `${player.name} ha segnalato ${target.name}: pesca 2 carte!`;
    setRoomEvent(room, 'catch', { playerId: player.id, targetId: target.id, amount: 2 });
    return ok();
  }

  if (action === 'restart-game') {
    if (player.id !== room.hostId) return fail('Solo l’host può ricominciare.');
    initializeGame(room);
    return ok();
  }

  if (action === 'leave-room') {
    if (room.status === 'playing') return fail('Non puoi uscire durante la partita.');
    if (player.sse && !player.sse.writableEnded) player.sse.end();
    room.players = room.players.filter((item) => item.id !== player.id);
    if (room.players.length === 0) rooms.delete(room.code);
    else {
      if (room.hostId === player.id) room.hostId = room.players[0].id;
      room.message = `${player.name} ha lasciato la stanza.`;
      setRoomEvent(room, 'leave', { playerId: player.id });
      emitState(room);
    }
    return finish({ ok: true });
  }

  return fail('Azione sconosciuta.');
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);

  if (req.method === 'GET' && url.pathname === '/api/health') {
    return json(res, 200, { ok: true, rooms: rooms.size, time: new Date().toISOString() });
  }

  if (req.method === 'GET' && url.pathname === '/api/events') {
    const code = String(url.searchParams.get('code') || '').toUpperCase();
    const room = rooms.get(code);
    const player = room ? getPlayer(room, url.searchParams.get('playerId')) : null;
    const token = url.searchParams.get('token');
    if (!room || !player || player.token !== token) return json(res, 401, { ok: false, error: 'Sessione non valida.' });

    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      'Connection': 'keep-alive',
      'X-Accel-Buffering': 'no'
    });
    res.write(': connected\n\n');

    if (player.sse && player.sse !== res && !player.sse.writableEnded) player.sse.end();
    player.sse = res;
    player.connected = true;
    player.lastSeen = Date.now();
    writeSse(res, 'state', publicState(room, player.id));
    if (room.status === 'lobby') room.message = `${player.name} è online.`;
    emitState(room);

    const keepAlive = setInterval(() => {
      if (!res.writableEnded) res.write(': ping\n\n');
    }, 15000);

    req.on('close', () => {
      clearInterval(keepAlive);
      setTimeout(() => {
        if (player.sse === res) {
          player.sse = null;
          player.connected = false;
          player.lastSeen = Date.now();
          if (room.status === 'lobby') room.message = `${player.name} si è disconnesso.`;
          emitState(room);
        }
      }, 2500);
    });
    return;
  }

  if (req.method === 'POST' && ['/api/create', '/api/join', '/api/resume', '/api/action'].includes(url.pathname)) {
    try {
      const payload = await readJson(req);
      let result;
      if (url.pathname === '/api/create') result = handleCreate(payload);
      else if (url.pathname === '/api/join') result = handleJoin(payload);
      else if (url.pathname === '/api/resume') result = handleResume(payload);
      else result = handleAction(payload);
      return json(res, result.ok ? 200 : 400, result);
    } catch (error) {
      console.error(error);
      return json(res, 400, { ok: false, error: 'Richiesta non valida.' });
    }
  }

  if (req.method === 'GET' && serveStatic(url.pathname, res)) return;
  json(res, 404, { ok: false, error: 'Pagina non trovata.' });
});

setInterval(() => {
  const now = Date.now();
  for (const [code, room] of rooms.entries()) {
    const allOffline = room.players.every((player) => !player.connected);
    if (allOffline && now - room.updatedAt > ROOM_TTL_MS) rooms.delete(code);
  }
  for (const [key, item] of entryRequestCache.entries()) {
    if (now - item.at > 10 * 60 * 1000) entryRequestCache.delete(key);
  }
}, 60 * 1000).unref();

server.listen(PORT, '0.0.0.0', () => console.log(`UNO Online avviato sulla porta ${PORT}`));
