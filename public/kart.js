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
const nickname = sessionStorage.getItem(NAME_KEY);
if (!nickname) location.href = '/';

const $ = (id) => document.getElementById(id);
const escapeHtml = (value) => { const el = document.createElement('div'); el.textContent = value; return el.innerHTML; };
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
const turnTo = (from, to) => Math.atan2(Math.sin(to - from), Math.cos(to - from));
const touchOnly = window.matchMedia('(hover: none)').matches;
const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;

// 고를 수 있는 캐릭터. 개수는 서버(web/kart-room.js의 LOOKS)와 같아야 한다.
const LOOKS = [
  { name: '곰이', kart: 0xf0342c, fur: 0xb8733a, muzzle: 0xf2d3a8, ears: 'round' },
  { name: '토토', kart: 0x1f7cf2, fur: 0xf7f7fb, muzzle: 0xffffff, ears: 'long' },
  { name: '치즈', kart: 0xffc21a, fur: 0xf59a35, muzzle: 0xfff0d8, ears: 'point' },
  { name: '개굴', kart: 0x35b84a, fur: 0x7fd650, muzzle: 0xc9f29b, ears: 'eyes' },
  { name: '포도', kart: 0x8d4fe0, fur: 0x8b91b5, muzzle: 0xe4e7f5, ears: 'point' },
  { name: '꿀꿀', kart: 0xff6fae, fur: 0xffb3cb, muzzle: 0xff8fb2, ears: 'round' },
];
const hex = (color) => '#' + color.toString(16).padStart(6, '0');
function faceSvg(look) {
  const { kart, fur, muzzle, ears } = LOOKS[look] || LOOKS[0];
  const f = 'fill="' + hex(fur) + '"';
  const line = ' stroke="#0d2350" stroke-width="3" stroke-linejoin="round"';
  const EARS = {
    round: '<circle cx="19" cy="20" r="9" ' + f + line + '/><circle cx="45" cy="20" r="9" ' + f + line + '/>',
    long: '<ellipse cx="24" cy="15" rx="6" ry="13" ' + f + line + '/><ellipse cx="40" cy="15" rx="6" ry="13" ' + f + line + '/>',
    point: '<path d="M15 32V9l16 11zM49 32V9L33 20z" ' + f + line + '/>',
    eyes: '<circle cx="22" cy="19" r="9" ' + f + line + '/><circle cx="42" cy="19" r="9" ' + f + line + '/>',
  };
  const eyeY = ears === 'eyes' ? 19 : 35;
  return '<svg class="face" viewBox="0 0 64 64" aria-hidden="true"><circle cx="32" cy="32" r="31" fill="' + hex(kart) + '"/>' + EARS[ears]
    + '<ellipse cx="32" cy="38" rx="20" ry="18" ' + f + line + '/><ellipse cx="32" cy="45" rx="10" ry="7" fill="' + hex(muzzle) + '"/>'
    + '<circle cx="' + (ears === 'eyes' ? 22 : 24) + '" cy="' + eyeY + '" r="3.500" fill="#0d2350"/><circle cx="' + (ears === 'eyes' ? 42 : 40) + '" cy="' + eyeY + '" r="3.500" fill="#0d2350"/>'
    + '<path d="M29 42h6l-3 3zM32 45v2" fill="#0d2350" stroke="#0d2350" stroke-width="1.500"/></svg>';
}
// 아이템 그림. 이모지는 기기마다 다르게(또는 빈 네모로) 나와서 직접 그린다.
const svg = (body) => '<svg viewBox="0 0 64 64" aria-hidden="true" stroke="#0d2350" stroke-width="3" stroke-linejoin="round" stroke-linecap="round">' + body + '</svg>';
const ITEM = {
  boost: { name: '부스터', help: '잠깐 아주 빨라집니다.', icon: svg('<path d="M10 40c-7 3-7 12 0 14 4-2 9-5 12-9z" fill="#ffd21e"/><rect x="14" y="20" width="40" height="22" rx="10" transform="rotate(-40 34 31)" fill="#2fa8ff"/><path d="m43 12 8 9" stroke="#fff" stroke-width="5"/><path d="M24 35 39 22" stroke="#bfe6ff" stroke-width="5"/>') },
  banana: { name: '바나나', help: '뒤에 놓아 밟은 카트를 미끄러뜨립니다.', icon: svg('<path d="M46 8c3 26-8 42-33 43-4 0-5 5-1 6 30 6 50-14 42-48z" fill="#ffe03a"/><path d="M45 9c3 0 6 0 9-1l-1-4h-7z" fill="#8a5a1c"/>') },
  missile: { name: '미사일', help: '바로 앞 카트를 쫓아가 맞힙니다.', icon: svg('<path d="m18 38-9 2 8-13zM28 48l-2 9 12-8z" fill="#ffd21e"/><path d="M17 39C22 22 36 9 55 9c0 19-13 33-30 38z" fill="#ff4a3d"/><circle cx="41" cy="23" r="5" fill="#fff"/><path d="m15 49-6 6" stroke="#ff7a1a" stroke-width="6"/>') },
  shield: { name: '방패', help: '8초 동안 공격을 한 번 막습니다.', icon: svg('<path d="M32 6c8 6 15 7 22 7 1 22-6 37-22 45C16 50 9 35 10 13c7 0 14-1 22-7z" fill="#41d07a"/><path d="M32 15c5 3 9 4 14 5-1 14-5 23-14 29z" fill="#b9f5cd" stroke="none"/>') },
  bomb: { name: '물폭탄', help: '앞 카트 자리에 터져 물방울에 가둡니다.', icon: svg('<path d="M32 10c-14 0-23 10-23 23s10 24 23 24 23-11 23-24S46 10 32 10z" fill="#45b8ff"/><path d="M27 10 24 4h16l-3 6z" fill="#1f7cf2"/><path d="M19 32c0-7 4-12 10-13" stroke="#fff" stroke-width="5" fill="none"/>') },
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
const kmh = (v) => Math.round(Math.abs(v) * 6.3);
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
const camera = new THREE.PerspectiveCamera(58, 1, 0.5, 1500);
scene.add(camera);
const hemi = new THREE.HemisphereLight(0xffffff, 0x9fb88a, 2.3);
const sun = new THREE.DirectionalLight(0xfff6e0, 2.1);
sun.position.set(60, 120, 40);
scene.add(hemi, sun);

const THEMES = {
  meadow: { sky: [0x2f9bf2, 0xc9f0ff], far: 0x86cfa0, ground: 0x7fd34e, ground2: 0x74ca45, side: 0xa6e36a, road: 0x6b7384, road2: 0x656d7e, wall: [0xffffff, 0xff4a3d], hills: 5 },
  desert: { sky: [0x3fb0ea, 0xffe9bd], far: 0xe3b27c, ground: 0xe9b968, ground2: 0xe3b05d, side: 0xf3cd8a, road: 0x9c7f6b, road2: 0x957863, wall: [0xfff4da, 0xf07a2b], hills: 6 },
  snow: { sky: [0x4a8fe6, 0xe6f4ff], far: 0xb9d3ee, ground: 0xe3edf7, ground2: 0xd8e5f2, side: 0xbfd6ec, road: 0x7486a3, road2: 0x6d7f9c, wall: [0xffffff, 0x2f86f7], hills: 7 },
};
let hills = 0;
const heightAt = (x, z) => hills * (Math.sin(x * 0.021 + 1) * Math.cos(z * 0.018) + 0.35 * Math.sin((x + z) * 0.031));

const lambert = (color, extra) => new THREE.MeshLambertMaterial({ color, ...extra });
const glossy = (color) => new THREE.MeshPhongMaterial({ color, shininess: 90, specular: 0x666666 });
function mesh(geometry, material, x = 0, y = 0, z = 0) {
  const m = new THREE.Mesh(geometry, material);
  m.position.set(x, y, z);
  return m;
}

let world = null; // { id, group, segments, length, half, limit, boxes, pads }
const GEO = {
  box: new THREE.BoxGeometry(1, 1, 1), sphere: new THREE.SphereGeometry(1, 24, 18),
  cyl: new THREE.CylinderGeometry(1, 1, 1, 14), cone: new THREE.ConeGeometry(1, 1, 12), roof: new THREE.ConeGeometry(1, 1, 4).rotateY(Math.PI / 4),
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
  for (const [geometry, material, sx, sy, sz, ox, oy, oz] of parts) {
    const many = new THREE.InstancedMesh(geometry, material, spots.length);
    spots.forEach(({ x, z, size }, i) => {
      matrix.compose(new THREE.Vector3(x + ox * size, heightAt(x, z) + oy * size, z + oz * size), turn, new THREE.Vector3(sx * size, sy * size, sz * size));
      many.setMatrixAt(i, matrix);
    });
    many.frustumCulled = false;
    group.add(many);
  }
}

function canvasTexture(width, height, draw) {
  const canvas = document.createElement('canvas');
  canvas.width = width; canvas.height = height;
  draw(canvas.getContext('2d'));
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = 4;
  return texture;
}
const boxMaterial = new THREE.MeshLambertMaterial({
  emissive: 0x332200,
  map: canvasTexture(128, 128, (g) => {
    g.fillStyle = '#ffb01e'; g.fillRect(0, 0, 128, 128);
    g.strokeStyle = '#fff3c4'; g.lineWidth = 14; g.strokeRect(7, 7, 114, 114);
    g.fillStyle = '#ffffff'; g.strokeStyle = '#c24700'; g.lineWidth = 12; g.lineJoin = 'round';
    g.font = 'italic bold 88px sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
    g.strokeText('?', 62, 69); g.fillText('?', 62, 69);
  }),
});
// 도로 위에 붙는 그림(출발선·가속 발판)은 도로와 깊이가 겹쳐 깜빡이지 않게 앞으로 당겨 그린다.
const decal = (map) => new THREE.MeshBasicMaterial({ map, transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -4, polygonOffsetUnits: -8 });
const padTexture = canvasTexture(128, 192, (g) => {
  g.fillStyle = '#0d2350'; g.beginPath(); g.roundRect(4, 4, 120, 184, 20); g.fill();
  g.lineWidth = 22; g.lineJoin = 'round'; g.lineCap = 'round';
  [['#ff7a1a', 150], ['#ffb01e', 104], ['#ffe03a', 58]].forEach(([color, y]) => { g.strokeStyle = color; g.beginPath(); g.moveTo(28, y); g.lineTo(64, y - 30); g.lineTo(100, y); g.stroke(); });
});
/** 땅의 굴곡을 따라 눕는 네모(가로 w, 앞뒤 l). */
function groundPatch(x, z, a, w, l, material, up) {
  const geometry = new THREE.PlaneGeometry(w, l, Math.max(1, Math.round(w / 2)), Math.max(1, Math.round(l / 2))).rotateX(-Math.PI / 2).rotateY(a + Math.PI);
  const p = geometry.attributes.position;
  for (let i = 0; i < p.count; i += 1) { p.setX(i, p.getX(i) + x); p.setZ(i, p.getZ(i) + z); p.setY(i, heightAt(p.getX(i), p.getZ(i)) + up); }
  return new THREE.Mesh(geometry, material);
}

// 하늘: 카메라를 따라다니는 큰 공. 위는 진하고 지평선은 밝다.
const sky = mesh(new THREE.SphereGeometry(1200, 24, 16), new THREE.MeshBasicMaterial({ vertexColors: true, side: THREE.BackSide, fog: false, depthWrite: false }));
sky.frustumCulled = false;
sky.renderOrder = -1;
scene.add(sky);
function paintSky([high, low]) {
  const p = sky.geometry.attributes.position;
  const colors = new Float32Array(p.count * 3);
  const [a, b] = [new THREE.Color(low), new THREE.Color(high)];
  for (let i = 0; i < p.count; i += 1) a.clone().lerp(b, clamp(p.getY(i) / 1200 * 2.2, 0, 1)).toArray(colors, i * 3);
  sky.geometry.setAttribute('color', new THREE.BufferAttribute(colors, 3));
}

function buildWorld() {
  if (world && world.id === state.trackId) return;
  if (world) {
    scene.remove(world.group);
    world.group.traverse((o) => {
      // 여러 트랙이 같이 쓰는 도형·재질(GEO, 상자)은 남긴다.
      if (o.geometry && !Object.values(GEO).includes(o.geometry)) o.geometry.dispose();
      if (o.isInstancedMesh) o.dispose();
      if (o.material && o.material !== boxMaterial) { if (o.material.map && o.material.map !== padTexture) o.material.map.dispose(); o.material.dispose(); }
    });
  }
  const theme = THEMES[state.trackId] || THEMES.meadow;
  const { points, half, shoulder } = state.track;
  const limit = half + shoulder;
  hills = theme.hills;
  paintSky(theme.sky);
  scene.fog = new THREE.Fog(theme.sky[1], 160, 620);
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
    // 도로 밑의 땅은 내려서 도로와 겹쳐 깜빡이지 않게 한다.
    const near = Math.sqrt(points.reduce((min, p) => Math.min(min, (p[0] - x) ** 2 + (p[1] - z) ** 2), Infinity));
    spots.setY(i, heightAt(x, z) - (near < limit - 5 ? 2 : 0));
    const c = (Math.floor(x / 16) + Math.floor(z / 16)) % 2 ? one : two;
    c.toArray(tint, i * 3);
  }
  land.setAttribute('color', new THREE.BufferAttribute(tint, 3));
  land.computeVertexNormals();
  group.add(new THREE.Mesh(land, new THREE.MeshLambertMaterial({ vertexColors: true, polygonOffset: true, polygonOffsetFactor: 3, polygonOffsetUnits: 12 })));

  // 길은 갓길·줄무늬·도로·점선을 한 장으로 그린다. 여러 장을 겹치면 멀리서 서로 파고들어 깨져 보인다.
  const across = [-limit, -(half + 2.5), -(half + 0.9), -half, -half + 0.35, -half + 0.6, -3.4, -0.17, 0.17, 3.4, half - 0.6, half - 0.35, half, half + 0.9, half + 2.5, limit];
  group.add(ribbon(points, normals, across.map((lat) => [lat, 0.14]), (i, k) => {
    if (k < 2 || k > 12) return theme.side;
    if (k === 2 || k === 12) return i % 2 ? 0xffffff : theme.wall[1];
    if (k === 4 || k === 10) return 0xffffff;
    if (k === 7) return i % 4 < 2 ? 0xffffff : theme.road;
    return Math.floor(i / 2) % 2 ? theme.road : theme.road2;
  }));
  // 벽: 두툼한 색 블록
  for (const side of [-1, 1]) {
    group.add(ribbon(points, normals, [[0, 0], [0.1, 1], [0.45, 1.25], [0.85, 1], [0.95, 0]].map(([out, up]) => [side * (limit + out), up]), (i) => theme.wall[Math.floor(i / 2) % 2]));
  }

  // 출발선과 문
  const first = segments[0];
  const facing = Math.atan2(first.dx, first.dz);
  const checker = canvasTexture(448, 128, (g) => { for (let i = 0; i < 14; i += 1) for (let k = 0; k < 4; k += 1) { g.fillStyle = (i + k) % 2 ? '#14161f' : '#ffffff'; g.fillRect(i * 32, k * 32, 32, 32); } });
  group.add(groundPatch(first.x, first.z, facing, half * 2, 4, decal(checker), 0.17));
  const start = new THREE.Group();
  for (const side of [-1, 1]) {
    const post = mesh(GEO.cyl, glossy(0xffd21e), side * (limit - 1), 4.6, 0);
    post.scale.set(0.8, 9.2, 0.8);
    const knob = mesh(GEO.sphere, glossy(0xff4a3d), side * (limit - 1), 9.8, 0);
    knob.scale.setScalar(1.3);
    const foot = mesh(GEO.cyl, glossy(0x0d2350), side * (limit - 1), 0.6, 0);
    foot.scale.set(1.3, 1.2, 1.3);
    start.add(post, knob, foot);
  }
  const signTexture = canvasTexture(1024, 160, (g) => {
    g.fillStyle = '#1b74e8'; g.fillRect(0, 0, 1024, 160);
    for (let i = 0; i < 128; i += 1) { g.fillStyle = (i + Math.floor(i / 64)) % 2 ? '#ffffff' : '#0d2350'; g.fillRect((i % 64) * 16, i < 64 ? 0 : 144, 16, 16); }
    g.font = 'italic bold 100px sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle'; g.lineJoin = 'round';
    g.strokeStyle = '#0d2350'; g.lineWidth = 16; g.strokeText('START', 512, 84);
    g.fillStyle = '#ffd21e'; g.fillText('START', 512, 84);
  });
  const board = mesh(GEO.box, new THREE.MeshLambertMaterial({ color: 0x1b74e8 }), 0, 8, 0);
  board.scale.set(limit * 2 - 3, 3.4, 0.7);
  start.add(board);
  for (const back of [0, Math.PI]) {
    const face = mesh(new THREE.PlaneGeometry(limit * 2 - 3.2, 3.2), new THREE.MeshBasicMaterial({ map: signTexture }), 0, 8, back ? -0.42 : 0.42);
    face.rotation.y = back;
    start.add(face);
  }
  start.position.set(first.x, heightAt(first.x, first.z), first.z);
  start.rotation.y = facing;
  group.add(start);
  for (const [x, z, a] of state.track.pads) group.add(groundPatch(x, z, a, 4.6, 6, decal(padTexture), 0.17));

  // 굽은 길 바깥에 방향 표지판
  const arrow = canvasTexture(192, 96, (g) => { g.fillStyle = '#ff4a3d'; g.fillRect(0, 0, 192, 96); g.strokeStyle = '#fff'; g.lineWidth = 16; for (const x of [28, 82, 136]) { g.beginPath(); g.moveTo(x, 16); g.lineTo(x + 30, 48); g.lineTo(x, 80); g.stroke(); } });
  arrow.wrapS = THREE.RepeatWrapping;
  const [toRight, toLeft] = [arrow, arrow.clone()];
  toLeft.repeat.x = -1;
  let signed = -99;
  segments.forEach((seg, i) => {
    const later = segments[(i + 5) % n];
    const bend = turnTo(Math.atan2(seg.dx, seg.dz), Math.atan2(later.dx, later.dz));
    if (Math.abs(bend) < 0.5 || i - signed < 4) return;
    signed = i;
    const at = segments[(i + 3) % n];
    const out = Math.sign(bend) * (limit + 1.6); // 왼쪽으로 굽으면(각도가 커지면) 바깥은 오른쪽
    const x = at.x + normals[(i + 3) % n][0] * out;
    const z = at.z + normals[(i + 3) % n][1] * out;
    const sign = mesh(new THREE.PlaneGeometry(4.6, 2.3), new THREE.MeshBasicMaterial({ map: bend > 0 ? toLeft : toRight, side: THREE.DoubleSide }), x, heightAt(x, z) + 2.5, z);
    sign.rotation.y = Math.atan2(seg.x - x, seg.z - z);
    group.add(sign);
  });

  decorate(group, box, points, limit);

  const boxes = state.track.boxes.map(([x, z]) => {
    const cube = mesh(GEO.box, boxMaterial, x, heightAt(x, z) + 1.35, z);
    cube.scale.setScalar(1.5);
    group.add(cube);
    return cube;
  });

  scene.add(group);
  world = { id: state.trackId, group, segments, length: total, half, limit, boxes, center: [(box.x0 + box.x1) / 2, (box.z0 + box.z1) / 2], size: Math.max(w, d) - 400 };
  drawMapBase();
}

