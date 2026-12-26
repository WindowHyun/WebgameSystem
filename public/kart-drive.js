/**
 * 카트 레이싱의 운전 계산. 화면(kart.js)과 시험(test/kart-drive-test.js)이 같이 쓴다.
 * 그리기·소리·통신은 모르고, 일어난 일은 이름으로 돌려준다('boost'·'snap'·'wall'·'dust'·'gauge').
 *
 * 방향 각도는 (sin a, cos a)가 앞이고 왼쪽으로 돌면 커진다.
 * me.a는 카트 머리가 보는 쪽, me.m은 실제로 나아가는 쪽이다. 드리프트하면 둘이 벌어진다(미끄러진다).
 */
export const TOP = 30;
export const BOOST_TOP = 41;
export const SNAP_TOP = 35;      // 순간 부스터
export const ITEM_BOOST = 2.2;   // 부스터 아이템(초)
export const START_BOOST = 1.6;  // 출발 부스터(초)
const PAD_BOOST = 0.8;
const SNAP_BOOST = 0.5;
const SNAP_REST = 1.2;           // 순간 부스터를 다시 얻기까지(짧은 드리프트를 연타해도 끊이지 않게 되지는 않는다)
const GAUGE_RATE = 0.65;         // 1초 동안 크게 미끄러지면 차는 양
const GRIP = 13;                 // 몸이 머리를 따라가는 빠르기. 클수록 핸들에 바로 반응한다
const KART_WIDTH = 1.6;
const KART_LENGTH = 2.4;

export const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
export const turnTo = (from, to) => Math.atan2(Math.sin(to - from), Math.cos(to - from));

/** 출발까지 남은 시간(ms)이 이 안일 때 가속을 눌러 출발까지 누르고 있으면 출발 부스터. 화면에 "2"가 떠 있는 동안이다. */
export const startWindow = (left) => left >= 900 && left <= 2100;

/** 핸들만 끝까지 꺾었을 때 도는 빠르기(라디안/초). 빠를수록 덜 꺾인다. */
export const gripTurn = (v) => 1.8 * clamp(v / 9, -1, 1) * (1 - 0.45 * Math.min(1.15, (v / TOP) ** 2));
/** 핸들을 계속 꺾고 있으면(held, 한쪽 끝까지 오래면 ±1) 바퀴가 끌려 느려지는 비율. 잠깐 꺾는 차선 바꾸기는 느려지지 않는다. */
const scrub = (held) => 0.36 * clamp((Math.abs(held) - 0.5) / 0.5, 0, 1);

export function createDriver() {
  return {
    x: 0, z: 0, v: 0, a: 0, m: 0,
    st: 0,                 // 핸들(-1~1). 키를 눌러도 조금 늦게 따라온다
    held: 0,               // 핸들을 한쪽으로 얼마나 오래 꺾고 있었나(-1~1). 좌우로 번갈아 치면 0 근처다
    kx: 0, kz: 0,          // 부딪혀 밀려나는 속도
    grip: GRIP, drift: 0, driftFor: 0, peak: 0, rest: 0, gauge: 0,
    snap: 0, snapRest: 0,  // 남은 순간 부스터 기회(초), 다시 얻기까지(초)
    boost: 0, top: BOOST_TOP, spin: 0, wrong: 0, auto: false, hint: null, off: false,
  };
}

/** 점 목록을 구간으로. 서버(web/kart-track.js)의 구간과 같은 모양이다. */
export function makeSegments(points) {
  let total = 0;
  return points.map((p, i) => {
    const q = points[(i + 1) % points.length];
    const length = Math.hypot(q[0] - p[0], q[1] - p[1]);
    const seg = { x: p[0], z: p[1], dx: (q[0] - p[0]) / length, dz: (q[1] - p[1]) / length, length, s: total };
    total += length;
    return seg;
  });
}

/** (x, z)에서 가장 가까운 중심선. hint(구간 번호) 둘레에서만 찾고, 없으면 전체에서 찾는다. */
export function locate(segments, x, z, hint) {
  const n = segments.length;
  const span = hint === null ? Math.floor(n / 2) : 12;
  let best = null;
  for (let k = -span; k <= span; k += 1) {
    const i = ((hint || 0) + k + n) % n;
    const seg = segments[i];
    const px = x - seg.x;
    const pz = z - seg.z;
    const along = clamp(px * seg.dx + pz * seg.dz, 0, seg.length);
    const ox = px - seg.dx * along;
    const oz = pz - seg.dz * along;
    const distance = Math.hypot(ox, oz);
    if (!best || distance < best.distance) best = { index: i, seg, along, distance, lat: ox * -seg.dz + oz * seg.dx < 0 ? -distance : distance, ox, oz };
  }
  return best;
}

