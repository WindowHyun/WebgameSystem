'use strict';

/**
 * 러시안룰렛을 실제 소켓으로 붙여 본다(web/game-server.js의 roulette 채널).
 *
 * 실행: node test/roulette-server-test.js
 */

const WebSocket = require('ws');
const { createGameServer } = require('../web/game-server');

const PORT = 4762;
let pass = 0;
let fail = 0;
function check(name, ok) {
  if (ok) { pass += 1; console.log(`  PASS  ${name}`); }
  else { fail += 1; console.log(`  FAIL  ${name}`); }
}
function connect(game, nickname) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`ws://127.0.0.1:${PORT}/api/ws?game=${game}`);
    const client = { ws, state: null, welcome: null, games: null, errors: [], raw: [] };
    ws.on('message', (raw) => {
      const data = JSON.parse(String(raw));
      if (data.type === 'rouletteState') { client.state = data; client.raw.push(String(raw)); }
      if (data.type === 'welcome') client.welcome = data;
      if (data.type === 'games') client.games = data.games;
      if (data.type === 'error') client.errors.push(data.message);
    });
    ws.on('open', () => { if (nickname) ws.send(JSON.stringify({ type: 'join', nickname })); resolve(client); });
    ws.on('error', reject);
  });
}
const send = (client, message) => client.ws.send(JSON.stringify(message));
async function until(condition, label) {
  for (let i = 0; i < 100; i += 1) {
    if (condition()) return;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  throw new Error(`기다리다 시간 초과: ${label}`);
}

(async () => {
  const server = createGameServer({ port: PORT, host: '127.0.0.1' });
  await server.start();
  const open = [];
  try {
    const portal = await connect('portal');
    const a = await connect('roulette', '김하늘');
    const b = await connect('roulette', '박서준');
    open.push(portal, a, b);
    await until(() => a.state && b.state && a.welcome, '입장');
    for (const c of [a, b]) send(c, { type: 'ready', ready: true });
    await until(() => a.state.readyCount === 2, '준비');
    send(a, { type: 'start' });
    await until(() => a.state.phase === 'playing' && b.state.phase === 'playing', '시작');
    // 시작 순서는 판마다 섞이므로 누가 먼저인지 보고 첫 사람/둘째 사람으로 부른다.
    const [first, second] = a.state.turnId === a.welcome.playerId ? [a, b] : [b, a];
    check('두 사람이 시작하면 각자 총을 받고 한 사람만 첫 차례다', a.state.guns.length === 2 && first.state.you.myTurn === true && second.state.you.myTurn === false);

    send(second, { type: 'pull' });
    await until(() => second.errors.length === 1, '차례 아님');
    check('내 차례가 아니면 거절된다', second.errors[0] === '내 차례가 아닙니다.');

    send(first, { type: 'spin', power: 9 });
    await until(() => first.state.last && first.state.last.action === 'spin', '돌리기');
    check('실린더를 돌리면 상대 화면에도 돌렸다고 간다', second.state.last.action === 'spin' && second.state.last.by === first.welcome.playerId && second.state.guns[0].spins === 1);

    send(first, { type: 'pull' });
    await until(() => first.state.last.action === 'pull', '당기기');
    check('방아쇠를 당기면 결과가 모두에게 가고(안전하면 차례가 넘어간다)', second.state.last.action === 'pull' && (second.state.last.bang ? first.state.guns[0].out : second.state.you.myTurn));

    const leaked = [...a.raw, ...b.raw].some((text) => /"chambers":\[|"pos":|"gun":/.test(text));
    check('어느 약실에 총알이 있는지는 상태 메시지에 실리지 않는다', !leaked);

    await until(() => portal.games && portal.games.roulette && portal.games.roulette.playerCount === 2, '포털');
    check('포털이 인원과 진행 상태를 알려 준다', ['진행중', '진행 대기중'].includes(portal.games.roulette.status));

    const base = `http://127.0.0.1:${PORT}`;
    const files = await Promise.all(['roulette.html', 'roulette.js', 'roulette.css', 'three.module.min.js', 'three.core.min.js'].map((name) => fetch(`${base}/${name}`)));
    check('화면 파일과 three.js를 이 서버가 내려 준다', files.every((r) => r.status === 200));
  } catch (err) {
    check(`예외 없음: ${err.message}`, false);
  } finally {
    for (const c of open) c.ws.close();
    await server.stop();
  }
  console.log(`\n결과: ${pass} 통과, ${fail} 실패`);
  process.exit(fail ? 1 : 0);
})();
