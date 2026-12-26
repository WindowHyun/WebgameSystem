'use strict';

/**
 * 카트 레이싱의 트랙(web/kart-track.js)과 방 규칙(web/kart-room.js). 가짜 시계로 틱을 직접 돌린다.
 *
 * 실행: node test/kart-room-test.js
 */

const { TRACKS, LIMIT, poseAt, locate } = require('../web/kart-track');
const { createKartRoom, MAX_PLAYERS } = require('../web/kart-room');

let pass = 0;
let fail = 0;
function check(name, ok, detail) {
  if (ok) { pass += 1; console.log(`  PASS  ${name}`); }
  else { fail += 1; console.log(`  FAIL  ${name}${detail !== undefined ? `  (${detail})` : ''}`); }
}

/** 재현되는 무작위 수. */
function seeded(seed) { let s = seed; return () => { s = (s * 16807) % 2147483647; return (s - 1) / 2147483646; }; }

function setup(names, options = {}) {
  const { bots = false, track = 'meadow', ...rest } = options;
  let time = 1000000;
  const ticks = [];
  const room = createKartRoom({ manual: true, now: () => time, random: seeded(7), onTick: (t) => ticks.push(t), ...rest });
  const ids = names.map((nickname) => room.join({ nickname }).playerId);
  room.setBots(ids[0], bots);
  room.setTrack(ids[0], track);
  ids.forEach((id) => room.setReady(id, true));
  const debug = () => room._debug();
  const kart = (id) => debug().karts.find((k) => k.id === id);
  const step = (count = 1, each = () => {}) => { for (let i = 0; i < count; i += 1) { time += 100; each(i); debug().tick(); } };
  /** 중심선을 따라 speed로 한 틱만큼 달린 위치를 보낸다. */
  const drive = (id, speed = 30, lat = 0) => {
    const k = kart(id);
    const p = poseAt(debug().track, k.s + speed * 0.1, lat);
    room.move(id, { x: p.x, z: p.z, a: p.a, v: speed, slip: 0, flags: 0, fix: k.fix });
  };
  return { room, ids, ticks, debug, kart, step, drive, go: () => { const e = room.begin(ids[0]); step(41); return e; }, state: (i = 0) => room.stateFor(ids[i]) };
}

// ── 트랙 ──
for (const track of Object.values(TRACKS)) {
  const S = track.segments;
  const n = S.length;
  let radius = Infinity;
  let apart = Infinity;
  for (let i = 0; i < n; i += 1) {
    const [a, b] = [S[i], S[(i + 3) % n]];
    radius = Math.min(radius, (S[i].length * 3) / Math.acos(Math.min(1, a.dx * b.dx + a.dz * b.dz)));
    for (let j = 0; j < n; j += 1) {
      const between = Math.min((i - j + n) % n, (j - i + n) % n);
      if (between > 16) apart = Math.min(apart, Math.hypot(S[i].x - S[j].x, S[i].z - S[j].z));
    }
  }
  check(`${track.name}: 벽이 접히지 않을 만큼 완만하고 다른 구간과 겹치지 않는다`, radius > LIMIT + 3 && apart > LIMIT * 2 + 4, `반지름 ${radius.toFixed(1)}, 간격 ${apart.toFixed(1)}`);
  let worst = 0;
  for (let s = 0; s < track.length; s += 3) for (const lat of [-6, 0, 6]) {
    const p = poseAt(track, s, lat);
    const back = locate(track, p.x, p.z, s);
    worst = Math.max(worst, Math.abs(back.lat - lat));
  }
  check(`${track.name}: 거리 → 좌표 → 거리로 되돌아온다`, worst < 1.2, worst.toFixed(2));
}

// ── 시작 ──
{
  const t = setup(['가']);
  check('준비한 사람 혼자서도 시작한다', t.go() === null && t.state().phase === 'playing' && t.debug().karts.length === 1);
  check('경주 중에는 트랙·준비를 바꿀 수 없다', !!t.room.setTrack(t.ids[0], 'snow') && !!t.room.setReady(t.ids[0], true));
  check('없는 트랙은 고를 수 없다', !!setup(['가']).room.setTrack('x', '__proto__'));
}
{
  const t = setup(['가', '나'], { bots: true });
  t.go();
  check('컴퓨터 카트가 4대까지 채운다', t.debug().karts.length === 4 && t.debug().karts.filter((k) => k.bot).length === 2);
  const many = setup(['1', '2', '3', '4', '5', '6', '7']);
  check(`${MAX_PLAYERS}명이 넘으면 시작하지 않는다`, /6명까지/.test(many.room.begin(many.ids[0])));
}