/** 벽 바깥의 풍경. 같은 트랙은 모두에게 같은 풍경이다. */
function decorate(group, box, points, limit) {
  const theme = THEMES[state.trackId];
  const random = seeded(state.trackId.length * 7919 + points.length);
  const w = box.x1 - box.x0;
  const d = box.z1 - box.z0;
  /** 길에서 from~to만큼 떨어진 자리 count곳. taken과도 겹치지 않는다. */
  const taken = [];
  const place = (count, from, to, size, room) => {
    const found = [];
    for (let tries = 0; tries < count * 40 && found.length < count; tries += 1) {
      const x = box.x0 + random() * w;
      const z = box.z0 + random() * d;
      const near = Math.sqrt(points.reduce((min, p) => Math.min(min, (p[0] - x) ** 2 + (p[1] - z) ** 2), Infinity));
      if (near < limit + from || near > limit + to || taken.some((t) => (t.x - x) ** 2 + (t.z - z) ** 2 < (t.room + room) ** 2)) continue;
      const spot = { x, z, size: size[0] + random() * (size[1] - size[0]), room };
      found.push(spot); taken.push(spot);
    }
    return found;
  };
  const many = (parts, spots) => { if (spots.length) scatter(group, parts, spots); };
  const [box1, ball, tube, cone, roof] = [GEO.box, GEO.sphere, GEO.cyl, GEO.cone, GEO.roof];
  // scatter의 줄: 도형, 재질, 크기 셋, 옆·위·앞으로 옮기기
  const house = (wall, top) => [[box1, lambert(wall), 5, 4, 5, 0, 2, 0], [roof, lambert(top), 4.6, 3, 4.6, 0, 5.5, 0], [box1, lambert(0x7a4a25), 1.3, 2.2, 5.1, 0, 1.1, 0], [box1, lambert(0xbfe9ff), 5.1, 1, 1.2, 0, 2.5, 0], [box1, lambert(0xffffff), 0.8, 1.8, 0.8, 1.6, 6, 1]];
  if (state.trackId === 'meadow') {
    for (const [wall, top] of [[0xfff3d6, 0xff5a4a], [0xffe0ec, 0x3f8ff5], [0xe3f6ff, 0xffa62b]]) many(house(wall, top), place(7, 9, 40, [1, 1.5], 7));
    many([[tube, lambert(0xfff2dc), 0.9, 3, 0.9, 0, 1.5, 0], [ball, lambert(0xff4a5f), 3, 1.7, 3, 0, 3.2, 0], [ball, lambert(0xffffff), 0.7, 0.4, 0.7, 1.2, 4.6, 0.8], [ball, lambert(0xffffff), 0.6, 0.4, 0.6, -1.4, 4.4, 0.6], [ball, lambert(0xffffff), 0.6, 0.4, 0.6, 0.1, 4.55, -1.4]], place(26, 4, 30, [0.8, 1.7], 4));
    many([[tube, lambert(0x9a6236), 0.45, 3, 0.45, 0, 1.5, 0], [ball, lambert(0x3fb04e), 2.5, 2.3, 2.5, 0, 4.4, 0], [ball, lambert(0x5cc85d), 1.8, 1.7, 1.8, 0.4, 6.1, 0.2]], place(150, 4, 170, [0.9, 1.7], 3));
    for (const color of [0xffffff, 0xffd21e, 0xff8fc0]) many([[ball, lambert(color), 0.45, 0.3, 0.45, 0, 0.7, 0], [tube, lambert(0x4aa53f), 0.08, 0.7, 0.08, 0, 0.35, 0]], place(70, 2, 26, [0.9, 1.4], 0.5));
  } else if (state.trackId === 'desert') {
    many([[roof, lambert(0xefc06b), 22, 26, 22, 0, 12, 0]], place(4, 45, 150, [0.9, 1.7], 28));
    many(house(0xf7e3bd, 0xd97a3a), place(9, 9, 40, [0.9, 1.3], 7));
    many([[tube, lambert(0x3fae62), 0.7, 5, 0.7, 0, 2.5, 0], [ball, lambert(0x3fae62), 0.7, 0.7, 0.7, 0, 5, 0], [box1, lambert(0x3fae62), 3, 0.7, 0.7, 0, 2.8, 0], [tube, lambert(0x3fae62), 0.4, 1.8, 0.4, 1.5, 3.5, 0], [tube, lambert(0x3fae62), 0.4, 1.4, 0.4, -1.5, 3.3, 0], [ball, lambert(0xff6fae), 0.45, 0.35, 0.45, 0, 5.7, 0]], place(90, 4, 140, [0.8, 1.5], 3));
    many([[ball, lambert(0xd98c4f), 2.6, 1.9, 2.2, 0, 0.6, 0], [ball, lambert(0xe39c5f), 1.6, 1.5, 1.6, 1.8, 0.6, 0.8]], place(50, 4, 140, [0.7, 2.2], 5));
    many([[tube, lambert(0xa87442), 0.4, 6, 0.4, 0, 3, 0], ...[[1, 0], [-1, 0], [0, 1], [0, -1]].map(([x, z]) => [ball, lambert(0x4fbf57), x ? 1.9 : 0.55, 0.28, z ? 1.9 : 0.55, x * 1.7, 5.9, z * 1.7])], place(34, 4, 50, [0.9, 1.4], 4));
  } else {
    many([[ball, lambert(0xf2f9ff), 4, 3.4, 4, 0, 0, 0], [tube, lambert(0xc4def5), 1.4, 1.6, 6, 0, 0.6, 1.6]], place(12, 8, 40, [0.9, 1.3], 7));
    many(house(0xd99b66, 0xffffff), place(9, 9, 40, [1, 1.4], 7));
    many([[ball, lambert(0xffffff), 1.5, 1.4, 1.5, 0, 1.2, 0], [ball, lambert(0xffffff), 1, 1, 1, 0, 3.1, 0], [tube, lambert(0x2b3148), 0.75, 0.9, 0.75, 0, 4.3, 0], [tube, lambert(0x2b3148), 1.15, 0.12, 1.15, 0, 3.9, 0], [tube, lambert(0xff4a3d), 0.95, 0.35, 0.95, 0, 2.35, 0]], place(16, 3, 16, [0.9, 1.4], 4));
    many([[tube, lambert(0x8a5a36), 0.45, 2, 0.45, 0, 1, 0], [cone, lambert(0x2f8f73), 2.9, 3.6, 2.9, 0, 3.2, 0], [cone, lambert(0x3aa583), 2.3, 3.2, 2.3, 0, 5, 0], [cone, lambert(0xffffff), 1.6, 2.8, 1.6, 0, 6.9, 0]], place(170, 4, 170, [0.8, 1.7], 3));
    many([[cone, lambert(0x9fe0ff, { emissive: 0x1a4a66 }), 0.9, 4, 0.9, 0, 2, 0], [cone, lambert(0xc8f0ff, { emissive: 0x1a4a66 }), 0.6, 2.6, 0.6, 1, 1.3, 0.4]], place(34, 3, 40, [0.8, 1.6], 3));
  }
  // 먼 산과 구름(안개를 타지 않는 옅은 색). 구름은 불투명해야 공끼리 겹친 자국이 생기지 않는다.
  const [cx, cz] = [(box.x0 + box.x1) / 2, (box.z0 + box.z1) / 2];
  const ring = Array.from({ length: 34 }, (_, i) => { const a = (i + random() * 0.6) / 34 * Math.PI * 2; const r = Math.hypot(w, d) / 2 * (0.95 + random() * 0.3); return { x: cx + Math.sin(a) * r, z: cz + Math.cos(a) * r, size: 1 + random() * 0.9 }; });
  many([[state.trackId === 'snow' ? cone : ball, new THREE.MeshBasicMaterial({ color: theme.far, fog: false }), 55, state.trackId === 'snow' ? 80 : 30, 55, 0, 0, 0]], ring);
  const clouds = Array.from({ length: 26 }, () => { const a = random() * Math.PI * 2; const r = 180 + random() * 420; return { x: cx + Math.sin(a) * r, z: cz + Math.cos(a) * r, size: 7 + random() * 9 }; });
  const cloud = new THREE.MeshBasicMaterial({ color: 0xffffff, fog: false });
  many([[ball, cloud, 1.5, 0.8, 1, 0, 11, 0], [ball, cloud, 1, 0.55, 0.8, 1.3, 10.8, 0.1], [ball, cloud, 0.9, 0.5, 0.8, -1.3, 10.8, 0]], clouds);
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

const KART_SIZE = 0.66; // 도로 너비 14에 카트 너비 1.6쯤
const tire = lambert(0x23252f);
const metal = glossy(0xd9dee8);
const white = glossy(0xffffff);
const black = glossy(0x14161f);

/** 모서리가 둥근 납작한 판(가로 w, 앞뒤 l, 두께 h). 앞이 +z. */
function slab(w, l, h, r, nose = 1) {
  const shape = new THREE.Shape();
  const [x, y, n] = [w / 2, l / 2, w / 2 * nose];
  shape.moveTo(-x + r, -y); shape.lineTo(x - r, -y); shape.quadraticCurveTo(x, -y, x, -y + r);
  shape.lineTo(n, y - r); shape.quadraticCurveTo(n, y, n - r * nose, y); shape.lineTo(-n + r * nose, y); shape.quadraticCurveTo(-n, y, -n, y - r);
  shape.lineTo(-x, -y + r); shape.quadraticCurveTo(-x, -y, -x + r, -y);
  const bevel = Math.min(0.14, h * 0.4);
  return new THREE.ExtrudeGeometry(shape, { depth: h - bevel * 2, bevelSize: bevel, bevelThickness: bevel, bevelSegments: 3, curveSegments: 6 })
    .translate(0, 0, -(h - bevel * 2) / 2).rotateX(Math.PI / 2);
}
const KART = {
  floor: slab(1.7, 3, 0.36, 0.4, 0.75), nose: slab(1.25, 1.2, 0.42, 0.4, 0.6), pod: slab(0.5, 1.5, 0.5, 0.2, 0.7), wing: slab(2, 0.5, 0.16, 0.18), seat: slab(1.1, 1, 0.24, 0.35),
  tire: new THREE.TorusGeometry(0.31, 0.19, 10, 20).rotateY(Math.PI / 2), ear: new THREE.ConeGeometry(0.27, 0.5, 12), pipe: new THREE.CylinderGeometry(0.15, 0.19, 0.6, 12).rotateX(Math.PI / 2),
  bubble: new THREE.SphereGeometry(1, 32, 24), handle: new THREE.TorusGeometry(0.28, 0.06, 8, 18),
};

function nameTag(text) {
  const chars = Array.from(text);
  const label = chars.length > 9 ? chars.slice(0, 8).join('') + '…' : text;
  const texture = canvasTexture(384, 72, (g) => {
    g.font = 'bold 42px sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle'; g.lineJoin = 'round';
    g.strokeStyle = '#0d2350'; g.lineWidth = 11; g.strokeText(label, 192, 38, 370);
    g.fillStyle = '#ffffff'; g.fillText(label, 192, 38, 370);
  });
  const sprite = new THREE.Sprite(new THREE.SpriteMaterial({ map: texture, transparent: true, depthWrite: false }));
  sprite.scale.set(4, 0.75, 1);
  sprite.position.y = 3.1;
  return sprite;
}

function makeKart(look, label) {
  const style = LOOKS[look] || LOOKS[0];
  const root = new THREE.Group();
  const body = new THREE.Group();
  const [paint, fur, muzzle] = [glossy(style.kart), lambert(style.fur), lambert(style.muzzle)];
  const own = [paint, fur, muzzle]; // 이 카트만 쓰는 재질(치울 때 버린다)
  const part = (parent, geometry, material, [sx, sy, sz], [x, y, z]) => {
    const m = mesh(geometry, material, x, y, z);
    m.scale.set(sx, sy, sz);
    parent.add(m);
    return m;
  };
  const same = [1, 1, 1];
  part(body, KART.floor, paint, same, [0, 0.45, 0]);
  part(body, KART.nose, paint, same, [0, 0.7, 1.15]);
  part(body, KART.nose, white, [0.35, 1.04, 1.02], [0, 0.71, 1.15]); // 가운데 흰 줄
  part(body, GEO.cyl, metal, [0.11, 1.6, 0.11], [0, 0.5, 1.85]).rotation.z = Math.PI / 2;
  for (const side of [-1, 1]) {
    part(body, KART.pod, paint, same, [side * 0.92, 0.6, -0.05]);
    part(body, GEO.sphere, white, [0.15, 0.13, 0.1], [side * 0.36, 0.82, 1.72]); // 전조등
    part(body, KART.pipe, metal, same, [side * 0.38, 0.72, -1.6]);
    part(body, GEO.box, black, [0.1, 0.55, 0.12], [side * 0.62, 1.15, -1.38]);
  }
  part(body, KART.seat, black, same, [0, 1, -0.82]).rotation.x = -1.2;
  part(body, KART.wing, paint, same, [0, 1.48, -1.42]);
  part(body, KART.handle, black, same, [0, 1.12, 0.42]).rotation.x = -0.5;

  // 운전자: 머리가 큰 동물
  const driver = new THREE.Group();
  driver.position.set(0, 0.95, -0.25);
  part(driver, GEO.sphere, paint, [0.46, 0.5, 0.4], [0, 0.2, 0]);
  part(driver, GEO.sphere, fur, [0.78, 0.72, 0.7], [0, 1.08, 0]);
  part(driver, GEO.sphere, muzzle, [0.34, 0.25, 0.22], [0, 0.9, 0.58]);
  part(driver, GEO.sphere, black, [0.08, 0.06, 0.05], [0, 1.02, 0.79]);
  for (const side of [-1, 1]) {
    if (style.ears === 'round') part(driver, GEO.sphere, fur, [0.27, 0.27, 0.16], [side * 0.55, 1.66, -0.05]);
    if (style.ears === 'long') part(driver, GEO.sphere, fur, [0.17, 0.62, 0.13], [side * 0.3, 2.1, -0.1]).rotation.z = -side * 0.18;
    if (style.ears === 'point') part(driver, KART.ear, fur, same, [side * 0.45, 1.78, -0.05]).rotation.z = -side * 0.3;
    if (style.ears === 'eyes') part(driver, GEO.sphere, fur, [0.28, 0.28, 0.28], [side * 0.42, 1.68, 0.12]);
    const eye = style.ears === 'eyes' ? [side * 0.42, 1.72, 0.36] : [side * 0.3, 1.18, 0.6];
    part(driver, GEO.sphere, black, [0.1, 0.13, 0.07], eye);
    part(driver, GEO.sphere, fur, [0.17, 0.17, 0.17], [side * 0.36, 0.28, 0.55]); // 손
  }
  part(driver, GEO.cyl, white, [0.42, 0.14, 0.38], [0, 0.52, 0]); // 목도리
  body.add(driver);

  const wheels = [[-1.02, 1.05], [1.02, 1.05], [-1.05, -1], [1.05, -1]].map(([x, z]) => {
    const hub = new THREE.Group();
    hub.position.set(x, 0.48, z);
    const spin = new THREE.Group();
    part(spin, KART.tire, tire, [1.25, 0.95, 0.95], [0, 0, 0]);
    part(spin, GEO.sphere, metal, [0.2, 0.24, 0.24], [0, 0, 0]);
    part(spin, GEO.box, paint, [0.42, 0.42, 0.1], [0, 0, 0]);
    hub.add(spin);
    body.add(hub);
    return { hub, spin };
  });
  const flames = [];
  for (const [color, wide, long] of [[0x38b6ff, 0.3, 1.7], [0xe8fbff, 0.16, 1.1]]) {
    const material = new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.9, depthWrite: false });
    own.push(material);
    for (const side of [-1, 1]) {
      const flame = part(body, GEO.cone, material, [wide, long, wide], [side * 0.38, 0.72, -1.9 - long / 2]);
      flame.rotation.x = -Math.PI / 2;
      flame.visible = false;
      flame.userData.long = long;
      flames.push(flame);
    }
  }
  // 방패와 물방울은 땅에 잘려 보이지 않게 땅 위로 다 나와 있고, 안쪽 카트가 잘 보이게 옅다.
  const bubble = (color, opacity) => {
    const material = new THREE.MeshPhongMaterial({ color, transparent: true, opacity, depthWrite: false, shininess: 120, specular: 0xffffff });
    own.push(material);
    const m = mesh(KART.bubble, material, 0, 2.2, 0);
    m.scale.setScalar(2.05);
    m.visible = false;
    m.renderOrder = 2;
    root.add(m);
    return m;
  };
  const shield = bubble(0x5af0a0, 0.2);
  const water = bubble(0x45b8ff, 0.42);
  const shadow = mesh(GEO.shadow, shadowMaterial, 0, 0.1, 0);
  shadow.scale.set(1.5, 1, 2);
  root.add(body, shadow);
  root.scale.setScalar(KART_SIZE);
  let tag = null;
  if (label) { tag = nameTag(label); root.add(tag); }
  scene.add(root);
  return { root, body, driver, wheels, flames, shield, water, tag, own, x: 0, z: 0, a: 0, v: 0, slip: 0, spin: 0, trap: 0, roll: 0, steer: 0, mark: null };
}

