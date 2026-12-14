'use strict';

/**
 * 뱅! 방 규칙(web/bang-room.js).
 *
 * 실행: node test/bang-room-test.js
 */

const { createBangRoom } = require('../web/bang-room');
const { buildDeck } = require('../web/bang-cards');

let pass = 0;
let fail = 0;
function check(name, ok, detail) {
  if (ok) { pass += 1; console.log(`  PASS  ${name}`); }
  else { fail += 1; console.log(`  FAIL  ${name}${detail ? '  (' + detail + ')' : ''}`); }
}

function seeded(seed) {
  let s = (seed % 2147483646) + 1;
  return () => { s = (s * 16807) % 2147483647; return (s - 1) / 2147483646; };
}

let made = 0;
/** 원하는 무늬·숫자의 시험용 카드. */
function card(key, suit = 'C', rank = '5') { made += 1; return { id: `t${made}`, key, suit, rank }; }

/**
 * 원하는 역할이 원하는 자리에 오는 방. 보안관 지정과 차례는 밖에서 바꿀 수 없어서 맞는 난수를 찾는다
 * (0번 자리가 차례이고 보안관 역할). 시험이 흔들리지 않게 손패·장비는 비우고, 캐릭터는 뽑을 때 말고는
 * 능력이 끼어들지 않는 블랙 잭으로 맞춘다.
 */
function table(n, roles, options) {
  const lawRole = roles.includes('sheriff') ? 'sheriff' : 'renegade';
  const lawSeat = roles.indexOf(lawRole);
  for (let seed = 1; seed < 4000; seed += 1) {
    const room = createBangRoom({ random: seeded(seed * 7919), turnTimeoutMs: 0, respondTimeoutMs: 0, ...options });
    const ids = [];
    for (let i = 0; i < n; i += 1) {
      const joined = room.join({ nickname: `P${i}` });
      ids.push(joined.playerId);
      room.setReady(joined.playerId, true);
    }
    room.begin(ids[0]);
    const d = room._debug();
    const same = d.seats.map((s) => s.role).slice().sort().join() === roles.slice().sort().join();
    if (!same || d.turn !== 0 || d.seats.findIndex((s) => s.id === d.lawmanId) !== lawSeat || d.pending) { room.dispose(); continue; }
    d.seats.forEach((s, i) => {
      s.role = roles[i];
      s.character = 'blackjack';
      s.hand = [];
      s.equip = [];
      s.hp = 4;
      s.maxHp = 4;
    });
    return { room, ids: d.seats.map((s) => s.id), seats: d.seats };
  }
  throw new Error(`조건에 맞는 방을 만들지 못함: ${roles}`);
}

/** i번 사람이 j번 사람에게 뱅!을 쏘고, 맞는다. */
function shoot(t, i, j) {
  const bang = card('bang');
  t.seats[i].hand.push(bang);
  const error = t.room.play(t.ids[i], bang.id, t.ids[j]);
  if (error) return error;
  return t.room.respond(t.ids[j], null);
}

/** 덱 맨 위에 카드를 올린다(마지막 인자가 맨 위). */
const stack = (t, ...cards) => t.room._debug().deck.push(...cards.slice().reverse());
/** 판정을 기다리는 사람이 덱을 눌러 카드를 펼친다. */
const flip_ = (t) => { const d = t.room._debug(); return t.room.flip(d.pending.playerId); };
/** 차례를 끝낸다(손패를 비워 버리기 단계를 건너뛴다). */
function pass_(t) {
  const d = t.room._debug();
  const seat = d.seats[d.turn];
  seat.hand = [];
  return t.room.endTurn(seat.id);
}
const phaseOf = (t) => t.room._debug().phase;