export function boost(me, seconds, top = BOOST_TOP) {
  if (top >= me.top || me.boost <= 0) me.top = top;
  me.boost = Math.max(me.boost, seconds);
}

/** 드리프트 직후 ↑를 새로 눌렀을 때. 순간 부스터를 썼으면 true. */
export function useSnap(me) {
  if (me.snap <= 0 || me.spin > 0 || me.auto) return false;
  boost(me, SNAP_BOOST, SNAP_TOP);
  me.snap = 0;
  me.snapRest = SNAP_REST;
  return true;
}

function endDrift(me, events) {
  if (me.driftFor > 0.12 && me.peak > 0.25 && me.spin <= 0 && me.snapRest <= 0) { me.snap = 0.7; events.push('snap'); }
  me.drift = 0;
  me.rest = 0.12;
}

/**
 * dt초만큼 달린다.
 * keys: { steer: -1~1(왼쪽이 +), gas, brake, drift }
 * track: { segments, half, limit, pads: [[x, z]], padRadius }
 */
export function drive(me, keys, track, dt) {
  const events = [];
  const { segments } = track;
  let { steer, gas, brake, drift: wantDrift } = keys;
  const spot = locate(segments, me.x, me.z, me.hint);
  me.hint = spot.index;
  if (me.auto) { // 완주한 뒤에는 알아서 길을 따라가다 선다
    const ahead = segments[(spot.index + 4) % segments.length];
    steer = clamp(turnTo(me.a, Math.atan2(ahead.x - me.x, ahead.z - me.z)) * 2.5, -1, 1);
    gas = false; brake = false; wantDrift = false;
  }
  me.st += (steer - me.st) * Math.min(1, dt * 18);
  me.held += ((me.drift || me.spin > 0 ? 0 : me.st) - me.held) * Math.min(1, dt * 2);
  for (const key of ['boost', 'spin', 'snap', 'snapRest', 'rest']) me[key] = Math.max(0, me[key] - dt);
  me.off = Math.abs(spot.lat) > track.half + 0.6;
  let slip = turnTo(me.m, me.a);

  // 가속 발판
  if (me.spin <= 0 && !me.auto && me.v > 5 && track.pads.some(([x, z]) => Math.hypot(x - me.x, z - me.z) < track.padRadius)) {
    if (me.boost < 0.3) events.push('boost');
    boost(me, PAD_BOOST);
  }

  // 속도: 많이 미끄러질수록 조금 느려진다
  const top = (me.boost > 0 ? me.top : me.off ? TOP * 0.55 : TOP * (1 - Math.min(0.1, Math.abs(slip) * 0.11))) * (1 - scrub(me.held));
  if (me.spin > 0) me.v *= Math.exp(-3.2 * dt);
  else if (brake) me.v = Math.max(-9, me.v - (me.v > 0 ? 36 : 12) * dt);
  else if (me.v > top) me.v = Math.max(top, me.v - 18 * dt);
  else if (gas || me.boost > 0) me.v = Math.min(top, me.v + (me.boost > 0 ? 45 : 20 * (1.15 - Math.max(0, me.v) / TOP)) * dt);
  else me.v *= Math.exp(-(me.auto ? 0.5 : 0.7) * dt);

  // 드리프트: 방향키와 같이 눌러 시작한다. 머리가 먼저 툭 돌고 몸은 늦게 따라와 미끄러진다.
  //   같은 쪽으로 꺾으면 깊게, 손을 떼면 얕게, 반대로 꺾으면 각도가 닫혀 곧 끝난다.
  //   Shift를 누른 채 반대로 계속 꺾고 있으면 곧바로 반대쪽 드리프트로 이어진다(연속 드리프트).
  if (!me.drift && wantDrift && me.v > 12 && steer !== 0 && me.spin <= 0 && me.rest <= 0) { me.drift = Math.sign(steer); me.driftFor = 0; me.peak = 0; }
  if (me.drift) {
    const closed = me.driftFor > 0.2 && slip * me.drift < 0.05;
    if (!wantDrift || closed || me.v < 8 || me.spin > 0) endDrift(me, events);
  }
  if (me.drift) {
    me.driftFor += dt;
    me.peak = Math.max(me.peak, Math.abs(slip));
    const lean = me.st * me.drift; // 1이면 드리프트하는 쪽, -1이면 반대쪽
    me.a += me.drift * (1.05 + (lean > 0 ? 1.4 : 2.2) * lean + (me.driftFor < 0.13 ? 2.6 : 0)) * dt;
    me.grip = 2.5;
  } else {
    // 좌우로는 재빨리 움직이되, 굽이를 핸들만으로 길게 돌면 느려진다: 급한 굽이는 드리프트가 빠르다
    if (me.spin <= 0) me.a += me.st * gripTurn(me.v) * dt;
    me.grip = Math.min(GRIP, me.grip + 14 * dt);
  }
  me.m += turnTo(me.m, me.a) * Math.min(1, me.grip * dt);
  slip = turnTo(me.m, me.a);
  if (Math.abs(slip) > 1.05) { slip = Math.sign(slip) * 1.05; me.a = me.m + slip; }

  // 미끄러진 만큼 부스터 게이지가 찬다. 부스터로 달리는 동안에는 절반만 찬다(부스터가 부스터를 낳지 않게).
  if (!me.off && me.spin <= 0 && Math.abs(slip) > 0.12 && me.v > 10) me.gauge = Math.min(1, me.gauge + Math.abs(slip) * Math.min(1, me.v / TOP) * dt * GAUGE_RATE * (me.boost > 0 ? 0.5 : 1));

  me.x += (Math.sin(me.m) * me.v + me.kx) * dt;
  me.z += (Math.cos(me.m) * me.v + me.kz) * dt;
  me.kx *= Math.exp(-5 * dt);
  me.kz *= Math.exp(-5 * dt);

  // 벽
  const after = locate(segments, me.x, me.z, me.hint);
  me.hint = after.index;
  const limit = track.limit - 0.9;
  const along = Math.atan2(after.seg.dx, after.seg.dz);
  const facing = Math.cos(turnTo(me.m, along));
  if (after.distance > limit) {
    const back = (after.distance - limit) / after.distance;
    me.x -= after.ox * back;
    me.z -= after.oz * back;
    const outward = (Math.sin(me.m) * after.ox + Math.cos(me.m) * after.oz) / after.distance * Math.sign(me.v || 1);
    if (outward > 0) {
      me.v *= Math.exp(-(0.8 + 6 * outward) * dt);
      const line = facing >= 0 ? along : along + Math.PI;
      if (me.v > 0) { me.m += turnTo(me.m, line) * Math.min(1, dt * 7); if (!me.drift) me.a += turnTo(me.a, line) * Math.min(1, dt * 4); }
      if (Math.abs(me.v) > 12) events.push('wall');
    }
  }
  me.wrong = facing < -0.3 && me.v > 4 ? me.wrong + dt : 0;
  if (me.off && me.v > 8) events.push('dust');
  return events;
}

