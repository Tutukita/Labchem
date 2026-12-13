const http = require('node:http');
const path = require('node:path');
const fs = require('node:fs');
const crypto = require('node:crypto');
const { WebSocketServer, WebSocket } = require('ws');

const PORT = Number(process.env.PORT || 4175);
const HOST = process.env.HOST || '0.0.0.0';
const DIST = path.resolve(__dirname, '..', 'dist');
const ROOM_TTL_MS = Number(process.env.ROOM_TTL_MS || 2 * 60 * 60 * 1000);
const MAX_ROOMS = Number(process.env.MAX_ROOMS || 200);
const MAX_CONNECTIONS = Number(process.env.MAX_CONNECTIONS || 500);
const MAX_MESSAGE_BYTES = 256 * 1024;
const MAX_MESSAGES = 100;          // por conexión, cada MESSAGE_WINDOW_MS
const MESSAGE_WINDOW_MS = 10000;
// Opcional: pantalla para invitar gente nueva y grupo que ve el botón. Sin esto no hay botón.
const INVITE_URL = /^https:\/\//.test(process.env.INVITE_URL || '') ? process.env.INVITE_URL : '';
const INVITE_GROUP = process.env.INVITE_GROUP || '';
const LOGOUT_URL = /^https:\/\//.test(process.env.LOGOUT_URL || '') ? process.env.LOGOUT_URL : '';   // opcional: "Cerrar sesión"
const rooms = new Map();

// Segunda barrera si alguien lograra meter HTML en la página: solo corren los scripts propios y PeerJS.
const CSP = "script-src 'self' https://unpkg.com/peerjs@1.5.5/dist/peerjs.min.js; object-src 'none'; base-uri 'none'; frame-ancestors 'none'";

const mimeTypes = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon'
};

function send(socket, payload) {
  if (socket && socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify(payload));
}

function otherSocket(room, playerIndex) {
  return room.clients[playerIndex === 0 ? 1 : 0];
}

function attachPlayer(socket, room, playerIndex, token) {
  const previous = room.clients[playerIndex];
  if (previous && previous !== socket && previous.readyState === WebSocket.OPEN) previous.close(4001, 'Sesión reemplazada');
  room.clients[playerIndex] = socket;
  socket.roomCode = room.code;
  socket.playerIndex = playerIndex;
  socket.sessionToken = token;
  room.updatedAt = Date.now();
}

function createRoom(socket, message) {
  const code = String(message.code || '').toUpperCase();
  if (!/^LAB-\d{4}$/.test(code)) return send(socket, { type: 'room-error', code: 'invalid-code', message: 'Código de sala inválido.' });
  const existing = rooms.get(code);
  if (existing && existing.clients.some(client => client && client.readyState === WebSocket.OPEN)) {
    return send(socket, { type: 'room-error', code: 'code-used', message: 'Ese código ya está ocupado. Creá otra sala.' });
  }
  if (!existing && rooms.size >= MAX_ROOMS) return send(socket, { type: 'room-error', code: 'server-full', message: 'Hay demasiadas salas abiertas. Probá más tarde.' });
  const token = crypto.randomUUID();
  const room = {
    code,
    hostName: String(message.name || 'Jugador 1').slice(0, 18),
    state: message.state || null,
    clients: [null, null],
    tokens: [token, null],
    createdAt: Date.now(),
    updatedAt: Date.now()
  };
  rooms.set(code, room);
  attachPlayer(socket, room, 0, token);
  send(socket, { type: 'room-created', code, playerIndex: 0, token });
}