console.log('\n=== 덱과 시작 ===');
{
  const deck = buildDeck();
  const count = (key) => deck.filter((c) => c.key === key).length;
  check('카드는 80장이고 id가 겹치지 않는다', deck.length === 80 && new Set(deck.map((c) => c.id)).size === 80, String(deck.length));
  check('뱅 25 · 빗나감 12 · 맥주 6', count('bang') === 25 && count('missed') === 12 && count('beer') === 6);
}
{
  const two = createBangRoom();
  const a = two.join({ nickname: 'a' }).playerId;
  const b = two.join({ nickname: 'b' }).playerId;
  two.setReady(a, true); two.setReady(b, true);
  check('두 명도 시작할 수 있다', two.begin(a) === null);
  const d = two._debug();
  check('2명: 역할 없이 결투자만 있고 보안관이 없다', d.seats.every((s) => s.role === 'duelist') && d.lawmanId === null);
  check('2명: 모두 능력 카드를 받고 상대에게 보인다', two.stateFor(b).seats.every((s) => s.character && s.roleName === '결투자'));
  d.seats[1].hp = 1;
  d.seats[1].hand = []; d.seats[0].hand = [card('bang')];
  const cur = d.seats[d.turn].id === a ? 0 : 1;
  if (cur === 1) { d.seats[0].hp = 1; d.seats[1].hand = [card('bang')]; }
  const tgt = 1 - cur;
  d.seats[tgt].hp = 1; d.seats[tgt].hand = []; d.seats[tgt].equip = []; d.seats[tgt].character = 'willy';
  d.seats[cur].equip = [];
  two.play(d.seats[cur].id, d.seats[cur].hand[0].id, d.seats[tgt].id);
  two.respond && two.respond(d.seats[tgt].id, null);
  check('2명: 상대를 쓰러뜨리면 그 사람이 이긴다', two._debug().phase === 'result' && two._debug().result.winners[0] === d.seats[cur].nickname, JSON.stringify(two._debug().result));
  two.dispose();
}
for (const [n, expected] of [[4, { sheriff: 1, renegade: 1, outlaw: 2 }], [5, { sheriff: 1, renegade: 1, outlaw: 2, deputy: 1 }], [6, { sheriff: 1, renegade: 1, outlaw: 3, deputy: 1 }], [7, { sheriff: 1, renegade: 1, outlaw: 3, deputy: 2 }]]) {
  const room = createBangRoom({ random: seeded(n), turnTimeoutMs: 0 });
  const ids = [];
  for (let i = 0; i < n; i += 1) { const j = room.join({ nickname: `P${i}` }); ids.push(j.playerId); room.setReady(j.playerId, true); }
  check(`${n}명: 시작된다`, room.begin(ids[0]) === null);
  const d = room._debug();
  const got = {};
  d.seats.forEach((s) => { got[s.role] = (got[s.role] || 0) + 1; });
  check(`${n}명: 역할 수가 원작과 같다`, Object.keys(expected).every((k) => got[k] === expected[k]) && Object.keys(got).length === Object.keys(expected).length, JSON.stringify(got));
  const sheriff = d.seats.find((s) => s.role === 'sheriff');
  const state = room.stateFor(d.seats.find((s) => s !== sheriff).id);
  check(`${n}명: 보안관만 공개되고 첫 차례다`, d.seats[d.turn] === sheriff && state.seats.filter((s) => s.role && s.id !== state.you.id).map((s) => s.role).join() === 'sheriff');
  room.dispose();
}

console.log('\n=== 3명: 역할 ===');
{
  let sawStandIn = false;
  let hidden = true;
  let sheriffDealt = false;
  for (let seed = 1; seed <= 60; seed += 1) {
    const room = createBangRoom({ random: seeded(seed * 104729), turnTimeoutMs: 0 });
    const ids = [];
    for (let i = 0; i < 3; i += 1) { const j = room.join({ nickname: `P${i}` }); ids.push(j.playerId); room.setReady(j.playerId, true); }
    room.begin(ids[0]);
    const d = room._debug();
    const roles = d.seats.map((s) => s.role).sort().join();
    const lawman = d.seats.find((s) => s.id === d.lawmanId);
    if (roles === 'outlaw,outlaw,renegade') sawStandIn = lawman.role === 'renegade';
    else sheriffDealt = lawman.role === 'sheriff';
    const state = room.stateFor(ids[0]);
    if (state.seats.some((s) => s.id !== ids[0] && s.role)) hidden = false;
    if (d.seats.some((s) => s.maxHp > 4)) hidden = false;
    room.dispose();
  }
  check('보안관 카드가 남으면 배신자가 보안관 역할을 한다', sawStandIn);
  check('보안관이 뽑히면 그 사람이 보안관이다', sheriffDealt);
  check('처음에는 남의 역할이 보이지 않고 보안관 추가 생명력도 없다', hidden);
}
{
  const t = table(3, ['sheriff', 'outlaw', 'outlaw']);
  for (let i = 0; i < 8; i += 1) pass_(t);
  check('3바퀴째까지는 역할이 숨겨져 있다', t.room._debug().round === 3 && !t.room._debug().revealed, `round ${t.room._debug().round}`);
  pass_(t);
  const d = t.room._debug();
  const state = t.room.stateFor(t.ids[1]);
  check('4바퀴가 시작될 때 모든 역할이 공개된다', d.round === 4 && d.revealed && state.seats.every((s) => s.role));
  check('무법자가 2명이면 보안관 생명력이 1 늘어난다', t.seats[0].maxHp === 5 && t.seats[0].hp === 5);
  pass_(t);
  const jail = card('jail');
  t.seats[1].hand.push(jail);
  check('무법자가 2명이면 보안관을 감옥에 보낼 수 없다', typeof t.room.play(t.ids[1], jail.id, t.ids[0]) === 'string');
  t.room.dispose();
}
{
  const t = table(3, ['renegade', 'outlaw', 'outlaw']);
  for (let i = 0; i < 9; i += 1) pass_(t);
  check('보안관이 없으면 배신자가 생명력 +1을 받는다', t.room._debug().revealed && t.seats[0].maxHp === 5);
  t.seats[1].hp = 1;
  t.seats[2].hp = 1;
  t.seats[0].hand.push(card('gatling'));
  t.room.play(t.ids[0], t.seats[0].hand.at(-1).id);
  t.room.respond(t.ids[1], null);
  t.room.respond(t.ids[2], null);
  check('보안관 역할의 배신자가 무법자를 모두 없애면 이긴다', phaseOf(t) === 'result' && t.room._debug().result.winners.join() === t.seats[0].nickname);
  t.room.dispose();
}
{
  const t = table(3, ['sheriff', 'outlaw', 'renegade']);
  for (let i = 0; i < 9; i += 1) pass_(t);
  check('보안관·무법자·배신자면 보안관에게 추가 생명력이 없다', t.room._debug().revealed && t.seats[0].maxHp === 4);
  pass_(t);
  const jail = card('jail');
  t.seats[1].hand.push(jail);
  check('보안관·무법자·배신자면 보안관도 감옥에 보낼 수 있다', t.room.play(t.ids[1], jail.id, t.ids[0]) === null);
  t.room.dispose();
}