function dropKart(view) {
  scene.remove(view.root);
  view.own.forEach((material) => material.dispose());
  if (view.tag) { view.tag.material.map.dispose(); view.tag.material.dispose(); }
}

let views = [];
let viewsKey = '';
/** 대기 화면에서는 참가자들이 출발선 앞에 나란히 서고, 경주 중에는 달리는 카트가 나온다. */
function buildKarts() {
  const mine = myIndex();
  const lobby = state.phase !== 'playing';
  const list = lobby ? state.players.slice(0, 6) : state.karts;
  const key = (lobby ? 'lobby:' + state.trackId : state.raceNo + ':' + mine) + ':' + list.map((k) => k.id + k.nickname + k.look).join();
  if (key === viewsKey) return;
  viewsKey = key;
  views.forEach(dropKart);
  views = list.map((k, i) => makeKart(k.look, !lobby && i === mine ? null : k.nickname));
  if (lobby) {
    const seg = world.segments[world.segments.length - 2];
    views.forEach((view, i) => {
      const lat = (i - (views.length - 1) / 2) * 2.5;
      Object.assign(view, { x: seg.x - seg.dz * lat, z: seg.z + seg.dx * lat, a: Math.atan2(seg.dx, seg.dz) });
    });
  } else if (state.now) views.forEach((view, i) => { [view.x, view.z, view.a, view.v] = state.now.k[i]; });
}

