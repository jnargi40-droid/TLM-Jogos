const express = require("express");
const http = require("http");
const { Server } = require("socket.io");
const crypto = require("crypto");

const app = express();
const server = http.createServer(app);
const io = new Server(server);
app.get("/", (req, res) => res.sendFile(__dirname + "/index.html"));
app.get("/style.css", (req, res) => res.sendFile(__dirname + "/style.css"));
app.get("/app.js", (req, res) => res.sendFile(__dirname + "/app.js"));;

const rooms = new Map();
const suits = ["♠", "♥", "♦", "♣"];
const ranks = ["4", "5", "6", "7", "Q", "J", "K", "A", "2", "3"];

function makeDeck() {
  return suits.flatMap(s => ranks.map((r, i) => ({ id: `${s}-${r}`, suit: s, rank: r, value: i + 1 })));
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
  return Array.from({length: 5}, () => chars[crypto.randomInt(chars.length)]).join("");
}
function cleanName(name) {
  return String(name || "Jogador").trim().slice(0, 18) || "Jogador";
}
function publicRoom(room) {
  return {
    code: room.code, mode: room.mode, hostId: room.hostId,
    players: room.players.map(p => ({ id: p.id, name: p.name, seat: p.seat, connected: p.connected })),
    started: room.started, turn: room.turn, currentTrick: room.currentTrick,
    teamPoints: room.teamPoints, handNumber: room.handNumber,
    trucoLevel: room.trucoLevel, trucoCaller: room.trucoCaller,
    message: room.message, tableCards: room.tableCards || [], vira: room.vira
  };
}
function emitRoom(room) {
  io.to(room.code).emit("room:update", publicRoom(room));
  room.players.forEach(p => {
    io.to(p.id).emit("private:hand", room.hands[p.id] || []);
  });
}
function getRoom(socket) {
  const code = socket.data.roomCode;
  return code && rooms.get(code);
}
function player(room, id) {
  return room.players.find(p => p.id === id);
}
function teamOf(seat) { return seat % 2; }
function canStart(room) {
  return room.mode === "truco" ? room.players.length === 4 : room.players.length >= 2;
}
function deal(room) {
  const deck = shuffle(makeDeck());
  room.hands = {};
  room.players.forEach((p, i) => room.hands[p.id] = deck.slice(i * 3, i * 3 + 3));
  room.started = true;
  room.turn = room.players[0].id;
  room.currentTrick = [];
  room.tableCards = [];
  room.trickWins = [0, 0];
  room.handNumber++;
  room.trucoLevel = 1;
  room.trucoCaller = null;
  room.message = "Cartas distribuídas. Boa partida!";
}
function nextPlayer(room, id) {
  const idx = room.players.findIndex(p => p.id === id);
  return room.players[(idx + 1) % room.players.length];
}
function cardStrength(card, vira) {
  // Truco paulista: manilhas são a carta seguinte à vira; ordem 4, 5, 6, 7, Q, J, K, A, 2, 3.
  const order = ["4","5","6","7","Q","J","K","A","2","3"];
  const next = order[(order.indexOf(vira.rank) + 1) % order.length];
  if (card.rank === next) {
    const suitOrder = {"♦":4, "♠":3, "♥":2, "♣":1};
    return 100 + suitOrder[card.suit];
  }
  return order.indexOf(card.rank);
}
function endHand(room, winnerTeam, text) {
  room.teamPoints[winnerTeam] += room.trucoLevel === 1 ? 1 : room.trucoLevel;
  room.message = text;
  room.started = false;
  room.hands = {};
  room.currentTrick = [];
  room.tableCards = [];
  room.turn = null;
  room.trucoLevel = 1;
  room.trucoCaller = null;
  if (room.teamPoints[winnerTeam] >= 12) room.message += ` ${winnerTeam === 0 ? "Dupla A" : "Dupla B"} venceu a partida!`;
}
function finishTrick(room) {
  if (room.currentTrick.length !== 4) return;
  const vira = room.vira;
  const ranked = room.currentTrick.map(x => ({...x, strength: cardStrength(x.card, vira)}));
  const max = Math.max(...ranked.map(x => x.strength));
  const winners = ranked.filter(x => x.strength === max);
  let winningTeam;
  if (winners.length > 1) {
    room.message = "Empate na rodada.";
    room.trickWins.tie = (room.trickWins.tie || 0) + 1;
  } else {
    winningTeam = teamOf(player(room, winners[0].playerId).seat);
    room.trickWins[winningTeam]++;
    room.message = `${winners[0].name} venceu a rodada.`;
  }
  room.currentTrick = [];
  room.tableCards = [];
  if (room.trickWins[0] >= 2 || room.trickWins[1] >= 2 || (room.trickWins.tie && room.trickWins.tie >= 2)) {
    let winner = room.trickWins[0] === room.trickWins[1] ? 0 : (room.trickWins[0] > room.trickWins[1] ? 0 : 1);
    if (room.trickWins.tie >= 2 && room.trickWins[0] === room.trickWins[1]) winner = 0;
    endHand(room, winner, `${winner === 0 ? "Dupla A" : "Dupla B"} venceu a mão.`);
    return;
  }
  room.turn = room.players[0].id;
  room.message += " Próxima rodada.";
}
io.on("connection", socket => {
  socket.on("room:create", ({name, mode}, cb) => {
    if (!["free", "truco"].includes(mode)) return cb?.({error:"Modo inválido."});
    let code;
    do { code = roomCode(); } while (rooms.has(code));
    const room = { code, mode, hostId: socket.id, players: [], started:false, hands:{}, turn:null,
      currentTrick:[], tableCards:[], teamPoints:[0,0], handNumber:0, trucoLevel:1, trucoCaller:null,
      message:"Aguardando jogadores.", vira:null, trickWins:[0,0] };
    rooms.set(code, room);
    joinRoom(socket, room, name);
    cb?.({code});
  });
  socket.on("room:join", ({code, name}, cb) => {
    const room = rooms.get(String(code || "").toUpperCase());
    if (!room) return cb?.({error:"Sala não encontrada."});
    if (room.started) return cb?.({error:"A partida já começou."});
    const max = room.mode === "truco" ? 4 : 8;
    if (room.players.length >= max) return cb?.({error:"A sala está cheia."});
    joinRoom(socket, room, name);
    cb?.({code:room.code});
  });
  socket.on("game:start", () => {
    const room = getRoom(socket);
    if (!room || room.hostId !== socket.id) return;
    if (!canStart(room)) return socket.emit("notice", "O truco precisa de 4 jogadores. A mesa livre precisa de pelo menos 2.");
    if (room.mode === "truco" && room.players.length !== 4) return;
    deal(room);
    if (room.mode === "truco") {
      const deck = shuffle(makeDeck());
      room.vira = deck[12];
      room.players.forEach((p, i) => room.hands[p.id] = deck.slice(i*3, i*3+3));
    }
    emitRoom(room);
  });
  socket.on("game:play", ({cardId}) => {
    const room = getRoom(socket);
    if (!room || !room.started || !room.hands[socket.id]) return;
    if (room.mode === "truco" && room.turn !== socket.id) return socket.emit("notice","Não é sua vez.");
    const hand = room.hands[socket.id];
    const idx = hand.findIndex(c => c.id === cardId);
    if (idx < 0) return;
    const [card] = hand.splice(idx, 1);
    if (room.mode === "free") {
      room.tableCards.push({playerId:socket.id, name:player(room,socket.id).name, card});
      room.message = `${player(room,socket.id).name} colocou uma carta na mesa.`;
    } else {
      room.currentTrick.push({playerId:socket.id, name:player(room,socket.id).name, card});
      room.tableCards = room.currentTrick.map(x => ({playerId:x.playerId,name:x.name,card:x.card}));
      if (room.currentTrick.length === 4) finishTrick(room);
      else room.turn = nextPlayer(room, socket.id).id;
    }
    emitRoom(room);
  });
  socket.on("game:draw", () => {
    const room = getRoom(socket);
    if (!room || room.mode !== "free" || !room.started) return;
    const used = new Set([...Object.values(room.hands).flat().map(c=>c.id), ...room.tableCards.map(x=>x.card.id)]);
    const remaining = shuffle(makeDeck().filter(c=>!used.has(c.id)));
    if (!remaining.length) return socket.emit("notice","Não há mais cartas para comprar.");
    (room.hands[socket.id] ||= []).push(remaining[0]);
    emitRoom(room);
  });
  socket.on("game:clear", () => {
    const room = getRoom(socket);
    if (!room || room.mode !== "free" || room.hostId !== socket.id) return;
    room.tableCards = [];
    room.message = "A mesa foi recolhida pelo anfitrião.";
    emitRoom(room);
  });
  socket.on("truco:raise", () => {
    const room = getRoom(socket);
    if (!room || room.mode !== "truco" || !room.started) return;
    if (room.trucoCaller === socket.id) return;
    room.trucoLevel = room.trucoLevel === 1 ? 3 : room.trucoLevel === 3 ? 6 : room.trucoLevel === 6 ? 9 : 12;
    room.trucoCaller = socket.id;
    room.pendingRaise = true;
    room.message = `${player(room,socket.id).name} pediu ${room.trucoLevel}!`;
    room.players.filter(p => teamOf(p.seat) !== teamOf(player(room, socket.id).seat)).forEach(p => io.to(p.id).emit("truco:pending", {by:socket.id, level:room.trucoLevel}));
    emitRoom(room);
  });
  socket.on("truco:respond", ({accept}) => {
    const room = getRoom(socket);
    if (!room || !room.pendingRaise) return;
    if (accept) {
      room.pendingRaise = false;
      room.message = "Truco aceito!";
      emitRoom(room);
    } else {
      const callerTeam = teamOf(player(room, room.trucoCaller).seat);
      endHand(room, 1-callerTeam, "Truco recusado. A outra dupla levou os pontos da mão.");
      emitRoom(room);
    }
  });
  socket.on("game:next", () => {
    const room = getRoom(socket);
    if (!room || room.hostId !== socket.id || room.started || room.teamPoints.some(x=>x>=12)) return;
    deal(room);
    if (room.mode === "truco") {
      const deck = shuffle(makeDeck());
      room.vira = deck[12];
      room.players.forEach((p,i)=>room.hands[p.id]=deck.slice(i*3,i*3+3));
    }
    emitRoom(room);
  });
  socket.on("disconnect", () => {
    const room = getRoom(socket);
    if (!room) return;
    const p = player(room, socket.id);
    if (p) p.connected = false;
    if (room.players.every(x=>!x.connected)) rooms.delete(room.code);
    else emitRoom(room);
  });
});
function joinRoom(socket, room, name) {
  room.players.push({id:socket.id, name:cleanName(name), seat:room.players.length, connected:true});
  socket.join(room.code);
  socket.data.roomCode = room.code;
  emitRoom(room);
}
const PORT = process.env.PORT || 3000;
server.listen(PORT, () => console.log(`TLM — Jogos disponível na porta ${PORT}`));