{
  const withSheriff = table(3, ['sheriff', 'renegade', 'outlaw']);
  const standIn = table(3, ['renegade', 'outlaw', 'outlaw']);
  const goal = (t, i) => t.room.stateFor(t.ids[i]).you.role.goal;
  check('공개 전에는 배신자가 보안관 카드가 남았는지 알 수 없다', goal(withSheriff, 1) === goal(standIn, 0));
  withSheriff.room.dispose();
  standIn.room.dispose();
}

console.log('\n=== 3명: 승패 ===');
{
  const t = table(3, ['sheriff', 'outlaw', 'outlaw']);
  pass_(t);
  t.seats[0].hp = 1;
  shoot(t, 1, 0);
  check('공개 전에 보안관이 죽으면 승자 없이 끝난다', phaseOf(t) === 'result' && t.room._debug().result.winners.length === 0);
  t.room.dispose();
}
{
  const t = table(3, ['renegade', 'outlaw', 'outlaw']);
  pass_(t);
  t.seats[0].hp = 1;
  shoot(t, 1, 0);
  check('공개 전에 보안관 역할의 배신자가 죽어도 승자 없이 끝난다', phaseOf(t) === 'result' && t.room._debug().result.winners.length === 0);
  t.room.dispose();
}
{
  const t = table(3, ['sheriff', 'outlaw', 'outlaw']);
  for (let i = 0; i < 10; i += 1) pass_(t);
  t.seats[0].hp = 1;
  shoot(t, 1, 0);
  check('공개 후 무법자 2명이 보안관을 없애면 무법자 둘 다 이긴다', phaseOf(t) === 'result' && t.room._debug().result.winners.length === 2);
  t.room.dispose();
}
{
  const t = table(3, ['sheriff', 'outlaw', 'renegade']);
  for (let i = 0; i < 10; i += 1) pass_(t);
  t.seats[0].hp = 1;
  shoot(t, 1, 0);
  check('보안관·무법자·배신자: 보안관이 가장 먼저 죽으면 승자가 없다', phaseOf(t) === 'result' && t.room._debug().result.winners.length === 0);
  t.room.dispose();
}
{
  const t = table(3, ['sheriff', 'outlaw', 'renegade']);
  for (let i = 0; i < 10; i += 1) pass_(t);
  t.seats[2].hp = 1;
  shoot(t, 1, 2);
  check('배신자가 먼저 죽으면 게임은 계속된다', phaseOf(t) === 'playing');
  t.seats[0].hp = 1;
  pass_(t); // 무법자 → 보안관
  pass_(t); // 보안관 → 무법자
  shoot(t, 1, 0);
  check('1대1에서 보안관을 이기면 남은 사람이 이긴다', phaseOf(t) === 'result' && t.room._debug().result.winners.join() === t.seats[1].nickname);
  t.room.dispose();
}