function joinRoom(socket, message) {
  const code = String(message.code || '').toUpperCase();
  const room = rooms.get(code);
  if (!room) return send(socket, { type: 'room-error', code: 'room-missing', message: 'La sala no existe o venció. Pedile al anfitrión un código nuevo.' });
  if (!room.clients[0] || room.clients[0].readyState !== WebSocket.OPEN) return send(socket, { type: 'room-error', code: 'host-offline', message: 'El anfitrión está desconectado. Puede volver a abrir la página para recuperar la sala.' });
  if (room.tokens[1]) return send(socket, { type: 'room-error', code: 'room-full', message: 'La sala ya tiene dos jugadores.' });
  const token = crypto.randomUUID();
  room.tokens[1] = token;
  attachPlayer(socket, room, 1, token);
  send(socket, { type: 'room-joined', code, playerIndex: 1, token });
  send(room.clients[0], { type: 'relay', data: { type: 'join', name: String(message.name || 'Jugador 2').slice(0, 18) } });
}

function resumeRoom(socket, message) {
  const code = String(message.code || '').toUpperCase();
  const room = rooms.get(code);
  if (!room) return send(socket, { type: 'room-error', code: 'room-missing', message: 'La sala venció y ya no puede recuperarse.' });
  const playerIndex = room.tokens.indexOf(String(message.token || ''));
  if (playerIndex < 0) return send(socket, { type: 'room-error', code: 'invalid-session', message: 'No se pudo recuperar esta sesión.' });
  attachPlayer(socket, room, playerIndex, room.tokens[playerIndex]);
  send(socket, { type: 'room-resumed', code, playerIndex, token: room.tokens[playerIndex], state: room.state, connected: Boolean(otherSocket(room, playerIndex)) });
  send(otherSocket(room, playerIndex), { type: 'peer-reconnected', playerIndex });
}

// Salir termina la partida para los dos: la sala se borra y el otro jugador vuelve al inicio.
function leaveRoom(socket) {
  const room = rooms.get(socket.roomCode);
  if (room && room.clients[socket.playerIndex] === socket) {
    rooms.delete(room.code);
    const other = otherSocket(room, socket.playerIndex);
    if (other) other.roomCode = undefined;
    send(other, { type: 'room-closed' });
  }
  socket.roomCode = undefined;
  send(socket, { type: 'room-left' });
}

function relay(socket, message) {
  const room = rooms.get(socket.roomCode);
  if (!room || socket.playerIndex === undefined) return;
  const data = message.data;
  if (!data || typeof data !== 'object') return;
  if (data.type === 'state' && socket.playerIndex === 0 && data.state) {
    room.state = data.state;
    room.updatedAt = Date.now();
  }
  send(otherSocket(room, socket.playerIndex), { type: 'relay', data });
}

// Una excepción sin atrapar termina el proceso y corta todas las partidas: lo que llega de afuera se lee con cuidado.
const server = http.createServer((request, response) => {
  try { handleRequest(request, response); } catch {
    // dirección imposible de leer, como /% o /%00
    if (!response.headersSent) response.writeHead(400, { 'content-type': 'text/plain; charset=utf-8' });
    response.end('Bad request');
  }
});

// Quién entró, según el login que está delante de la app (encabezados Remote-*). Solo sirve para mostrar: el nombre
// sugerido y el botón de invitar. El permiso para invitar lo controla la pantalla de invitaciones, no este dato.
function identity(request) {
  const header = name => Buffer.from(String(request.headers[name] || ''), 'latin1').toString('utf8').trim();
  const groups = header('remote-groups').split(',').map(group => group.trim());
  const canInvite = Boolean(INVITE_URL && INVITE_GROUP && groups.includes(INVITE_GROUP));
  return { name: header('remote-name') || header('remote-user'), inviteUrl: canInvite ? INVITE_URL : '', logoutUrl: LOGOUT_URL };
}

// Salas con lugar y el anfitrión conectado: las que se pueden elegir en la pantalla de inicio.
function openRooms() {
  return [...rooms.values()]
    .filter(room => !room.tokens[1] && room.clients[0] && room.clients[0].readyState === WebSocket.OPEN)
    .sort((a, b) => b.createdAt - a.createdAt)
    .slice(0, 50)
    .map(room => ({ code: room.code, host: room.hostName }));
}

function sendJson(response, data) {
  response.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
  response.end(JSON.stringify(data));
}

