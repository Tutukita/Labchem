// El servidor tiene que seguir en pie con pedidos y mensajes mal formados: si se cae, se cortan todas las partidas.
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const http = require('node:http');
const net = require('node:net');
const path = require('node:path');
const { WebSocket } = require('ws');

const HOST = '127.0.0.1';
const freePort = () => new Promise((resolve, reject) => {
  const probe = net.createServer().once('error', reject);
  probe.listen(0, HOST, () => { const { port } = probe.address(); probe.close(() => resolve(port)); });
});
const get = (port, url) => new Promise((resolve, reject) => {
  http.get({ host: HOST, port, path: url, agent: false }, response => {
    response.resume().on('end', () => resolve(response.statusCode));
  }).on('error', reject);
});
const getHeader = (port, url, name) => new Promise((resolve, reject) => {
  http.get({ host: HOST, port, path: url, agent: false }, response => { response.resume(); resolve(response.headers[name]); }).on('error', reject);
});
const closeOf = socket => new Promise(resolve => socket.once('close', resolve));
const connect = port => new Promise((resolve, reject) => {
  const socket = new WebSocket(`ws://${HOST}:${port}/ws`);
  socket.once('open', () => resolve(socket)).once('error', reject);
});
const nextMessage = socket => new Promise(resolve => socket.once('message', raw => resolve(JSON.parse(raw.toString()))));

