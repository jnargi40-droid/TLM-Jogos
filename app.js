const socket = io();
const $ = id => document.getElementById(id);

let room = null;
let hand = [];

function show(id) {
  ["home", "lobby", "game"].forEach(x => {
    $(x).classList.toggle("hidden", x !== id);
  });
}

function name() {
  return $("name").value.trim() || "Jogador";
}

function notice(t) {
  $("notice").textContent = t || "";
  $("lobbyMessage").textContent = t || "";
}

function createRoomMenu() {
  const choice = prompt("Escolha o modo:\n1 - Cartas Clássico\n2 - Truco");
  if (choice !== "1" && choice !== "2") return;
  const mode = choice === "2" ? "truco" : "classic";
  socket.emit("room:create", { name: name(), mode }, res => {
    if (res?.error) alert(res.error);
    else show("lobby");
  });
}

$("create").onclick = createRoomMenu;

$("join").onclick = () => {
  socket.emit("room:join", {
    name: name(),
    code: $("code").value.trim().toUpperCase()
  }, res => {
    if (res?.error) alert(res.error);
    else show("lobby");
  });
};

$("code").addEventListener("input", e => {
  e.target.value = e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 5);
});

$("copy").onclick = () => navigator.clipboard?.writeText(room?.code || "");
$("leave").onclick = () => location.reload();
$("start").onclick = () => socket.emit("game:start");

socket.on("room:update", data => {
  room = data;
  $("roomCode").textContent = data.code;
  $("roomTitle").textContent = `Sala ${data.code}`;
  $("modeLabel").textContent = data.mode === "truco"
    ? "TRUCO · 4 JOGADORES"
    : "CARTAS CLÁSSICO · 2 A 4 JOGADORES";

  $("players").innerHTML = data.players.map(p => {
    let extra = "";
    if (data.mode === "truco" && p.partnerName) extra = ` <small>PARCEIRO: ${esc(p.partnerName)}</small>`;
    return `<div class="player">${esc(p.name)}${p.id === data.hostId ? " <small>ANFITRIÃO</small>" : ""}${!p.connected ? " <small>DESCONECTADO</small>" : ""}${extra}</div>`;
  }).join("");

  $("start").classList.toggle("hidden", socket.id !== data.hostId || data.started);
  $("start").disabled = data.mode === "truco"
    ? data.players.length !== 4
    : data.players.length < 2 || data.players.length > 4;
  $("lobbyMessage").textContent = data.mode === "truco"
    ? "O Truco começa com 4 jogadores."
    : "O Cartas Clássico aceita de 2 a 4 jogadores.";

  if (data.started || !$("game").classList.contains("hidden")) renderGame();
  else show("lobby");
});

socket.on("private:hand", cards => {
  hand = cards || [];
  renderHand();
});

socket.on("notice", notice);

socket.on("truco:pending", data => {
  const accept = confirm(`Foi pedido ${data.level}! Aceitar?`);
  socket.emit("truco:respond", { accept });
});

