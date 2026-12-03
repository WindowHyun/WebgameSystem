'use strict';

/**
 * 펭귄 얼음 깨기의 얼음판 물리. 방(web/penguin-room.js)만 쓰고, 계산은 서버에서만 한다
 * (브라우저마다 결과가 달라지지 않게). 화면은 결과(떨어진 순서·처짐)를 받아 그리기만 한다.
 *
 * [모형] 얼음은 육각 격자(반지름 RADIUS)이고, 맞닿은 면(이웃 얼음 또는 바깥 틀)이 서로 밀어 끼워 준 마찰로 버틴다.
 *   - 끼임: 얼음은 양옆에서 눌려야 버틴다. 남은 면이 모두 한쪽에 몰려 있으면(마주 보는 쌍도, 세 방향 삼각 지지도
 *     없으면) 누르는 힘이 없어 떨어진다. 틀까지 이어지지 않은 얼음도 떨어진다.
 *   - 마찰: 각 얼음은 아래로만 움직이고 면은 처짐 차이에 비례해 힘을 전하는 용수철이다(틀의 처짐은 0). 무게(+펭귄)의
 *     평형 처짐을 풀어, 면의 힘이 견딜 수 있는 마찰력을 넘으면 가장 심한 면부터 미끄러진다(다시 붙지 않는다).
 *   - 타격: 두드린 얼음에 세기만큼의 순간 하중을 더해 풀고, 그 얼음과 둘레의 면을 무작위로 헐겁게 만든다.
 *     약하면 조금 내려앉고, 세면 미끄러져 떨어지며 옆 얼음까지 함께 흔들린다.
 */

const RADIUS = 3;
const DIRS = [[1, 0], [0, 1], [-1, 1], [-1, 0], [0, -1], [1, -1]];

// 수치는 test/penguin-room-test.js의 모의 대국으로 맞춘다(한 판에 평균 몇 번 깨야 펭귄이 빠지는가).
const TUNING = {
  blockWeight: 1,
  penguinWeight: 8,    // 가운데 얼음에 절반, 둘레 6칸에 나머지를 나눠 싣는다
  strengthMin: 3.45,      // 면 하나가 견디는 힘
  strengthMax: 6.9,
  minPower: 0.2,       // 아무리 살짝 두드려도 이만큼은 친 것으로 본다(차례만 넘기지 못하게)
  impact: 40,          // 가장 세게 칠 때의 순간 하중(세기의 제곱에 비례)
  wearBase: 0.3,       // 두드린 얼음의 면이 헐거워지는 비율 = wearBase + wearPower * 세기
  wearPower: 0.22,
  shockNear: 0.22,      // 세게 칠 때 바로 옆 얼음의 면이 잃는 최대 비율
  shockFar: 0.08,       // 두 칸 거리
};

const CELLS = [];
for (let q = -RADIUS; q <= RADIUS; q += 1) {
  for (let r = -RADIUS; r <= RADIUS; r += 1) {
    if (Math.abs(q + r) <= RADIUS) CELLS.push({ q, r });
  }
}
const indexOf = new Map(CELLS.map((c, i) => [`${c.q},${c.r}`, i]));
const CENTER = indexOf.get('0,0');
const FRAME = -1;
const NEIGHBORS = CELLS.map((c) => DIRS.map(([dq, dr]) => {
  const found = indexOf.get(`${c.q + dq},${c.r + dr}`);
  return found === undefined ? FRAME : found;
}));
const distance = (a, b) => {
  const dq = CELLS[a].q - CELLS[b].q;
  const dr = CELLS[a].r - CELLS[b].r;
  return Math.max(Math.abs(dq), Math.abs(dr), Math.abs(dq + dr));
};

/** 새 얼음판. contacts는 맞닿은 면 목록 { a, b(얼음 번호 또는 FRAME), strength, slipped }. */
function createIce(random = Math.random, tuning = TUNING) {
  const contacts = [];
  const strength = () => tuning.strengthMin + random() * (tuning.strengthMax - tuning.strengthMin);
  CELLS.forEach((_, a) => {
    NEIGHBORS[a].forEach((b, dir) => {
      if (b === FRAME || b > a) contacts.push({ a, b, dir, strength: strength(), slipped: false });
    });
  });
  const ice = { present: CELLS.map(() => true), contacts, sag: CELLS.map(() => 0), dent: CELLS.map(() => 0), tuning };
  settle(ice); // 처음 상태에서 이미 넘치는 면이 있으면 미리 반영한다(기본 수치로는 생기지 않는다)
  return ice;
}

const holds = (ice, c) => !c.slipped && ice.present[c.a] && (c.b === FRAME || ice.present[c.b]);

/** 면이 있는 방향(0~5, 60도씩)이 한쪽에 몰려 있지 않은가: 이웃한 방향 사이가 180도를 넘지 않아야 끼어 있다. */
function clamped(dirs) {
  if (dirs.length < 2) return false;
  const sorted = [...dirs].sort((x, y) => x - y);
  return sorted.every((dir, i) => (sorted[(i + 1) % sorted.length] - dir + 6) % 6 <= 3);
}