{
  const t = setup(['가', '나']);
  check('캐릭터는 겹치지 않게 받고 대기 중에 바꿀 수 있다', t.state().players[0].look !== t.state().players[1].look && t.room.setLook(t.ids[0], 5) === null
    && t.state().players[0].look === 5 && !!t.room.setLook(t.ids[0], 6));
}

// ── 움직임 확인 ──
{
  const t = setup(['가']);
  t.room.begin(t.ids[0]);
  t.step(10);
  const before = t.kart(t.ids[0]).s;
  t.step(20, () => t.drive(t.ids[0]));
  check('카운트다운 중에는 출발할 수 없다', t.kart(t.ids[0]).s - before <= 1 && t.kart(t.ids[0]).fix > 0);
  t.step(20);
  t.step(20, () => t.drive(t.ids[0]));
  const k = t.kart(t.ids[0]);
  check('출발한 뒤에는 보낸 위치대로 나아간다', k.s - before > 55, (k.s - before).toFixed(1));
  const fix = k.fix;
  const far = poseAt(t.debug().track, k.s + 100);
  t.room.move(k.id, { ...far, v: 30, slip: 0, flags: 0, fix });
  check('순간이동은 받지 않고 되돌린다', k.fix === fix + 1 && t.ticks.length > 0);
  const s = k.s;
  t.room.move(k.id, { ...poseAt(t.debug().track, k.s + 2), v: 30, slip: 0, flags: 0, fix });
  check('되돌림을 아직 모르는 화면이 보낸 위치는 버린다', k.s === s);
  t.step(20);
  t.room.move(k.id, { ...poseAt(t.debug().track, k.s, LIMIT + 8), v: 30, slip: 0, flags: 0, fix: k.fix });
  check('벽 밖으로는 나갈 수 없다', k.fix === fix + 2 && Math.abs(k.lat) <= LIMIT);
}

// ── 완주·순위 ──
for (const id of Object.keys(TRACKS)) {
  const t = setup(['가', '나'], { track: id });
  t.go();
  let guard = 0;
  while (t.state().phase === 'playing' && guard < 3000) { t.step(1, () => { t.drive(t.ids[0], 30); t.drive(t.ids[1], 27); }); guard += 1; }
  const { result } = t.state();
  check(`${TRACKS[id].name}: 세 바퀴를 먼저 돈 사람이 1위이고 기록이 남는다`, !!result && result.ranking[0].nickname === '가' && result.ranking[1].nickname === '나'
    && Math.abs(result.ranking[0].time / 1000 - TRACKS[id].length * 3 / 30) < 4 && result.ranking[0].bestLap > 0, result && JSON.stringify(result.ranking));
  check(`${TRACKS[id].name}: 끝나면 자동으로 다음 경주가 준비된다`, t.state().you.ready && t.state().canStart);
}
{
  const t = setup(['가', '나']);
  t.go();
  t.step(20, () => { t.drive(t.ids[0], -30); });
  check('거꾸로 출발선을 넘어도 바퀴가 늘지 않는다', t.kart(t.ids[0]).lap === 0 && t.kart(t.ids[0]).s < -40);
  let guard = 0;
  while (t.state().phase === 'playing' && guard < 3000) { t.step(1, () => t.drive(t.ids[0], 40)); guard += 1; }
  check('첫 사람이 완주하고 30초가 지나면 완주 못 한 사람이 있어도 끝난다', t.state().result && t.state().result.ranking[1].time === null);
}
{
  const t = setup(['가'], { bots: true });
  t.go();
  t.step(3000);
  const bots = t.debug().karts.filter((k) => k.bot);
  const lap = TRACKS.meadow.length / 30;
  check('컴퓨터 카트는 스스로 완주한다', bots.length === 3 && bots.every((k) => k.finishedAt !== null), bots.map((k) => k.finishedAt));
  check('컴퓨터 카트의 빠르기는 사람이 이길 만하다', bots.every((k) => k.finishedAt / 1000 > lap * 3 * 1.02 && k.finishedAt / 1000 < lap * 3 * 1.6), bots.map((k) => (k.finishedAt / 1000).toFixed(1)).join());
  check('사람이 완주하지 않으면 경주가 끝나지 않고 기다린다(최대 6분)', t.state().phase === 'playing');
  t.step(700);
  check('6분이 지나면 끝난다', t.state().phase === 'result');
}