/** 땅의 기울기에 맞춰 카트를 세운다. */
function pose(view, x, z, a, lean, dt) {
  const y = heightAt(x, z);
  const ahead = heightAt(x + Math.sin(a) * 1.5, z + Math.cos(a) * 1.5);
  const left = heightAt(x + Math.cos(a) * 1.2, z - Math.sin(a) * 1.2);
  view.root.position.set(x, y + 0.15, z);
  view.root.rotation.set(-Math.atan2(ahead - y, 1.5), a, Math.atan2(left - y, 1.2), 'YXZ');
  view.spin = Math.max(0, view.spin - dt);
  view.body.rotation.y = lean + (view.spin > 0 ? (1.3 - view.spin) / 1.3 * Math.PI * 4 : 0);
  view.body.rotation.z = clamp(lean, -1, 1) * 0.1; // 드리프트하면 바깥으로 기운다
  view.driver.rotation.z = -view.steer * 0.16 - clamp(lean, -1, 1) * 0.18;
  view.driver.rotation.y = view.steer * 0.3;
  view.trap = Math.max(0, view.trap - dt);
  view.water.visible = view.trap > 0;
  view.body.position.y = view.trap > 0 ? Math.sin(Math.min(1, (1.4 - view.trap) * 4) * Math.PI / 2) * 1.1 : 0;
  view.roll += view.v * dt;
  view.wheels.forEach((w, i) => { w.spin.rotation.x = view.roll / 0.4; if (i < 2) w.hub.rotation.y = view.steer * 0.45; });
}

