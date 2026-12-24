'use strict';

/**
 * 카트 레이싱을 실제 소켓으로 붙여 본다(web/game-server.js의 kart 채널).
 *
 * 실행: node test/kart-server-test.js
 */

const WebSocket = require('ws');
const { createGameServer } = require('../web/game-server');

const PORT = 4771;
let pass = 0;
let fail = 0;
function check(name, ok) {
  if (ok) { pass += 1; console.log(`  PASS  ${name}`); }
  else { fail += 1; console.log(`  FAIL  ${name}`); }
}
function connect(game, nickname) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`ws://127.0.0.1:${PORT}/api/ws?game=${game}`);
    const client = { ws, state: null, ticks: [], welcome: null, games: null, errors: [] };
    ws.on('message', (raw) => {
      const data = JSON.parse(String(raw));
      if (data.type === 'kartState') client.state = data;
      if (data.type === 'kartTick') client.ticks.push(data);
      if (data.type === 'welcome') client.welcome = data;
      if (data.type === 'games') client.games = data.games;
      if (data.type === 'error') client.errors.push(data.message);
    });
    ws.on('open', () => { if (nickname) ws.send(JSON.stringify({ type: 'join', nickname })); resolve(client); });
    ws.on('error', reject);
  });
}
const send = (client, message) => client.ws.send(JSON.stringify(message));
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function until(condition, label, ms = 3000) {
  for (let i = 0; i < ms / 20; i += 1) { if (condition()) return; await wait(20); }
  throw new Error(`기다리다 시간 초과: ${label}`);
}

(async () => {
  const server = createGameServer({ port: PORT, host: '127.0.0.1' });
  await server.start();
  const open = [];
  try {
    const portal = await connect('portal');
    const a = await connect('kart', '김하늘');
    const b = await connect('kart', '박서준');
    open.push(portal, a, b);
    await until(() => a.state && b.state && a.welcome, '입장');
    send(a, { type: 'track', track: 'snow' });
    send(a, { type: 'bots', on: false });
    for (const c of [a, b]) send(c, { type: 'ready', ready: true });
    await until(() => b.state.readyCount === 2 && b.state.trackId === 'snow' && !b.state.bots, '준비');
    check('트랙·컴퓨터 카트 설정이 모두에게 보인다', b.state.track.points.length > 100);
    send(a, { type: 'start' });
    await until(() => b.state.phase === 'playing' && b.ticks.length > 3, '시작');
    await until(() => portal.games && portal.games.kart.playerCount === 2 && portal.games.kart.status === '진행중', '포털');
    check('포털이 인원과 진행 상태를 알려 준다', true);

    const count = b.ticks.length;
    await wait(1000);
    check('움직임이 1초에 10번쯤 간다', Math.abs(b.ticks.length - count - 10) <= 2);
    const size = JSON.stringify(b.ticks[b.ticks.length - 1]).length;
    check('움직임 한 번은 1KB를 넘지 않는다', size < 1024);

    await until(() => b.ticks[b.ticks.length - 1].t > 300, '출발', 6000);
    const i = a.state.karts.findIndex((k) => k.id === a.welcome.playerId);
    const row = () => b.ticks[b.ticks.length - 1].k[i];
    let [x, z] = row();
    const [, , dir, , , , , , , fix] = row();
    const from = [x, z];
    // 화면과 같은 속도(1초 9번)로 7초 동안 보낸다 - 요청 수 제한에 걸리면 도중에 멈춘다.
    for (let n = 0; n < 63; n += 1) {
      x += Math.sin(dir) * 0.8; z += Math.cos(dir) * 0.8;
      send(a, { type: 'move', x, z, a: dir, v: 7, slip: 0, flags: 0, fix });
      await wait(110);
    }
    await wait(150);
    const went = Math.hypot(row()[0] - from[0], row()[1] - from[1]);
    check('내 카트의 움직임이 상대 화면에 끝까지 전해진다', went > 48 && row()[9] === fix);
    check('오류가 없다', a.errors.length === 0 && b.errors.length === 0);

    const files = await Promise.all(['kart.html', 'kart.js', 'kart.css'].map((name) => fetch(`http://127.0.0.1:${PORT}/${name}`)));
    check('화면 파일을 내려 준다', files.every((r) => r.status === 200));
  } catch (err) {
    check(`예외 없음: ${err.message}`, false);
  } finally {
    for (const c of open) c.ws.close();
    await server.stop();
  }
  console.log(`\n결과: ${pass} 통과, ${fail} 실패`);
  process.exit(fail ? 1 : 0);
})();
