'use strict';

/**
 * 펭귄 얼음 깨기의 얼음 물리(web/penguin-ice.js)와 방 규칙(web/penguin-room.js).
 *
 * 실행: node test/penguin-room-test.js
 */

const ice = require('../web/penguin-ice');
const { createPenguinRoom } = require('../web/penguin-room');

let pass = 0;
let fail = 0;
function check(name, ok, detail) {
  if (ok) { pass += 1; console.log(`  PASS  ${name}`); }
  else { fail += 1; console.log(`  FAIL  ${name}${detail ? '  (' + detail + ')' : ''}`); }
}

/** 늘 같은 수열을 내는 난수(결과를 다시 볼 수 있게). */
function seeded(seed) {
  let s = seed;
  return () => { s = (s * 16807) % 2147483647; return (s - 1) / 2147483646; };
}

console.log('\n=== 얼음판 ===');
{
  const board = ice.createIce(seeded(1));
  check('37칸이 모두 있고 가운데를 뺀 36칸을 깰 수 있다', ice.CELLS.length === 37 && board.present.every(Boolean) && ice.hittable(board).length === 36);
  check('가운데 칸·없는 칸·범위 밖은 두드릴 수 없다', [ice.CENTER, -1, 37, 1.5, '1'].every((cell) => ice.hit(board, cell, 1) === null));

  const soft = ice.createIce(seeded(2));
  const tap = ice.hit(soft, 10, 0.1, seeded(5));
  check('살짝 두드리면 내려앉기만 하고 남는다', tap.fallen.length === 0 && soft.present[10] && soft.dent[10] > 0);
  const hard = ice.createIce(seeded(2));
  const smash = ice.hit(hard, 10, 1, seeded(5));
  check('가장 세게 치면 그 얼음이 떨어진다', !hard.present[10] && smash.fallen.some((f) => f.cell === 10));
  check('옆 얼음도 함께 눌린다', hard.dent.filter((v, i) => i !== 10 && v > 0).length >= 3);
  for (let i = 0; i < 20 && soft.present[10] && soft.present[ice.CENTER]; i += 1) ice.hit(soft, 10, 0.1, seeded(5 + i));
  check('살짝이라도 계속 두드리면 결국 떨어진다', !soft.present[10]);

  // 틀의 한쪽에만 닿은 얼음은 끼워 주는 힘이 없다: 가장자리 칸의 안쪽 이웃을 모두 없애면 떨어진다.
  const edge = ice.CELLS.findIndex((c) => c.q === 0 && c.r === -ice.RADIUS);
  const lonely = ice.createIce(seeded(3));
  ice.CELLS.forEach((c, i) => {
    const dq = c.q - ice.CELLS[edge].q;
    const dr = c.r - ice.CELLS[edge].r;
    if (i !== edge && Math.max(Math.abs(dq), Math.abs(dr), Math.abs(dq + dr)) === 1) lonely.present[i] = false;
  });
  const after = ice.hit(lonely, ice.CELLS.findIndex((c) => c.q === 0 && c.r === ice.RADIUS), 0.1, seeded(4));
  check('둘레에 얼음이 없이 틀 한쪽에만 닿은 얼음은 떨어진다', after.fallen.some((f) => f.cell === edge));

  const a = ice.createIce(seeded(7));
  const b = ice.createIce(seeded(7));
  ice.hit(a, 3, 0.8, seeded(8));
  ice.hit(b, 3, 0.8, seeded(8));
  check('같은 난수·세기면 결과가 같다', JSON.stringify(a.present) === JSON.stringify(b.present) && JSON.stringify(a.sag) === JSON.stringify(b.sag));
}

console.log('\n=== 모의 대국 (수치 확인) ===');
{
  const random = seeded(12345);
  const games = 200;
  const play = (power) => {
    let total = 0;
    let early = 0;
    let chains = 0;
    let intact = 0;
    for (let g = 0; g < games; g += 1) {
      const board = ice.createIce(random);
      if (board.present.every(Boolean)) intact += 1;
      let count = 0;
      let outcome;
      do {
        const cells = ice.hittable(board);
        outcome = ice.hit(board, cells[Math.floor(random() * cells.length)], power(), random);
        count += 1;
        if (outcome.fallen.length > 1) chains += 1;
      } while (!outcome.penguinFell && count < 500);
      total += count;
      if (count <= 2) early += 1;
    }
    return { mean: total / games, early: early / games, chains: chains / games, intact: intact / games };
  };
  const weak = play(() => 0.1);
  const mixed = play(random);
  const strong = play(() => 1);
  const line = (r) => `평균 ${r.mean.toFixed(1)}번, 2번 안 ${(r.early * 100).toFixed(1)}%, 판당 연쇄 ${r.chains.toFixed(1)}`;
  console.log(`    약하게: ${line(weak)}\n    섞어서: ${line(mixed)}\n    세게:   ${line(strong)}`);
  check('새 얼음판은 늘 온전하다', weak.intact === 1 && mixed.intact === 1);
  check('세게 칠수록 펭귄이 빨리 빠진다', weak.mean > mixed.mean && mixed.mean > strong.mean);
  check('섞어서 치면 평균 6~18번에 끝난다', mixed.mean >= 6 && mixed.mean <= 18);
  check('두 번 안에 빠지는 판은 드물다', mixed.early < 0.02 && strong.early < 0.05);
  check('연쇄 붕괴가 실제로 일어난다', mixed.chains > 0.5);
}