function dress(view, row, now, boosting, dt) {
  view.root.visible = !state.karts[views.indexOf(view)].left;
  view.shield.visible = !!(row[5] & 4);
  view.flames.forEach((flame, i) => { flame.visible = boosting; flame.scale.y = flame.userData.long * (0.85 + Math.sin(now / 22 + i * 2) * 0.25); });
  if (view.tag) { // 가까운 이름표가 화면을 덮거나 멀리서 서로 겹치지 않게 한다
    const away = camera.position.distanceTo(view.root.position);
    view.tag.visible = away < 75;
    const k = clamp(away / 16, 0.75, 1.9);
    view.tag.scale.set(4 * k, 0.75 * k, 1);
  }
  const sliding = Math.abs(view.slip) > 0.2 && view.v > 9 && view.trap <= 0;
  if (!sliding) { view.mark = null; return; }
  skid(view);
  if (Math.random() < dt * 45) {
    const side = Math.random() < 0.5 ? -1 : 1;
    const a = view.a + view.slip;
    puff(view.x - Math.sin(a) * 1.1 + Math.cos(a) * side * 0.8, heightAt(view.x, view.z) + 0.35, view.z - Math.cos(a) * 1.1 - Math.sin(a) * side * 0.8, 0xffffff, 0.3, 0.5);
  }
}

// 바퀴 자국: 정해진 개수의 작은 네모를 돌려 쓴다
const MARKS = 500;
const marks = new THREE.InstancedMesh(new THREE.PlaneGeometry(0.2, 1).rotateX(-Math.PI / 2), new THREE.MeshBasicMaterial({ color: 0x20222c, transparent: true, opacity: 0.32, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -5, polygonOffsetUnits: -10 }), MARKS);
marks.count = 0;
marks.frustumCulled = false;
scene.add(marks);
let nextMark = 0;
const markPose = new THREE.Object3D();
function skid(view) {
  const a = view.a + view.slip;
  const wheels = [-1, 1].map((side) => [view.x - Math.sin(a) * 0.8 + Math.cos(a) * side * 0.68, view.z - Math.cos(a) * 0.8 - Math.sin(a) * side * 0.68]);
  if (view.mark) {
    if (Math.hypot(wheels[0][0] - view.mark[0][0], wheels[0][1] - view.mark[0][1]) < 0.7) return;
    wheels.forEach(([x, z], i) => {
      const [px, pz] = view.mark[i];
      const length = Math.hypot(x - px, z - pz);
      if (length > 6) return;
      const [mx, mz] = [(x + px) / 2, (z + pz) / 2];
      markPose.position.set(mx, heightAt(mx, mz) + 0.18, mz);
      markPose.rotation.set(Math.atan2(heightAt(px, pz) - heightAt(x, z), length), Math.atan2(x - px, z - pz), 0, 'YXZ');
      markPose.scale.set(1, 1, length);
      markPose.updateMatrix();
      marks.setMatrixAt(nextMark, markPose.matrix);
      nextMark = (nextMark + 1) % MARKS;
      marks.count = Math.max(marks.count, nextMark || MARKS);
    });
    marks.instanceMatrix.needsUpdate = true;
  }
  view.mark = wheels;
}

// 부스터 때 스쳐 가는 바람 줄기(카메라에 붙어 있다)
const streaks = new THREE.LineSegments(new THREE.BufferGeometry(), new THREE.LineBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.55, depthTest: false, fog: false }));
const streakAt = Array.from({ length: 44 }, () => ({ a: Math.random() * Math.PI * 2, r: 5 + Math.random() * 7, z: Math.random() * 60 }));
streaks.geometry.setAttribute('position', new THREE.BufferAttribute(new Float32Array(streakAt.length * 6), 3));
streaks.frustumCulled = false;
streaks.visible = false;
camera.add(streaks);
function stepStreaks(on, dt) {
  streaks.visible = on && !reduced;
  if (!streaks.visible) return;
  const p = streaks.geometry.attributes.position;
  streakAt.forEach((s, i) => {
    s.z -= dt * 130;
    if (s.z < 0) { s.z += 60; s.a = Math.random() * Math.PI * 2; }
    const [x, y] = [Math.cos(s.a) * s.r, Math.sin(s.a) * s.r];
    p.setXYZ(i * 2, x, y, -s.z - 4);
    p.setXYZ(i * 2 + 1, x, y, -s.z - 11);
  });
  p.needsUpdate = true;
}

// 연기·불꽃 알갱이(정해진 개수를 돌려 쓴다)
const puffs = Array.from({ length: 90 }, () => {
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
    p.mesh.material.opacity = k * 0.55 * clamp(p.mesh.position.distanceTo(camera.position) / 7 - 0.5, 0, 1); // 카메라 앞을 가리지 않게
    p.mesh.scale.setScalar(p.size * (1.5 - k * 0.8));
  }
}

// ── 바나나·미사일 ──
const things = new Map(); // 'b12' / 'm13' → mesh
const bananaGeometry = new THREE.TorusGeometry(0.6, 0.2, 10, 16, Math.PI * 1.1);
const bananaMaterial = lambert(0xffdf2b, { emissive: 0x4a3c00 });
const missileMaterial = lambert(0xe5383b, { emissive: 0x500000 });
const bombMaterial = new THREE.MeshPhongMaterial({ color: 0x45b8ff, shininess: 120, specular: 0xffffff });
const missileGeometry = new THREE.ConeGeometry(0.5, 2.2, 10).rotateX(Math.PI / 2);
function syncThings() {
  const seen = new Set();
  const bombAt = performance.now();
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
    last.w.forEach(([id, x, z, left, by]) => {
      const known = things.get('w' + id);
      const from = known ? known.userData.from : views[by] ? [views[by].x, views[by].z] : [x, z];
      put('w' + id, x, z, 0, GEO.sphere, bombMaterial, 0);
      Object.assign(things.get('w' + id).userData, { from, landAt: bombAt + left });
      things.get('w' + id).scale.setScalar(0.9);
    });
  }
  for (const [key, m] of things) if (!seen.has(key)) { scene.remove(m); things.delete(key); }
}