function handleRequest(request, response) {
  const requestUrl = new URL(request.url, `http://${request.headers.host || 'localhost'}`);
  if (requestUrl.pathname === '/health') return sendJson(response, { ok: true, rooms: rooms.size });
  if (requestUrl.pathname === '/me') return sendJson(response, identity(request));
  if (requestUrl.pathname === '/rooms') return sendJson(response, openRooms());
  const relative = requestUrl.pathname === '/' ? 'index.html' : decodeURIComponent(requestUrl.pathname.slice(1));
  const filePath = path.resolve(DIST, relative);
  if (filePath !== DIST && !filePath.startsWith(DIST + path.sep)) {
    response.writeHead(403).end('Forbidden');
    return;
  }
  fs.stat(filePath, (statError, stat) => {
    const resolvedPath = !statError && stat.isDirectory() ? path.join(filePath, 'index.html') : filePath;
    fs.readFile(resolvedPath, (error, contents) => {
      if (error) {
        response.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' });
        response.end('Not found');
        return;
      }
      response.writeHead(200, { 'content-type': mimeTypes[path.extname(resolvedPath).toLowerCase()] || 'application/octet-stream', 'content-security-policy': CSP, 'x-content-type-options': 'nosniff' });
      response.end(contents);
    });
  });
}

const wss = new WebSocketServer({ server, path: '/ws', maxPayload: MAX_MESSAGE_BYTES });

wss.on('connection', socket => {
  socket.isAlive = true;
  socket.on('pong', () => { socket.isAlive = true; });
  socket.on('error', () => {});   // datos que no son WebSocket válido: ws cierra la conexión; sin esto, se cae el proceso
  if (wss.clients.size > MAX_CONNECTIONS) {
    send(socket, { type: 'room-error', code: 'server-full', message: 'Hay demasiadas personas conectadas. Probá más tarde.' });
    return socket.close(1013);
  }
  let windowStart = Date.now(), received = 0;
  socket.on('message', raw => {
    const now = Date.now();
    if (now - windowStart > MESSAGE_WINDOW_MS) { windowStart = now; received = 0; }
    if (++received > MAX_MESSAGES) return socket.terminate();
    let message;
    try { message = JSON.parse(raw.toString()); } catch { return send(socket, { type: 'room-error', code: 'invalid-message', message: 'Mensaje inválido.' }); }
    if (!message || typeof message !== 'object') return send(socket, { type: 'room-error', code: 'invalid-message', message: 'Mensaje inválido.' });
    // Una conexión, una sala: si no, las salas anteriores quedarían ocupadas para siempre.
    if (message.type === 'leave') return leaveRoom(socket);
    if (socket.roomCode && message.type !== 'relay') return send(socket, { type: 'room-error', code: 'already-in-room', message: 'Esta conexión ya está en una sala.' });
    if (message.type === 'create') createRoom(socket, message);
    else if (message.type === 'join') joinRoom(socket, message);
    else if (message.type === 'resume') resumeRoom(socket, message);
    else if (message.type === 'relay') relay(socket, message);
  });
  socket.on('close', () => {
    const room = rooms.get(socket.roomCode);
    if (!room || room.clients[socket.playerIndex] !== socket) return;
    room.clients[socket.playerIndex] = null;
    room.updatedAt = Date.now();
    send(otherSocket(room, socket.playerIndex), { type: 'peer-disconnected', playerIndex: socket.playerIndex });
  });
});

const heartbeat = setInterval(() => {
  for (const socket of wss.clients) {
    if (!socket.isAlive) { socket.terminate(); continue; }
    socket.isAlive = false;
    socket.ping();
  }
  const now = Date.now();
  for (const [code, room] of rooms) {
    if (!room.clients.some(Boolean) && now - room.updatedAt > ROOM_TTL_MS) rooms.delete(code);
  }
}, 30000);

wss.on('close', () => clearInterval(heartbeat));
server.listen(PORT, HOST, () => console.log(`Labchem disponible en http://${HOST}:${PORT}`));