console.log('\n=== 카드 ===');
{
  const t = table(4, ['sheriff', 'outlaw', 'renegade', 'outlaw']);
  const far = card('bang');
  t.seats[0].hand.push(far);
  check('권총 사정거리(1) 밖은 쏠 수 없다', typeof t.room.play(t.ids[0], far.id, t.ids[2]) === 'string');
  const gun = card('schofield');
  t.seats[0].hand.push(gun);
  t.room.play(t.ids[0], gun.id);
  check('스코필드를 놓으면 거리 2를 쏠 수 있다', t.room.play(t.ids[0], far.id, t.ids[2]) === null);
  const missed = card('missed');
  t.seats[2].hand.push(missed);
  check('빗나감!으로 피한다', t.room.respond(t.ids[2], missed.id) === null && t.seats[2].hp === 4 && !t.room._debug().pending);
  const again = card('bang');
  t.seats[0].hand.push(again);
  check('뱅!은 한 차례에 한 번', typeof t.room.play(t.ids[0], again.id, t.ids[1]) === 'string');
  t.room.dispose();
}
{
  const t = table(4, ['sheriff', 'outlaw', 'renegade', 'outlaw']);
  t.seats[0].character = 'slab';
  const bang = card('bang');
  const m1 = card('missed');
  const m2 = card('missed');
  t.seats[0].hand.push(bang);
  t.seats[1].hand.push(m1, m2);
  t.room.play(t.ids[0], bang.id, t.ids[1]);
  t.room.respond(t.ids[1], m1.id);
  check('슬랩 더 킬러의 뱅!은 빗나감! 1장으로 안 끝난다', !!t.room._debug().pending);
  t.room.respond(t.ids[1], m2.id);
  check('2장이면 피한다', !t.room._debug().pending && t.seats[1].hp === 4);
  t.room.dispose();
}
{
  const t = table(4, ['sheriff', 'outlaw', 'renegade', 'outlaw']);
  t.seats[1].equip.push(card('barrel'));
  stack(t, card('beer', 'H'));
  const bang = card('bang');
  t.seats[0].hand.push(bang);
  t.room.play(t.ids[0], bang.id, t.ids[1]);
  const wait = t.room._debug().pending;
  check('술통은 맞는 사람이 직접 덱을 눌러 판정한다', wait && wait.kind === 'flip' && wait.playerId === t.ids[1] && t.room.stateFor(t.ids[1]).you.choice.kind === 'flip');
  check('다른 사람은 대신 펼칠 수 없다', typeof t.room.flip(t.ids[0]) === 'string' && t.room._debug().pending.kind === 'flip');
  check('펼치기 전에는 대응할 수 없다', typeof t.room.respond(t.ids[1], null) === 'string');
  check('펼친 카드는 모두에게 보인다', flip_(t) === null && t.room.stateFor(t.ids[2]).flip.cards[0].suit === '♥' && t.room.stateFor(t.ids[2]).flip.ok === true);
  check('술통에서 ♥이 나오면 피한다', !t.room._debug().pending && t.seats[1].hp === 4);
  t.room.dispose();
}
{
  const t = table(4, ['sheriff', 'outlaw', 'renegade', 'outlaw']);
  const duel = card('duel');
  const mine = card('bang');
  const theirs = card('bang');
  t.seats[0].hand.push(duel, mine);
  t.seats[2].hand.push(theirs);
  t.room.play(t.ids[0], duel.id, t.ids[2]);
  t.room.respond(t.ids[2], theirs.id);
  t.room.respond(t.ids[0], mine.id);
  t.room.respond(t.ids[2], null);
  check('결투는 번갈아 뱅!을 내고 먼저 못 낸 사람이 다친다', t.seats[2].hp === 3 && t.seats[0].hp === 4 && !t.room._debug().pending);
  t.room.dispose();
}
{
  const t = table(4, ['sheriff', 'outlaw', 'renegade', 'outlaw']);
  const indians = card('indians');
  const bang = card('bang');
  t.seats[0].hand.push(indians);
  t.seats[1].hand.push(bang);
  t.room.play(t.ids[0], indians.id);
  t.room.respond(t.ids[1], bang.id);
  t.room.respond(t.ids[2], null);
  t.room.respond(t.ids[3], null);
  check('인디언!: 뱅!을 버린 사람만 안 다친다', t.seats[1].hp === 4 && t.seats[2].hp === 3 && t.seats[3].hp === 3);
  t.room.dispose();
}
{
  const t = table(4, ['sheriff', 'outlaw', 'renegade', 'outlaw']);
  const store = card('store');
  t.seats[0].hand.push(store);
  t.room.play(t.ids[0], store.id);
  check('잡화점은 살아 있는 수만큼 펼친다', t.room._debug().pending.cards.length === 4);
  for (let i = 0; i < 4; i += 1) t.room.choose(t.ids[i], t.room._debug().pending.cards[0].id);
  check('차례대로 한 장씩 가져간다', !t.room._debug().pending && t.seats.every((s) => s.hand.length === 1));
  t.room.dispose();
}
{
  const t = table(4, ['sheriff', 'outlaw', 'renegade', 'outlaw']);
  const panic = card('panic');
  const loot = card('mustang');
  t.seats[0].hand.push(panic);
  t.seats[1].equip.push(loot);
  check('야생마가 있으면 거리가 늘어 강탈할 수 없다', typeof t.room.play(t.ids[0], panic.id, t.ids[1], loot.id) === 'string');
  t.seats[0].equip.push(card('scope'));
  check('강탈!은 손패가 없으면 장비가 있어도 쓸 수 없다', typeof t.room.play(t.ids[0], panic.id, t.ids[1], loot.id) === 'string' && t.seats[1].equip.some((c) => c.id === loot.id));
  const held = card('beer');
  t.seats[1].hand.push(held);
  check('강탈!로 장비를 지목해도 거절된다', typeof t.room.play(t.ids[0], panic.id, t.ids[1], loot.id) === 'string' && t.seats[1].equip.some((c) => c.id === loot.id));
  check('조준경이면 거리 1이라 손패 한 장만 가져온다', t.room.play(t.ids[0], panic.id, t.ids[1], 'hand') === null && t.seats[0].hand.some((c) => c.id === held.id) && t.seats[1].equip.some((c) => c.id === loot.id));
  t.room.dispose();
}
{
  const t = table(4, ['sheriff', 'outlaw', 'renegade', 'outlaw']);
  t.seats[1].hp = 1;
  const beer = card('beer', 'H');
  t.seats[1].hand.push(beer);
  shoot(t, 0, 1);
  check('죽을 피해를 받으면 맥주로 자동으로 버틴다', t.seats[1].alive && t.seats[1].hp === 1 && t.seats[1].hand.length === 0);
  t.room.dispose();
}
{
  // 두 명만 남아도 맥주를 쓸 수 있고, 죽을 피해도 맥주로 버틴다.
  const t = table(4, ['sheriff', 'outlaw', 'renegade', 'outlaw']);
  t.seats[2].alive = false;
  t.seats[3].alive = false;
  t.seats[0].hp = 2;
  const beer = card('beer', 'H');
  t.seats[0].hand.push(beer);
  check('두 명만 남아도 맥주를 쓸 수 있다', t.room.play(t.ids[0], beer.id) === null && t.seats[0].hp === 3);
  t.seats[1].hp = 1;
  const spare = card('beer', 'H');
  t.seats[1].hand.push(spare);
  check('두 명만 남아도 죽을 피해는 맥주로 버틴다', shoot(t, 0, 1) === null && t.seats[1].alive && t.seats[1].hand.length === 0);
  t.room.dispose();
}
{
  const t = table(4, ['sheriff', 'outlaw', 'renegade', 'outlaw']);
  t.seats[1].hp = 1;
  shoot(t, 0, 1);
  check('무법자를 잡으면 카드 3장', !t.seats[1].alive && t.seats[0].hand.length === 3);
  check('죽은 사람의 역할은 공개된다', t.room.stateFor(t.ids[2]).seats[1].role === 'outlaw');
  t.room.dispose();
}
{
  const t = table(5, ['sheriff', 'deputy', 'renegade', 'outlaw', 'outlaw']);
  t.seats[1].hp = 1;
  t.seats[0].hand.push(card('beer'), card('beer'));
  shoot(t, 0, 1);
  check('보안관이 부관을 죽이면 카드를 모두 잃는다', !t.seats[1].alive && t.seats[0].hand.length === 0);
  t.room.dispose();
}
{
  const t = table(4, ['sheriff', 'outlaw', 'renegade', 'outlaw']);
  const cat = card('catbalou');
  const gun = card('volcanic');
  const bomb = card('dynamite', 'H', '2');
  t.seats[0].hand.push(cat);
  t.seats[1].hand.push(card('beer'));
  check('캣 벌루는 장비가 없으면 손패가 있어도 쓸 수 없다', t.room.play(t.ids[0], cat.id, t.ids[1], 'hand') !== null && t.seats[1].hand.length === 1);
  t.seats[1].equip.push(bomb);
  check('다이너마이트만 있으면 캣 벌루 대상이 안 된다', typeof t.room.play(t.ids[0], cat.id, t.ids[1], bomb.id) === 'string' && t.seats[1].equip.includes(bomb));
  t.seats[1].equip.push(gun);
  check('캣 벌루로 손패를 지목하면 거절된다', typeof t.room.play(t.ids[0], cat.id, t.ids[1], 'hand') === 'string' && t.seats[1].hand.length === 1);
  check('캣 벌루로 장비는 버리게 한다', t.room.play(t.ids[0], cat.id, t.ids[1], gun.id) === null && !t.seats[1].equip.includes(gun) && t.seats[1].equip.includes(bomb));
  t.room.dispose();
}
{
  const t = table(4, ['sheriff', 'outlaw', 'renegade', 'outlaw']);
  t.seats[1].equip.push(card('dynamite', 'H', '2'));
  t.seats[1].equip.push(card('jail', 'H', '4'));
  stack(t, card('bang', 'S', '5'), card('bang', 'H', '9'));
  pass_(t);
  check('다이너마이트 판정은 차례인 사람이 직접 뽑는다', t.room._debug().pending.kind === 'flip' && t.room._debug().pending.playerId === t.ids[1] && t.seats[1].hp === 4);
  flip_(t);
  check('다이너마이트 다음에 감옥 판정이 이어진다', t.room._debug().pending.kind === 'flip' && t.room._debug().pending.what === '감옥 탈출' && t.seats[1].hp === 1);
  flip_(t);
  check('다이너마이트가 터지면 생명력 3을 잃고, ♥이면 감옥에서 나온다', t.seats[1].hp === 1 && t.room._debug().turn === 1 && t.seats[1].equip.length === 0);
  t.room.dispose();
}
{
  const t = table(4, ['sheriff', 'outlaw', 'renegade', 'outlaw']);
  t.seats[1].equip.push(card('jail', 'H', '4'));
  stack(t, card('bang', 'C', '5'));
  pass_(t);
  flip_(t);
  check('감옥에서 ♥이 안 나오면 차례를 건너뛴다', t.room._debug().turn === 2);
  const jail = card('jail');
  t.seats[2].hand.push(jail);
  check('4명 이상에서 보안관은 감옥에 안 간다', typeof t.room.play(t.ids[2], jail.id, t.ids[0]) === 'string');
  t.room.dispose();
}
{
  const t = table(4, ['sheriff', 'outlaw', 'renegade', 'outlaw']);
  t.seats[0].hand = [card('bang'), card('bang'), card('bang')];
  t.seats[0].hp = 1;
  t.room.endTurn(t.ids[0]);
  check('생명력보다 많은 카드는 버려야 차례가 끝난다', t.room._debug().stage === 'discard' && t.room._debug().turn === 0);
  t.room.discard(t.ids[0], t.seats[0].hand[0].id);
  t.room.discard(t.ids[0], t.seats[0].hand[0].id);
  check('다 버리면 다음 사람 차례', t.room._debug().turn === 1);
  t.room.dispose();
}