// ───────────────────────────── 운전(내 카트) ─────────────────────────────

const TOP = 30;
const BOOST_TOP = 41;
const SNAP_TOP = 36;     // 순간 부스터
const GAUGE_FULL = 1;
const me = {
  on: false, raceNo: null, fix: 0, hits: 0, x: 0, z: 0, v: 0, st: 0,
  a: 0,                  // 카트 머리가 보는 쪽
  m: 0,                  // 실제로 나아가는 쪽. 드리프트하면 a와 벌어진다(미끄러진다)
  grip: 9, drift: 0, driftFor: 0, peak: 0, gauge: 0, askedAt: 0,
  snap: 0,               // 남은 순간 부스터 기회(초)
  boost: 0, top: BOOST_TOP, spin: 0, wrong: 0, auto: false, hint: null, off: false,
};
const keys = { left: false, right: false, up: false, brake: false, drift: false };
const clearKeys = () => { Object.keys(keys).forEach((k) => { keys[k] = false; }); document.querySelectorAll('#pad .down').forEach((b) => b.classList.remove('down')); };

function boost(seconds, top) {
  if (top >= me.top || me.boost <= 0) me.top = top;
  me.boost = Math.max(me.boost, seconds);
}

/** ↑를 새로 눌렀을 때: 출발 순간이면 출발 부스터, 드리프트 직후면 순간 부스터. */
let gasAt = -1e9;
let goAt = 0;            // 출발한 때(performance.now)
function freshGas() {
  gasAt = performance.now();
  if (!running() || me.auto || me.spin > 0) return;
  if (gasAt - goAt < 350) { boost(0.9, BOOST_TOP); SFX.boost(); goAt = -1e9; }
  if (me.snap > 0) { boost(0.6, SNAP_TOP); me.snap = 0; SFX.boost(); }
}

/** 서버가 아는 자리에서 (다시) 시작한다. */
function resetMe(row) {
  Object.assign(me, { on: true, raceNo: state.raceNo, x: row[0], z: row[1], a: row[2], m: row[2], v: 0, st: 0, grip: 9, drift: 0, driftFor: 0, peak: 0, snap: 0, boost: 0, spin: 0, wrong: 0, fix: row[9], hits: row[10], hint: null });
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
  let { brake, drift: wantDrift } = keys;
  const spot = locate(me.x, me.z, me.hint);
  me.hint = spot.index;
  if (me.auto) { // 완주한 뒤에는 알아서 길을 따라가다 선다
    const ahead = world.segments[(spot.index + 4) % world.segments.length];
    steer = clamp(turnTo(me.a, Math.atan2(ahead.x - me.x, ahead.z - me.z)) * 2.5, -1, 1);
    gas = false; brake = false; wantDrift = false;
  }
  me.st += (steer - me.st) * Math.min(1, dt * 11);
  me.boost = Math.max(0, me.boost - dt);
  me.spin = Math.max(0, me.spin - dt);
  me.snap = Math.max(0, me.snap - dt);
  me.off = Math.abs(spot.lat) > world.half + 0.6;
  let slip = turnTo(me.m, me.a);

  // 가속 발판
  if (me.spin <= 0 && !me.auto && me.v > 5 && state.track.pads.some(([x, z]) => Math.hypot(x - me.x, z - me.z) < state.track.padRadius)) {
    if (me.boost < 0.3) SFX.boost();
    boost(0.9, BOOST_TOP);
  }

  // 속도: 많이 미끄러질수록 조금 느려진다
  const top = me.boost > 0 ? me.top : me.off ? TOP * 0.55 : TOP * (1 - Math.min(0.14, Math.abs(slip) * 0.16));
  if (me.spin > 0) me.v *= Math.exp(-3.2 * dt);
  else if (brake) me.v = Math.max(-9, me.v - (me.v > 0 ? 36 : 12) * dt);
  else if (me.v > top) me.v = Math.max(top, me.v - 18 * dt);
  else if (gas || me.boost > 0) me.v = Math.min(top, me.v + (me.boost > 0 ? 45 : 20 * (1.15 - Math.max(0, me.v) / TOP)) * dt);
  else me.v *= Math.exp(-(me.auto ? 0.5 : 0.7) * dt);

  // 드리프트: 방향키와 같이 눌러 시작한다. 머리는 빨리 돌고 몸은 늦게 따라와 미끄러진다.
  if (!me.drift && wantDrift && me.v > 12 && steer !== 0 && me.spin <= 0) { me.drift = steer; me.driftFor = 0; me.peak = 0; me.snap = 0; }
  if (me.drift && (!wantDrift || me.v < 8 || me.spin > 0)) {
    if (me.driftFor > 0.25 && me.peak > 0.3 && me.spin <= 0) {
      if (touchOnly) { boost(0.6, SNAP_TOP); SFX.boost(); } else me.snap = 0.7;
    }
    me.drift = 0;
  }
  if (me.drift) {
    me.driftFor += dt;
    me.peak = Math.max(me.peak, Math.abs(slip));
    // 반대로 꺾으면(카운터) 각도를 세우며 길게 끌 수 있다.
    me.a += me.drift * (1.5 + 0.95 * me.st * me.drift) * dt;
    me.grip = 2.5;
  } else {
    me.a += (me.spin > 0 ? 0 : me.st * 1.6 * clamp(me.v / 9, -1, 1) * (1 - 0.62 * Math.min(1, (me.v / TOP) ** 2))) * dt; // 빠를수록 덜 꺾인다: 급한 굽이는 드리프트로 돈다
    me.grip = Math.min(9, me.grip + 9 * dt);
  }
  me.m += turnTo(me.m, me.a) * Math.min(1, me.grip * dt);
  slip = turnTo(me.m, me.a);
  if (Math.abs(slip) > 1.05) { me.a = me.m + Math.sign(slip) * 1.05; slip = Math.sign(slip) * 1.05; }

  // 미끄러진 만큼 부스터 게이지가 찬다. 가득 차면 서버에 부스터를 달라고 한다(빈칸이 없으면 들고 있는다).
  if (!me.off && me.spin <= 0 && Math.abs(slip) > 0.12 && me.v > 10) me.gauge = Math.min(GAUGE_FULL, me.gauge + Math.abs(slip) * me.v / TOP * dt * 0.85);
  if (me.gauge >= GAUGE_FULL && !me.auto && last.k[mineIndex][8].length < 2 && performance.now() - me.askedAt > 700) { me.askedAt = performance.now(); send('nitro'); }
  me.x += Math.sin(me.m) * me.v * dt;
  me.z += Math.cos(me.m) * me.v * dt;

  // 다른 카트와 부딪히면 밀린다
  if (!me.auto && me.spin <= 0) {
    views.forEach((view, i) => {
      if (i === mineIndex || !view.root.visible || state.karts[i].finished !== null) return;
      const dx = me.x - view.x;
      const dz = me.z - view.z;
      const distance = Math.hypot(dx, dz);
      if (distance > 1.8 || distance < 0.01) return;
      const push = Math.min((1.8 - distance) * 0.5, 8 * dt);
      me.x += dx / distance * push;
      me.z += dz / distance * push;
      if (-(dx * Math.sin(me.m) + dz * Math.cos(me.m)) > 0.8) me.v = Math.min(me.v, Math.max(8, view.v)); // 뒤에서 받으면 앞차 속도까지
    });
  }

  // 벽
  const after = locate(me.x, me.z, me.hint);
  me.hint = after.index;
  const limit = world.limit - 0.9;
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
      if (Math.abs(me.v) > 12) puff(me.x, heightAt(me.x, me.z) + 0.6, me.z, 0xffd27a, 0.22, 0.3, 2);
    }
  }
  me.wrong = facing < -0.3 && me.v > 4 ? me.wrong + dt : 0;

  if (me.off && me.v > 8 && Math.random() < dt * 30) puff(me.x - Math.sin(me.a), heightAt(me.x, me.z) + 0.3, me.z - Math.cos(me.a), THEMES[world.id].ground2, 0.35, 0.45);
}

const SEND_MS = 110; // 서버의 요청 수 제한(5초에 60개) 아래로
let sentAt = 0;
function report(now) {
  if (now - sentAt < SEND_MS) return;
  sentAt = now;
  const r = (v) => Math.round(v * 100) / 100;
  send('move', { x: r(me.x), z: r(me.z), a: Math.round(turnTo(0, me.m) * 1000) / 1000, v: r(me.v), slip: r(turnTo(me.m, me.a)), flags: (me.boost > 0 ? 1 : 0) | (me.drift ? 2 : 0), fix: me.fix });
}

