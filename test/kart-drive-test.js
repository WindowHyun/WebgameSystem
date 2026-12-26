'use strict';

/**
 * 카트 레이싱의 운전 계산(public/kart-drive.js)을 브라우저 없이 돌려 본다.
 *
 *   - 드리프트의 손맛: 꺾는 방향으로 각도를 조절하고, 짧게 끌어도 순간 부스터가 나오고, 반대쪽으로 이어진다.
 *   - 보람: 가상 운전자로 모든 트랙을 달려, 드리프트하면 핸들만 쓸 때보다 빠르고 부스터가 늘 켜져 있지는 않은지 본다.
 *     KART_TABLE=1 을 주면 기록 표를 보여 준다(값을 조정할 때 쓴다).
 *   - 부딪힘: 뚫고 지나가지 않고 튕긴다.
 *
 * 실행: node test/kart-drive-test.js
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const { pathToFileURL } = require('url');
const { TRACKS, HALF, LIMIT, PAD_RADIUS, poseAt, locate, gap } = require('../web/kart-track');

let pass = 0;
let fail = 0;
function check(name, ok, detail) {
  if (ok) { pass += 1; console.log(`  PASS  ${name}`); }
  else { fail += 1; console.log(`  FAIL  ${name}${detail !== undefined ? `  (${detail})` : ''}`); }
}

(async () => {
  // 화면용 모듈(ES module)이라 .mjs로 복사해 불러온다(package.json은 CommonJS다).
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'kart-drive-'));
  const copy = path.join(folder, 'kart-drive.mjs');
  fs.copyFileSync(path.join(__dirname, '../public/kart-drive.js'), copy);
  const D = await import(pathToFileURL(copy).href);
  fs.rmSync(folder, { recursive: true, force: true });
  const DT = 1 / 100;
  const deg = (rad) => rad * 180 / Math.PI;

  // ── 넓은 빈터에서 손맛 보기 ──
  const line = Array.from({ length: 101 }, (_, i) => [0, i * 100 - 5000]);
  const field = { segments: D.makeSegments([...line, ...line.map(([, z]) => [-50000, -z])]), half: 9000, limit: 9000, pads: [], padRadius: 1 };
  /** 최고 속도로 곧게 달리다가 script(t)의 키를 누른다. */
  function play(seconds, script, start = {}) {
    const me = Object.assign(D.createDriver(), { v: D.TOP, ...start });
    const log = [];
    for (let t = 0; t < seconds; t += DT) {
      const events = D.drive(me, { steer: 0, gas: true, brake: false, drift: false, ...script(t) }, field, DT);
      log.push({ t, x: me.x, m: me.m, slip: D.turnTo(me.m, me.a), drift: me.drift, events });
    }
    return { me, log, turned: deg(me.m), widest: Math.max(...log.map((e) => Math.abs(e.slip))), snap: log.some((e) => e.events.includes('snap')) };
  }
  const grip = play(1, () => ({ steer: 1 }));
  const deep = play(1, () => ({ steer: 1, drift: true }));
  const loose = play(1, (t) => ({ steer: t < 0.15 ? 1 : 0, drift: true }));
  const counter = play(1, (t) => ({ steer: t < 0.35 ? 1 : -1, drift: true }));
  check('드리프트는 핸들만 꺾을 때보다 훨씬 많이 돈다', deep.turned > grip.turned * 1.6, `${deep.turned.toFixed(0)}° / ${grip.turned.toFixed(0)}°`);
  // 옆 차선(3.5m)으로 옮기는 시간. 0.7초를 넘기면 좌우로 굼뜨게 느껴진다.
  const lane = (v) => play(1.5, () => ({ steer: 1 }), { v }).log.find((e) => e.x > 3.5);
  check('최고 속도에서도 좌우로 재빨리 움직인다', lane(D.TOP).t < 0.7 && lane(D.BOOST_TOP).t < 0.7, `${lane(D.TOP).t.toFixed(2)}초 / 부스터 ${lane(D.BOOST_TOP).t.toFixed(2)}초`);
  const flick = play(1, (t) => ({ steer: t < 0.35 ? 1 : t < 0.7 ? -1 : 0 }));
  check('차선만 바꿀 때는 느려지지 않고, 핸들만으로 길게 돌면 느려진다', flick.me.v > D.TOP * 0.95 && play(2, () => ({ steer: 1 })).me.v < D.TOP * 0.85, `${flick.me.v.toFixed(1)} / ${play(2, () => ({ steer: 1 })).me.v.toFixed(1)}`);
  check('손을 떼면 얕게, 꺾고 있으면 깊게 돈다', deep.turned > loose.turned * 1.5 && loose.turned > 15, `${deep.turned.toFixed(0)}° / ${loose.turned.toFixed(0)}°`);
  check('반대로 꺾으면 각도가 닫혀 드리프트가 끝난다', counter.log.some((e) => e.t > 0.4 && e.drift === 0) && counter.turned < deep.turned * 0.8, `${counter.turned.toFixed(0)}° / ${deep.turned.toFixed(0)}°, 끝난 때 ${(counter.log.find((e) => e.t > 0.4 && e.drift === 0) || {}).t}`);
  const chain = play(2, (t) => ({ steer: t < 0.6 ? 1 : -1, drift: true }));
  check('Shift를 누른 채 반대로 꺾으면 반대쪽 드리프트로 이어진다', chain.log.some((e) => e.drift === 1) && chain.log[chain.log.length - 1].drift === -1);
  const tap = play(1, (t) => ({ steer: t < 0.5 ? 1 : 0, drift: t < 0.18 }));
  check('Shift를 짧게 톡 쳐도 끌리고 순간 부스터 기회가 온다', tap.snap && tap.widest > 0.25, tap.widest.toFixed(2));
  check('순간 부스터는 한 번 쓰면 바로 또 얻지 못한다', (() => {
    let snaps = 0;
    const me = Object.assign(D.createDriver(), { v: D.TOP });
    for (let t = 0; t < 6; t += DT) { const on = t % 0.45 < 0.2; if (D.drive(me, { steer: 1, gas: true, brake: false, drift: on }, field, DT).includes('snap') && D.useSnap(me)) snaps += 1; }
    return snaps >= 2 && snaps <= 5;
  })());
  check('똑바로 달리며 Shift만 눌러서는 드리프트가 되지 않는다', play(1, () => ({ drift: true })).widest === 0);
  check('출발 부스터는 출발 1~2초 전에 눌러야 한다', D.startWindow(1500) && D.startWindow(1000) && D.startWindow(2000) && !D.startWindow(2600) && !D.startWindow(500));

  // ── 부딪힘 ──
  {
    const me = Object.assign(D.createDriver(), { v: 30 });
    const wall = { x: 0, z: 12, a: 0, v: 0 };
    let force = null;
    let deepest = 0;
    for (let t = 0; t < 1; t += DT) {
      D.drive(me, { steer: 0, gas: true, brake: false, drift: false }, field, DT);
      const now = D.collide(me, wall, DT);
      if (now && (!force || now.z > force.z)) force = now;
      if (Math.abs(me.x) < 1.2) deepest = Math.max(deepest, me.z - wall.z + 2.4);
    }
    check('서 있는 카트를 들이받으면 뚫지 못하고 멈칫하며, 상대는 앞으로 밀릴 힘을 받는다', deepest < 1 && me.z < wall.z && force.z > 5, `${deepest.toFixed(2)}m, 힘 ${force.z.toFixed(1)}`);
    const side = Object.assign(D.createDriver(), { v: 30, x: 1.2, z: 0 });
    const other = { x: 0, z: 0, a: 0, v: 30 };
    for (let t = 0; t < 0.5; t += DT) { D.drive(side, { steer: 0, gas: true, brake: false, drift: false }, field, DT); other.z += 30 * DT; D.collide(side, other, DT); }
    check('나란히 겹치면 옆으로 비켜난다', side.x > 1.5 && side.v > 25, side.x.toFixed(2));
    const pushed = Object.assign(D.createDriver(), { v: 0 });
    D.shove(pushed, 6, 8);
    D.drive(pushed, { steer: 0, gas: false, brake: false, drift: false }, field, DT);
    check('받은 힘만큼 앞과 옆으로 밀려난다', pushed.v > 7 && pushed.x > 0);
  }

  // ── 가상 운전자로 모든 트랙 돌기 ──
  /** style: 'hold' 핸들만 · 'brake' 굽이 앞에서 줄이기 · 'drift' 드리프트와 부스터 */
  function race(t, style, look, per, enter = 0) {
    const segments = D.makeSegments(t.points);
    const n = segments.length;
    const track = { segments, half: HALF, limit: LIMIT, pads: t.pads.map((p) => [p.x, p.z]), padRadius: PAD_RADIUS };
    const from = poseAt(t, 0);
    const me = Object.assign(D.createDriver(), { x: from.x, z: from.z, a: from.a, m: from.a });
    const heading = (i) => Math.atan2(segments[i % n].dx, segments[i % n].dz);
    let [s, near, time, boosted, tick] = [0, 0, 0, 0, 0];
    let [steer, shift, brake] = [0, false, false];
    while (s < t.length * 3 && time < 300) {
      if (tick % 4 === 0) {
        const h = me.hint || 0;
        const far = look + me.v / per;
        const g = segments[(h + Math.floor(far)) % n];
        const want = Math.atan2(g.x + g.dx * g.length * (far % 1) - me.x, g.z + g.dz * g.length * (far % 1) - me.z);
        const path = D.turnTo(me.m, want);
        const turn = path * 0.6 + D.turnTo(me.a, want) * 0.4;
        steer = turn > 0.05 ? 1 : turn < -0.05 ? -1 : 0;
        if (style === 'brake') brake = [1, 2, 3, 4, 5, 6].some((k) => {
          const radius = 12 / Math.max(0.01, Math.abs(D.turnTo(heading(h + k), heading(h + k + 3)))) + 4;
          const ok = [30, 28, 26, 24, 22, 20, 18].find((v) => v / D.gripTurn(v) <= radius) || 18;
          return me.v > Math.sqrt(ok * ok + 60 * Math.max(0, k * 4 - 6)) + 0.5;
        });
        if (style === 'drift') {
          // 굽이가 다가오면 그쪽으로 꺾으며 미리 드리프트에 들어가고, 갈 방향이 맞으면 푼다.
          const bend = D.turnTo(me.m, heading(h + Math.round(1 + me.v / 6)));
          if (!shift && Math.abs(bend) > enter && path * bend > 0 && Math.abs(path) > 0.08) { shift = true; steer = Math.sign(bend); }
          else if (shift && (Math.abs(path) < 0.06 || path * D.turnTo(me.m, me.a) < 0)) shift = false;
          D.useSnap(me);
          if (me.gauge >= 1 && me.boost <= 0) { me.gauge = 0; D.boost(me, D.ITEM_BOOST); }
        }
      }
      tick += 1;
      D.drive(me, { steer, gas: !brake, brake, drift: shift }, track, DT);
      const at = locate(t, me.x, me.z, near);
      s += gap(t, at.s, near);
      near = at.s;
      time += DT;
      if (me.boost > 0) boosted += DT;
    }
    return { time, boosted: boosted / time };
  }
  const best = (t, style) => [1.6, 2.2, 3].flatMap((look) => [7, 9, 12].flatMap((per) => (style === 'drift' ? [0.3, 0.45, 0.6] : [0]).map((enter) => race(t, style, look, per, enter)))).sort((a, b) => a.time - b.time)[0];
  for (const t of Object.values(TRACKS)) {
    const [hold, brake, drift] = ['hold', 'brake', 'drift'].map((style) => best(t, style));
    if (process.env.KART_TABLE) console.log(`        ${t.name}: 핸들만 ${hold.time.toFixed(1)}초 · 감속 ${brake.time.toFixed(1)}초 · 드리프트 ${drift.time.toFixed(1)}초(부스터 ${(drift.boosted * 100).toFixed(0)}%)`);
    const plain = Math.min(hold.time, brake.time);
    check(`${t.name}: 드리프트로 달리면 핸들만 쓸 때보다 4% 넘게 빠르다`, drift.time < plain * 0.96, `${drift.time.toFixed(1)} / ${plain.toFixed(1)}`);
    check(`${t.name}: 부스터가 늘 켜져 있지는 않다`, drift.boosted < 0.52, drift.boosted.toFixed(2));
  }

  console.log(`\n결과: ${pass} 통과, ${fail} 실패`);
  process.exit(fail ? 1 : 0);
})();
