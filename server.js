const express = require("express");
const http = require("http");
const { Server } = require("socket.io");
const crypto = require("crypto");

const app = express();
const server = http.createServer(app);
const io = new Server(server);

app.get("/", (req, res) => res.sendFile(__dirname + "/index.html"));
app.get("/style.css", (req, res) => res.sendFile(__dirname + "/style.css"));
app.get("/app.js", (req, res) => res.sendFile(__dirname + "/app.js"));

const rooms = new Map();
const suits = ["♠", "♥", "♦", "♣"];

const classicRanks = [
  { rank: "2", value: 2 }, { rank: "3", value: 3 },
  { rank: "4", value: 4 }, { rank: "5", value: 5 },
  { rank: "6", value: 6 }, { rank: "7", value: 7 },
  { rank: "8", value: 8 }, { rank: "9", value: 9 },
  { rank: "10", value: 10 }, { rank: "J", value: 11 },
  { rank: "Q", value: 12 }, { rank: "K", value: 13 },
  { rank: "A", value: 14 }
];

const trucoRanks = ["4", "5", "6", "7", "Q", "J", "K", "A", "2", "3"];

function makeDeck(mode) {
  if (mode === "truco") {
    return suits.flatMap(s => trucoRanks.map((r, i) => ({
      id: `${s}-${r}`, suit: s, rank: r, value: i + 1
    })));
  }
  return suits.flatMap(s => classicRanks.map(c => ({
    id: `${s}-${c.rank}`, suit: s, rank: c.rank, value: c.value
  })));
}