/** 떨어질 얼음 번호들: 양옆에서 끼워 주지 못하거나 틀까지 이어지지 않는 것. */
function unsupported(ice) {
  const links = CELLS.map(() => []);
  const dirs = CELLS.map(() => []);
  const seen = CELLS.map(() => false);
  const queue = [];
  for (const c of ice.contacts) {
    if (!holds(ice, c)) continue;
    dirs[c.a].push(c.dir);
    if (c.b === FRAME) { if (!seen[c.a]) { seen[c.a] = true; queue.push(c.a); } }
    else { dirs[c.b].push((c.dir + 3) % 6); links[c.a].push(c.b); links[c.b].push(c.a); }
  }
  while (queue.length) {
    for (const next of links[queue.pop()]) {
      if (!seen[next]) { seen[next] = true; queue.push(next); }
    }
  }
  return CELLS.map((_, i) => i).filter((i) => ice.present[i] && (!seen[i] || !clamped(dirs[i])));
}

function loads(ice) {
  const load = ice.present.map((p) => (p ? ice.tuning.blockWeight : 0));
  if (ice.present[CENTER]) {
    const around = NEIGHBORS[CENTER].filter((i) => ice.present[i]);
    const shared = around.length ? ice.tuning.penguinWeight / 2 : 0;
    load[CENTER] += ice.tuning.penguinWeight - shared;
    for (const i of around) load[i] += shared / around.length;
  }
  return load;
}

/** 평형 처짐: 남아 있는(모두 틀에 이어진) 얼음의 연립방정식을 가우스 소거로 푼다. */
function solve(ice, impact) {
  const ids = CELLS.map((_, i) => i).filter((i) => ice.present[i]);
  const row = new Map(ids.map((id, k) => [id, k]));
  const n = ids.length;
  const load = loads(ice);
  if (impact) load[impact.cell] += impact.load;
  const m = ids.map((id) => { const line = new Array(n + 1).fill(0); line[n] = load[id]; return line; });
  for (const c of ice.contacts) {
    if (!holds(ice, c)) continue;
    const i = row.get(c.a);
    m[i][i] += 1;
    if (c.b !== FRAME) {
      const j = row.get(c.b);
      m[j][j] += 1;
      m[i][j] -= 1;
      m[j][i] -= 1;
    }
  }
  for (let col = 0; col < n; col += 1) {
    for (let r = col + 1; r < n; r += 1) {
      const factor = m[r][col] / m[col][col];
      if (!factor) continue;
      for (let k = col; k <= n; k += 1) m[r][k] -= factor * m[col][k];
    }
  }
  const x = new Array(n).fill(0);
  for (let r = n - 1; r >= 0; r -= 1) {
    let value = m[r][n];
    for (let k = r + 1; k < n; k += 1) value -= m[r][k] * x[k];
    x[r] = value / m[r][r];
  }
  const sag = CELLS.map(() => 0);
  ids.forEach((id, k) => { sag[id] = x[k]; });
  return sag;
}

/** 얼음판이 멈출 때까지 진행해 떨어진 얼음을 fallen에 { cell, wave }로 더한다(wave가 같으면 함께 떨어진다). */
function settle(ice, fallen = [], impact = null) {
  let wave = fallen.length ? fallen[fallen.length - 1].wave + 1 : 0;
  for (;;) {
    const loose = unsupported(ice);
    if (loose.length) {
      for (const cell of loose) { ice.present[cell] = false; fallen.push({ cell, wave }); }
      wave += 1;
      continue;
    }
    // 순간 하중은 두드린 얼음이 남아 있는 동안만 실린다.
    ice.sag = solve(ice, impact && ice.present[impact.cell] ? impact : null);
    let worst = null;
    let ratio = 1;
    for (const c of ice.contacts) {
      if (!holds(ice, c)) continue;
      const force = Math.abs(ice.sag[c.a] - (c.b === FRAME ? 0 : ice.sag[c.b]));
      if (force / c.strength > ratio) { ratio = force / c.strength; worst = c; }
    }
    if (!worst) return fallen;
    worst.slipped = true;
  }
}

/** 두드릴 수 있는 얼음(펭귄 바로 밑의 가운데 칸은 못 두드린다). */
const canHit = (ice, cell) => Number.isInteger(cell) && cell !== CENTER && ice.present[cell] === true;
const hittable = (ice) => CELLS.map((_, i) => i).filter((i) => canHit(ice, i));

/** 얼음 하나를 power(0~1) 세기로 두드린다. 두드릴 수 없으면 null, 아니면 { power, fallen, penguinFell }. */
function hit(ice, cell, power, random = Math.random) {
  if (!canHit(ice, cell)) return null;
  const t = ice.tuning;
  const force = Math.min(1, Math.max(t.minPower, Number(power) || 0));
  for (const c of ice.contacts) {
    if (!holds(ice, c)) continue;
    const near = Math.min(distance(cell, c.a), c.b === FRAME ? Infinity : distance(cell, c.b));
    let loss = 0;
    if (near === 0) loss = (t.wearBase + t.wearPower * force) * (0.7 + random() * 0.6);
    else if (near === 1) loss = t.shockNear * force * random() * 2;
    else if (near === 2) loss = t.shockFar * force * random() * 2;
    c.strength *= Math.max(0.2, 1 - loss);
  }
  // 눌려 내려앉은 깊이(0~1, 화면 표시용). 옆 얼음은 세게 칠수록 무작위로 함께 눌린다.
  CELLS.forEach((_, i) => {
    const far = distance(cell, i);
    const push = far === 0 ? 0.12 + 0.4 * force : far === 1 ? force * random() * 0.25 : 0;
    ice.dent[i] = Math.min(1, ice.dent[i] + push);
  });
  const fallen = settle(ice, [], { cell, load: t.impact * force * force });
  settle(ice, fallen);
  return { power: force, fallen, penguinFell: !ice.present[CENTER] };
}

module.exports = { createIce, hit, canHit, hittable, CELLS, CENTER, RADIUS, TUNING };
