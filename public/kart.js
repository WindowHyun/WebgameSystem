/**
 * 카트 레이싱 화면. 내 카트의 운전(속도·드리프트·벽)은 여기서 바로 계산해 서버에 위치를 보내고,
 * 순위·바퀴·아이템·맞음·다른 카트는 서버(web/kart-room.js)가 보내 주는 대로 그린다.
 *
 * 받는 것: kartState(방 상태, 바뀔 때만) · kartTick(움직임, 1초에 10번)
 * 방향 각도 a는 (sin a, cos a)가 앞이다. 왼쪽으로 돌면 a가 커진다.
 */
import * as THREE from './three.module.min.js';

const NAME_KEY = 'game-portal-nickname';
const TOKEN_KEY = 'kart-game-token';
const SOUND_KEY = 'kart-sound';
const DEFAULT_HELP = '버튼에 마우스를 올리거나 선택하면 기능 설명이 표시됩니다.';
const nickname = sessionStorage.getItem(NAME_KEY);
if (!nickname) location.href = '/';

const $ = (id) => document.getElementById(id);
const escapeHtml = (value) => { const el = document.createElement('div'); el.textContent = value; return el.innerHTML; };
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
const turnTo = (from, to) => Math.atan2(Math.sin(to - from), Math.cos(to - from));
const touchOnly = window.matchMedia('(hover: none)').matches;
const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;

const COLORS = [0xe5383b, 0x2f7ff0, 0xf7b32b, 0x2dbf6c, 0xa259e6, 0xff7bb0]; // kart.css의 .dot-N과 같은 순서
const ITEM = {
  boost: { icon: '🚀', name: '부스터' }, banana: { icon: '🍌', name: '바나나' },
  missile: { icon: '🎯', name: '미사일' }, shield: { icon: '🛡️', name: '방패' },
};
const PHASE = { lobby: '대기 중', playing: '경주 중', result: '경주 종료' };

let state = null;
let last = null;       // 마지막 틱
let lastAt = 0;        // 그 틱을 받은 때(performance.now)
let socket = null;
const send = (type, extra) => (socket ? socket.send(type, extra) : false);

let errorTimer = null;
function showError(text) {
  $('error').textContent = text;
  $('error').style.display = 'block';
  clearTimeout(errorTimer);
  errorTimer = setTimeout(() => { $('error').style.display = 'none'; }, 3000);
}

const drawn = {};
function setHtml(id, html) { if (drawn[id] !== html) { drawn[id] = html; $(id).innerHTML = html; } }
function setText(id, text) { if (drawn[id] !== text) { drawn[id] = text; $(id).textContent = text; } }

const timeText = (ms) => Math.floor(ms / 60000) + ':' + (ms % 60000 / 1000).toFixed(2).padStart(5, '0');
const myIndex = () => (state && state.you ? state.karts.findIndex((k) => k.id === state.you.id && !k.left) : -1);
const covered = () => !!(window.bossCover && window.bossCover.isShown());

// ───────────────────────────── 소리(브라우저에서 만든다) ─────────────────────────────

let soundOn = true;
try { soundOn = localStorage.getItem(SOUND_KEY) !== 'off'; } catch { soundOn = true; }
let audio = null;
let engine = null;
function audioReady() {
  if (!soundOn) return null;
  try {
    if (!audio) audio = new (window.AudioContext || window.webkitAudioContext)();
    if (audio.state === 'suspended') audio.resume().catch(() => {});
    return audio.state === 'running' ? audio : null;
  } catch { return null; }
}
function beep(from, to, seconds, type = 'square', volume = 0.06) {
  const ctx = covered() ? null : audioReady();
  if (!ctx) return;
  const osc = ctx.createOscillator();
  const gain = ctx.createGain();
  osc.type = type;
  osc.frequency.setValueAtTime(from, ctx.currentTime);
  osc.frequency.exponentialRampToValueAtTime(to, ctx.currentTime + seconds);
  gain.gain.setValueAtTime(volume, ctx.currentTime);
  gain.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + seconds);
  osc.connect(gain).connect(ctx.destination);
  osc.start();
  osc.stop(ctx.currentTime + seconds);
}
const SFX = {
  count: () => beep(440, 440, 0.18), go: () => beep(880, 880, 0.5),
  pick: () => beep(600, 1300, 0.18, 'triangle', 0.1), boost: () => beep(180, 900, 0.5, 'sawtooth', 0.05),
  hit: () => beep(500, 70, 0.6, 'sawtooth', 0.09), use: () => beep(700, 300, 0.2, 'triangle', 0.1),
  block: () => beep(900, 1500, 0.25, 'sine', 0.12), finish: () => { [523, 659, 784, 1047].forEach((f, i) => setTimeout(() => beep(f, f, 0.3, 'triangle', 0.1), i * 130)); },
};
function engineSound(speed, on) {
  const ctx = on && !covered() ? audioReady() : null;
  if (!ctx) { if (engine) engine.gain.gain.value = 0; return; }
  if (!engine) {
    const osc = ctx.createOscillator();
    const filter = ctx.createBiquadFilter();
    const gain = ctx.createGain();
    osc.type = 'sawtooth';
    filter.type = 'lowpass';
    filter.frequency.value = 420;
    gain.gain.value = 0;
    osc.connect(filter).connect(gain).connect(ctx.destination);
    osc.start();
    engine = { osc, gain };
  }
  engine.osc.frequency.setTargetAtTime(45 + Math.abs(speed) * 3.2, ctx.currentTime, 0.05);
  engine.gain.gain.setTargetAtTime(0.025, ctx.currentTime, 0.1);
}

// ───────────────────────────── 3D 세상 ─────────────────────────────

let renderer = null;
try { renderer = new THREE.WebGLRenderer({ canvas: $('scene'), antialias: true }); } catch { renderer = null; }
const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(66, 1, 0.3, 900);
const hemi = new THREE.HemisphereLight(0xffffff, 0x6c7f5a, 2);
const sun = new THREE.DirectionalLight(0xfff3da, 2);
sun.position.set(60, 120, 40);
scene.add(hemi, sun);

const THEMES = {
  meadow: { sky: 0x9fd8f5, ground: 0x6fbf4b, ground2: 0x62b043, side: 0x86c95a, road: 0x565b66, wall: [0xffffff, 0xe5383b], hills: 5, plant: 'tree' },
  desert: { sky: 0xffd9a0, ground: 0xe0b06a, ground2: 0xd6a45d, side: 0xeac184, road: 0x7a6a5e, wall: [0xfff1d6, 0xc4632d], hills: 6, plant: 'cactus' },
  snow: { sky: 0xc9def2, ground: 0xf3f8fd, ground2: 0xe4eef8, side: 0xdbe8f4, road: 0x6a7689, wall: [0xffffff, 0x2f7ff0], hills: 7, plant: 'pine' },
};
let hills = 0;
const heightAt = (x, z) => hills * (Math.sin(x * 0.021 + 1) * Math.cos(z * 0.018) + 0.35 * Math.sin((x + z) * 0.031));

const lambert = (color, extra) => new THREE.MeshLambertMaterial({ color, ...extra });
function mesh(geometry, material, x = 0, y = 0, z = 0) {
  const m = new THREE.Mesh(geometry, material);
  m.position.set(x, y, z);
  return m;
}