console.log('\n=== 방 규칙 ===');
function startRoom(count, options) {
  const room = createPenguinRoom(Object.assign({ turnTimeoutMs: 0, random: seeded(99) }, options));
  const ids = [];
  for (let i = 0; i < count; i += 1) ids.push(room.join({ nickname: `사람${i + 1}` }).playerId);
  ids.forEach((id) => room.setReady(id, true));
  return { room, ids };
}
/** 펭귄이 한 번 빠질 때까지 차례대로 깬다. 떨어뜨린 사람을 돌려준다. */
function playRound(room) {
  for (;;) {
    const state = room.stateFor(room._debug().players[0].id);
    const turnId = state.turnId;
    const cell = state.present.findIndex((p, i) => p && i !== state.center);
    const problem = room.hit(turnId, cell, 1);
    if (problem) throw new Error(problem);
    const after = room.stateFor(room._debug().players[0].id);
    if (after.last.penguinFell) return turnId;
  }
}
{
  const solo = startRoom(1);
  check('혼자서도 시작한다', solo.room.begin(solo.ids[0]) === null);
  playRound(solo.room);
  const ended = solo.room.stateFor(solo.ids[0]);
  check('혼자 하면 펭귄이 빠질 때 끝나고 횟수가 남는다', ended.phase === 'result' && /\d+번째/.test(ended.result.message) && ended.result.winners.length === 0);
  solo.room.dispose();
  const five = startRoom(5);
  check('5명은 시작할 수 없다', /4명까지/.test(five.room.begin(five.ids[0])));

  const { room, ids } = startRoom(4);
  check('4명이 시작한다', room.begin(ids[0]) === null && room.stateFor(ids[0]).turnId === ids[0]);
  check('남의 차례에는 깰 수 없다', /내 차례/.test(room.hit(ids[1], 0, 0.5)));
  check('펭귄 밑 칸은 깰 수 없다', /두드릴 수 없는/.test(room.hit(ids[0], ice.CENTER, 0.5)) && /세기/.test(room.hit(ids[0], 0, 2)));
  check('진행 중인 참가자는 준비를 바꿀 수 없다', typeof room.setReady(ids[1], true) === 'string');

  const loser = playRound(room);
  let state = room.stateFor(loser);
  check('펭귄을 떨어뜨린 사람은 탈락하고 새 얼음판이 열린다', state.you.out === true && state.phase === 'playing' && state.round === 2 && state.present.every(Boolean) && state.turnId !== loser);
  const losers = [loser, playRound(room), playRound(room)];
  state = room.stateFor(ids[0]);
  const winner = ids.find((id) => !losers.includes(id));
  check('마지막 한 명이 이기고 늦게 탈락할수록 순위가 높다', state.phase === 'result' && state.result.ranking[0].id === winner && state.result.ranking[1].id === losers[2] && state.result.ranking[3].id === losers[0]);
  check('뛴 사람은 다음 판도 준비된다', state.readyCount === 4 && state.canStart);
  room.dispose();
}
{
  const { room, ids } = startRoom(2);
  room.begin(ids[0]);
  room.leave(ids[0]);
  const state = room.stateFor(ids[1]);
  check('상대가 나가면 남은 사람이 이긴다', state.phase === 'result' && state.result.ranking.length === 1 && state.result.ranking[0].id === ids[1]);
  room.dispose();
}

(async () => {
  const { room, ids } = startRoom(2, { turnTimeoutMs: 20 });
  room.begin(ids[0]);
  await new Promise((resolve) => setTimeout(resolve, 35));
  const state = room.stateFor(ids[0]);
  check('제한시간이 지나면 서버가 대신 깬다', !!state.last && state.last.auto === true && state.last.by === ids[0]);
  room.dispose();

  console.log(`\n결과: ${pass} 통과, ${fail} 실패`);
  process.exit(fail ? 1 : 0);
})();