// ── 아이템 ──
{
  const t = setup(['가', '나']);
  t.go();
  const [a, b] = t.ids;
  let guard = 0;
  while (!t.kart(a).items.length && guard < 200) { t.step(1, () => t.drive(a, 30, 1.5)); guard += 1; }
  check('상자를 지나가면 아이템이 생기고 상자는 잠깐 사라진다', !!t.kart(a).items.length && t.ticks[t.ticks.length - 1].gone.length === 1);
  t.step(45, (i) => { if (i < 5) t.drive(a, 30, 1.5); }); // 그 자리에 서 있으면 다시 얻으므로 조금 비켜난다
  check('상자는 4초 뒤 다시 나타난다', t.ticks[t.ticks.length - 1].gone.length === 0);

  t.kart(a).items = ['banana'];
  t.room.use(a);
  const banana = t.debug().bananas[0];
  check('바나나는 뒤에 놓이고 아이템은 사라진다', !!banana && t.kart(a).items.length === 0);
  t.step(5);
  check('방금 놓은 사람은 자기 바나나에 바로 미끄러지지 않는다', t.kart(a).hits === 0);
  while (t.kart(b).hits === 0 && guard < 600) { t.step(1, () => t.drive(b, 30, 1.5)); guard += 1; }
  check('뒤따라오던 사람이 바나나를 밟으면 미끄러지고 바나나는 사라진다', t.kart(b).hits === 1 && t.debug().bananas.length === 0);

  t.step(40);
  t.kart(b).items = ['missile'];
  const before = t.kart(a).hits;
  t.room.use(b);
  t.step(40);
  check('미사일은 바로 앞 카트를 맞힌다', t.kart(a).hits === before + 1 && t.debug().missiles.length === 0);
  t.step(40);
  t.kart(a).items = ['shield'];
  t.room.use(a);
  t.kart(b).items = ['missile'];
  t.room.use(b);
  t.step(20);
  check('방패는 한 번 막아 준다', t.kart(a).hits === before + 1 && t.ticks.some((k) => k.e.some((e) => e.k === 'block')));
  t.step(50);
  t.kart(b).items = ['boost', 'bomb'];
  t.room.swap(b);
  check('두 아이템의 순서를 바꿀 수 있다', t.kart(b).items.join() === 'bomb,boost');
  t.room.use(b);
  check('아이템은 두 개까지 들고 먼저 얻은 것부터 쓴다', t.kart(b).items.join() === 'boost' && t.debug().bombs.length === 1);
  const wet = t.kart(a).hits;
  t.step(15, () => t.drive(a, 27, 1.5));
  check('물폭탄은 앞 카트 자리에 떨어져 가둔다', t.kart(a).hits === wet + 1 && t.debug().bombs.length === 0);
  t.room.nitro(b);
  t.room.nitro(b);
  check('드리프트 게이지로 부스터를 얻되 연달아 얻을 수는 없고 두 칸을 넘지 않는다', t.kart(b).items.join() === 'boost,boost');
  t.room.use(b);
  t.room.nitro(b);
  check('2초 안에는 게이지 부스터를 또 얻지 못한다', t.kart(b).items.length === 1);
  check('아이템이 없을 때 눌러도 아무 일 없다', t.room.use(a) === null && t.debug().missiles.length === 0);
}

