'use strict';

/**
 * 러시안룰렛 방 규칙(web/roulette-room.js).
 *
 * 실행: node test/roulette-room-test.js
 */

const { createRouletteRoom, CHAMBERS } = require('../web/roulette-room');

let pass = 0;
let fail = 0;
function check(name, ok, detail) {
  if (ok) { pass += 1; console.log(`  PASS  ${name}`); }
  else { fail += 1; console.log(`  FAIL  ${name}${detail ? '  (' + detail + ')' : ''}`); }
}

function seeded(seed) {
  let s = seed;
  return () => { s = (s * 16807) % 2147483647; return (s - 1) / 2147483646; };
}

/** n명이 들어와 준비하고 시작한 방. */
function startRoom(n, options) {
  const room = createRouletteRoom({ random: seeded(7), turnTimeoutMs: 0, shuffleOrder: false, ...options });
  const ids = [];
  for (let i = 0; i < n; i += 1) {
    const joined = room.join({ nickname: `P${i + 1}` });
    ids.push(joined.playerId);
    room.setReady(joined.playerId, true);
  }
  const error = room.begin(ids[0]);
  return { room, ids, error };
}
/** 방의 i번째 참가자의 총을 원하는 모양으로 바꾼다(총알 약실 번호, 발사 위치). */
function setGun(room, index, bulletAt, pos) {
  const seat = room._debug().seats[index];
  seat.gun.chambers = seat.gun.chambers.map((_, i) => i === bulletAt);
  seat.gun.pos = pos;
}

