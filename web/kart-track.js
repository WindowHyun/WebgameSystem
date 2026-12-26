'use strict';

/**
 * 카트 레이싱의 트랙. 서버(판정·컴퓨터 카트)와 화면(3D 도로)이 같은 중심선을 쓴다 - 화면에는 상태 메시지로 보낸다.
 *
 * 트랙은 닫힌 곡선이고, 거의 같은 간격(STEP)의 점으로 바꿔 둔다. 모양은 두 가지로 적는다.
 *   - points: 조절점을 부드럽게 이은 굽이진 길.
 *   - corners: 직선과 원호로 이은 길. [x, z, 모서리 반지름]이고 첫 점(출발선)은 직선 위에 둔다.
 * 위치는 "출발선에서 잰 거리 s"와 "중심선에서 벗어난 거리 lat(오른쪽이 +)"으로도 나타낼 수 있다.
 * 방향 각도 a는 (sin a, cos a)가 앞이다(three.js의 rotation.y와 같다).
 */

const STEP = 4;       // 중심선 점 사이 거리
const HALF = 7;       // 도로 절반 너비
const SHOULDER = 5;   // 도로 밖 갓길(느려진다). 그 바깥은 벽이다.
const LIMIT = HALF + SHOULDER;
const PAD_RADIUS = 2.6; // 가속 발판에 닿았다고 보는 거리
const SCALE = 1.25;   // 아래 조절점을 이만큼 키워 쓴다(한 바퀴 25~40초)

const CONTROLS = {
  meadow: {
    name: '초원 서킷', level: '쉬움',
    points: [[0, -20], [0, 60], [25, 105], [80, 115], [125, 85], [125, 35], [165, 0], [165, -60], [120, -95], [60, -85], [20, -80]],
  },
  desert: {
    name: '사막 협곡', level: '보통',
    points: [[0, 0], [0, 70], [-30, 110], [-85, 115], [-115, 80], [-85, 45], [-65, 5], [-100, -30], [-150, -45], [-160, -100], [-115, -130], [-50, -120], [-10, -75]],
  },
  snow: {
    name: '설원 고개', level: '어려움',
    points: [[0, 0], [0, 60], [30, 95], [70, 80], [75, 30], [100, 0], [135, 20], [140, 75], [170, 110], [215, 95], [220, 40], [190, -5], [185, -55], [140, -80], [95, -55], [50, -85], [10, -60]],
  },
  beach: {
    name: '해변 도로', level: '쉬움',
    corners: [[0, 0], [0, 100, 30], [-80, 124, 28], [-92, 45, 24], [-172, 45, 30], [-192, -50, 32], [-112, -84, 30], [-60, -40, 24], [0, -84, 26]],
  },
  city: {
    name: '네온 시티', level: '보통',
    corners: [[0, 0], [0, 110, 22], [-75, 110, 22], [-75, 50, 20], [-135, 50, 20], [-135, 110, 22], [-200, 110, 22], [-200, -70, 24], [-120, -70, 20], [-120, -15, 20], [-60, -15, 20], [-60, -70, 20], [0, -70, 22]],
  },
  volcano: {
    name: '화산 고개', level: '어려움',
    corners: [[0, 0], [0, 120, 19], [-40, 120, 19], [-40, 0, 19], [-80, 0, 19], [-80, 100, 22], [-150, 122, 24], [-168, 40, 22], [-112, 0, 17], [-168, -52, 20], [-122, -104, 24], [-58, -52, 22], [0, -100, 24]],
  },
};

/** 조절점을 지나는 닫힌 Catmull-Rom 곡선 위의 점(구간 i, 0<=t<1). */
function curveAt(points, i, t) {
  const n = points.length;
  const [p0, p1, p2, p3] = [points[(i + n - 1) % n], points[i], points[(i + 1) % n], points[(i + 2) % n]];
  return [0, 1].map((k) => 0.5 * (2 * p1[k] + (p2[k] - p0[k]) * t
    + (2 * p0[k] - 5 * p1[k] + 4 * p2[k] - p3[k]) * t * t + (3 * p1[k] - p0[k] - 3 * p2[k] + p3[k]) * t * t * t));
}

/** 모서리를 원호로 깎아 직선과 이은 촘촘한 점. */
function roundCorners(corners) {
  const n = corners.length;
  const line = [];
  corners.forEach(([x, z, radius], i) => {
    if (!radius) { line.push([x, z]); return; }
    const unit = ([px, pz]) => { const d = Math.hypot(px - x, pz - z); return [(px - x) / d, (pz - z) / d]; };
    const [u, v] = [unit(corners[(i + n - 1) % n]), unit(corners[(i + 1) % n])];
    const half = Math.acos(u[0] * v[0] + u[1] * v[1]) / 2;
    const cut = radius / Math.tan(half);
    const middle = Math.hypot(u[0] + v[0], u[1] + v[1]);
    const [cx, cz] = [x, z].map((at, k) => at + (u[k] + v[k]) / middle * radius / Math.sin(half));
    const from = Math.atan2(x + u[0] * cut - cx, z + u[1] * cut - cz);
    const to = Math.atan2(x + v[0] * cut - cx, z + v[1] * cut - cz);
    const turn = Math.atan2(Math.sin(to - from), Math.cos(to - from));
    for (let k = 0; k <= 60; k += 1) line.push([cx + Math.sin(from + turn * k / 60) * radius, cz + Math.cos(from + turn * k / 60) * radius]);
  });
  return line;
}