console.log('\n=== 4명 이상: 승패 ===');
{
  const t = table(4, ['sheriff', 'outlaw', 'renegade', 'outlaw']);
  t.seats[0].hp = 1;
  pass_(t);
  shoot(t, 1, 0);
  check('보안관이 죽으면 무법자의 승리', phaseOf(t) === 'result' && t.room._debug().result.winners.length === 2);
  t.room.dispose();
}
{
  const t = table(4, ['sheriff', 'outlaw', 'renegade', 'outlaw']);
  t.seats[1].hp = 1;
  t.seats[2].hp = 1;
  t.seats[3].hp = 1;
  const gatling = card('gatling');
  t.seats[0].hand.push(gatling);
  t.room.play(t.ids[0], gatling.id);
  for (let i = 1; i < 4; i += 1) t.room.respond(t.ids[i], null);
  check('무법자와 배신자가 모두 죽으면 보안관의 승리', phaseOf(t) === 'result' && t.room._debug().result.winners.join() === t.seats[0].nickname);
  t.room.dispose();
}

console.log('\n=== 캐릭터 ===');
{
  const t = table(4, ['sheriff', 'outlaw', 'renegade', 'outlaw']);
  t.seats[1].character = 'kit';
  pass_(t);
  const p = t.room._debug().pending;
  check('키트 칼슨은 3장을 보고 1장을 도로 놓는다', p && p.cards.length === 3 && t.room.choose(t.ids[1], p.cards[0].id) === null && t.seats[1].hand.length === 2);
  t.room.dispose();
}
{
  const t = table(4, ['sheriff', 'outlaw', 'renegade', 'outlaw']);
  t.seats[1].character = 'jesse';
  t.seats[2].hand.push(card('beer'));
  pass_(t);
  check('제시 존스는 남의 손에서 첫 장을 뽑을 수 있다', t.room.choose(t.ids[1], t.ids[2]) === null && t.seats[2].hand.length === 0 && t.seats[1].hand.length === 2);
  t.room.dispose();
}
{
  const t = table(4, ['sheriff', 'outlaw', 'renegade', 'outlaw']);
  t.seats[1].character = 'gringo';
  t.seats[0].hand.push(card('beer'));
  shoot(t, 0, 1);
  check('엘 그링고는 맞으면 쏜 사람의 카드를 가져온다', t.seats[1].hand.length === 1 && t.seats[0].hand.length === 0);
  t.room.dispose();
}
{
  const t = table(4, ['sheriff', 'outlaw', 'renegade', 'outlaw']);
  t.seats[0].character = 'janet';
  const missed = card('missed');
  t.seats[0].hand.push(missed);
  check('캘러미티 자넷은 빗나감!으로 쏠 수 있다', t.room.play(t.ids[0], missed.id, t.ids[1]) === null);
  t.room.dispose();
}
{
  const t = table(4, ['sheriff', 'outlaw', 'renegade', 'outlaw']);
  t.seats[0].character = 'sid';
  t.seats[0].hp = 2;
  const a = card('bang');
  const b = card('bang');
  t.seats[0].hand.push(a, b);
  check('시드 케첨은 카드 2장으로 회복한다', t.room.heal(t.ids[0], [a.id, b.id]) === null && t.seats[0].hp === 3);
  t.room.dispose();
}