let world = null; // { id, group, segments, length, half, limit, boxes }
const GEO = {
  box: new THREE.BoxGeometry(1, 1, 1), sphere: new THREE.SphereGeometry(1, 16, 12),
  cyl: new THREE.CylinderGeometry(1, 1, 1, 14), cone: new THREE.ConeGeometry(1, 1, 8),
  shadow: new THREE.CircleGeometry(1, 20).rotateX(-Math.PI / 2),
};
const shadowMaterial = new THREE.MeshBasicMaterial({ color: 0x000000, transparent: true, opacity: 0.28, depthWrite: false });

/** 트랙을 따라가는 띠(도로·갓길·선·벽). across는 [벗어난 거리, 땅에서 높이] 줄들이고, color(i, 줄)이 색이다. */
function ribbon(points, normals, across, color) {
  const n = points.length;
  const position = [];
  const colors = [];
  const shade = new THREE.Color();
  // 칸마다 색이 또렷하게 바뀌도록 꼭짓점을 나누어 쓰지 않는다.
  for (let i = 0; i < n; i += 1) {
    const j = (i + 1) % n;
    for (let k = 0; k + 1 < across.length; k += 1) {
      const at = (p, [lat, up]) => {
        const x = points[p][0] + normals[p][0] * lat;
        const z = points[p][1] + normals[p][1] * lat;
        return [x, heightAt(x, z) + up, z];
      };
      const [a, b, c, d] = [at(i, across[k]), at(i, across[k + 1]), at(j, across[k]), at(j, across[k + 1])];
      position.push(...a, ...b, ...c, ...b, ...d, ...c);
      shade.setHex(color(i, k));
      for (let v = 0; v < 6; v += 1) colors.push(shade.r, shade.g, shade.b);
    }
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(position, 3));
  geometry.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
  geometry.computeVertexNormals();
  return new THREE.Mesh(geometry, new THREE.MeshLambertMaterial({ vertexColors: true, side: THREE.DoubleSide }));
}

/** 정해진 순서의 무작위 수(같은 트랙은 모두에게 같은 풍경). */
function seeded(seed) {
  let s = seed;
  return () => { s = (s * 16807) % 2147483647; return (s - 1) / 2147483646; };
}

function scatter(group, parts, spots) {
  const matrix = new THREE.Matrix4();
  const turn = new THREE.Quaternion();
  for (const [geometry, material, sx, sy, sz, ox, oy] of parts) {
    const many = new THREE.InstancedMesh(geometry, material, spots.length);
    spots.forEach(({ x, z, size }, i) => {
      matrix.compose(new THREE.Vector3(x + ox * size, heightAt(x, z) + oy * size, z), turn, new THREE.Vector3(sx * size, sy * size, sz * size));
      many.setMatrixAt(i, matrix);
    });
    many.frustumCulled = false;
    group.add(many);
  }
}

function questionTexture() {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 128;
  const g = canvas.getContext('2d');
  g.fillStyle = '#ffb703'; g.fillRect(0, 0, 128, 128);
  g.strokeStyle = '#ffffff'; g.lineWidth = 12; g.strokeRect(6, 6, 116, 116);
  g.fillStyle = '#ffffff'; g.font = 'bold 92px sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
  g.fillText('?', 64, 70);
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  return texture;
}
const boxMaterial = new THREE.MeshLambertMaterial({ map: questionTexture(), transparent: true, opacity: 0.92 });