function buildTrack(id) {
  const { name, level, points: smooth, corners } = CONTROLS[id];
  const fine = [];
  if (corners) fine.push(...roundCorners(corners.map((c) => c.map((v) => v * SCALE))));
  else {
    const control = smooth.map((p) => p.map((v) => v * SCALE));
    for (let i = 0; i < control.length; i += 1) for (let k = 0; k < 200; k += 1) fine.push(curveAt(control, i, k / 200));
  }
  const gaps = fine.map((p, i) => { const q = fine[(i + 1) % fine.length]; return Math.hypot(q[0] - p[0], q[1] - p[1]); });
  const total = gaps.reduce((sum, d) => sum + d, 0);
  const count = Math.round(total / STEP);
  const points = [];
  let walked = 0;
  for (let i = 0, next = 0; i < fine.length && points.length < count; i += 1) {
    while (walked + gaps[i] >= next && points.length < count) {
      const t = gaps[i] ? (next - walked) / gaps[i] : 0;
      const q = fine[(i + 1) % fine.length];
      points.push([fine[i][0] + (q[0] - fine[i][0]) * t, fine[i][1] + (q[1] - fine[i][1]) * t].map((v) => Math.round(v * 100) / 100));
      next += total / count;
    }
    walked += gaps[i];
  }
  // 점 사이 직선거리로 다시 잰다(판정은 이 꺾은선 위에서 한다).
  const segments = points.map((p, i) => {
    const q = points[(i + 1) % points.length];
    const length = Math.hypot(q[0] - p[0], q[1] - p[1]);
    return { x: p[0], z: p[1], dx: (q[0] - p[0]) / length, dz: (q[1] - p[1]) / length, length, s: 0 };
  });
  let s = 0;
  for (const seg of segments) { seg.s = s; s += seg.length; }
  const track = { id, name, level, points, segments, length: s };
  // 아이템 상자: 한 바퀴에 네 줄, 한 줄에 네 개
  track.boxes = [];
  for (const part of [0.14, 0.38, 0.62, 0.86]) {
    for (const lat of [-4.5, -1.5, 1.5, 4.5]) {
      const at = poseAt(track, part * s, lat);
      track.boxes.push([Math.round(at.x * 100) / 100, Math.round(at.z * 100) / 100]);
    }
  }
  // 가속 발판: 밟으면 잠깐 빨라진다. [x, z, 방향]
  track.pads = [[0.05, 0], [0.27, -3.5], [0.5, 3.5], [0.74, 0]].map(([part, lat]) => {
    const at = poseAt(track, part * s, lat);
    return { s: part * s, lat, x: Math.round(at.x * 100) / 100, z: Math.round(at.z * 100) / 100, a: Math.round(at.a * 1000) / 1000 };
  });
  return track;
}

const wrap = (value, size) => ((value % size) + size) % size;

function segmentIndex(track, s) {
  const at = wrap(s, track.length);
  let i = Math.min(track.segments.length - 1, Math.floor(at / track.length * track.segments.length));
  while (i > 0 && track.segments[i].s > at) i -= 1;
  while (i < track.segments.length - 1 && track.segments[i + 1].s <= at) i += 1;
  return i;
}

/** 거리 s, 벗어난 거리 lat의 좌표와 진행 방향. 꺾은선의 방향이 툭툭 바뀌지 않게 다음 구간과 섞는다. */
function poseAt(track, s, lat = 0) {
  const i = segmentIndex(track, s);
  const seg = track.segments[i];
  const next = track.segments[(i + 1) % track.segments.length];
  const along = wrap(s, track.length) - seg.s;
  const t = along / seg.length;
  const dx = seg.dx + (next.dx - seg.dx) * t;
  const dz = seg.dz + (next.dz - seg.dz) * t;
  const norm = Math.hypot(dx, dz) || 1;
  return { x: seg.x + seg.dx * along - dz / norm * lat, z: seg.z + seg.dz * along + dx / norm * lat, a: Math.atan2(dx, dz) };
}

/**
 * (x, z)에서 가장 가까운 중심선 위치. near(지금 거리)의 앞뒤 reach 안에서만 찾는다 -
 * 옆을 지나는 다른 구간으로 건너뛰어 바퀴를 줄일 수 없게 한다.
 */
function locate(track, x, z, near, reach = 60) {
  const n = track.segments.length;
  const center = segmentIndex(track, near);
  const span = Math.min(Math.floor(n / 2) - 1, Math.ceil(reach / STEP));
  let best = null;
  for (let k = -span; k <= span; k += 1) {
    const seg = track.segments[(center + k + n) % n];
    const px = x - seg.x;
    const pz = z - seg.z;
    const along = Math.max(0, Math.min(seg.length, px * seg.dx + pz * seg.dz));
    const ox = px - seg.dx * along;
    const oz = pz - seg.dz * along;
    const distance = Math.hypot(ox, oz);
    if (!best || distance < best.distance) best = { s: seg.s + along, distance, lat: (ox * -seg.dz + oz * seg.dx) < 0 ? -distance : distance };
  }
  return best;
}

/** 한 바퀴를 도는 두 거리의 차이를 -반 바퀴~+반 바퀴로. */
function gap(track, to, from) {
  const d = wrap(to - from, track.length);
  return d > track.length / 2 ? d - track.length : d;
}

const TRACKS = Object.fromEntries(Object.keys(CONTROLS).map((id) => [id, buildTrack(id)]));

module.exports = { TRACKS, PAD_RADIUS, HALF, SHOULDER, LIMIT, STEP, poseAt, locate, gap };