/** 아이템 쓰기. 연타한 만큼 다 보내면 요청 수 제한에 걸려 위치까지 버려지므로, 가진 때만 띄엄띄엄 보낸다. */
let usedAt = 0;
function useItem() {
  const now = performance.now();
  if (!last || mineIndex < 0 || !last.k[mineIndex][8].length || now - usedAt < 300) return;
  usedAt = now;
  send('use');
}

// ───────────────────────────── 틱 받기 ─────────────────────────────

let mineIndex = -1;
function onTick(tick) {
  if (!state || tick.n !== state.raceNo || tick.k.length !== state.karts.length) return;
  const waiting = !last || last.hold > 0 || last.paused;
  last = tick;
  lastAt = performance.now();
  if (tick.hold > 0) goAt = tick.t === 0 ? lastAt + tick.hold : -1e9;
  else if (waiting && tick.t < 500 && Math.abs(gasAt - goAt) < 280 && keys.up) { boost(0.9, BOOST_TOP); SFX.boost(); goAt = -1e9; } // 출발 직전에 누른 경우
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
    if (event.w === 'boost') { boost(2.2, BOOST_TOP); SFX.boost(); } else SFX.use();
  }
  if (event.k === 'nitro' && mine) { me.gauge = 0; SFX.pick(); }
  if (event.k === 'splash') { for (let i = 0; i < 26; i += 1) puff(event.x + (Math.random() - 0.5) * 5, heightAt(event.x, event.z) + 0.6, event.z + (Math.random() - 0.5) * 5, i % 3 ? 0x45b8ff : 0xffffff, 0.7, 0.7, 3); }
  if (event.k === 'hit') {
    if (view && event.w === 'bomb') view.trap = 1.4;
    else if (view) view.spin = 1.3;
    if (at) for (let i = 0; i < 12; i += 1) puff(...at, event.w === 'bomb' ? 0x45b8ff : i % 2 ? 0xffb01e : 0xffffff, 0.5, 0.6, 3);
    if (mine) SFX.hit();
    feed(event.by >= 0 && event.by !== event.i ? name(event.by) : '', ITEM[event.w].icon, name(event.i));
  }
  if (event.k === 'block') { if (mine) { SFX.block(); banner('방패로 막았습니다!'); } feed('', ITEM.shield.icon, name(event.i) + ' 방어'); }
  if (event.k === 'finish') {
    feed('', state.karts[event.i] ? faceSvg(state.karts[event.i].look) : '', name(event.i) + ' ' + event.n + '위 완주');
    if (mine) { SFX.finish(); banner(event.n + '위로 완주했습니다!', 5000); }
  }
}

/** 화면 구석 소식 한 줄. icon은 이 파일이 만든 그림만 받는다. */
function feed(before, icon, after) {
  const line = document.createElement('div');
  line.innerHTML = '<span>' + escapeHtml(before) + '</span>' + icon + '<span>' + escapeHtml(after) + '</span>';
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
  const k = 262 / world.size;
  return [150 - (x - world.center[0]) * k, 150 - (z - world.center[1]) * k];
}
function drawMapBase() {
  mapBase = document.createElement('canvas');
  mapBase.width = mapBase.height = 300;
  const g = mapBase.getContext('2d');
  for (const [width, color] of [[24, '#0d2350'], [14, '#ffffff']]) {
    g.lineWidth = width; g.strokeStyle = color; g.lineJoin = 'round';
    g.beginPath();
    world.segments.forEach((seg, i) => { const [x, y] = mapPoint(seg.x, seg.z); if (i) g.lineTo(x, y); else g.moveTo(x, y); });
    g.closePath(); g.stroke();
  }
  const [x, y] = mapPoint(world.segments[0].x, world.segments[0].z);
  g.fillStyle = '#ff4a3d'; g.fillRect(x - 11, y - 4, 22, 8);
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
    $('count').className = !count ? 'hidden' : last.paused ? 'small' : $('count').className === 'again' ? '' : 'again'; // 숫자마다 튀어나오게
  }

  // 알림
  const wrong = playing && me.on && !me.auto && me.wrong > 0.8;
  if (wrong) { $('banner').textContent = '반대 방향입니다!'; $('banner').className = 'warn'; }
  else if (now >= bannerUntil || !playing) {
    const closing = playing && last.left !== null && !me.auto && me.on;
    $('banner').textContent = closing ? '마감까지 ' + Math.ceil(last.left / 1000) + '초' : '';
    $('banner').className = closing ? '' : 'hidden';
  }
  $('snap').classList.toggle('hidden', !(playing && me.on && me.snap > 0));
  if (!playing || now - hudAt < 50) return;
  hudAt = now;

  const focus = mineIndex >= 0 ? mineIndex : last.k.findIndex((row) => row[7] === 1);
  const row = last.k[focus];
  setText('rank', String(row[7]));
  setText('lap', Math.min(state.laps, row[6] + 1) + ' / ' + state.laps);
  const finished = state.karts[focus].finished;
  setText('time', timeText(finished !== null ? finished : last.t + (running() ? since(now) : 0)));
  setText('best', row[11] === null ? '-' : timeText(row[11]));
  for (const i of [0, 1]) {
    const item = ITEM[row[8][i]];
    setHtml('slot-' + i, item ? item.icon : '');
    $('slot-' + i).classList.toggle('full', !!item);
  }
  document.querySelector('#pad .pad-item').classList.toggle('full', row[8].length > 0);
  const speed = kmh(focus === mineIndex ? me.v : row[3]);
  setText('speed', String(speed));
  $('needle').style.strokeDasharray = Math.min(100, speed / 270 * 100) + ' 200';
  $('gauge').classList.toggle('boosting', focus === mineIndex ? me.boost > 0 : !!(row[5] & 1));
  $('nitro').style.width = (focus === mineIndex ? me.gauge * 100 : 0) + '%';
  $('nitro').parentNode.classList.toggle('full', me.gauge >= GAUGE_FULL);
  setHtml('order', state.karts.map((k, i) => ({ k, i, rank: last.k[i][7] })).filter((e) => !e.k.left).sort((a, b) => a.rank - b.rank)
    .map((e) => '<li class="' + (e.i === mineIndex ? 'me' : '') + '"><b>' + e.rank + '</b>' + faceSvg(e.k.look) + '<span>' + escapeHtml(e.k.nickname) + '</span></li>').join(''));

  map.clearRect(0, 0, 300, 300);
  map.drawImage(mapBase, 0, 0);
  views.forEach((view, i) => {
    if (state.karts[i].left) return;
    const [x, y] = mapPoint(view.x, view.z);
    map.beginPath();
    map.arc(x, y, i === mineIndex ? 14 : 10, 0, Math.PI * 2);
    map.fillStyle = hex(LOOKS[state.karts[i].look].kart);
    map.fill();
    map.lineWidth = i === mineIndex ? 5 : 3;
    map.strokeStyle = i === mineIndex ? '#ffd21e' : '#0d2350';
    map.stroke();
  });
}

// ───────────────────────────── 매 프레임 ─────────────────────────────