function renderGame() {
  if (!room) return;
  show("game");
  $("gameMode").textContent = room.mode === "truco" ? "TRUCO" : "CARTAS CLÁSSICO";
  $("gameTitle").textContent = room.mode === "truco" ? "Mesa de Truco" : "Mesa de Cartas";
  $("status").textContent = room.message || "Partida em andamento.";

  const score = $("score");
  score.classList.remove("hidden");
  if (room.mode === "truco") {
    score.textContent = `DUPLA A ${room.teamPoints[0]} × ${room.teamPoints[1]} DUPLA B`;
    const me = room.players.find(p => p.id === socket.id);
    if (me?.partnerName) score.textContent += ` | SEU PARCEIRO: ${me.partnerName}`;
  } else {
    const wins = room.players.map(p => `${p.name}: ${room.trickWins?.[p.id] || 0}`).join("  |  ");
    const cards = room.players.map(p => `${p.name}: ${room.handCounts?.[p.id] ?? 0} cartas`).join("  |  ");
    score.textContent = `${wins} | CAVA: ${room.cavaCount} | MÃOS: ${cards}`;
  }

  $("vira").classList.toggle("hidden", room.mode !== "truco");
  if (room.mode === "truco" && room.vira) $("vira").innerHTML = `VIRA: ${cardHTML(room.vira)}`;

  $("table").innerHTML = (room.tableCards || []).map(x =>
    `<div class="played">${cardHTML(x.card)}<div>${esc(x.name)}</div></div>`
  ).join("") || '<span class="muted">As cartas jogadas aparecerão aqui.</span>';

  $("turnLabel").textContent = room.tieVoteActive
    ? "EMPATE — CONFIRME ABAIXO"
    : !room.started
      ? "PARTIDA ENCERRADA"
      : room.turn === socket.id
        ? "SUA VEZ"
        : "AGUARDANDO JOGADOR";

  const controls = $("controls");
  controls.innerHTML = "";

  if (room.tieVoteActive) {
    const votes = (room.tieVotes || []).length;
    const required = room.tieVoteRequired || room.players.length;
    const alreadyVoted = (room.tieVotes || []).includes(socket.id);
    addButton(
      controls,
      alreadyVoted ? `Empate confirmado (${votes}/${required})` : `Confirmar empate (${votes}/${required})`,
      () => socket.emit("classic:tieVote"),
      alreadyVoted,
      "tie-button"
    );
  }

  if (room.mode === "truco" && room.started) {
    addButton(controls, "Pedir truco", () => socket.emit("truco:raise"), room.turn !== socket.id);
  }

  if (room.mode === "classic" && room.started && !room.tieVoteActive && room.turn === socket.id && room.cavaCount > 0) {
    const leadSuit = room.leadSuit;
    const hasRequiredSuit = leadSuit ? hand.some(c => c.suit === leadSuit) : hand.length > 0;
    if (!hasRequiredSuit) addButton(controls, "Comprar carta do CAVA", () => socket.emit("classic:draw"));
  }

  if (!room.started && socket.id === room.hostId) {
    if (room.mode === "truco" && !room.matchFinished) {
      addButton(controls, "Próxima mão", () => socket.emit("game:next"));
    }
    if (room.matchFinished) addButton(controls, "Jogar novamente", () => socket.emit("game:restart"));
  }

  if (!room.started) addButton(controls, "Sair", () => location.reload());
  renderHand();
}

function renderHand() {
  if (!$("hand")) return;
  $("hand").innerHTML = hand.map(c => `<div data-card="${esc(c.id)}">${cardHTML(c)}</div>`).join("");
  $("hand").querySelectorAll("[data-card]").forEach(el => {
    el.onclick = () => {
      if (!room || !room.started || room.tieVoteActive) return;
      if (room.turn !== socket.id) {
        notice("Aguarde sua vez.");
        return;
      }
      socket.emit("game:play", { cardId: el.dataset.card });
    };
  });
}

function cardHTML(c) {
  const red = c.suit === "♥" || c.suit === "♦";
  return `<div class="card ${red ? "red" : ""}"><div class="corner">${esc(c.rank)}<br>${c.suit}</div><div class="big">${c.suit}</div><div class="corner bottom">${esc(c.rank)}<br>${c.suit}</div></div>`;
}

function addButton(parent, label, fn, disabled = false, className = "") {
  const b = document.createElement("button");
  b.textContent = label;
  b.disabled = disabled;
  b.className = className;
  if (className === "tie-button") {
    b.style.display = "block";
    b.style.margin = "18px auto";
    b.style.minWidth = "210px";
    b.style.padding = "14px 20px";
    b.style.fontWeight = "700";
    b.style.borderRadius = "12px";
  }
  b.onclick = fn;
  parent.appendChild(b);
}

function esc(s) {
  return String(s).replace(/[&<>"']/g, c => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
  }[c]));
      }