/**
 * 다른 카트(other: x, z, a, v)와 부딪히면 겹친 만큼 비켜나고 튕긴다.
 * 돌려주는 값은 상대가 받을 힘 { x, z }. 닿지 않았거나 이미 멀어지는 중이면 null.
 */
export function collide(me, other, dt) {
  const [sin, cos] = [Math.sin(other.a), Math.cos(other.a)];
  const dx = me.x - other.x;
  const dz = me.z - other.z;
  const front = dx * sin + dz * cos;   // 상대가 보는 쪽으로 얼마나 앞인지
  const side = dx * cos - dz * sin;    // 상대의 왼쪽으로 얼마나 옆인지
  const [deepFront, deepSide] = [KART_LENGTH - Math.abs(front), KART_WIDTH - Math.abs(side)];
  if (deepFront <= 0 || deepSide <= 0) return null;
  // 덜 겹친 쪽으로 비켜난다: 옆구리끼리면 옆으로, 앞뒤로 받았으면 앞뒤로
  const sideways = deepSide / KART_WIDTH < deepFront / KART_LENGTH;
  const sign = Math.sign(sideways ? side : front) || 1;
  const [nx, nz] = sideways ? [cos * sign, -sin * sign] : [sin * sign, cos * sign];
  const out = (sideways ? deepSide : deepFront) * Math.min(1, dt * 14);
  me.x += nx * out;
  me.z += nz * out;
  const closing = (Math.sin(me.m) * me.v + me.kx - sin * other.v) * nx + (Math.cos(me.m) * me.v + me.kz - cos * other.v) * nz;
  if (closing > -0.5) return null;
  const power = Math.min(14, -closing * 0.7 + 1);
  shove(me, nx * power, nz * power);
  return { x: -nx * power, z: -nz * power };
}

/** 밀치는 힘을 받는다. 앞뒤 성분은 속도로, 옆 성분은 미끄러지며 밀려나는 것으로. */
export function shove(me, x, z) {
  const [sin, cos] = [Math.sin(me.m), Math.cos(me.m)];
  const along = x * sin + z * cos;
  me.v = clamp(me.v + along, -9, BOOST_TOP);
  me.kx = clamp(me.kx + x - sin * along, -12, 12);
  me.kz = clamp(me.kz + z - cos * along, -12, 12);
}