// ── 부딪힘 ──
{
  const t = setup(['가', '나'], { bots: true });
  t.go();
  const [a, b] = t.ids;
  const bot = t.debug().karts.find((k) => k.bot);
  const wall = t.kart(a);
  Object.assign(wall, { s: 40, lat: 0, v: 0, ...poseAt(t.debug().track, 40, 0) });
  t.debug().karts.filter((k) => k.bot).forEach((k) => { k.s = k === bot ? 36.5 : -200; k.lat = 0; k.v = 25; k.aim = 0; k.aimUntil = 1e9; });
  let through = 0;
  const apart = () => t.debug().karts.forEach((k) => { if (k !== wall && Math.abs(k.s - wall.s) < 2 && Math.abs(k.lat - wall.lat) < 1.2) through += 1; });
  t.step(1, () => {}); apart();
  check('컴퓨터 카트가 서 있는 사람을 뚫고 지나가지 않는다', bot.s <= wall.s - 2.3 && bot.v < 10, `${bot.s.toFixed(1)} / ${bot.v.toFixed(1)}`);
  const pushed = t.ticks[t.ticks.length - 1].e.find((e) => e.k === 'bump');
  check('뒤에서 받힌 사람은 앞으로 밀린다', !!pushed && t.debug().karts[pushed.i] === wall && pushed.z > 5, JSON.stringify(pushed));
  t.step(30, apart);
  check('막히면 옆으로 비켜 지나간다', through === 0 && bot.s > wall.s + 5, `겹침 ${through}, ${bot.s.toFixed(1)}`);

  const [s, v] = [t.kart(b).s, bot.v];
  bot.s = s + 2; bot.lat = t.kart(b).lat;
  t.step(1);
  Object.assign(bot, { s: t.kart(b).s + 2.6, lat: t.kart(b).lat });
  Object.assign(bot, poseAt(t.debug().track, bot.s, bot.lat));
  const hitBot = { ...poseAt(t.debug().track, t.kart(b).s, t.kart(b).lat), v: 10, slip: 0, flags: 0, fix: t.kart(b).fix };
  const before = bot.v;
  t.room.move(b, { ...hitBot, bump: [t.debug().karts.indexOf(bot), Math.sin(hitBot.a) * 8, Math.cos(hitBot.a) * 8] });
  check('사람이 뒤에서 받으면 컴퓨터 카트가 앞으로 밀린다', bot.v > before + 5, `${v.toFixed(1)}, ${before.toFixed(1)} → ${bot.v.toFixed(1)}`);

  t.step(5);
  const near = { ...poseAt(t.debug().track, t.kart(b).s + 1, t.kart(b).lat), v: 5, slip: 0, flags: 0, fix: wall.fix };
  Object.assign(wall, { s: t.kart(b).s + 1, x: near.x, z: near.z });
  t.room.move(a, { ...near, bump: [t.debug().karts.indexOf(t.kart(b)), 90, 0] });
  t.step(1);
  const event = t.ticks[t.ticks.length - 1].e.find((e) => e.k === 'bump');
  check('사람끼리 부딪히면 상대 화면에 알리고, 지나친 힘은 줄인다', !!event && event.i === t.debug().karts.indexOf(t.kart(b)) && Math.hypot(event.x, event.z) <= 16.01, JSON.stringify(event));
  t.step(5);
  t.room.move(a, { ...near, fix: wall.fix, bump: [99, 5, 5] });
  t.step(1);
  check('없는 카트를 들이받았다는 말은 버린다', !t.ticks[t.ticks.length - 1].e.some((e) => e.k === 'bump'));
}

// ── 경고·위치 시각 ──
{
  const t = setup(['가', '나']);
  t.go();
  const [a, b] = t.ids;
  t.step(20, () => t.drive(a, 30, 0));
  t.kart(b).items = ['missile', 'bomb'];
  t.room.use(b);
  t.room.use(b);
  t.step(1);
  const tick = t.ticks[t.ticks.length - 1];
  const target = t.debug().karts.indexOf(t.kart(a));
  check('미사일과 물폭탄이 누구를 노리는지 알려 준다', tick.m[0][4] === target && tick.w[0][5] === target);
  const k = t.kart(a);
  const { clock } = t.debug();
  t.room.move(a, { x: k.x, z: k.z, a: k.a, v: 0, slip: 0, flags: 0, fix: k.fix, t: clock - 60 });
  t.step(1);
  check('위치가 얼마나 묵었는지 같이 보낸다', t.ticks[t.ticks.length - 1].k[target][12] === 160, t.ticks[t.ticks.length - 1].k[target][12]);
  t.room.move(a, { x: k.x, z: k.z, a: k.a, v: 0, slip: 0, flags: 0, fix: k.fix, t: clock + 99999 });
  t.step(1);
  check('앞선 시각을 보내도 지금으로 본다', t.ticks[t.ticks.length - 1].k[target][12] === 100);
}