console.log('\n=== 정보 숨기기·나가기·시간 ===');
{
  const t = table(4, ['sheriff', 'outlaw', 'renegade', 'outlaw']);
  const secret = card('beer');
  t.seats[2].hand.push(secret);
  const json = JSON.stringify(t.room.stateFor(t.ids[1]));
  check('남의 손패와 덱은 상태에 없다', !json.includes(`"${secret.id}"`) && !('deck' in t.room.stateFor(t.ids[1])));
  t.room.dispose();
}
{
  const t = table(4, ['sheriff', 'outlaw', 'renegade', 'outlaw']);
  const bang = card('bang');
  t.seats[0].hand.push(bang);
  t.room.play(t.ids[0], bang.id, t.ids[1]);
  t.room.leave(t.ids[1]);
  check('대응해야 할 사람이 나가면 게임이 이어진다', phaseOf(t) === 'playing' && !t.room._debug().pending && !t.seats[1].alive);
  t.room.leave(t.ids[0]);
  check('보안관이 나가면 게임이 끝난다', phaseOf(t) === 'result');
  t.room.dispose();
}
{
  // 판정을 기다리는 사람이 나가도 게임이 이어진다.
  const t = table(4, ['sheriff', 'outlaw', 'renegade', 'outlaw']);
  t.seats[1].equip.push(card('barrel'));
  const bang = card('bang');
  t.seats[0].hand.push(bang);
  t.room.play(t.ids[0], bang.id, t.ids[1]);
  t.room.leave(t.ids[1]);
  check('술통 판정 중에 나가도 게임이 이어진다', phaseOf(t) === 'playing' && !t.room._debug().pending && !t.seats[1].alive);
  t.room.dispose();
}
{
  // 럭키 듀크는 2장을 펼쳐 좋은 것을 고른다.
  const t = table(4, ['sheriff', 'outlaw', 'renegade', 'outlaw']);
  t.seats[1].character = 'lucky';
  t.seats[1].equip.push(card('barrel'));
  stack(t, card('bang', 'C', '4'), card('bang', 'H', '9'));
  const bang = card('bang');
  t.seats[0].hand.push(bang);
  t.room.play(t.ids[0], bang.id, t.ids[1]);
  check('럭키 듀크는 판정에서 2장을 펼친다고 알려 준다', t.room.stateFor(t.ids[1]).you.choice.count === 2);
  flip_(t);
  const shown = t.room.stateFor(t.ids[0]).flip;
  check('럭키 듀크는 2장 중 ♥을 골라 성공한다', shown.cards.length === 2 && shown.ok === true && shown.cards[shown.chosen].suit === '♥');
  t.room.dispose();
}
{
  // 시작 순서는 룰렛으로 정한다. 직전 판 첫 순서는 다음 판 첫 순서가 되지 못한다.
  let ok = true;
  const spread = new Set();
  let detail = '';
  for (let g = 0; g < 60 && ok; g += 1) {
    const n = 3 + (g % 5);
    const room = createBangRoom({ random: seeded(g * 131 + 7), turnTimeoutMs: 0, respondTimeoutMs: 0 });
    const ids = [];
    for (let i = 0; i < n; i += 1) { const j = room.join({ nickname: `P${i}` }); ids.push(j.playerId); room.setReady(j.playerId, true); }
    room.begin(ids[0]);
    const state = room.stateFor(ids[0]);
    const firstId = state.roulette && state.roulette.firstId;
    const d = room._debug();
    if (!state.roulette || state.roulette.order.length !== n || state.roulette.order[0].id !== firstId || d.seats[d.turn].id !== firstId) { ok = false; detail = `${n}명 룰렛 결과가 시작 차례와 다름`; }
    if (n > 3 && d.seats[d.turn].role !== 'sheriff') { ok = false; detail = `${n}명: 첫 순서가 보안관이 아님`; }
    spread.add(d.turn);
    // 보안관이 이기도록 나머지 적이 나가 한 판이 끝나면, 새로 들어온 사람과 다음 판을 시작한다(5명 판만 확인).
    if (n === 5) {
      for (const seat of d.seats.filter((x) => x.role === 'outlaw' || x.role === 'renegade')) room.leave(seat.id);
      if (room._debug().phase !== 'result') { ok = false; detail = '보안관이 이기지 않음'; }
      const stay = ids.filter((id) => d.seats.find((x) => x.id === id && (x.role === 'sheriff' || x.role === 'deputy')));
      for (let i = 0; i < 3; i += 1) stay.push(room.join({ nickname: `N${i}` }).playerId);
      for (const id of stay) room.setReady(id, true);
      room.begin(stay[0]);
      const next = room.stateFor(stay[0]).roulette;
      if (!next) { ok = false; detail = '다음 판이 시작되지 않음'; }
      else if (next.firstId === firstId) { ok = false; detail = '직전 첫 순서가 또 첫 순서'; }
    }
    room.dispose();
  }
  check('시작 순서는 룰렛으로 정하고 직전 첫 순서는 연속으로 첫 순서가 되지 않는다', ok && spread.size > 1, detail);
}
{
  // 시간 초과만으로 몇 바퀴가 돌아도 멈추지 않는다.
  const room = createBangRoom({ random: seeded(3), turnTimeoutMs: 5, respondTimeoutMs: 5, rouletteMs: 0 });
  const ids = [];
  for (let i = 0; i < 5; i += 1) { const j = room.join({ nickname: `P${i}` }); ids.push(j.playerId); room.setReady(j.playerId, true); }
  room.begin(ids[0]);
  setTimeout(() => {
    const d = room._debug();
    check('시간이 지나면 서버가 대신 진행한다', d.round > 2, `round ${d.round}`);
    room.dispose();
    fuzz();
  }, 600);
}