function buildWorld() {
  if (world && world.id === state.trackId) return;
  if (world) {
    scene.remove(world.group);
    world.group.traverse((o) => {
      // 여러 트랙이 같이 쓰는 도형·재질(GEO, 상자)은 남긴다.
      if (o.geometry && !Object.values(GEO).includes(o.geometry)) o.geometry.dispose();
      if (o.isInstancedMesh) o.dispose();
      if (o.material && o.material !== boxMaterial) o.material.dispose();
    });
  }
  const theme = THEMES[state.trackId] || THEMES.meadow;
  const { points, half, shoulder } = state.track;
  const limit = half + shoulder;
  hills = theme.hills;
  scene.background = new THREE.Color(theme.sky);
  scene.fog = new THREE.Fog(theme.sky, 130, 420);
  hemi.groundColor.setHex(theme.ground);
  const group = new THREE.Group();
  const n = points.length;
  const segments = points.map((p, i) => {
    const q = points[(i + 1) % n];
    const length = Math.hypot(q[0] - p[0], q[1] - p[1]);
    return { x: p[0], z: p[1], dx: (q[0] - p[0]) / length, dz: (q[1] - p[1]) / length, length, s: 0 };
  });
  let total = 0;
  segments.forEach((seg) => { seg.s = total; total += seg.length; });
  const normals = segments.map((seg, i) => {
    const before = segments[(i + n - 1) % n];
    const x = -(seg.dz + before.dz);
    const z = seg.dx + before.dx;
    const norm = Math.hypot(x, z);
    return [x / norm, z / norm];
  });

  // 땅
  const xs = points.map((p) => p[0]);
  const zs = points.map((p) => p[1]);
  const box = { x0: Math.min(...xs) - 200, x1: Math.max(...xs) + 200, z0: Math.min(...zs) - 200, z1: Math.max(...zs) + 200 };
  const w = box.x1 - box.x0;
  const d = box.z1 - box.z0;
  const land = new THREE.PlaneGeometry(w, d, Math.round(w / 4), Math.round(d / 4)).rotateX(-Math.PI / 2).translate((box.x0 + box.x1) / 2, 0, (box.z0 + box.z1) / 2);
  const spots = land.attributes.position;
  const tint = new Float32Array(spots.count * 3);
  const [one, two] = [new THREE.Color(theme.ground), new THREE.Color(theme.ground2)];
  for (let i = 0; i < spots.count; i += 1) {
    const x = spots.getX(i);
    const z = spots.getZ(i);
    spots.setY(i, heightAt(x, z));
    const c = (Math.floor(x / 12) + Math.floor(z / 12)) % 2 ? one : two;
    c.toArray(tint, i * 3);
  }
  land.setAttribute('color', new THREE.BufferAttribute(tint, 3));
  land.computeVertexNormals();
  group.add(new THREE.Mesh(land, new THREE.MeshLambertMaterial({ vertexColors: true, polygonOffset: true, polygonOffsetFactor: 2, polygonOffsetUnits: 2 })));

  // 갓길 → 도로 → 가장자리 줄무늬 → 가운데 점선 → 벽
  const strip = (from, to, up, count) => Array.from({ length: count + 1 }, (_, k) => [from + (to - from) * k / count, up]);
  group.add(ribbon(points, normals, strip(-limit, limit, 0.06, 8), () => theme.side));
  group.add(ribbon(points, normals, strip(-half, half, 0.12, 6), (i) => (i === 0 ? 0xffffff : theme.road)));
  for (const side of [-1, 1]) {
    group.add(ribbon(points, normals, [[side * (half - 0.1), 0.17], [side * (half + 0.9), 0.17]], (i) => (i % 2 ? 0xffffff : theme.wall[1])));
    group.add(ribbon(points, normals, [[side * limit, 0], [side * limit, 1.3], [side * (limit + 0.7), 1.3], [side * (limit + 0.7), 0]], (i) => theme.wall[Math.floor(i / 2) % 2]));
  }
  const dashes = ribbon(points, normals, [[-0.16, 0.16], [0.16, 0.16]], (i) => (i % 3 ? theme.road : 0xffffff));
  group.add(dashes);

  // 출발선: 체크무늬와 문
  const start = new THREE.Group();
  for (let i = 0; i < 14; i += 1) {
    for (let k = 0; k < 2; k += 1) start.add(mesh(new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2), lambert((i + k) % 2 ? 0x1b1b1f : 0xffffff), i - 6.5, 0.2, k - 0.5));
  }
  for (const side of [-1, 1]) {
    const post = mesh(GEO.cyl, lambert(0x2b2d42), side * (limit - 1.5), 4, 0);
    post.scale.set(0.45, 8, 0.45);
    start.add(post);
  }
  const sign = document.createElement('canvas');
  sign.width = 1024; sign.height = 128;
  const g = sign.getContext('2d');
  g.fillStyle = '#e5383b'; g.fillRect(0, 0, 1024, 128);
  for (let i = 0; i < 64; i += 1) { g.fillStyle = (i + (i >> 5)) % 2 ? '#111' : '#fff'; const col = i % 32; if (col < 5 || col > 26) g.fillRect(col * 32, (i >> 5) * 64, 32, 64); }
  g.fillStyle = '#fff'; g.font = 'bold 84px sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
  g.fillText('START · FINISH', 512, 68);
  const signTexture = new THREE.CanvasTexture(sign);
  signTexture.colorSpace = THREE.SRGBColorSpace;
  for (const back of [0, Math.PI]) {
    const face = mesh(new THREE.PlaneGeometry(limit * 2 - 2, 2.6), new THREE.MeshBasicMaterial({ map: signTexture }), 0, 7.4, back ? -0.05 : 0.05);
    face.rotation.y = back;
    start.add(face);
  }
  const first = segments[0];
  start.position.set(first.x, heightAt(first.x, first.z), first.z);
  start.rotation.y = Math.atan2(first.dx, first.dz);
  group.add(start);

  // 나무·선인장·바위: 벽 바깥에만
  const random = seeded(state.trackId.length * 7919 + n);
  const plants = [];
  const rocks = [];
  for (let tries = 0; tries < 1500 && plants.length < 260; tries += 1) {
    const x = box.x0 + 60 + random() * (w - 120);
    const z = box.z0 + 60 + random() * (d - 120);
    const near = points.reduce((min, p) => Math.min(min, (p[0] - x) ** 2 + (p[1] - z) ** 2), Infinity);
    if (near < (limit + 5) ** 2) continue;
    (random() < 0.16 ? rocks : plants).push({ x, z, size: 0.8 + random() * 0.9 });
  }
  const trunk = lambert(0x7a5230);
  const PLANTS = {
    tree: [[GEO.cyl, trunk, 0.35, 3, 0.35, 0, 1.5], [GEO.sphere, lambert(0x3f9b45), 2.2, 2.2, 2.2, 0, 4.4], [GEO.sphere, lambert(0x57b356), 1.5, 1.5, 1.5, 0.5, 6]],
    pine: [[GEO.cyl, trunk, 0.35, 2, 0.35, 0, 1], [GEO.cone, lambert(0x2f6f57), 2.4, 4, 2.4, 0, 3.6], [GEO.cone, lambert(0xf5fbff), 1.7, 3.2, 1.7, 0, 5.8]],
    cactus: [[GEO.cyl, lambert(0x3f8f4f), 0.55, 5, 0.55, 0, 2.5], [GEO.cyl, lambert(0x3f8f4f), 0.35, 2.2, 0.35, 1.3, 3.4], [GEO.box, lambert(0x3f8f4f), 1.4, 0.55, 0.55, 0.7, 2.5]],
  };
  scatter(group, PLANTS[theme.plant], plants);
  scatter(group, [[GEO.sphere, lambert(theme.plant === 'cactus' ? 0xb5794a : 0x9aa3ad, { flatShading: true }), 2.2, 1.4, 1.8, 0, 0.4]], rocks);
  const clouds = Array.from({ length: 18 }, () => ({ x: box.x0 + random() * w, z: box.z0 + random() * d, size: 5 + random() * 7 }));
  scatter(group, [0, 1, -1].map((side) => [GEO.sphere, new THREE.MeshBasicMaterial({ color: 0xffffff, fog: false, transparent: true, opacity: 0.8 }), side ? 1 : 1.5, side ? 0.45 : 0.65, 1, side * 1.2, 9]), clouds);

  const boxes = state.track.boxes.map(([x, z]) => {
    const cube = mesh(GEO.box, boxMaterial, x, heightAt(x, z) + 1.4, z);
    cube.scale.setScalar(1.7);
    group.add(cube);
    return cube;
  });

  scene.add(group);
  world = { id: state.trackId, group, segments, length: total, half, limit, boxes, center: [(box.x0 + box.x1) / 2, (box.z0 + box.z1) / 2], size: Math.max(w, d) - 400 };
  drawMapBase();
}

