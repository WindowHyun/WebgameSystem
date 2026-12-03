'use strict';

/**
 * 펭귄 얼음 깨기를 실제 소켓으로 붙여 본다(web/game-server.js의 penguin 채널).
 *
 * 실행: node test/penguin-server-test.js
 */

const WebSocket = require('ws');
const { createGameServer } = require('../web/game-server');

const PORT = 4761;
let pass = 0;
let fail = 0;
function check(name, ok) {
  if (ok) { pass += 1; console.log(`  PASS  ${name}`); }
  else { fail += 1; console.log(`  FAIL  ${name}`); }
}
function connect(game, nickname) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`ws://127.0.0.1:${PORT}/api/ws?game=${game}`);
    const client = { ws, state: null, welcome: null, games: null, errors: [] };
    ws.on('message', (raw) => {
      const data = JSON.parse(String(raw));
      if (data.type === 'penguinState') client.state = data;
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
    const a = await connect('penguin', '김하늘');
    const b = await connect('penguin', '박서준');
    open.push(portal, a, b);
    await until(() => a.state && b.state && a.welcome, '입장');
    for (const c of [a, b]) send(c, { type: 'ready', ready: true });
    await until(() => a.state.readyCount === 2, '준비');
    send(a, { type: 'start' });
    await until(() => a.state.phase === 'playing' && b.state.phase === 'playing', '시작');
    check('두 사람이 시작하면 같은 얼음판을 받는다', a.state.present.length === 37 && a.state.turnId === a.welcome.playerId);

    send(a, { type: 'hit', cell: 0, power: 9 });
    await until(() => a.errors.length === 1, '형식 오류');
    check('범위를 벗어난 세기는 거절된다', a.errors[0] === '잘못된 요청입니다.');

    send(a, { type: 'hit', cell: 0, power: 1, fallen: [] });
    await until(() => b.state.last, '깨기');
    check('깬 결과가 상대에게도 가고 차례가 넘어간다', b.state.last.cell === 0 && b.state.last.power === 1 && b.state.dent[0] > 0 && b.state.you.myTurn === true);

    await until(() => portal.games && portal.games.penguin && portal.games.penguin.playerCount === 2, '포털');
    check('포털이 인원과 진행 상태를 알려 준다', portal.games.penguin.status === '진행중');

    const base = `http://127.0.0.1:${PORT}`;
    const files = await Promise.all(['penguin.html', 'penguin.js', 'penguin.css', 'three.module.min.js', 'three.core.min.js'].map((name) => fetch(`${base}/${name}`)));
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