const eye = new THREE.Vector3();
const look = new THREE.Vector3();
let cameraYaw = null;
let pullBack = 11;
let shifted = 0;
function moveCamera(dt, now) {
  const view = views[mineIndex >= 0 ? mineIndex : last ? last.k.findIndex((row) => row[7] === 1) : -1];
  let fov = 58;
  let shift = 0; // 화면 중심을 위로 올리는 정도(아래쪽 조작판에 카트가 가리지 않게)
  if (!view || state.phase !== 'playing') { // 대기 화면: 출발선 앞에 선 카트들을 앞에서 비춘다
    const seg = world.segments[world.segments.length - 2];
    const count = Math.max(1, Math.min(6, state.players.length));
    const facing = Math.atan2(seg.dx, seg.dz) + (reduced ? 0.35 : Math.sin(now / 4200) * 0.45);
    const distance = 8.5 + count * (camera.aspect < 1 ? 1.9 : 0.7);
    const y = heightAt(seg.x, seg.z);
    camera.position.set(seg.x + Math.sin(facing) * distance, y + 3, seg.z + Math.cos(facing) * distance);
    camera.lookAt(seg.x, y + 1.5, seg.z);
    fov = 46;
    shift = 0.14;
    cameraYaw = null;
  } else {
    const first = cameraYaw === null;
    if (first) cameraYaw = view.a;
    // 드리프트하면 카트 머리 쪽으로 조금만 돌아, 미끄러지는 옆모습이 보인다.
    cameraYaw += turnTo(cameraYaw, view.a + view.slip * 0.3) * Math.min(1, dt * 7);
    const boosting = view.flames[0].visible;
    const distance = (boosting ? 12.2 : 11) * (camera.aspect < 1 ? 1.2 : 1);
    pullBack += (distance - pullBack) * Math.min(1, dt * 5);
    const x = view.x - Math.sin(cameraYaw) * pullBack;
    const z = view.z - Math.cos(cameraYaw) * pullBack;
    const y = heightAt(view.x, view.z);
    eye.set(x, Math.max(y + 4.9, heightAt(x, z) + 2.4), z);
    const tx = view.x + Math.sin(cameraYaw) * 9;
    const tz = view.z + Math.cos(cameraYaw) * 9;
    look.set(tx, (y + heightAt(tx, tz)) / 2 + 1.2, tz);
    if (first) camera.position.copy(eye);
    camera.position.x = eye.x; camera.position.z = eye.z;
    camera.position.y += (eye.y - camera.position.y) * Math.min(1, dt * 8);
    camera.lookAt(look);
    fov = boosting && !reduced ? 74 : 58 + clamp(view.v, 0, 30) * 0.15;
  }
  // 세로로 긴 폰 화면에서는 옆이 좁아 보이므로 시야를 넓힌다.
  if (camera.aspect < 1) fov += 10;
  if (shift !== shifted) { shifted = shift; if (shift) camera.setViewOffset(1, 1, 0, shift, 1, 1); else camera.clearViewOffset(); }
  if (Math.abs(camera.fov - fov) > 0.05) { camera.fov += (fov - camera.fov) * Math.min(1, dt * 5); camera.updateProjectionMatrix(); }
  sky.position.copy(camera.position);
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
    Object.assign(view, { x: me.x, z: me.z, a: me.m, v: go ? me.v : 0, slip: turnTo(me.m, me.a), steer: me.st });
    pose(view, me.x, me.z, me.m, view.slip, dt);
    dress(view, last.k[mineIndex], now, me.boost > 0, dt);
  }
  if (state.phase !== 'playing') views.forEach((view, i) => { // 대기 중: 들썩이며 기다리고, 준비한 사람은 폴짝 뛴다
    pose(view, view.x, view.z, view.a, 0, dt);
    const player = state.players[i];
    if (!reduced) view.body.position.y = player && player.ready ? Math.abs(Math.sin(now / 170 + i)) * 0.35 : Math.sin(now / 90 + i) * 0.015;
  });
  if (last && state.phase === 'playing') {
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
      dress(view, last.k[i], now, !!(last.k[i][5] & 1), dt);
    });
    for (const m of things.values()) {
      const t = m.userData;
      if (t.landAt) { // 물폭탄: 던진 자리에서 포물선으로
        const k = clamp(1 - (t.landAt - performance.now()) / 900, 0, 1);
        const x = t.from[0] + (t.x - t.from[0]) * k;
        const z = t.from[1] + (t.z - t.from[1]) * k;
        m.position.set(x, heightAt(x, z) + 1.2 + Math.sin(k * Math.PI) * 9, z);
      }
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
  stepStreaks(state.phase === 'playing' && me.on && me.boost > 0 && go, dt);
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
function closeStartConfirm() { startConfirmOpen = false; if (state) renderStartConfirm(); }

let resultHidden = false;
function resultHtml() {
  const { result } = state;
  if (!result) return '';
  return '<b>' + escapeHtml(result.message) + '</b><button type="button" data-close>닫기</button><table><tr><th>순위</th><th>이름</th><th>기록</th><th>가장 빠른 바퀴</th></tr>' + result.ranking.map((r) =>
    '<tr class="' + (r.id === state.you.id ? 'me' : '') + (r.rank === 1 ? ' first' : '') + '"><td>' + r.rank + '</td><td>' + faceSvg(r.look) + escapeHtml(r.nickname) + '</td><td>'
    + (r.time === null ? (r.bot ? '-' : '완주 못 함') : timeText(r.time)) + '</td><td>' + (r.bestLap === null ? '-' : timeText(r.bestLap)) + '</td></tr>').join('') + '</table>';
}

/** 트랙 고르기 단추의 작은 지도. */
function trackSvg(points) {
  const xs = points.map((p) => -p[0]);
  const ys = points.map((p) => -p[1]);
  const [x, y] = [Math.min(...xs) - 20, Math.min(...ys) - 20];
  return '<svg viewBox="' + [x, y, Math.max(...xs) - x + 20, Math.max(...ys) - y + 20].join(' ') + '" aria-hidden="true"><path vector-effect="non-scaling-stroke" d="M' + points.map((p) => -p[0] + ' ' + -p[1]).join('L') + 'Z"/></svg>';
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
  $('lobby').classList.toggle('hidden', playing);
  $('ready').textContent = you.ready ? '준비 취소' : '준비';
  $('ready').disabled = false;
  $('start').disabled = !state.canStart;

  let message;
  if (state.canStart) message = '준비한 ' + state.readyCount + '명으로 경주를 시작할 수 있습니다.';
  else if (state.readyCount > state.maxPlayers) message = state.maxPlayers + '명까지 할 수 있습니다. 준비한 사람을 줄여 주세요. (현재 ' + state.readyCount + '명)';
  else message = '준비를 누르면 시작할 수 있습니다. 혼자서도 할 수 있어요.';
  $('message').textContent = message;

  setHtml('tracks', state.tracks.map((t) => '<button type="button" data-track="' + t.id + '" aria-pressed="' + (t.id === state.trackId) + '">' + trackSvg(t.map) + escapeHtml(t.name) + '<small>' + escapeHtml(t.level) + '</small></button>').join(''));
  const myLook = (state.players.find((p) => p.id === you.id) || {}).look;
  setHtml('looks', LOOKS.map((l, i) => '<button type="button" data-look="' + i + '" aria-label="' + l.name + '" title="' + l.name + '" aria-pressed="' + (i === myLook) + '">' + faceSvg(i) + '</button>').join(''));
  $('bots').checked = state.bots;
  setHtml('players', state.players.map((p) => {
    const status = p.connected === false ? '끊김' : !playing ? (p.ready ? '준비' : '대기') : p.inGame ? '경주 중' : '구경';
    return '<div class="player" data-id="' + p.id + '" data-initial="' + escapeHtml(Array.from(p.nickname)[0] || '나') + '">' + faceSvg(p.look) + '<b>' + escapeHtml(p.nickname)
      + (p.id === you.id ? ' (나)' : '') + '</b><small></small><span class="status">' + status + '</span></div>';
  }).join(''));
  $('result').classList.toggle('hidden', !state.result || playing || resultHidden);
  setHtml('result', resultHtml());

  if (renderer) {
    if (state.phase !== 'playing') mineIndex = -1;
    buildWorld();
    buildKarts();
    // 처음 들어왔거나 새 경주면 상태에 실려 온 움직임부터 그린다(다음 틱까지 빈 화면이 되지 않게).
    if (playing && state.now && (started || !last || last.n !== state.raceNo)) onTick(state.now);
    if (state.phase !== 'playing') { last = null; mineIndex = -1; me.on = false; syncThings(); world.boxes.forEach((cube) => { cube.visible = true; }); }
  }
  if (started) { resultHidden = false; marks.count = 0; nextMark = 0; me.gauge = 0; gasAt = -1e9; clearKeys(); cameraYaw = null; if (document.activeElement) document.activeElement.blur(); }
  renderStartConfirm();
  lastPhase = state.phase;
}

// ───────────────────────────── 조작 ─────────────────────────────

const KEYS = {
  ArrowLeft: 'left', KeyA: 'left', ArrowRight: 'right', KeyD: 'right', ArrowUp: 'up', KeyW: 'up', ArrowDown: 'brake', KeyS: 'brake',
  ShiftLeft: 'drift', ShiftRight: 'drift', KeyX: 'drift', Space: 'item', ControlLeft: 'item', ControlRight: 'item', KeyZ: 'item',
};
const racing = () => !!state && state.phase === 'playing' && me.on;
document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape') { closeStartConfirm(); $('rules').classList.add('hidden'); return; }
  const key = KEYS[event.code];
  // Ctrl은 아이템 키라서 방향키와 같이 눌릴 수 있다. 글자 키와의 조합은 브라우저 단축키로 둔다.
  if (!key || !racing() || event.metaKey || event.altKey || (event.ctrlKey && event.code.startsWith('Key'))) return;
  event.preventDefault();
  if (key === 'item') { if (!event.repeat) useItem(); return; }
  keys[key] = true;
  if (key === 'up' && !event.repeat) freshGas();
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
$('looks').onclick = (event) => { const button = event.target.closest('[data-look]'); if (button) send('look', { look: Number(button.dataset.look) }); };
$('result').onclick = (event) => { if (event.target.closest('[data-close]')) { resultHidden = true; render(); } };
$('quit').onclick = () => { if (socket) socket.leave(); };
$('help').onclick = () => { $('rules').classList.remove('hidden'); $('rules-close').focus(); };
$('rules-close').onclick = () => $('rules').classList.add('hidden');
$('item-guide').innerHTML = Object.values(ITEM).map((i) => '<div>' + i.icon + '<span><b>' + i.name + '</b> ' + i.help + '</span></div>').join('');
$('bots').onchange = () => send('bots', { on: $('bots').checked });
function showSound() { $('sound').setAttribute('aria-pressed', String(soundOn)); $('sound').textContent = soundOn ? '소리 켜짐' : '소리 꺼짐'; }
$('sound').onclick = () => {
  soundOn = !soundOn;
  try { localStorage.setItem(SOUND_KEY, soundOn ? 'on' : 'off'); } catch { /* 저장 못 해도 이번 화면에서는 동작한다 */ }
  showSound();
  $('sound').blur();
  if (soundOn) SFX.pick();
};
showSound();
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