function shuffle(deck) {
  const a = [...deck];
  for (let i = a.length - 1; i > 0; i--) {
    const j = crypto.randomInt(i + 1);
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

function roomCode() {
  const chars = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  return Array.from({ length: 5 }, () => chars[crypto.randomInt(chars.length)]).join("");
}

function cleanName(name) {
  return String(name || "Jogador").trim().slice(0, 18) || "Jogador";
}

function teamOf(seat) { return seat % 2; }

function publicRoom(room) {
  return {
    code: room.code,
    mode: room.mode,
    hostId: room.hostId,
    players: room.players.map(p => {
      const partner = room.mode === "truco"
        ? room.players.find(x => x.id !== p.id && teamOf(x.seat) === teamOf(p.seat))
        : null;
      return {
        id: p.id, name: p.name, seat: p.seat, connected: p.connected,
        team: room.mode === "truco" ? teamOf(p.seat) : null,
        partnerName: partner ? partner.name : null
      };
    }),
    started: room.started,
    matchFinished: room.matchFinished,
    turn: room.turn,
    message: room.message,
    tableCards: room.tableCards,
    currentTrick: room.currentTrick,
    trickWins: room.trickWins,
    trickResults: room.trickResults,
    teamPoints: room.teamPoints,
    handNumber: room.handNumber,
    trucoLevel: room.trucoLevel,
    trucoCaller: room.trucoCaller,
    pendingRaise: room.pendingRaise,
    vira: room.vira,
    cavaCount: room.cava ? room.cava.length : 0,
    leadSuit: room.currentTrick.length ? room.currentTrick[0].card.suit : null,
    trickExpected: room.trickExpected,
    tieVoteActive: !!room.tieVoteActive,
    tieVotes: room.tieVotes || [],
    tieVoteRequired: room.players.length,
    handCounts: Object.fromEntries(room.players.map(p => [p.id, (room.hands[p.id] || []).length]))
  };
}

function emitRoom(room) {
  io.to(room.code).emit("room:update", publicRoom(room));
  room.players.forEach(p => io.to(p.id).emit("private:hand", room.hands[p.id] || []));
}

function getRoom(socket) { return rooms.get(socket.data.roomCode); }
function player(room, id) { return room.players.find(p => p.id === id); }

function alreadyInRoom(socket) {
  const room = getRoom(socket);
  if (room && player(room, socket.id)) return true;
  socket.data.roomCode = null;
  return false;
}

function nextPlayer(room, id) {
  const index = room.players.findIndex(p => p.id === id);
  if (index < 0 || room.players.length === 0) return null;
  return room.players[(index + 1) % room.players.length];
}

function canStart(room) {
  if (room.mode === "truco") {
    return room.players.length === 4 && room.players.every(p => p.connected);
  }
  return room.players.length >= 2 && room.players.length <= 4 && room.players.every(p => p.connected);
}

/* CARTAS CLÁSSICO */

function clearClassicTie(room) {
  room.tieVoteActive = false;
  room.tieVotes = [];
}

function dealClassic(room) {
  const deck = shuffle(makeDeck("classic"));
  room.hands = {};
  room.players.forEach(p => { room.hands[p.id] = []; });

  for (let i = 0; i < 7; i++) {
    for (const p of room.players) room.hands[p.id].push(deck.pop());
  }

  room.cava = deck;
  room.trickWins = {};
  room.players.forEach(p => { room.trickWins[p.id] = 0; });
  room.currentTrick = [];
  room.tableCards = [];
  room.trickExpected = null;
  room.turn = room.players[0].id;
  room.started = true;
  room.matchFinished = false;
  room.handNumber++;
  room.message = "Partida iniciada! Cada jogador recebeu 7 cartas.";
  room.vira = null;
  room.pendingRaise = false;
  clearClassicTie(room);
}

function classicStrength(card) {
  const royal = { J: 1, Q: 2, K: 3, A: 4 };
  if (Object.prototype.hasOwnProperty.call(royal, card.rank)) {
    return 100 + royal[card.rank];
  }
  const red = card.suit === "♥" || card.suit === "♦";
  return red ? 12 - card.value : card.value;
}

function allPlayersLackSuit(room, suit) {
  return room.players.every(p => !(room.hands[p.id] || []).some(c => c.suit === suit));
}

function startClassicTieVote(room) {
  if (room.tieVoteActive) return;
  room.tieVoteActive = true;
  room.tieVotes = [];
  room.turn = null;
  room.message = `Ninguém possui mais cartas do naipe ${room.currentTrick[0].card.suit} e o CAVA acabou. Todos devem confirmar o empate.`;
}

function finishClassicMatch(room, winnerId, reason) {
  const winner = player(room, winnerId);
  room.started = false;
  room.matchFinished = true;
  room.turn = null;
  room.pendingRaise = false;
  clearClassicTie(room);
  room.message = winner
    ? `${winner.name} venceu a partida! ${reason || "Bateu: ficou sem cartas na mão."}`
    : (reason || "A partida terminou.");
}

function finishClassicTrick(room) {
  if (!room.currentTrick.length) return;
  const leadSuit = room.currentTrick[0].card.suit;
  const eligible = room.currentTrick.filter(x => x.card.suit === leadSuit);

  if (!eligible.length) {
    startClassicTieVote(room);
    return;
  }

  eligible.sort((a, b) => classicStrength(b.card) - classicStrength(a.card));
  const winner = eligible[0];
  room.trickWins[winner.playerId] = (room.trickWins[winner.playerId] || 0) + 1;
  room.turn = winner.playerId;
  room.message = `${winner.name} venceu a rodada!`;
  room.currentTrick = [];
  room.tableCards = [];
  room.trickExpected = null;
  clearClassicTie(room);
}

function advanceClassicTurn(room, fromId) {
  const next = nextPlayer(room, fromId);
  if (!next) return;

  const leadSuit = room.currentTrick.length ? room.currentTrick[0].card.suit : null;
  if (leadSuit && room.cava.length === 0 && allPlayersLackSuit(room, leadSuit)) {
    startClassicTieVote(room);
    return;
  }

  room.turn = next.id;
}

function drawClassicCard(room, socket) {
  if (!room.started || room.mode !== "classic" || room.tieVoteActive) return;
  if (room.turn !== socket.id) return socket.emit("notice", "Não é sua vez.");
  if (room.cava.length === 0) return socket.emit("notice", "O CAVA acabou.");

  const hand = room.hands[socket.id] || [];
  const leadSuit = room.currentTrick.length ? room.currentTrick[0].card.suit : null;
  const hasRequired = leadSuit ? hand.some(c => c.suit === leadSuit) : hand.length > 0;
  if (hasRequired) return socket.emit("notice", "Você já tem uma carta válida para jogar.");

  const card = room.cava.pop();
  hand.push(card);
  const currentPlayer = player(room, socket.id);
  room.message = `${currentPlayer ? currentPlayer.name : "Jogador"} comprou uma carta.`;
  emitRoom(room);

  if (leadSuit && hand.some(c => c.suit === leadSuit)) {
    socket.emit("notice", "Você conseguiu uma carta do naipe necessário! Pode jogar.");
  } else if (!leadSuit) {
    socket.emit("notice", "Carta comprada. Agora você pode jogar.");
  } else if (room.cava.length > 0) {
    socket.emit("notice", "A carta não é do naipe necessário. Compre novamente.");
  } else if (allPlayersLackSuit(room, leadSuit)) {
    startClassicTieVote(room);
    emitRoom(room);
  } else {
    socket.emit("notice", "O CAVA acabou. Como ainda há cartas do naipe na mesa dos jogadores, você pode descartar qualquer carta.");
  }
}

/* TRUCO */

function assignTrucoTeams(room) {
  room.players = shuffle(room.players);
  room.players.forEach((p, i) => { p.seat = i; });
  room.teamsAssigned = true;
}

function dealTruco(room) {
  if (!room.teamsAssigned) assignTrucoTeams(room);
  const deck = shuffle(makeDeck("truco"));
  room.hands = {};
  room.players.forEach((p, i) => { room.hands[p.id] = deck.slice(i * 3, i * 3 + 3); });
  room.vira = deck[12];
  room.currentTrick = [];
  room.tableCards = [];
  room.trickWins = [0, 0];
  room.trickResults = [];

  const mano = room.players.find(p => p.seat === room.manoSeat) || room.players[0];
  room.trickLeaderId = mano.id;
  room.manoTeam = teamOf(mano.seat);
  room.turn = mano.id;
  room.manoSeat = (mano.seat + 1) % 4;
  room.started = true;
  room.matchFinished = false;
  room.handNumber++;
  room.trucoLevel = 1;
  room.trucoCaller = null;
  room.pendingRaise = false;
  room.raisePreviousLevel = 1;
  room.message = "Cartas distribuídas. Boa partida!";
}

function deal(room) {
  if (room.mode === "classic") dealClassic(room);
  else dealTruco(room);
}

function trucoCardStrength(card, vira) {
  const next = trucoRanks[(trucoRanks.indexOf(vira.rank) + 1) % trucoRanks.length];
  if (card.rank === next) {
    const order = { "♣": 4, "♥": 3, "♠": 2, "♦": 1 };
    return 100 + order[card.suit];
  }
  return trucoRanks.indexOf(card.rank);
}

function endTrucoHand(room, winnerTeam, message, points) {
  room.teamPoints[winnerTeam] += points === undefined ? room.trucoLevel : points;
  room.message = message;
  room.started = false;
  room.hands = {};
  room.currentTrick = [];
  room.tableCards = [];
  room.turn = null;
  room.pendingRaise = false;
  room.trucoLevel = 1;
  room.trucoCaller = null;
  if (room.teamPoints[winnerTeam] >= 12) {
    room.matchFinished = true;
    room.message += ` Dupla ${winnerTeam === 0 ? "A" : "B"} venceu a partida!`;
  }
}

function getTrucoWinner(results, manoTeam) {
  const [first, second, third] = results;
  if (results.length < 2) return null;
  if (first !== null && second !== null && first === second) return first;
  if (first !== null && second === null) return first;
  if (first === null && second !== null) return second;
  if (first !== null && second !== null && first !== second) {
    if (results.length < 3) return null;
    return third === null ? first : third;
  }
  if (first === null && second === null) {
    if (results.length < 3) return null;
    return third === null ? manoTeam : third;
  }
  return null;
}

function finishTrucoTrick(room) {
  if (room.currentTrick.length !== 4) return;
  const leaderId = room.trickLeaderId;
  const ranked = room.currentTrick.map(x => ({ ...x, strength: trucoCardStrength(x.card, room.vira) }));
  const max = Math.max(...ranked.map(x => x.strength));
  const winners = ranked.filter(x => x.strength === max);
  let winningTeam = null;
  let winningPlayerId = null;

  if (winners.length === 1) {
    const winningPlayer = player(room, winners[0].playerId);
    if (winningPlayer) {
      winningTeam = teamOf(winningPlayer.seat);
      winningPlayerId = winningPlayer.id;
      room.trickWins[winningTeam]++;
      room.message = `${winners[0].name} venceu a rodada.`;
    }
  } else {
    room.message = "Empate na rodada.";
  }

  room.trickResults.push(winningTeam);
  const handWinner = getTrucoWinner(room.trickResults, room.manoTeam);
  room.currentTrick = [];
  room.tableCards = [];

  if (handWinner !== null) {
    endTrucoHand(room, handWinner, `Dupla ${handWinner === 0 ? "A" : "B"} venceu a mão.`);
    return;
  }

  if (room.trickResults.length >= 3) {
    room.message = "A mão terminou empatada. Nenhuma dupla pontuou.";
    room.started = false;
    room.hands = {};
    room.turn = null;
    room.trucoLevel = 1;
    room.trucoCaller = null;
    room.pendingRaise = false;
    return;
  }

  room.trickLeaderId = winningPlayerId || leaderId;
  room.turn = room.trickLeaderId;
  room.message += " Próxima rodada.";
}

/* SALAS E CONEXÕES */

function joinRoom(socket, room, name) {
  room.players.push({ id: socket.id, name: cleanName(name), seat: room.players.length, connected: true });
  socket.join(room.code);
  socket.data.roomCode = room.code;
  emitRoom(room);
}

io.on("connection", socket => {
  socket.on("room:create", ({ name, mode } = {}, cb) => {
    if (alreadyInRoom(socket)) return cb?.({ error: "Você já está em uma sala." });
    if (!["classic", "truco"].includes(mode)) return cb?.({ error: "Modo inválido." });

    let code;
    do { code = roomCode(); } while (rooms.has(code));

    const room = {
      code, mode, hostId: socket.id, players: [], started: false, matchFinished: false,
      hands: {}, cava: [], turn: null, currentTrick: [], tableCards: [], trickExpected: null,
      trickWins: mode === "truco" ? [0, 0] : {}, trickResults: [], trickLeaderId: null,
      manoTeam: null, manoSeat: 0, teamsAssigned: false, teamPoints: [0, 0], handNumber: 0,
      trucoLevel: 1, trucoCaller: null, pendingRaise: false, raisePreviousLevel: 1,
      vira: null, tieVoteActive: false, tieVotes: [], message: "Aguardando jogadores."
    };

    rooms.set(code, room);
    joinRoom(socket, room, name);
    cb?.({ code });
  });

  socket.on("room:join", ({ code, name } = {}, cb) => {
    if (alreadyInRoom(socket)) return cb?.({ error: "Você já está em uma sala." });
    const room = rooms.get(String(code || "").toUpperCase());
    if (!room) return cb?.({ error: "Sala não encontrada." });
    if (room.started || room.matchFinished) return cb?.({ error: "A partida já começou ou terminou." });
    if (room.players.length >= 4) return cb?.({ error: "A sala está cheia." });
    joinRoom(socket, room, name);
    cb?.({ code: room.code });
  });

  socket.on("game:start", () => {
    const room = getRoom(socket);
    if (!room || room.hostId !== socket.id || room.started) return;
    if (!canStart(room)) {
      return socket.emit("notice", room.mode === "truco"
        ? "O Truco precisa de 4 jogadores conectados."
        : "O Cartas Clássico precisa de 2 a 4 jogadores conectados.");
    }
    room.matchFinished = false;
    deal(room);
    emitRoom(room);
  });

  socket.on("classic:draw", () => {
    const room = getRoom(socket);
    if (room) drawClassicCard(room, socket);
  });

  socket.on("classic:tieVote", () => {
    const room = getRoom(socket);
    if (!room || room.mode !== "classic" || !room.started || !room.tieVoteActive) return;
    if (!player(room, socket.id)) return;
    if (!room.tieVotes.includes(socket.id)) room.tieVotes.push(socket.id);

    if (room.tieVotes.length >= room.players.length) {
      room.message = "Todos confirmaram o empate. Nova distribuição de cartas!";
      dealClassic(room);
    }
    emitRoom(room);
  });

  socket.on("game:play", ({ cardId } = {}) => {
    const room = getRoom(socket);
    if (!room || !room.started) return;
    if (room.tieVoteActive) return socket.emit("notice", "Aguardem todos confirmarem o empate.");
    if (room.pendingRaise) return socket.emit("notice", "Aguarde a resposta do pedido de Truco.");
    if (room.turn !== socket.id) return socket.emit("notice", "Não é sua vez.");

    const hand = room.hands[socket.id];
    if (!hand) return;
    const index = hand.findIndex(c => c.id === cardId);
    if (index < 0) return socket.emit("notice", "Essa carta não está na sua mão.");
    const p = player(room, socket.id);
    if (!p) return;
    const card = hand[index];

    if (room.mode === "classic") {
      if (room.currentTrick.length > 0) {
        const leadSuit = room.currentTrick[0].card.suit;
        const hasLeadSuit = hand.some(c => c.suit === leadSuit);
        if (hasLeadSuit && card.suit !== leadSuit) {
          return socket.emit("notice", "Você precisa seguir o naipe da primeira carta.");
        }
        if (!hasLeadSuit && room.cava.length > 0) {
          return socket.emit("notice", "Você não tem o naipe necessário. Compre uma carta primeiro.");
        }
      } else if (hand.length === 0 && room.cava.length > 0) {
        return socket.emit("notice", "Compre uma carta antes de jogar.");
      }

      if (room.currentTrick.length === 0) {
        room.tableCards = [];
        room.trickExpected = room.players.length;
      }

      hand.splice(index, 1);
      room.currentTrick.push({ playerId: socket.id, name: p.name, card });
      room.tableCards = [...room.currentTrick];

      if (hand.length === 0) {
        finishClassicMatch(room, socket.id, "Bateu: ficou sem cartas na mão.");
      } else if (room.currentTrick.length >= room.trickExpected) {
        finishClassicTrick(room);
      } else {
        advanceClassicTurn(room, socket.id);
      }
    } else {
      hand.splice(index, 1);
      if (room.currentTrick.length === 0) room.trickLeaderId = socket.id;
      room.currentTrick.push({ playerId: socket.id, name: p.name, card });
      room.tableCards = [...room.currentTrick];
      if (room.currentTrick.length === 4) finishTrucoTrick(room);
      else {
        const next = nextPlayer(room, socket.id);
        if (next) room.turn = next.id;
      }
    }
    emitRoom(room);
  });

  socket.on("truco:raise", () => {
    const room = getRoom(socket);
    if (!room || room.mode !== "truco" || !room.started) return;
    if (room.pendingRaise) return socket.emit("notice", "Já existe um pedido de Truco pendente.");
    if (room.turn !== socket.id) return socket.emit("notice", "Só pode pedir Truco na sua vez.");
    if (room.trucoLevel >= 12) return socket.emit("notice", "O Truco já está no valor máximo.");
    const caller = player(room, socket.id);
    if (!caller) return;

    room.raisePreviousLevel = room.trucoLevel;
    room.trucoLevel = room.trucoLevel === 1 ? 3 : room.trucoLevel === 3 ? 6 : room.trucoLevel === 6 ? 9 : 12;
    room.trucoCaller = socket.id;
    room.pendingRaise = true;
    room.message = `${caller.name} pediu ${room.trucoLevel}!`;
    room.players.filter(p => teamOf(p.seat) !== teamOf(caller.seat)).forEach(p => {
      io.to(p.id).emit("truco:pending", { by: socket.id, level: room.trucoLevel });
    });
    emitRoom(room);
  });

  socket.on("truco:respond", ({ accept } = {}) => {
    const room = getRoom(socket);
    if (!room || room.mode !== "truco" || !room.started || !room.pendingRaise) return;
    const caller = player(room, room.trucoCaller);
    const responder = player(room, socket.id);
    if (!caller || !responder) return;
    if (teamOf(caller.seat) === teamOf(responder.seat)) {
      return socket.emit("notice", "Somente a dupla adversária pode responder ao pedido.");
    }
    if (typeof accept !== "boolean") return;

    if (accept) {
      room.pendingRaise = false;
      room.message = "Truco aceito!";
      room.turn = room.trucoCaller;
      emitRoom(room);
    } else {
      const callerTeam = teamOf(caller.seat);
      endTrucoHand(room, 1 - callerTeam,
        "Truco recusado. A outra dupla levou os pontos da mão.", room.raisePreviousLevel);
      emitRoom(room);
    }
  });

  socket.on("game:next", () => {
    const room = getRoom(socket);
    if (!room || room.hostId !== socket.id || room.started || room.mode !== "truco" || room.matchFinished) return;
    if (!canStart(room)) return socket.emit("notice", "Não há jogadores suficientes para iniciar.");
    dealTruco(room);
    emitRoom(room);
  });

  socket.on("game:restart", () => {
    const room = getRoom(socket);
    if (!room || room.hostId !== socket.id || room.started) return;
    if (!canStart(room)) return socket.emit("notice", "Não há jogadores suficientes para reiniciar.");

    if (room.mode === "truco") {
      room.teamPoints = [0, 0];
      room.handNumber = 0;
      room.manoSeat = 0;
      room.teamsAssigned = false;
      room.trickResults = [];
    }
    room.matchFinished = false;
    deal(room);
    emitRoom(room);
  });

  socket.on("disconnect", () => {
    const room = getRoom(socket);
    if (!room) return;
    const leaving = player(room, socket.id);
    if (!leaving) return;

    room.players = room.players.filter(p => p.id !== socket.id);
    if (room.players.length === 0) {
      rooms.delete(room.code);
      return;
    }
    if (room.hostId === socket.id) room.hostId = room.players[0].id;
    if (room.mode === "truco") room.teamsAssigned = false;
    room.started = false;
    room.matchFinished = false;
    room.message = `${leaving.name} saiu. Aguardando nova partida.`;
    room.players.forEach((p, i) => { p.seat = i; });
    room.hands = {};
    room.cava = [];
    room.currentTrick = [];
    room.tableCards = [];
    room.turn = null;
    room.pendingRaise = false;
    clearClassicTie(room);
    emitRoom(room);
  });
});

const PORT = process.env.PORT || 3000;
server.listen(PORT, () => {
  console.log(`TLM — Jogos disponível na porta ${PORT}`);
});