/** 아무 조작이나 마구 해도 80장이 그대로이고 게임이 끝까지 간다. */
function fuzz() {
  console.log('\n=== 무작위 진행 ===');
  let finished = 0;
  let broken = '';
  const games = 300;
  for (let g = 0; g < games && !broken; g += 1) {
    const rand = seeded(g * 997 + 5);
    const any = (list) => list[Math.floor(rand() * list.length)];
    const room = createBangRoom({ random: seeded(g * 31 + 1), turnTimeoutMs: 0, respondTimeoutMs: 0 });
    const n = 3 + (g % 5);
    const ids = [];
    for (let i = 0; i < n; i += 1) { const j = room.join({ nickname: `P${i}` }); ids.push(j.playerId); room.setReady(j.playerId, true); }
    room.begin(ids[0]);
    let steps = 0;
    for (; steps < 5000 && room._debug().phase === 'playing'; steps += 1) {
      const waiting = room.stateFor(ids[0]).waitingId;
      const state = room.stateFor(waiting);
      const you = state.you;
      let error = null;
      if (you.choice && you.choice.kind === 'flip') {
        error = room.flip(waiting);
      } else if (you.choice && you.choice.kind === 'respond') {
        error = room.respond(waiting, you.choice.cards.length && rand() < 0.7 ? any(you.choice.cards) : null);
      } else if (you.choice && you.choice.kind === 'store') {
        error = room.choose(waiting, any(you.choice.cards).id);
      } else if (you.choice) {
        const c = you.choice;
        error = room.choose(waiting, c.who === 'kit' ? any(c.cards).id : c.who === 'jesse' ? any(['deck', ...c.from.map((f) => f.id)]) : any(['deck', 'discard']));
      } else if (you.stage === 'discard') {
        error = room.discard(waiting, any(you.hand).id);
      } else {
        const usable = you.hand.filter((c) => c.use);
        if (you.canHeal && rand() < 0.2) error = room.heal(waiting, [you.hand[0].id, you.hand[1].id]);
        else if (usable.length && rand() < 0.8) {
          const c = any(usable);
          const target = c.use === 'target' ? any(c.targets) : undefined;
          let wanted;
          if (c.key === 'panic') wanted = 'hand';
          else if (c.key === 'catbalou') {
            const seat = state.seats.find((s) => s.id === target);
            wanted = any(seat.equip.filter((e) => e.key !== 'dynamite').map((e) => e.id));
          }
          error = room.play(waiting, c.id, target, wanted);
        } else error = room.endTurn(waiting);
      }
      if (error) { broken = `${n}명 ${g}번 판: ${error}`; break; }
      const d = room._debug();
      const held = d.seats.reduce((sum, s) => sum + s.hand.length + s.equip.length, 0);
      const open = d.pending && d.pending.cards ? d.pending.cards.length : 0;
      const total = d.deck.length + d.discard.length + held + open;
      if (total !== 80) { broken = `${n}명 ${g}번 판: 카드가 ${total}장`; break; }
    }
    if (room._debug().phase === 'result') finished += 1;
    else if (!broken) broken = `${n}명 ${g}번 판이 ${steps}번 안에 안 끝남`;
    room.dispose();
  }
  check(`무작위 ${games}판: 거절되는 조작 없이 80장을 지키며 모두 끝난다`, !broken && finished === games, broken);
  console.log(`\n${pass}개 통과, ${fail}개 실패`);
  process.exit(fail ? 1 : 0);
}