/** (x, z)에서 가장 가까운 중심선. hint(구간 번호) 둘레에서만 찾고, 없으면 전체에서 찾는다. */
function locate(x, z, hint) {
  const n = world.segments.length;
  const span = hint === null ? Math.floor(n / 2) : 12;
  let best = null;
  for (let k = -span; k <= span; k += 1) {
    const i = ((hint || 0) + k + n) % n;
    const seg = world.segments[i];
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

// ───────────────────────────── 카트 ─────────────────────────────

const tire = lambert(0x1c1c22);
const skin = lambert(0xffd7b0);
const metal = lambert(0xc9ced6);

function nameTag(text) {
  const canvas = document.createElement('canvas');
  canvas.width = 512; canvas.height = 96;
  const g = canvas.getContext('2d');
  g.font = 'bold 44px sans-serif';
  const label = Array.from(text).length > 12 ? Array.from(text).slice(0, 11).join('') + '…' : text;
  const width = Math.min(500, g.measureText(label).width + 44);
  g.fillStyle = '#101820b8';
  g.beginPath(); g.roundRect ? g.roundRect(256 - width / 2, 12, width, 72, 30) : g.rect(256 - width / 2, 12, width, 72); g.fill();
  g.fillStyle = '#ffffff'; g.textAlign = 'center'; g.textBaseline = 'middle';
  g.fillText(label, 256, 50, 470);
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  const sprite = new THREE.Sprite(new THREE.SpriteMaterial({ map: texture, transparent: true, depthWrite: false }));
  sprite.scale.set(5.4, 1.01, 1);
  sprite.position.y = 3.5;
  return sprite;
}

function makeKart(index, label) {
  const root = new THREE.Group();
  const body = new THREE.Group();
  const paint = lambert(COLORS[index % COLORS.length]);
  const part = (geometry, material, sx, sy, sz, x, y, z) => {
    const m = mesh(geometry, material, x, y, z);
    m.scale.set(sx, sy, sz);
    body.add(m);
    return m;
  };
  part(GEO.box, paint, 1.5, 0.35, 2.6, 0, 0.5, 0);
  part(GEO.box, paint, 1.1, 0.3, 0.9, 0, 0.62, 1.5);
  part(GEO.box, metal, 1.7, 0.16, 0.25, 0, 0.42, 2);
  part(GEO.box, paint, 0.35, 0.45, 1.5, -0.85, 0.6, -0.1);
  part(GEO.box, paint, 0.35, 0.45, 1.5, 0.85, 0.6, -0.1);
  part(GEO.box, tire, 0.9, 0.9, 0.25, 0, 1, -0.75);          // 의자
  part(GEO.box, metal, 1, 0.4, 0.6, 0, 0.85, -1.2);          // 엔진
  part(GEO.box, paint, 1.9, 0.1, 0.5, 0, 1.55, -1.45);       // 날개
  part(GEO.box, metal, 0.1, 0.6, 0.1, -0.6, 1.25, -1.4);
  part(GEO.box, metal, 0.1, 0.6, 0.1, 0.6, 1.25, -1.4);
  part(GEO.sphere, paint, 0.45, 0.55, 0.36, 0, 1.15, -0.35); // 몸
  part(GEO.sphere, skin, 0.42, 0.42, 0.42, 0, 1.85, -0.3);
  const helmet = part(GEO.sphere, paint, 0.5, 0.46, 0.5, 0, 1.97, -0.36);
  helmet.rotation.x = -0.25;
  part(GEO.box, tire, 0.62, 0.17, 0.12, 0, 1.88, 0.08);      // 고글
  const wheel = part(GEO.cyl, tire, 0.3, 0.06, 0.3, 0, 1.15, 0.35);
  wheel.rotation.x = 1.1;
  const wheels = [[-0.95, 1.15, 0.36], [0.95, 1.15, 0.36], [-1, -1.05, 0.44], [1, -1.05, 0.44]].map(([x, z, r]) => {
    const hub = new THREE.Group();
    hub.position.set(x, r, z);
    const rubber = mesh(GEO.cyl, tire);
    rubber.scale.set(r, 0.42, r);
    rubber.rotation.z = Math.PI / 2;
    const cap = mesh(GEO.box, metal);
    cap.scale.set(0.46, r * 0.9, 0.12);
    const spin = new THREE.Group();
    spin.add(rubber, cap);
    hub.add(spin);
    body.add(hub);
    return { hub, spin, r };
  });
  const flames = [-0.35, 0.35].map((x) => {
    const flame = mesh(GEO.cone, new THREE.MeshBasicMaterial({ color: 0xffa62b }), x, 0.85, -2.2);
    flame.rotation.x = -Math.PI / 2;
    flame.scale.set(0.24, 1.5, 0.24);
    flame.visible = false;
    body.add(flame);
    return flame;
  });
  const shield = mesh(GEO.sphere, new THREE.MeshBasicMaterial({ color: 0x7fe0ff, transparent: true, opacity: 0.3, depthWrite: false }), 0, 1, 0);
  shield.scale.setScalar(2.3);
  shield.visible = false;
  const shadow = mesh(GEO.shadow, shadowMaterial, 0, 0.2, 0);
  shadow.scale.set(1.4, 1, 1.9);
  root.add(body, shield, shadow);
  let tag = null;
  if (label) { tag = nameTag(label); root.add(tag); }
  scene.add(root);
  return { root, body, wheels, flames, shield, tag, paint, x: 0, z: 0, a: 0, v: 0, slip: 0, spin: 0, roll: 0, steer: 0, hint: null };
}

function dropKart(view) {
  scene.remove(view.root);
  view.paint.dispose();
  for (const flame of view.flames) flame.material.dispose();
  view.shield.material.dispose();
  if (view.tag) { view.tag.material.map.dispose(); view.tag.material.dispose(); }
}

let views = [];
let viewsKey = '';
function buildKarts() {
  const mine = myIndex();
  const key = state.phase === 'lobby' ? '' : state.raceNo + ':' + mine + ':' + state.karts.map((k) => k.id + k.nickname).join();
  if (key === viewsKey) return;
  viewsKey = key;
  views.forEach(dropKart);
  views = key ? state.karts.map((k, i) => makeKart(i, i === mine ? null : k.nickname)) : [];
  if (state.now) views.forEach((view, i) => { [view.x, view.z, view.a, view.v] = state.now.k[i]; });
}

/** 땅의 기울기에 맞춰 카트를 세운다. */
function pose(view, x, z, a, lean, dt) {
  const y = heightAt(x, z);
  const ahead = heightAt(x + Math.sin(a) * 1.5, z + Math.cos(a) * 1.5);
  const left = heightAt(x + Math.cos(a) * 1.2, z - Math.sin(a) * 1.2);
  view.root.position.set(x, y + 0.12, z);
  view.root.rotation.set(-Math.atan2(ahead - y, 1.5), a, Math.atan2(left - y, 1.2), 'YXZ');
  view.spin = Math.max(0, view.spin - dt);
  view.body.rotation.y = lean + (view.spin > 0 ? (1.3 - view.spin) / 1.3 * Math.PI * 6 : 0);
  view.roll += view.v * dt;
  view.wheels.forEach((w, i) => { w.spin.rotation.x = view.roll / w.r; if (i < 2) w.hub.rotation.y = view.steer * 0.45; });
}

function dress(view, row, now, boosting) {
  const alive = !state.karts[views.indexOf(view)].left;
  view.root.visible = alive;
  view.shield.visible = !!(row[5] & 4);
  view.flames.forEach((flame) => { flame.visible = boosting; flame.scale.y = 1.2 + Math.sin(now / 25) * 0.4; });
}

// 연기·불꽃 알갱이(정해진 개수를 돌려 쓴다)
const puffs = Array.from({ length: 70 }, () => {
  const m = new THREE.Mesh(GEO.sphere, new THREE.MeshBasicMaterial({ transparent: true, depthWrite: false }));
  m.visible = false;
  scene.add(m);
  return { mesh: m, life: 0, total: 1, vx: 0, vy: 0, vz: 0, size: 1 };
});
let nextPuff = 0;
function puff(x, y, z, color, size, life, spread = 1) {
  if (reduced) return;
  const p = puffs[nextPuff];
  nextPuff = (nextPuff + 1) % puffs.length;
  p.mesh.position.set(x, y, z);
  p.mesh.material.color.setHex(color);
  Object.assign(p, { life, total: life, size, vx: (Math.random() - 0.5) * 3 * spread, vz: (Math.random() - 0.5) * 3 * spread, vy: Math.random() * 2.5 * spread });
}
function stepPuffs(dt) {
  for (const p of puffs) {
    p.life -= dt;
    p.mesh.visible = p.life > 0;
    if (p.life <= 0) continue;
    p.mesh.position.x += p.vx * dt; p.mesh.position.y += p.vy * dt; p.mesh.position.z += p.vz * dt;
    const k = p.life / p.total;
    p.mesh.material.opacity = k * 0.75;
    p.mesh.scale.setScalar(p.size * (1.5 - k * 0.8));
  }
}

// ── 바나나·미사일 ──
const things = new Map(); // 'b12' / 'm13' → mesh
const bananaGeometry = new THREE.TorusGeometry(0.75, 0.26, 8, 14, Math.PI * 1.1);
const bananaMaterial = lambert(0xffdf2b, { emissive: 0x4a3c00 });
const missileMaterial = lambert(0xe5383b, { emissive: 0x500000 });
const missileGeometry = new THREE.ConeGeometry(0.5, 2.2, 10).rotateX(Math.PI / 2);
function syncThings() {
  const seen = new Set();
  const put = (key, x, z, a, geometry, material, up) => {
    seen.add(key);
    let m = things.get(key);
    if (!m) { m = mesh(geometry, material, x, 0, z); scene.add(m); things.set(key, m); }
    m.userData = { x, z, a, up, fly: key[0] === 'm' };
    if (!m.userData.fly) { m.position.set(x, heightAt(x, z) + up, z); m.rotation.y = a; }
  };
  if (last && state.phase !== 'lobby') {
    last.b.forEach(([id, x, z]) => put('b' + id, x, z, id, bananaGeometry, bananaMaterial, 0.45));
    last.m.forEach(([id, x, z, a]) => put('m' + id, x, z, a, missileGeometry, missileMaterial, 1));
  }
  for (const [key, m] of things) if (!seen.has(key)) { scene.remove(m); things.delete(key); }
}

// ───────────────────────────── 운전(내 카트) ─────────────────────────────

const TOP = 30;
const BOOST_TOP = 41;
const me = {
  on: false, raceNo: null, fix: 0, hits: 0, x: 0, z: 0, a: 0, v: 0, st: 0, slip: 0, drift: 0, charge: 0, boost: 0, spin: 0, wrong: 0, auto: false, hint: null, off: false,
};
const keys = { left: false, right: false, up: false, brake: false, drift: false };
const clearKeys = () => { Object.keys(keys).forEach((k) => { keys[k] = false; }); document.querySelectorAll('#pad .down').forEach((b) => b.classList.remove('down')); };

/** 서버가 아는 자리에서 (다시) 시작한다. */
function resetMe(row) {
  Object.assign(me, { on: true, raceNo: state.raceNo, x: row[0], z: row[1], a: row[2], v: 0, st: 0, slip: 0, drift: 0, charge: 0, boost: 0, spin: 0, wrong: 0, fix: row[9], hits: row[10], hint: null });
}

/** 마지막 틱을 받은 뒤 흐른 시간. 프레임 시각(now)은 틱보다 먼저일 수 있어 0 아래로 내려가지 않게 한다. */
const since = (now) => Math.max(0, now - lastAt);

/** 지금 달릴 수 있나: 카운트다운·멈춤이 끝났고 내 화면이 가려지지 않았다. */
function running() {
  return !!last && state.phase === 'playing' && !last.paused && !covered() && performance.now() - lastAt >= last.hold;
}

function drive(dt) {
  let steer = (keys.left ? 1 : 0) - (keys.right ? 1 : 0);
  let gas = touchOnly ? !keys.brake : keys.up;
  let brake = keys.brake;
  let wantDrift = keys.drift;
  const spot = locate(me.x, me.z, me.hint);
  me.hint = spot.index;
  if (me.auto) { // 완주한 뒤에는 알아서 길을 따라가다 선다
    const ahead = world.segments[(spot.index + 4) % world.segments.length];
    steer = clamp(turnTo(me.a, Math.atan2(ahead.x - me.x, ahead.z - me.z)) * 2.5, -1, 1);
    gas = false; brake = false; wantDrift = false;
  }
  me.st += (steer - me.st) * Math.min(1, dt * 9);
  me.boost = Math.max(0, me.boost - dt);
  me.spin = Math.max(0, me.spin - dt);
  me.off = Math.abs(spot.lat) > world.half + 0.6;

  // 속도
  const top = me.boost > 0 ? BOOST_TOP : me.off ? TOP * 0.5 : me.drift ? TOP * 0.95 : TOP;
  if (me.spin > 0) me.v *= Math.exp(-3.2 * dt);
  else if (brake) me.v = Math.max(-9, me.v - (me.v > 0 ? 36 : 12) * dt);
  else if (me.v > top) me.v = Math.max(top, me.v - 26 * dt);
  else if (gas || me.boost > 0) me.v = Math.min(top, me.v + (me.boost > 0 ? 40 : 17 * (1.15 - Math.max(0, me.v) / TOP)) * dt);
  else me.v *= Math.exp(-(me.auto ? 0.5 : 0.7) * dt);

  // 드리프트: 방향을 누른 채 시작하고, 떼면 모은 만큼 순간 가속
  if (!me.drift && wantDrift && me.v > 14 && Math.abs(steer) > 0 && me.spin <= 0) { me.drift = Math.sign(steer); me.charge = 0; }
  if (me.drift && (!wantDrift || me.v < 10 || me.spin > 0)) {
    if (me.spin <= 0 && me.v >= 10) {
      if (me.charge >= 1.5) me.boost = Math.max(me.boost, 1.3);
      else if (me.charge >= 0.7) me.boost = Math.max(me.boost, 0.65);
      if (me.charge >= 0.7) SFX.boost();
    }
    me.drift = 0; me.charge = 0;
  }
  if (me.drift && !me.off) me.charge = Math.min(1.6, me.charge + dt * (steer === me.drift ? 1 : 0.6));

  // 방향
  let turn = me.st * 1.55 * clamp(me.v / 9, -1, 1);
  if (me.drift) turn = me.drift * (1.45 + 0.85 * me.st * me.drift);
  if (me.spin > 0) turn = 0;
  me.a += turn * dt;
  me.slip += ((me.drift ? me.drift * 0.5 : me.st * 0.07) - me.slip) * Math.min(1, dt * 7);
  me.x += Math.sin(me.a) * me.v * dt;
  me.z += Math.cos(me.a) * me.v * dt;

  // 다른 카트와 부딪히면 밀린다
  if (!me.auto && me.spin <= 0) {
    views.forEach((view, i) => {
      if (i === mineIndex || !view.root.visible || state.karts[i].finished !== null) return;
      const dx = me.x - view.x;
      const dz = me.z - view.z;
      const distance = Math.hypot(dx, dz);
      if (distance > 2.2 || distance < 0.01) return;
      const push = Math.min((2.2 - distance) * 0.5, 8 * dt);
      me.x += dx / distance * push;
      me.z += dz / distance * push;
      if (-(dx * Math.sin(me.a) + dz * Math.cos(me.a)) > 0.8) me.v = Math.min(me.v, Math.max(8, view.v)); // 뒤에서 받으면 앞차 속도까지
    });
  }

  // 벽
  const after = locate(me.x, me.z, me.hint);
  me.hint = after.index;
  const limit = world.limit - 0.9;
  const along = Math.atan2(after.seg.dx, after.seg.dz);
  const facing = Math.cos(turnTo(me.a, along));
  if (after.distance > limit) {
    const back = (after.distance - limit) / after.distance;
    me.x -= after.ox * back;
    me.z -= after.oz * back;
    const outward = (Math.sin(me.a) * after.ox + Math.cos(me.a) * after.oz) / after.distance * Math.sign(me.v || 1);
    if (outward > 0) {
      me.v *= Math.exp(-(1 + 7 * outward) * dt);
      const line = facing >= 0 ? along : along + Math.PI;
      if (me.v > 0) me.a += turnTo(me.a, line) * Math.min(1, dt * 4);
      if (Math.abs(me.v) > 12) puff(me.x, heightAt(me.x, me.z) + 0.6, me.z, 0xffd27a, 0.22, 0.3, 2);
    }
  }
  me.wrong = facing < -0.3 && me.v > 4 ? me.wrong + dt : 0;

  // 연기
  if ((me.drift || (me.off && me.v > 8)) && Math.random() < dt * 40) {
    const side = Math.random() < 0.5 ? -1 : 1;
    const color = me.off ? THEMES[world.id].ground2 : me.charge >= 1.5 ? 0xff9d2e : me.charge >= 0.7 ? 0x58c7ff : 0xffffff;
    puff(me.x - Math.sin(me.a) * 1.3 + Math.cos(me.a) * side, heightAt(me.x, me.z) + 0.3, me.z - Math.cos(me.a) * 1.3 - Math.sin(me.a) * side, color, 0.35, 0.45);
  }
}

const SEND_MS = 110; // 서버의 요청 수 제한(5초에 60개) 아래로
let sentAt = 0;
function report(now) {
  if (now - sentAt < SEND_MS) return;
  sentAt = now;
  const r = (v) => Math.round(v * 100) / 100;
  send('move', { x: r(me.x), z: r(me.z), a: Math.round(turnTo(0, me.a) * 1000) / 1000, v: r(me.v), slip: r(me.slip), flags: (me.boost > 0 ? 1 : 0) | (me.drift ? 2 : 0), fix: me.fix });
}

/** 아이템 쓰기. 연타한 만큼 다 보내면 요청 수 제한에 걸려 위치까지 버려지므로, 가진 때만 띄엄띄엄 보낸다. */
let usedAt = 0;
function useItem() {
  const now = performance.now();
  if (!last || mineIndex < 0 || !last.k[mineIndex][8] || now - usedAt < 300) return;
  usedAt = now;
  send('use');
}

// ───────────────────────────── 틱 받기 ─────────────────────────────

let mineIndex = -1;
function onTick(tick) {
  if (!state || tick.n !== state.raceNo || tick.k.length !== state.karts.length) return;
  last = tick;
  lastAt = performance.now();
  mineIndex = myIndex();
  const row = mineIndex >= 0 ? tick.k[mineIndex] : null;
  if (row) {
    if (!me.on || me.raceNo !== state.raceNo || row[9] !== me.fix) resetMe(row);
    if (row[10] > me.hits) { me.hits = row[10]; me.spin = 1.3; me.v *= 0.35; me.boost = 0; }
    me.auto = state.karts[mineIndex].finished !== null;
  } else me.on = false;
  tick.e.forEach(happened);
  syncThings();
  if (world) world.boxes.forEach((cube, i) => { cube.visible = !tick.gone.includes(i); });
}

function happened(event) {
  const name = (i) => (state.karts[i] ? state.karts[i].nickname : '누군가');
  const mine = event.i === mineIndex && mineIndex >= 0;
  const view = views[event.i];
  const at = view && [view.x, heightAt(view.x, view.z) + 1, view.z];
  if (event.k === 'pick' && mine) SFX.pick();
  if (event.k === 'use' && mine) {
    if (event.w === 'boost') { me.boost = 2; SFX.boost(); } else SFX.use();
  }
  if (event.k === 'hit') {
    if (view) view.spin = 1.3;
    if (at) for (let i = 0; i < 12; i += 1) puff(...at, i % 2 ? 0xffa62b : 0xffffff, 0.5, 0.6, 3);
    if (mine) SFX.hit();
    const what = event.w === 'banana' ? '🍌' : '🎯';
    feed(event.by === event.i || event.by < 0 ? what + ' ' + name(event.i) : name(event.by) + ' ' + what + ' ' + name(event.i));
  }
  if (event.k === 'block') { if (mine) { SFX.block(); banner('방패로 막았습니다!'); } feed('🛡️ ' + name(event.i) + ' 방어'); }
  if (event.k === 'finish') {
    feed('🏁 ' + event.n + '위 ' + name(event.i));
    if (mine) { SFX.finish(); banner(event.n + '위로 완주했습니다!', 5000); }
  }
}

function feed(text) {
  const line = document.createElement('div');
  line.textContent = text;
  $('feed').appendChild(line);
  while ($('feed').children.length > 4) $('feed').firstChild.remove();
  setTimeout(() => line.remove(), 4000);
}

let bannerUntil = 0;
function banner(text, ms = 1800) { bannerUntil = performance.now() + ms; $('banner').textContent = text; $('banner').className = ''; }

// ───────────────────────────── 계기판 ─────────────────────────────

const map = $('minimap').getContext('2d');
let mapBase = null;
function mapPoint(x, z) {
  const k = 190 / world.size;
  return [110 - (x - world.center[0]) * k, 110 - (z - world.center[1]) * k];
}
function drawMapBase() {
  mapBase = document.createElement('canvas');
  mapBase.width = mapBase.height = 220;
  const g = mapBase.getContext('2d');
  for (const [width, color] of [[15, '#10182099'], [9, '#ffffff']]) {
    g.lineWidth = width; g.strokeStyle = color; g.lineJoin = 'round';
    g.beginPath();
    world.segments.forEach((seg, i) => { const [x, y] = mapPoint(seg.x, seg.z); if (i) g.lineTo(x, y); else g.moveTo(x, y); });
    g.closePath(); g.stroke();
  }
  const [x, y] = mapPoint(world.segments[0].x, world.segments[0].z);
  g.fillStyle = '#e5383b'; g.fillRect(x - 6, y - 3, 12, 6);
}

let countShown = '';
let hudAt = 0;
function renderHud(now) {
  const playing = state.phase === 'playing' && !!last;
  $('hud').classList.toggle('hidden', !playing);
  $('pad').classList.toggle('hidden', !(playing && touchOnly && me.on && !me.auto));

  // 카운트다운·멈춤
  let count = '';
  if (playing) {
    const hold = last.hold - since(now);
    if (last.paused) count = '화면을 가린 사람을 기다리는 중';
    else if (hold > 0) count = String(Math.min(3, Math.ceil(hold / 1000)));
    else if (last.hold > 0 || (last.t < 900 && last.t + since(now) < 900)) count = '출발!';
  }
  if (count !== countShown) {
    if (/^\d$/.test(count)) SFX.count();
    if (count === '출발!') SFX.go();
    countShown = count;
    $('count').textContent = count;
    $('count').className = !count ? 'hidden' : last.paused ? 'small' : '';
  }

  // 알림
  const wrong = playing && me.on && !me.auto && me.wrong > 0.8;
  if (wrong) { $('banner').textContent = '반대 방향입니다!'; $('banner').className = 'warn'; }
  else if (now >= bannerUntil) {
    const closing = playing && last.left !== null && !me.auto && me.on;
    $('banner').textContent = closing ? '마감까지 ' + Math.ceil(last.left / 1000) + '초' : '';
    $('banner').className = closing ? '' : 'hidden';
  }
  if (!playing || now - hudAt < 60) return;
  hudAt = now;

  const focus = mineIndex >= 0 ? mineIndex : last.k.findIndex((row) => row[7] === 1);
  const row = last.k[focus];
  const active = state.karts.filter((k) => !k.left).length;
  setText('rank', String(row[7]));
  setText('rank-of', '/ ' + active + '위');
  setText('lap', Math.min(state.laps, row[6] + 1) + ' / ' + state.laps + ' 바퀴');
  const finished = state.karts[focus].finished;
  setText('time', timeText(finished !== null ? finished : last.t + (running() ? since(now) : 0)));
  const item = ITEM[row[8]];
  setText('item-icon', item ? item.icon : '');
  setText('item-name', item ? item.name : '아이템 없음');
  $('item').classList.toggle('full', !!item);
  document.querySelector('#pad .pad-item').classList.toggle('full', !!item);
  setText('speed', String(Math.round(Math.abs(mineIndex >= 0 ? me.v : row[3]) * 4)));
  $('charge').style.width = Math.min(100, me.charge / 1.5 * 100) + '%';
  $('charge').className = me.charge >= 1.5 ? 'two' : '';
  setHtml('order', state.karts.map((k, i) => ({ k, i, rank: last.k[i][7] })).filter((e) => !e.k.left).sort((a, b) => a.rank - b.rank)
    .map((e) => '<li class="' + (e.i === mineIndex ? 'me' : '') + '"><i class="dot-' + e.i % 6 + '"></i>' + e.rank + ' ' + escapeHtml(e.k.nickname) + '</li>').join(''));

  map.clearRect(0, 0, 220, 220);
  map.drawImage(mapBase, 0, 0);
  views.forEach((view, i) => {
    if (state.karts[i].left) return;
    const [x, y] = mapPoint(view.x, view.z);
    map.beginPath();
    map.arc(x, y, i === mineIndex ? 9 : 6.5, 0, Math.PI * 2);
    map.fillStyle = '#' + COLORS[i % 6].toString(16).padStart(6, '0');
    map.fill();
    map.lineWidth = i === mineIndex ? 4 : 2;
    map.strokeStyle = i === mineIndex ? '#fff' : '#101820';
    map.stroke();
  });
}

// ───────────────────────────── 매 프레임 ─────────────────────────────

const eye = new THREE.Vector3();
const look = new THREE.Vector3();
let cameraYaw = null;
function moveCamera(dt, now) {
  const view = views[mineIndex >= 0 ? mineIndex : last ? last.k.findIndex((row) => row[7] === 1) : -1];
  let fov = 66;
  if (!view || state.phase !== 'playing') { // 대기 화면: 트랙 위를 천천히 돈다
    const t = reduced ? 0.6 : now / 9000;
    const radius = world.size * 0.5 + 45;
    camera.position.set(world.center[0] + Math.sin(t) * radius, world.size * 0.32 + 30, world.center[1] + Math.cos(t) * radius);
    camera.lookAt(world.center[0], 0, world.center[1]);
    cameraYaw = null;
  } else {
    const first = cameraYaw === null;
    if (first) cameraYaw = view.a;
    cameraYaw += turnTo(cameraYaw, view.a) * Math.min(1, dt * 6);
    const boosting = view.flames[0].visible;
    const distance = 8 + (boosting ? 1.2 : 0);
    const x = view.x - Math.sin(cameraYaw) * distance;
    const z = view.z - Math.cos(cameraYaw) * distance;
    const y = heightAt(view.x, view.z);
    eye.set(x, Math.max(y + 4.1, heightAt(x, z) + 2), z);
    const tx = view.x + Math.sin(cameraYaw) * 7;
    const tz = view.z + Math.cos(cameraYaw) * 7;
    look.set(tx, (y + heightAt(tx, tz)) / 2 + 1.3, tz);
    if (first) camera.position.copy(eye);
    camera.position.x = eye.x; camera.position.z = eye.z;
    camera.position.y += (eye.y - camera.position.y) * Math.min(1, dt * 8);
    camera.lookAt(look);
    fov = boosting && !reduced ? 80 : 66 + clamp(view.v, 0, 30) * 0.2;
  }
  // 세로로 긴 폰 화면에서는 옆이 좁아 보이므로 시야를 넓힌다.
  if (camera.aspect < 1) fov += 12;
  if (Math.abs(camera.fov - fov) > 0.05) { camera.fov += (fov - camera.fov) * Math.min(1, dt * 5); camera.updateProjectionMatrix(); }
}

let previous = 0;
function frame(now) {
  requestAnimationFrame(frame);
  const elapsed = Math.max(0, (now - previous) / 1000);
  previous = now;
  if (!state || !world || covered()) { engineSound(0, false); return; }
  const dt = Math.min(0.1, elapsed);
  const go = running();

  if (me.on && mineIndex >= 0 && views[mineIndex]) {
    if (go) {
      // 느린 기기에서도 운전 결과가 같도록 잘게 나누어 계산한다.
      const steps = Math.max(1, Math.ceil(dt / 0.02));
      for (let i = 0; i < steps; i += 1) drive(dt / steps);
      report(now);
    }
    const view = views[mineIndex];
    Object.assign(view, { x: me.x, z: me.z, a: me.a, v: go ? me.v : 0, slip: me.slip, steer: me.st });
    pose(view, me.x, me.z, me.a, me.slip, dt);
    dress(view, last.k[mineIndex], now, me.boost > 0);
  }
  if (last && state.phase !== 'lobby') {
    // 다른 카트: 받은 속도로 조금 앞을 내다보고, 거기로 부드럽게 따라간다.
    const ahead = go ? Math.min(0.3, since(now) / 1000) : 0;
    views.forEach((view, i) => {
      if (i === mineIndex && me.on) return;
      const [x, z, a, v, slip] = last.k[i];
      const tx = x + Math.sin(a) * v * ahead;
      const tz = z + Math.cos(a) * v * ahead;
      const ease = Math.hypot(tx - view.x, tz - view.z) > 25 ? 1 : Math.min(1, dt * 12);
      view.x += (tx - view.x) * ease;
      view.z += (tz - view.z) * ease;
      const turned = turnTo(view.a, a);
      view.steer += (clamp(turned * 4, -1, 1) - view.steer) * Math.min(1, dt * 8);
      view.a += turned * Math.min(1, dt * 10);
      view.v = go ? v : 0;
      view.slip += (slip - view.slip) * Math.min(1, dt * 8);
      pose(view, view.x, view.z, view.a, view.slip, dt);
      dress(view, last.k[i], now, !!(last.k[i][5] & 1));
    });
    for (const m of things.values()) {
      const t = m.userData;
      if (!t.fly) continue;
      const step = Math.min(0.2, since(now) / 1000) * 58;
      const x = t.x + Math.sin(t.a) * step;
      const z = t.z + Math.cos(t.a) * step;
      m.position.set(x, heightAt(x, z) + t.up, z);
      m.rotation.y = t.a;
      if (Math.random() < dt * 30) puff(x, m.position.y, z, 0xffffff, 0.35, 0.4);
    }
  }
  world.boxes.forEach((cube, i) => { cube.rotation.y = now / 700 + i; cube.rotation.x = 0.35; });
  stepPuffs(dt);
  engineSound(me.v, state.phase === 'playing' && me.on && !me.auto);
  renderHud(now);
  moveCamera(dt, now);

  const canvas = renderer.domElement;
  const width = canvas.clientWidth;
  const height = canvas.clientHeight;
  const ratio = Math.min(touchOnly ? 1.5 : 2, window.devicePixelRatio || 1);
  if (width && height && (canvas.width !== Math.floor(width * ratio) || canvas.height !== Math.floor(height * ratio))) {
    renderer.setPixelRatio(ratio);
    renderer.setSize(width, height, false);
    camera.aspect = width / height;
    camera.updateProjectionMatrix();
  }
  renderer.render(scene, camera);
}

// ───────────────────────────── 방 화면 ─────────────────────────────

let startConfirmOpen = false;
function renderStartConfirm() {
  if (startConfirmOpen && (state.phase === 'playing' || !state.canStart)) startConfirmOpen = false;
  $('start-confirm').classList.toggle('hidden', !startConfirmOpen);
  if (!startConfirmOpen) return;
  const joining = state.players.filter((p) => p.ready && p.connected !== false);
  const left = state.players.filter((p) => !joining.includes(p));
  const names = (list) => list.map((p) => p.nickname).join(', ');
  const bots = state.bots ? Math.max(0, 4 - joining.length) : 0;
  $('start-confirm-title').textContent = '준비한 ' + joining.length + '명으로 시작할까요?';
  $('start-confirm-ready').textContent = '준비: ' + names(joining) + (bots ? ' · 컴퓨터 카트 ' + bots + '대' : '');
  $('start-confirm-waiting').textContent = left.length ? '준비 안 함: ' + names(left) + ' · 이번 경주에서 빠집니다.' : '모두 준비했습니다.';
}
function closeStartConfirm() { startConfirmOpen = false; renderStartConfirm(); }

function resultHtml() {
  const { result } = state;
  if (!result) return '';
  return '<b>' + escapeHtml(result.message) + '</b><table><tr><th>순위</th><th>이름</th><th>기록</th><th>가장 빠른 바퀴</th></tr>' + result.ranking.map((r) =>
    '<tr class="' + (r.id === state.you.id ? 'me' : '') + '"><td>' + (r.rank === 1 ? '🏆 1위' : r.rank + '위') + '</td><td>' + escapeHtml(r.nickname) + '</td><td>'
    + (r.time === null ? (r.bot ? '-' : '완주 못 함') : timeText(r.time)) + '</td><td>' + (r.bestLap === null ? '-' : timeText(r.bestLap)) + '</td></tr>').join('') + '</table>';
}

let lastPhase = null;
function render() {
  const { you } = state;
  const playing = state.phase === 'playing';
  const started = playing && lastPhase !== 'playing';
  document.body.dataset.phase = state.phase;
  document.body.dataset.racing = playing && you.inGame ? '1' : '';
  $('phase').textContent = PHASE[state.phase] || state.phase;
  const chosen = state.tracks.find((t) => t.id === state.trackId);
  $('track-name').textContent = chosen.name;
  $('status-chip').textContent = playing ? '경주 중' : '1~6명';
  $('lobby').classList.toggle('hidden', playing);
  $('ready').textContent = you.ready ? '준비 취소' : '준비';
  $('ready').disabled = false;
  $('start').disabled = !state.canStart;

  let message;
  if (playing) message = you.inGame ? '3바퀴를 먼저 도는 사람이 이깁니다!' : '진행 중인 경주를 구경하고 있습니다. 다음 경주부터 참여할 수 있습니다.';
  else if (state.canStart) message = '준비한 ' + state.readyCount + '명으로 경주를 시작할 수 있습니다.';
  else if (state.readyCount > state.maxPlayers) message = state.maxPlayers + '명까지 할 수 있습니다. 준비한 사람을 줄여 주세요. (현재 ' + state.readyCount + '명)';
  else message = '준비를 누르면 시작할 수 있습니다. 혼자서도 할 수 있어요.';
  $('message').textContent = message;
  if (lastPhase !== state.phase) $('action-help').textContent = DEFAULT_HELP;

  setHtml('tracks', state.tracks.map((t) => '<button type="button" data-track="' + t.id + '" aria-pressed="' + (t.id === state.trackId) + '">' + escapeHtml(t.name) + '<small>' + escapeHtml(t.level) + '</small></button>').join(''));
  $('bots').checked = state.bots;
  setHtml('players', state.players.map((p) => {
    const status = p.connected === false ? '끊김' : !playing ? (p.ready ? '준비' : '대기') : p.inGame ? '경주 중' : '구경';
    return '<div class="player" data-id="' + p.id + '" data-initial="' + escapeHtml(Array.from(p.nickname)[0] || '나') + '"><b>' + escapeHtml(p.nickname)
      + (p.id === you.id ? ' (나)' : '') + '</b><small></small><span class="status">' + status + '</span></div>';
  }).join(''));
  $('result').classList.toggle('hidden', !state.result || playing);
  setHtml('result', resultHtml());
  setHtml('history', state.history.slice().reverse().map((item) => '<div>' + escapeHtml(item.text) + '</div>').join(''));

  if (renderer) {
    buildWorld();
    buildKarts();
    // 처음 들어왔거나 새 경주면 상태에 실려 온 움직임부터 그린다(다음 틱까지 빈 화면이 되지 않게).
    if (state.now && (started || !last || last.n !== state.raceNo || !playing)) onTick(state.now);
    if (!state.now) { last = null; mineIndex = -1; me.on = false; syncThings(); world.boxes.forEach((cube) => { cube.visible = true; }); }
  }
  if (started) { clearKeys(); cameraYaw = null; if (document.activeElement) document.activeElement.blur(); }
  renderStartConfirm();
  lastPhase = state.phase;
}

// ───────────────────────────── 조작 ─────────────────────────────

const KEYS = {
  ArrowLeft: 'left', KeyA: 'left', ArrowRight: 'right', KeyD: 'right', ArrowUp: 'up', KeyW: 'up', ArrowDown: 'brake', KeyS: 'brake',
  ShiftLeft: 'drift', ShiftRight: 'drift', KeyX: 'drift', Space: 'item', KeyZ: 'item',
};
const racing = () => !!state && state.phase === 'playing' && me.on;
document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape' && startConfirmOpen) { closeStartConfirm(); return; }
  const key = KEYS[event.code];
  if (!key || !racing() || event.ctrlKey || event.metaKey || event.altKey) return;
  event.preventDefault();
  if (key === 'item') { if (!event.repeat) useItem(); } else keys[key] = true;
});
document.addEventListener('keyup', (event) => {
  const key = KEYS[event.code];
  if (!key) return;
  if (racing()) event.preventDefault(); // 초점이 남은 버튼이 Space로 눌리지 않게
  if (key !== 'item') keys[key] = false;
});
window.addEventListener('blur', clearKeys);
document.addEventListener('boss-cover-state', clearKeys);

