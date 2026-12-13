// Lo que llega del otro jugador se muestra con innerHTML: no puede traer etiquetas, salir de un atributo ni agregar CSS.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const source = fs.readFileSync(path.join(__dirname, '..', 'dist', 'app.js'), 'utf8');
const from = source.indexOf('function cleanRemote'), to = source.indexOf('function persist', from);
assert.ok(from >= 0 && to > from, 'No se encontró cleanRemote');
const cleanRemote = new Function(source.slice(from, to) + '; return cleanRemote;')();

const attack = '"><img src=x onerror=alert(1)>\'`&lt;';
const dirty = JSON.parse(JSON.stringify({
  type: 'state', requester: attack, payload: { formula: attack },
  state: {
    players: [{ name: attack, color: 'red;background:url(https://x)', flasks: [attack, { atoms: [{ element: attack, id: attack }], bonds: [{ angle: '0;background:url(https://x)', type: attack }] }] }],
    structures: { [attack]: { atoms: [] } }
  }
}));
const clean = cleanRemote(dirty);
const check = value => {
  if (typeof value === 'string') assert.doesNotMatch(value, /[<>&"'`]/);
  else if (value && typeof value === 'object') for (const [key, item] of Object.entries(value)) { check(key); check(item); }
};
check(clean);
assert.equal(clean.state.players[0].color, '#688aa2');
assert.equal(clean.state.players[0].flasks[1].bonds[0].angle, 0);
const polluted = cleanRemote(JSON.parse('{"__proto__":{"malo":1},"color":["<b>"],"name":["<b>"]}'));
assert.equal(polluted.malo, undefined);
assert.deepEqual(polluted, { color: '#688aa2', name: ['b'] });

// Una partida normal pasa igual
const normal = {
  round: 3, active: 1, selectedAtom: null, players: [{ name: 'Ñandú 2', color: '#315c45', connected: true, flasks: ['vacío', null], bonds: ['—', '═', '≡'],
    research: [{ name: 'Ácido metanoico', formula: 'H—C(=O)—OH', pv: 6, target: { elements: ['C'], edges: [[0, 1, 2]] } }] }],
  structures: { A: { atoms: [{ id: 1, element: 'O', row: 5, col: 5, pending: false }], bonds: [{ angle: 135, type: '═' }], pending: 0 } }
};
assert.deepEqual(cleanRemote(normal), normal);
assert.equal(cleanRemote("O'Higgins"), 'O’Higgins');

// Todo lo que entra por la red pasa por cleanRemote
assert.match(source, /function handleNetworkData\(data\)\{\s*if\(!data\|\|typeof data!=='object'\)return;\s*data=cleanRemote\(data\);/);
assert.match(source, /applyRemoteState\(cleanRemote\(message\.state\)\)/);
console.log('cleanRemote: los datos del otro jugador no pueden agregar código');
