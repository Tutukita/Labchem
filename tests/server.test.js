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
const connect = port => new Promise((resolve, reject) => {
  const socket = new WebSocket(`ws://${HOST}:${port}/ws`);
  socket.once('open', () => resolve(socket)).once('error', reject);
});
const nextMessage = socket => new Promise(resolve => socket.once('message', raw => resolve(JSON.parse(raw.toString()))));

async function main() {
  const port = await freePort();
  const child = spawn(process.execPath, [path.join(__dirname, '..', 'server', 'index.js')], {
    env: { ...process.env, PORT: String(port), HOST }, stdio: ['ignore', 'pipe', 'inherit']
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
    host.send(JSON.stringify({ type: 'create', code: 'LAB-1234', state: {} }));
    assert.equal((await created).type, 'room-created');
    host.terminate();
    console.log('server: sigue en pie con pedidos y mensajes mal formados');
  } finally {
    child.kill();
  }
}

main().then(() => process.exit(0), error => { console.error(error); process.exit(1); });