document.querySelectorAll('#pad button').forEach((button) => {
  const { key } = button.dataset;
  const set = (down) => { button.classList.toggle('down', down); if (key !== 'item') keys[key] = down; };
  button.addEventListener('pointerdown', (event) => {
    event.preventDefault();
    audioReady();
    try { button.setPointerCapture(event.pointerId); } catch { /* 이미 뗀 손가락 */ }
    set(true);
    if (key === 'item') useItem();
  });
  for (const type of ['pointerup', 'pointercancel', 'lostpointercapture']) button.addEventListener(type, () => set(false));
  button.addEventListener('contextmenu', (event) => event.preventDefault());
  button.addEventListener('touchstart', (event) => event.preventDefault(), { passive: false }); // 길게 눌러 글자 선택·확대 막기
});

$('ready').onclick = () => {
  $('ready').disabled = true; // 다음 상태가 오면 풀린다
  setTimeout(() => { $('ready').disabled = false; }, 1500);
  send('ready', { ready: !state.you.ready });
};
$('leave').onclick = (event) => { event.preventDefault(); if (socket) socket.leave(); };
$('start').onclick = () => { audioReady(); startConfirmOpen = true; renderStartConfirm(); };
$('start-cancel').onclick = closeStartConfirm;
$('start-go').onclick = () => { closeStartConfirm(); send('start'); };
$('tracks').onclick = (event) => { const button = event.target.closest('[data-track]'); if (button) send('track', { track: button.dataset.track }); };
$('bots').onchange = () => send('bots', { on: $('bots').checked });
function showSound() { $('sound').setAttribute('aria-pressed', String(soundOn)); $('sound').textContent = soundOn ? '🔊 효과음' : '🔇 효과음 꺼짐'; }
$('sound').onclick = () => {
  soundOn = !soundOn;
  try { localStorage.setItem(SOUND_KEY, soundOn ? 'on' : 'off'); } catch { /* 저장 못 해도 이번 화면에서는 동작한다 */ }
  showSound();
  $('sound').blur();
  if (soundOn) SFX.pick();
};
showSound();
document.querySelectorAll('button[data-help]').forEach((button) => {
  const showHelp = () => { $('action-help').textContent = button.dataset.help; };
  button.addEventListener('mouseenter', showHelp);
  button.addEventListener('focus', showHelp);
  button.addEventListener('touchstart', showHelp, { passive: true });
});

if (renderer) requestAnimationFrame(frame);
else { $('banner').textContent = '이 브라우저에서는 3D 화면을 열 수 없습니다.'; $('banner').className = 'warn'; }

socket = window.GameSocket.open({
  game: 'kart',
  tokenKey: TOKEN_KEY,
  nickname,
  onMessage(data) {
    if (data.type === 'error') { showError(data.message); if (state) render(); return; }
    if (data.type === 'kartTick') { if (renderer) onTick(data); return; }
    if (data.type === 'kartState') { state = data; render(); }
  },
});