console.log('\n=== 시작 ===');
{
  const { room, ids, error } = startRoom(3);
  const state = room.stateFor(ids[0]);
  check('세 명이 준비하면 시작되고 각자 총이 있다', error === null && state.phase === 'playing' && state.guns.length === 3 && state.guns.every((g) => g.safe === 0 && !g.out));
  const guns = room._debug().seats.map((s) => s.gun);
  check('총마다 약실 6개에 총알이 정확히 1발 들어 있다', guns.every((g) => g.chambers.length === CHAMBERS && g.chambers.filter(Boolean).length === 1));
  check('첫 번째 사람 차례로 시작한다', state.turnId === ids[0] && state.you.myTurn && room.stateFor(ids[1]).you.myTurn === false);
  const json = JSON.stringify(room.stateFor(ids[1]));
  check('화면에 보내는 상태에 총알 위치가 없다', !/chambers":\[/.test(json) && !json.includes('"pos"') && !('gun' in state.guns[0]));
}
{
  // 시작 순서: 입장 순서로 고정하지 않고 판마다 섞는다.
  const firsts = new Set();
  const firstTurns = new Set();
  let everyoneSeated = true;
  for (let seed = 1; seed <= 40; seed += 1) {
    const room = createRouletteRoom({ random: seeded(seed * 104729 + 13), turnTimeoutMs: 0 });
    const ids = [];
    for (let i = 0; i < 4; i += 1) {
      const joined = room.join({ nickname: `P${i + 1}` });
      ids.push(joined.playerId);
      room.setReady(joined.playerId, true);
    }
    room.begin(ids[0]);
    const state = room.stateFor(ids[0]);
    firsts.add(state.guns[0].nickname);
    firstTurns.add(state.guns.find((g) => g.id === state.turnId).nickname);
    everyoneSeated = everyoneSeated && state.guns.length === 4 && new Set(state.guns.map((g) => g.id)).size === 4;
    room.dispose();
  }
  check('시작 순서가 판마다 섞여 방을 만든 사람이 늘 첫 차례가 아니다', firsts.size === 4 && firstTurns.size === 4);
  check('섞어도 준비한 사람이 모두 한 번씩 자리에 앉는다', everyoneSeated);
}
{
  const lonely = createRouletteRoom();
  const id = lonely.join({ nickname: '혼자' }).playerId;
  check('준비하지 않으면 시작할 수 없다', typeof lonely.begin(id) === 'string');
  lonely.setReady(id, true);
  check('혼자서도 시작할 수 있다', lonely.begin(id) === null && lonely.stateFor(id).phase === 'playing');
  lonely.dispose();
}
{
  const room = createRouletteRoom();
  const ids = Array.from({ length: 5 }, (_, i) => room.join({ nickname: `사람${i}` }).playerId);
  ids.forEach((id) => room.setReady(id, true));
  check('5명이 준비하면 4명까지라고 거절한다', /4명/.test(room.begin(ids[0]) || '') && room.stateFor(ids[0]).canStart === false);
  room.dispose();
}

console.log('\n=== 차례와 조작 ===');
{
  const { room, ids } = startRoom(2);
  setGun(room, 0, 5, 0);
  check('내 차례가 아니면 돌리거나 당길 수 없다', room.spin(ids[1]) === '내 차례가 아닙니다.' && room.pull(ids[1]) === '내 차례가 아닙니다.');
  check('돌리면 이번 차례에는 한 번만 돌릴 수 있다', room.spin(ids[0]) === null && /이미/.test(room.spin(ids[0])));
  const after = room.stateFor(ids[0]);
  check('돌린 기록이 남고 다시 돌릴 수는 없다고 알려 준다', after.last.action === 'spin' && after.guns[0].spins === 1 && after.you.canSpin === false && after.turnId === ids[0]);
  setGun(room, 0, 5, 0); // 돌린 뒤 위치를 알고 있는 것으로 고정
  check('방아쇠를 당겨 빈 약실이면 철컥 하고 차례가 넘어간다', room.pull(ids[0]) === null && room.stateFor(ids[1]).you.myTurn && room.stateFor(ids[1]).last.bang === false && room.stateFor(ids[1]).guns[0].safe === 1);
  check('다음 사람은 새로 한 번 돌릴 수 있다', room.stateFor(ids[1]).you.canSpin === true);
}
{
  const { room, ids } = startRoom(2);
  setGun(room, 0, 2, 0);
  // 돌리지 않고 계속 당기면 총알이 있는 약실에서 반드시 나온다: P1은 0,1번이 비고 2번에서 탕. P2의 총은 늘 안전하게 둔다.
  for (let n = 0; n < 5 && room.stateFor(ids[0]).phase === 'playing'; n += 1) {
    setGun(room, 1, 5, 0);
    room.pull(room.stateFor(ids[0]).turnId);
  }
  const state = room.stateFor(ids[0]);
  check('돌리지 않고 당기면 칸이 하나씩 넘어가 총알 칸에서 탕이 난다', state.phase === 'result' && state.guns[0].out === true && state.guns[0].safe === 2 && state.last.bang === true, JSON.stringify(state.guns));
  check('한 명만 남으면 그 사람이 이기고 순위가 나온다', state.result.winners[0] === 'P2' && state.result.ranking.map((r) => r.nickname).join() === 'P2,P1', JSON.stringify(state.result));
}
{
  // 총알 1발이면 돌리지 않고 6번 안에 반드시 나온다(남은 칸이 줄어드는 만큼 위험해진다).
  const { room, ids } = startRoom(1, { random: seeded(11) });
  let pulls = 0;
  while (room.stateFor(ids[0]).phase === 'playing' && pulls < 10) { room.pull(ids[0]); pulls += 1; }
  const state = room.stateFor(ids[0]);
  check('혼자 돌리지 않고 당기면 6번 안에 총알이 나오고 기록이 남는다', state.phase === 'result' && pulls <= CHAMBERS && state.guns[0].safe === pulls - 1 && new RegExp(`${pulls - 1}번`).test(state.result.message), state.result && state.result.message);
}
{
  // 돌리면 늘 6분의 1이다: 같은 자리에서 돌린 뒤의 위험이 칸이 줄어든 쪽보다 낮다.
  const { room, ids } = startRoom(1);
  setGun(room, 0, 5, 4);
  room.pull(ids[0]); // pos 4 -> 5 (안전, pulls 1)
  check('안전하게 당긴 횟수는 돌리면 0으로 돌아간다', room.stateFor(ids[0]).guns[0].pulls === 1 && room.spin(ids[0]) === null && room.stateFor(ids[0]).guns[0].pulls === 0);
}

console.log('\n=== 탈락·종료 ===');
{
  const { room, ids } = startRoom(3);
  setGun(room, 0, 0, 0); // P1: 바로 탕
  room.pull(ids[0]);
  let state = room.stateFor(ids[1]);
  check('한 명이 탈락해도 둘 이상 남으면 게임은 이어지고 탈락자는 건너뛴다', state.phase === 'playing' && state.guns[0].out && state.turnId === ids[1]);
  setGun(room, 1, 3, 0);
  room.pull(ids[1]);
  check('차례는 탈락한 사람을 건너 P3으로 넘어간다', room.stateFor(ids[2]).turnId === ids[2]);
  room.pull(ids[2]);
  check('다시 P2 차례가 된다', room.stateFor(ids[1]).turnId === ids[1]);
  check('탈락한 사람은 조작할 수 없다', room.pull(ids[0]) === '내 차례가 아닙니다.');
  setGun(room, 1, 1, 1);
  room.pull(ids[1]);
  state = room.stateFor(ids[2]);
  check('두 번째 탈락으로 한 명이 남으면 끝나고 그 사람이 1위다', state.phase === 'result' && state.result.ranking.map((r) => r.nickname).join() === 'P3,P2,P1');
  check('끝난 뒤에는 더 당길 수 없다', room.pull(ids[2]) === '진행 중인 게임이 없습니다.' && room.spin(ids[2]) === '진행 중인 게임이 없습니다.');
  check('끝난 뒤 뛰었던 사람은 다음 판에 자동으로 준비된다', room.stateFor(ids[0]).you.ready && room.stateFor(ids[2]).canStart);
  check('다음 판은 새 총으로 시작한다', room.begin(ids[0]) === null && room.stateFor(ids[0]).guns.every((g) => g.safe === 0 && !g.out) && room.stateFor(ids[0]).result === null);
  room.dispose();
}

console.log('\n=== 제한시간·나감 ===');
{
  const room = createRouletteRoom({ random: seeded(3), turnTimeoutMs: 60, shuffleOrder: false });
  const a = room.join({ nickname: 'A' }).playerId;
  const b = room.join({ nickname: 'B' }).playerId;
  room.setReady(a, true); room.setReady(b, true);
  room.begin(a);
  setGun(room, 0, 5, 0);
  setGun(room, 1, 5, 0);
  setTimeout(() => {
    const state = room.stateFor(b);
    check('시간이 지나면 서버가 돌리지 않고 대신 당긴다', state.last && state.last.action === 'pull' && state.last.auto === true && state.last.by === a && state.you.myTurn);
    room.dispose();
    finish2();
  }, 100);
}

function finish2() {
  {
    const { room, ids } = startRoom(3);
    room.leave(ids[1]);
    check('차례가 아닌 사람이 나가도 진행은 이어지고 건너뛴다', room.stateFor(ids[0]).phase === 'playing' && room.stateFor(ids[0]).guns[1].left === true);
    room.pull(ids[0]);
    check('나간 사람 자리는 건너뛰고 다음 사람에게 간다', room.stateFor(ids[2]).turnId === ids[2]);
    room.leave(ids[2]);
    check('남은 사람이 한 명이 되면 끝난다', room.stateFor(ids[0]).phase === 'result' && room.stateFor(ids[0]).result.winners[0] === 'P1');
    room.dispose();
  }
  {
    const { room, ids } = startRoom(2);
    room.leave(ids[0]);
    const state = room.stateFor(ids[1]);
    check('차례인 사람이 나가면 상대가 이긴다', state.phase === 'result' && state.result.winners[0] === 'P2');
    room.dispose();
  }
  {
    const { room, ids } = startRoom(2, { disconnectGraceMs: 30 });
    room.disconnect(ids[1]);
    check('연결이 끊긴 사람은 유예 안에는 자리를 지킨다', room.stateFor(ids[0]).guns[1].left === false);
    setTimeout(() => {
      check('유예 안에 돌아오지 않으면 게임에서 빠진다', room.stateFor(ids[0]).phase === 'result');
      room.dispose();
      console.log(`\n결과: ${pass} 통과, ${fail} 실패`);
      process.exit(fail ? 1 : 0);
    }, 100);
  }
}