async function main() {
  const port = await freePort();
  const child = spawn(process.execPath, [path.join(__dirname, '..', 'server', 'index.js')], {
    env: { ...process.env, PORT: String(port), HOST, MAX_ROOMS: '2', MAX_CONNECTIONS: '4', INVITE_URL: 'https://example.com/invite', INVITE_GROUP: 'admins-juego', LOGOUT_URL: 'https://example.com/logout' }, stdio: ['ignore', 'pipe', 'inherit']
  });
  let exited = false;
  child.once('exit', () => { exited = true; });
  try {
    await new Promise((resolve, reject) => { child.stdout.once('data', resolve); child.once('exit', () => reject(new Error('el servidor no arrancó'))); });
    const alive = async what => {
      assert.equal(await get(port, '/health').catch(() => 'caído'), 200, `el servidor se cayó con ${what}`);
      assert.equal(exited, false, `el servidor se cayó con ${what}`);
    };

    assert.equal(await get(port, '/'), 200);
    assert.equal(await get(port, '/no-existe'), 404);
    const getJson = url => new Promise((resolve, reject) => {
      http.get({ host: HOST, port, path: url, agent: false }, response => {
        let body = ''; response.setEncoding('utf8').on('data', part => { body += part; }).on('end', () => resolve(JSON.parse(body)));
      }).on('error', reject);
    });
    assert.deepEqual(await getJson('/rooms'), []);
    const me = headers => new Promise((resolve, reject) => {
      http.get({ host: HOST, port, path: '/me', agent: false, headers }, response => {
        let body = ''; response.setEncoding('utf8').on('data', part => { body += part; }).on('end', () => resolve(JSON.parse(body)));
      }).on('error', reject);
    });
    const latin1 = text => Buffer.from(text, 'utf8').toString('latin1');
    assert.deepEqual(await me({}), { name: '', inviteUrl: '', logoutUrl: 'https://example.com/logout' });
    assert.deepEqual(await me({ 'Remote-User': 'ana', 'Remote-Groups': 'jugadores,admins-juego-otro' }), { name: 'ana', inviteUrl: '', logoutUrl: 'https://example.com/logout' });
    assert.deepEqual(await me({ 'Remote-User': 'ana', 'Remote-Name': latin1('Ana Núñez'), 'Remote-Groups': 'jugadores, admins-juego' }),
      { name: 'Ana Núñez', inviteUrl: 'https://example.com/invite', logoutUrl: 'https://example.com/logout' });
    for (const url of ['/%', '/%00', '//']) {
      assert.equal(await get(port, url).catch(error => error.code), 400, `respuesta a ${url}`);
      await alive(url);
    }

    for (const text of ['null', '3', 'esto no es JSON']) {
      const socket = await connect(port);
      const answer = nextMessage(socket);
      socket.send(text);
      const closed = new Promise(resolve => socket.once('close', () => resolve({ code: 'conexión cortada' })));
      assert.equal((await Promise.race([answer, closed])).code, 'invalid-message', `respuesta al mensaje ${text}`);
      socket.terminate();
      await alive(`el mensaje ${text}`);
    }

    const broken = await connect(port);
    broken.on('error', () => {});
    const closed = new Promise(resolve => broken.once('close', resolve));
    broken._socket.write(Buffer.from([0xff, 0xff, 0xff, 0xff]));   // no es un cuadro de WebSocket válido
    await closed;
    await alive('un cuadro inválido');

    const host = await connect(port);
    const created = nextMessage(host);
    host.send(JSON.stringify({ type: 'create', code: 'LAB-1234', name: 'Beto', state: {} }));
    assert.equal((await created).type, 'room-created');
    assert.deepEqual(await getJson('/rooms'), [{ code: 'LAB-1234', host: 'Beto' }], 'solo código y anfitrión');
    assert.match(await getHeader(port, '/', 'content-security-policy'), /script-src 'self'/);

    // Límites: una sala por conexión, cantidad de salas y de conexiones, tamaño y frecuencia de mensajes
    const create = async (socket, code) => {
      const answer = nextMessage(socket);
      socket.send(JSON.stringify({ type: 'create', code, state: {} }));
      const message = await answer;
      return message.code === code ? message.type : message.code;
    };
    assert.equal(await create(host, 'LAB-2222'), 'already-in-room');
    const second = await connect(port), third = await connect(port), fourth = await connect(port);
    assert.equal(await create(second, 'LAB-2222'), 'room-created');
    assert.equal(await create(third, 'LAB-3333'), 'server-full');
    const fifth = new WebSocket(`ws://${HOST}:${port}/ws`);
    assert.equal((await nextMessage(fifth)).code, 'server-full');
    if (fifth.readyState !== WebSocket.CLOSED) await closeOf(fifth);

    const thirdClosed = closeOf(third);
    third.on('error', () => {});
    third.send('x'.repeat(300 * 1024));
    assert.equal(await thirdClosed, 1009);
    const fourthClosed = closeOf(fourth);
    for (let count = 0; count < 150; count++) fourth.send('{"type":"relay"}');
    await fourthClosed;
    await alive('mensajes de más');
    assert.equal(host.readyState, WebSocket.OPEN, 'los límites no cortan a los demás');

    // El invitado entra, y lo que manda le llega al anfitrión
    const guest = await connect(port);
    const joined = nextMessage(guest), relayed = nextMessage(host);
    guest.send(JSON.stringify({ type: 'join', code: 'LAB-1234', name: 'Ana' }));
    assert.equal((await joined).type, 'room-joined');
    assert.equal((await relayed).data.name, 'Ana');
    assert.deepEqual((await getJson('/rooms')).map(room => room.code), ['LAB-2222'], 'una sala completa no se ofrece');
    const secondClosed = closeOf(second);
    second.close();
    await secondClosed;
    let remaining = await getJson('/rooms');
    for (let tries = 0; remaining.length && tries < 20; tries++) { await new Promise(resolve => setTimeout(resolve, 50)); remaining = await getJson('/rooms'); }
    assert.deepEqual(remaining, [], 'sin anfitrión conectado no se ofrece');
    // Salir termina la partida para los dos, y cada uno puede empezar otra
    const left1 = nextMessage(guest), closed1 = nextMessage(host);
    guest.send('{"type":"leave"}');
    assert.equal((await left1).type, 'room-left');
    assert.equal((await closed1).type, 'room-closed');
    assert.equal(await create(host, 'LAB-4444'), 'room-created');
    assert.deepEqual((await getJson('/rooms')).map(room => room.code), ['LAB-4444']);
    const left2 = nextMessage(host);
    host.send('{"type":"leave"}');
    assert.equal((await left2).type, 'room-left');
    assert.deepEqual(await getJson('/rooms'), [], 'al salir el anfitrión, la sala desaparece');
    await alive('salir de la sala');
    for (const socket of [host, guest]) socket.terminate();
    console.log('server: sigue en pie con pedidos y mensajes mal formados');
  } finally {
    child.kill();
  }
}

main().then(() => process.exit(0), error => { console.error(error); process.exit(1); });