// ── 1등을 한 뒤 ──
{
  const t = setup(['가'], { bots: true });
  t.go();
  const me = t.kart(t.ids[0]);
  t.debug().karts.forEach((k) => { if (k.bot) k.s = TRACKS.meadow.length * 3 - 150 * (1 + k.slot * 3); });
  me.s = TRACKS.meadow.length * 3 - 3; me.lap = 2; Object.assign(me, poseAt(TRACKS.meadow, me.s));
  t.step(2, () => t.drive(t.ids[0], 30));
  t.step(40);
  check('사람이 1위로 들어와도 컴퓨터 카트를 기다린다', me.finishedAt !== null && t.state().phase === 'playing');
  t.step(65);
  const { result } = t.state();
  check('10초가 지나면 끝나고, 못 들어온 컴퓨터 카트에는 예상 기록을 적는다', !!result && result.ranking.every((r) => r.time > 0) && result.ranking.some((r) => r.about) && !result.ranking[0].about
    && result.ranking.every((r, i, all) => !i || r.time >= all[i - 1].time), result && JSON.stringify(result.ranking));
  check('결과 문구의 조사가 맞다', /님이 1위로/.test(result.message));
  const bots = setup(['가'], { bots: true });
  bots.go();
  bots.debug().karts.forEach((k) => { if (k.bot) k.finishedAt = 1 + k.slot; });
  const slow = bots.kart(bots.ids[0]);
  slow.s = TRACKS.meadow.length * 3 - 3; slow.lap = 2; Object.assign(slow, poseAt(TRACKS.meadow, slow.s));
  bots.step(2, () => bots.drive(bots.ids[0], 30));
  bots.step(30);
  check('모두 들어왔으면 곧 끝나고, 컴퓨터가 이기면 "봇이"라고 쓴다', bots.state().phase === 'result' && /봇이 1위로/.test(bots.state().result.message), bots.state().result && bots.state().result.message);
}

// ── 화면 가림·끊김 ──
{
  const t = setup(['가', '나']);
  t.go();
  t.step(10);
  const clock = t.debug().clock;
  t.room.setCovered(t.ids[1], true);
  t.step(30);
  check('한 명이라도 화면을 가리면 경주가 멈춘다', t.debug().clock === clock && t.ticks[t.ticks.length - 1].paused);
  t.room.setCovered(t.ids[1], false);
  t.step(20);
  check('돌아오면 3초를 세고', t.debug().clock === clock && t.debug().hold > 0);
  t.step(20);
  check('다시 달린다', t.debug().clock > clock);
  t.room.setCovered(t.ids[1], true);
  t.step(1900);
  check('멈춤은 합쳐서 3분까지만 기다린다', !t.debug().paused && t.debug().clock > clock + 1000);
}
{
  const t = setup(['가', '나']);
  t.go();
  const { token } = t.debug().players[1];
  t.room.disconnect(t.ids[1]);
  check('끊겨도 유예 동안 자리가 남고 같은 토큰으로 돌아온다', t.state().karts.length === 2 && t.room.join({ nickname: '나', token }).restored && t.room.stateFor(t.ids[1]).you.inGame);
  t.room.leave(t.ids[1]);
  check('나간 사람은 경주에서 빠지고 남은 사람은 계속 달린다', t.state().phase === 'playing' && t.state().karts[t.debug().karts.findIndex((k) => k.id === t.ids[1])].left);
  t.room.leave(t.ids[0]);
  check('모두 나가면 방이 처음으로 돌아간다', t.room.status().phase === 'lobby' && t.room.status().playerCount === 0);
}

console.log(`\n결과: ${pass} 통과, ${fail} 실패`);
process.exit(fail ? 1 : 0);
