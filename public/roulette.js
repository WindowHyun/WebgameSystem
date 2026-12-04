/**
 * 러시안룰렛 화면. 총알이 어디 있는지, 탕인지 철컥인지는 모두 서버(web/roulette-room.js)가 정한다.
 * 이 화면은 받은 상태를 3D(three.js)로 그리고, 서버가 알려 준 결과대로 실린더가 돌고 방아쇠가 당겨지는 장면을 보여 준다.
 * 결과(탕/철컥)는 방아쇠가 떨어지는 순간까지 화면에 반영하지 않는다(미리 알려 주지 않으려고).
 */
import * as THREE from './three.module.min.js';

var NAME_KEY = 'game-portal-nickname';
var TOKEN_KEY = 'roulette-game-token';
var SOUND_KEY = 'roulette-sound';
var nickname = sessionStorage.getItem(NAME_KEY);
if (!nickname) { location.href = '/'; }

var state = null;
var DEFAULT_HELP = '버튼에 마우스를 올리거나 선택하면 기능 설명이 표시됩니다.';
var lastHelpPhase = null;
var skew = 0;
var PHASE = { lobby: '대기 중', playing: '진행 중', result: '게임 종료' };
var SEAT_COLORS = [0xd94f4f, 0x4f8fd9, 0x4fb872, 0xd9a84f];

function $(id) { return document.getElementById(id); }
function escapeHtml(value) { var el = document.createElement('div'); el.textContent = value; return el.innerHTML; }
function lerp(a, b, t) { return a + (b - a) * t; }

var socket = null;
function send(type, extra) { if (socket) socket.send(type, extra); }

var errorTimer = null;
function showError(text) {
  $('error').textContent = text;
  $('error').style.display = 'block';
  clearTimeout(errorTimer);
  errorTimer = setTimeout(function () { $('error').style.display = 'none'; }, 3000);
}

/** 내용이 바뀔 때만 다시 그린다. */
var drawn = {};
function setHtml(id, html) {
  if (drawn[id] === html) return;
  drawn[id] = html;
  $(id).innerHTML = html;
}

/** 누르는 즉시 눌림 표시를 하고 반영될 때까지 버튼을 잠근다(왕복하는 동안 두 번 눌리지 않게). */
var sending = [];
var sendingTimer = null;
function markSending(button, settled) {
  button.classList.add('sending');
  button.disabled = true;
  sending.push({ button: button, settled: settled });
  clearTimeout(sendingTimer);
  sendingTimer = setTimeout(function () { releaseSending(); if (state) render(); }, 4000);
}
function releaseSending(next) {
  var waiting = [];
  sending.forEach(function (entry) {
    if (next && !entry.settled(next)) { waiting.push(entry); return; }
    entry.button.classList.remove('sending');
    entry.button.disabled = false;
  });
  sending = waiting;
  if (!sending.length) clearTimeout(sendingTimer);
}
function changedFrom(before, pick) {
  var was = pick(before);
  return function (next) { return next.phase !== before.phase || next.turnId !== before.turnId || pick(next) !== was; };
}

/** 게임 시작 전에 누가 준비를 안 했는지 먼저 보여 준다(다른 카드 게임과 같은 창). */
var startConfirmOpen = false;
function renderStartConfirm() {
  var lobby = state.phase !== 'playing';
  if (startConfirmOpen && (!lobby || !state.canStart)) startConfirmOpen = false;
  $('start-confirm').classList.toggle('hidden', !startConfirmOpen);
  if (!startConfirmOpen) return;
  var joining = state.players.filter(function (p) { return p.ready && p.connected !== false; });
  var left = state.players.filter(function (p) { return !(p.ready && p.connected !== false); });
  var names = function (list) { return list.map(function (p) { return p.nickname; }).join(', '); };
  $('start-confirm-title').textContent = '준비한 ' + joining.length + '명으로 시작할까요?';
  $('start-confirm-ready').textContent = '준비: ' + names(joining);
  $('start-confirm-waiting').textContent = left.length
    ? '준비 안 함: ' + names(left) + ' · 이번 게임에서 빠집니다.'
    : '모두 준비했습니다.';
}
function closeStartConfirm() { startConfirmOpen = false; renderStartConfirm(); }

// ───────────────────────────── 소리 ─────────────────────────────

var soundOn = true;
try { soundOn = localStorage.getItem(SOUND_KEY) !== 'off'; } catch { soundOn = true; }
var audio = null;
function audioContext() {
  if (!soundOn) return null;
  if (!audio) {
    var Ctx = window.AudioContext || window.webkitAudioContext;
    if (!Ctx) return null;
    try { audio = new Ctx(); } catch { return null; }
  }
  if (audio.state === 'suspended') audio.resume();
  return audio;
}
['pointerdown', 'keydown'].forEach(function (name) { document.addEventListener(name, function () { audioContext(); }, { passive: true }); });

function noiseBuffer(ctx, seconds) {
  var buffer = ctx.createBuffer(1, Math.max(1, Math.floor(ctx.sampleRate * seconds)), ctx.sampleRate);
  var data = buffer.getChannelData(0);
  for (var i = 0; i < data.length; i += 1) data[i] = Math.random() * 2 - 1;
  return buffer;
}
/** 잡음 한 번: 필터를 지나 지수로 잦아든다. */
function burst(ctx, opt) {
  var now = ctx.currentTime + (opt.delay || 0);
  var source = ctx.createBufferSource();
  source.buffer = noiseBuffer(ctx, opt.seconds);
  var filter = ctx.createBiquadFilter();
  filter.type = opt.type;
  filter.frequency.setValueAtTime(opt.from, now);
  if (opt.to) filter.frequency.exponentialRampToValueAtTime(opt.to, now + opt.seconds);
  var gain = ctx.createGain();
  gain.gain.setValueAtTime(opt.volume, now);
  gain.gain.exponentialRampToValueAtTime(0.001, now + opt.seconds);
  source.connect(filter); filter.connect(gain); gain.connect(ctx.destination);
  source.start(now);
}
function thump(ctx, from, to, seconds, volume, delay) {
  var now = ctx.currentTime + (delay || 0);
  var osc = ctx.createOscillator();
  osc.type = 'sine';
  osc.frequency.setValueAtTime(from, now);
  osc.frequency.exponentialRampToValueAtTime(to, now + seconds);
  var gain = ctx.createGain();
  gain.gain.setValueAtTime(volume, now);
  gain.gain.exponentialRampToValueAtTime(0.001, now + seconds);
  osc.connect(gain); gain.connect(ctx.destination);
  osc.start(now); osc.stop(now + seconds + 0.02);
}
var sfx = {
  tick: function (strength) { var ctx = audioContext(); if (!ctx) return; burst(ctx, { type: 'highpass', from: 2400, seconds: 0.03, volume: 0.12 * strength }); thump(ctx, 1500, 900, 0.025, 0.05 * strength); },
  cock: function () { var ctx = audioContext(); if (!ctx) return; burst(ctx, { type: 'bandpass', from: 2800, seconds: 0.05, volume: 0.18 }); burst(ctx, { type: 'bandpass', from: 2200, seconds: 0.05, volume: 0.14, delay: 0.07 }); },
  click: function () { var ctx = audioContext(); if (!ctx) return; burst(ctx, { type: 'bandpass', from: 1700, seconds: 0.05, volume: 0.45 }); thump(ctx, 180, 70, 0.09, 0.4); },
  bang: function () {
    var ctx = audioContext(); if (!ctx) return;
    burst(ctx, { type: 'highpass', from: 1500, seconds: 0.12, volume: 0.9 });
    burst(ctx, { type: 'lowpass', from: 5000, to: 160, seconds: 0.7, volume: 1 });
    thump(ctx, 110, 28, 0.45, 1);
  },
};

// ───────────────────────────── 3D 장면 ─────────────────────────────

var reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
var TABLE_R = 7;
var FIG_R = 8.5;        // 참가자(마네킹)가 앉은 자리
var FLOOR = -2.3;
var GUN_SCALE = 1.1;
var REST_R = 4.6;       // 쉬는 총: 탁자 위에 누워 있고 총구가 가운데를 향한다
var ACTIVE_R = 4.55;   // 차례인 총: 들려 올라 자기 머리를 향한다
var REST_Y = 0.64;
var ACTIVE_Y = 1.85;
var STEP = Math.PI / 3; // 약실 하나
var HAMMER_FALL = 0.28; // 방아쇠를 당긴 뒤 공이치기가 떨어지는 순간(초)
var PULL_END = 0.9;

var renderer = null;
try { renderer = new THREE.WebGLRenderer({ canvas: $('scene'), antialias: true }); } catch { renderer = null; }

var scene = new THREE.Scene();
scene.background = new THREE.Color(0x0e0707);
scene.fog = new THREE.Fog(0x0e0707, 30, 60);
var camera = new THREE.PerspectiveCamera(38, 1, 0.1, 100);
var OVERVIEW_POS = new THREE.Vector3(0, 21, 19);
var OVERVIEW_LOOK = new THREE.Vector3(0, -0.5, 1.2);
var camGoalPos = OVERVIEW_POS.clone();
var camGoalLook = OVERVIEW_LOOK.clone();
var camLook = OVERVIEW_LOOK.clone();
var cameraKick = 0;
camera.position.copy(OVERVIEW_POS);
camera.lookAt(camLook);

scene.add(new THREE.HemisphereLight(0xffe9d6, 0x3a2020, 1.5));
var key = new THREE.DirectionalLight(0xfff1de, 1.7);
key.position.set(-5, 14, 10);
scene.add(key);
var lamp = new THREE.PointLight(0xffb066, 260, 26, 1.6);
lamp.position.set(0, 9, 0);
scene.add(lamp);
var muzzleLight = new THREE.PointLight(0xffa640, 0, 14, 1.4);
scene.add(muzzleLight);

// 탁자
var felt = new THREE.Mesh(new THREE.CylinderGeometry(TABLE_R, TABLE_R, 0.5, 64), new THREE.MeshStandardMaterial({ color: 0x14583a, roughness: 0.95 }));
felt.position.y = -0.25;
scene.add(felt);
var rim = new THREE.Mesh(new THREE.TorusGeometry(TABLE_R + 0.1, 0.42, 16, 72), new THREE.MeshStandardMaterial({ color: 0x4a2a14, roughness: 0.6 }));
rim.rotation.x = Math.PI / 2;
scene.add(rim);
var floor = new THREE.Mesh(new THREE.CircleGeometry(40, 48), new THREE.MeshStandardMaterial({ color: 0x1a1010, roughness: 1 }));
floor.rotation.x = -Math.PI / 2;
floor.position.y = FLOOR;
scene.add(floor);
var leg = new THREE.Mesh(new THREE.CylinderGeometry(1.6, 2.4, 1.9, 24), new THREE.MeshStandardMaterial({ color: 0x2c170b, roughness: 0.7 }));
leg.position.y = FLOOR + 0.95 - 0.1;
scene.add(leg);

// 효과용 질감(둥근 빛, 별 모양 불꽃)
function glowTexture(inner, outer) {
  var c = document.createElement('canvas');
  c.width = c.height = 64;
  var g = c.getContext('2d');
  var grad = g.createRadialGradient(32, 32, 0, 32, 32, 32);
  grad.addColorStop(0, inner);
  grad.addColorStop(1, outer);
  g.fillStyle = grad;
  g.fillRect(0, 0, 64, 64);
  return new THREE.CanvasTexture(c);
}
var flashTexture = glowTexture('rgba(255,250,210,1)', 'rgba(255,120,30,0)');
var smokeTexture = glowTexture('rgba(210,210,210,0.55)', 'rgba(120,120,120,0)');
var effects = []; // { sprite, time, life, vx, vy, vz, from, to, opacity }
function puff(position, kind) {
  if (reduced && kind === 'smoke') return;
  var material = new THREE.SpriteMaterial({ map: kind === 'flash' ? flashTexture : smokeTexture, transparent: true, depthWrite: false, blending: kind === 'flash' ? THREE.AdditiveBlending : THREE.NormalBlending, opacity: 1 });
  var sprite = new THREE.Sprite(material);
  sprite.position.copy(position);
  scene.add(sprite);
  effects.push(kind === 'flash'
    ? { sprite: sprite, time: 0, life: 0.16, vx: 0, vy: 0, vz: 0, from: 2.6, to: 5, opacity: 1 }
    : { sprite: sprite, time: 0, life: 1.4 + Math.random() * 0.6, vx: (Math.random() - 0.5) * 0.7, vy: 0.9 + Math.random() * 0.8, vz: (Math.random() - 0.5) * 0.7, from: 0.8, to: 3 + Math.random() * 1.5, opacity: 0.8 });
}
function stepEffects(dt) {
  effects = effects.filter(function (fx) {
    fx.time += dt;
    var k = Math.min(1, fx.time / fx.life);
    fx.sprite.scale.setScalar(lerp(fx.from, fx.to, Math.sqrt(k)));
    fx.sprite.material.opacity = fx.opacity * (1 - k) * (1 - k);
    fx.sprite.position.x += fx.vx * dt; fx.sprite.position.y += fx.vy * dt; fx.sprite.position.z += fx.vz * dt;
    if (k >= 1) { scene.remove(fx.sprite); fx.sprite.material.dispose(); return false; }
    return true;
  });
}

// 리볼버. 총구가 +x, 위가 +y. 실린더는 x축을 중심으로 돈다.
var STEEL = new THREE.MeshStandardMaterial({ color: 0xaeb6bf, metalness: 0.45, roughness: 0.5 });
var DARK = new THREE.MeshStandardMaterial({ color: 0x20252b, metalness: 0.4, roughness: 0.5 });
var BRASS = new THREE.MeshStandardMaterial({ color: 0xc9a24a, metalness: 0.7, roughness: 0.35 });
var WOOD = new THREE.MeshStandardMaterial({ color: 0x7a4422, roughness: 0.65 });
var HOLE = new THREE.MeshBasicMaterial({ color: 0x050505 });
var HIDDEN = new THREE.MeshBasicMaterial({ visible: false });

function part(geometry, material, x, y, z) {
  var mesh = new THREE.Mesh(geometry, material);
  mesh.position.set(x, y, z);
  return mesh;
}
function alongX(mesh) { mesh.rotation.z = Math.PI / 2; return mesh; }

function makeGun(accent) {
  var root = new THREE.Group();   // 자리·방향
  var body = new THREE.Group();   // 눕히기·반동
  root.add(body);
  root.scale.setScalar(GUN_SCALE);
  body.add(alongX(part(new THREE.CylinderGeometry(0.13, 0.15, 2.3, 20), STEEL, 1.55, 0.35, 0)));                 // 총열
  body.add(alongX(part(new THREE.CylinderGeometry(0.09, 0.09, 1.5, 14), DARK, 1.15, 0.1, 0)));                    // 아래 덮개
  body.add(part(new THREE.BoxGeometry(0.12, 0.14, 0.1), DARK, 2.62, 0.58, 0));                                     // 가늠쇠
  body.add(part(new THREE.BoxGeometry(1.9, 0.16, 0.36), STEEL, -0.35, 0.86, 0));                                   // 윗덮개
  body.add(part(new THREE.BoxGeometry(0.85, 1.05, 0.42), STEEL, -0.95, 0.22, 0));                                  // 몸체
  var grip = part(new THREE.BoxGeometry(0.58, 1.6, 0.44), WOOD, -1.5, -0.78, 0);                                   // 손잡이
  grip.rotation.z = 0.32;
  body.add(grip);
  var plate = part(new THREE.BoxGeometry(0.1, 0.9, 0.5), new THREE.MeshStandardMaterial({ color: accent, roughness: 0.5 }), -1.5, -0.7, 0);
  plate.rotation.z = 0.32;
  body.add(plate);
  var guard = new THREE.Mesh(new THREE.TorusGeometry(0.3, 0.045, 8, 18, Math.PI), DARK);
  guard.position.set(-0.78, -0.28, 0);
  guard.rotation.z = Math.PI;
  body.add(guard);
  var triggerPivot = new THREE.Group();                                                                              // 방아쇠(위 끝이 축)
  triggerPivot.position.set(-0.78, -0.02, 0);
  triggerPivot.add(part(new THREE.BoxGeometry(0.09, 0.34, 0.08), DARK, 0, -0.17, 0));
  body.add(triggerPivot);
  var hammerPivot = new THREE.Group();                                                                               // 공이치기(아래 끝이 축)
  hammerPivot.position.set(-1.35, 0.78, 0);
  var hammerBar = part(new THREE.BoxGeometry(0.16, 0.36, 0.12), DARK, -0.04, 0.16, 0);
  hammerBar.rotation.z = 0.25;
  hammerPivot.add(hammerBar);
  body.add(hammerPivot);

  // 실린더: 겉에 홈이 있어 돌아가는 것이 보이고, 앞뒤 면에 약실 구멍 6개가 있다(총알은 보이지 않는다).
  var cylinder = new THREE.Group();
  cylinder.position.set(0, 0.2, 0);
  cylinder.add(alongX(part(new THREE.CylinderGeometry(0.56, 0.56, 0.95, 36), STEEL, 0, 0, 0)));
  for (var k = 0; k < 6; k += 1) {
    var angle = k * STEP;
    var cy = Math.cos(angle) * 0.34;
    var cz = Math.sin(angle) * 0.34;
    [0.478, -0.478].forEach(function (x) {
      var hole = part(new THREE.CircleGeometry(0.15, 20), HOLE, x, cy, cz);
      hole.rotation.y = x > 0 ? Math.PI / 2 : -Math.PI / 2;
      cylinder.add(hole);
      var ring = part(new THREE.RingGeometry(0.15, 0.185, 20), BRASS, x * 1.001, cy, cz);
      ring.rotation.y = hole.rotation.y;
      cylinder.add(ring);
    });
    var flute = part(new THREE.BoxGeometry(0.7, 0.07, 0.12), DARK, 0, Math.cos(angle + STEP / 2) * 0.57, Math.sin(angle + STEP / 2) * 0.57);
    flute.rotation.x = -(angle + STEP / 2);
    cylinder.add(flute);
  }
  body.add(cylinder);

  // 누를 수 있는 곳(보이지 않는 상자): 방아쇠 주변과 실린더
  var triggerHit = part(new THREE.BoxGeometry(0.9, 0.95, 0.6), HIDDEN, -0.78, -0.2, 0);
  triggerHit.userData.part = 'trigger';
  var cylinderHit = part(new THREE.CylinderGeometry(0.62, 0.62, 1.05, 16), HIDDEN, 0, 0.2, 0);
  cylinderHit.rotation.z = Math.PI / 2;
  cylinderHit.userData.part = 'cylinder';
  body.add(triggerHit, cylinderHit);

  return { root: root, body: body, cylinder: cylinder, trigger: triggerPivot, hammer: hammerPivot, hits: [triggerHit, cylinderHit], materials: [STEEL, DARK, WOOD] };
}

function makeFigure(color) {
  var group = new THREE.Group();   // 바닥 자리·바라보는 방향
  var lean = new THREE.Group();    // 쓰러질 때 바닥을 축으로 기운다
  group.add(lean);
  var shirt = new THREE.MeshStandardMaterial({ color: color, roughness: 0.7 });
  var skin = new THREE.MeshStandardMaterial({ color: 0xe3c7a8, roughness: 0.6 });
  lean.add(part(new THREE.CylinderGeometry(0.95, 1.05, 3.2, 20), shirt, 0, 1.6, 0));
  var shoulders = part(new THREE.SphereGeometry(0.98, 20, 14), shirt, 0, 3.2, 0);
  shoulders.scale.set(1.35, 0.5, 0.85);
  lean.add(shoulders);
  lean.add(part(new THREE.CylinderGeometry(0.28, 0.32, 0.4, 12), skin, 0, 3.7, 0));
  lean.add(part(new THREE.SphereGeometry(0.68, 24, 18), skin, 0, 4.5, 0));
  [-1, 1].forEach(function (side) { lean.add(part(new THREE.SphereGeometry(0.075, 10, 8), DARK, side * 0.24, 4.58, 0.6)); });
  return { group: group, lean: lean, materials: [shirt, skin] };
}

function labelSprite() {
  var canvas = document.createElement('canvas');
  canvas.width = 320; canvas.height = 96;
  var texture = new THREE.CanvasTexture(canvas);
  var sprite = new THREE.Sprite(new THREE.SpriteMaterial({ map: texture, transparent: true, depthTest: false }));
  sprite.scale.set(3.4, 1.02, 1);
  sprite.renderOrder = 10;
  return { sprite: sprite, canvas: canvas, texture: texture, key: '' };
}
function paintLabel(label, name, status, tone) {
  var text = name + '|' + status + '|' + tone;
  if (label.key === text) return;
  label.key = text;
  var g = label.canvas.getContext('2d');
  g.clearRect(0, 0, 320, 96);
  g.fillStyle = tone === 'turn' ? 'rgba(236,178,46,0.95)' : tone === 'out' ? 'rgba(90,20,20,0.92)' : 'rgba(20,12,12,0.82)';
  g.beginPath();
  if (g.roundRect) g.roundRect(6, 6, 308, 84, 22); else g.rect(6, 6, 308, 84);
  g.fill();
  g.fillStyle = tone === 'turn' ? '#2b1d00' : '#ffffff';
  g.textAlign = 'center';
  g.font = '700 34px sans-serif';
  var shown = Array.from(name).slice(0, 10).join('');
  g.fillText(shown, 160, 44);
  g.font = '600 24px sans-serif';
  g.fillStyle = tone === 'turn' ? '#5a3d00' : tone === 'out' ? '#ff9c9c' : '#d8c9c9';
  g.fillText(status, 160, 76);
  label.texture.needsUpdate = true;
}

var rigs = [];       // 자리마다 { id, index, dir, gun, fig, label, a(들림 0~1), cyl(실린더 각도), recoil, fall, spin, pull, ... }
var rigKey = '';
var shownState = null; // 지금 화면에 반영된 상태

function yawOf(dx, dz) { return Math.atan2(-dz, dx); }

function clearRigs() {
  rigs.forEach(function (rig) {
    scene.remove(rig.gun.root);
    scene.remove(rig.fig.group);
    scene.remove(rig.label.sprite);
    rig.label.texture.dispose();
    rig.label.sprite.material.dispose();
    rig.fig.materials.forEach(function (m) { m.dispose(); });
  });
  rigs = [];
}

function buildRigs(seats) {
  clearRigs();
  var count = seats.length;
  var mine = seats.findIndex(function (s) { return s.id === state.you.id; });
  var offset = mine < 0 ? 0 : mine;
  seats.forEach(function (seat, index) {
    var theta = ((index - offset + count) % count) * 2 * Math.PI / count;
    var dir = { x: Math.sin(theta), z: Math.cos(theta) };
    var accent = SEAT_COLORS[index % SEAT_COLORS.length];
    var gun = makeGun(accent);
    var fig = makeFigure(accent);
    fig.group.position.set(dir.x * FIG_R, FLOOR, dir.z * FIG_R);
    fig.group.rotation.y = Math.atan2(-dir.x, -dir.z);
    var label = labelSprite();
    label.sprite.position.set(dir.x * 7.7, 0.55, dir.z * 7.7); // 탁자 가장자리, 앉은 사람 앞의 이름표
    scene.add(gun.root, fig.group, label.sprite);
    rigs.push({ id: seat.id, index: index, dir: dir, gun: gun, fig: fig, label: label, a: 0, cyl: Math.floor(Math.random() * 6) * STEP, recoil: 0, fall: 0, spin: null, pull: null, tickAt: 0, hover: null });
  });
}

function rigOf(id) { return rigs.filter(function (r) { return r.id === id; })[0] || null; }

function poseRig(rig) {
  var e = rig.a * rig.a * (3 - 2 * rig.a);
  var d = rig.dir;
  var r = lerp(REST_R, ACTIVE_R, e) - rig.recoil * 0.45;
  var y = lerp(REST_Y, ACTIVE_Y, e) + Math.sin(Math.PI * e) * 1.3;
  rig.gun.root.position.set(d.x * r, y, d.z * r);
  rig.gun.root.rotation.y = yawOf(-d.x, -d.z) + Math.PI * e;
  rig.gun.body.rotation.x = -Math.PI / 2 * (1 - e);
  rig.gun.body.rotation.z = rig.recoil * 0.5;
}

/** 쓰러지는 정도(0~1)만큼 마네킹을 뒤로 눕히고 어둡게 한다. */
function poseFigure(rig) {
  rig.fig.lean.rotation.x = -rig.fall * 1.15;
  rig.fig.lean.position.y = -rig.fall * 0.15;
  rig.fig.materials.forEach(function (m, i) {
    var base = i === 0 ? SEAT_COLORS[rig.index % SEAT_COLORS.length] : 0xe3c7a8;
    m.color.setHex(base).lerp(new THREE.Color(0x2a1a1a), rig.fall * 0.7);
  });
}

function muzzlePosition(rig) {
  var p = new THREE.Vector3(2.7, 0.35, 0);
  rig.gun.body.updateWorldMatrix(true, false);
  return rig.gun.body.localToWorld(p);
}

/** 실린더를 target 각도까지 돌리는 연출(감속). */
function startSpin(rig, delay, quick) {
  var turns = quick ? 1 : 3 + Math.floor(Math.random() * 3);
  var to = rig.cyl + turns * 2 * Math.PI + Math.floor(Math.random() * 6) * STEP;
  rig.spin = { from: rig.cyl, to: to, time: -(delay || 0), dur: reduced ? 0.4 : quick ? 1.0 : 1.7 };
  if (!quick && !reduced) sfx.cock();
}

/** 방아쇠를 당기는 연출. 공이치기가 떨어지는 순간 결과(탕/철컥)를 보여 준다. */
function startPull(rig, bang) {
  rig.pull = { time: 0, bang: bang, from: rig.cyl, impact: false };
}

function stepRig(rig, dt) {
  var turn = !!shownState && shownState.phase === 'playing' && shownState.turnId === rig.id;
  var gunState = shownState ? shownState.guns.filter(function (g) { return g.id === rig.id; })[0] : null;
  var active = turn && !!gunState && !gunState.out;
  rig.a += ((active ? 1 : 0) - rig.a) * (1 - Math.exp(-(reduced ? 14 : 5) * dt));
  if (Math.abs((active ? 1 : 0) - rig.a) < 0.002) rig.a = active ? 1 : 0;
  var out = !!gunState && gunState.out;
  rig.fall += ((out ? 1 : 0) - rig.fall) * (1 - Math.exp(-(reduced ? 14 : 4) * dt));
  rig.recoil *= Math.exp(-7 * dt);
  if (rig.recoil < 0.002) rig.recoil = 0;

  var triggerAngle = 0;
  var hammerAngle = 0;
  if (rig.spin) {
    rig.spin.time += dt;
    var k = Math.min(1, Math.max(0, rig.spin.time / rig.spin.dur));
    var eased = 1 - Math.pow(1 - k, 3);
    var before = rig.cyl;
    rig.cyl = lerp(rig.spin.from, rig.spin.to, eased);
    // 약실 하나를 지날 때마다 딸깍(빠를수록 크게, 느려지면 작게)
    var ticks = Math.floor(rig.cyl / STEP) - Math.floor(before / STEP);
    if (ticks > 0 && !reduced && rig.spin.time > 0) sfx.tick(Math.max(0.35, 1 - k));
    hammerAngle = 0;
    if (k >= 1) { rig.cyl = rig.spin.to; rig.spin = null; }
  }
  if (rig.pull) {
    var p = rig.pull;
    p.time += dt;
    var t = p.time;
    var cock = Math.min(1, t / 0.18);                     // 방아쇠를 당기면서 공이치기가 뒤로 젖혀지고 실린더가 한 칸 돈다
    var fall = t < HAMMER_FALL ? 0 : Math.min(1, (t - HAMMER_FALL) / 0.04);
    rig.cyl = p.from + STEP * (1 - Math.pow(1 - cock, 2));
    triggerAngle = 0.7 * (t < 0.5 ? Math.min(1, t / 0.2) : Math.max(0, 1 - (t - 0.5) / 0.25));
    hammerAngle = 0.95 * (cock - fall);
    if (!p.impact && t >= HAMMER_FALL) {
      p.impact = true;
      if (p.bang) fire(rig); else sfx.click();
    }
    if (t >= PULL_END) rig.pull = null;
  }
  rig.gun.cylinder.rotation.x = rig.cyl;
  rig.gun.trigger.rotation.z = triggerAngle;
  rig.gun.hammer.rotation.z = hammerAngle;
  poseRig(rig);
  poseFigure(rig);
}

var flashTimer = null;
function fire(rig) {
  sfx.bang();
  rig.recoil = 1;
  var at = muzzlePosition(rig);
  puff(at, 'flash');
  [0, 1, 2, 3].forEach(function (n) { setTimeout(function () { if (rig.gun.root.parent) puff(at.clone().add(new THREE.Vector3((Math.random() - 0.5) * 0.4, n * 0.15, (Math.random() - 0.5) * 0.4)), 'smoke'); }, n * 90); });
  muzzleLight.position.copy(at);
  muzzleLight.intensity = 900;
  if (!reduced) cameraKick = 1;
  var flash = $('flash');
  flash.classList.remove('on');
  void flash.offsetWidth;
  flash.classList.add('on');
  clearTimeout(flashTimer);
  flashTimer = setTimeout(function () { flash.classList.remove('on'); }, 700);
}

function anyAnimation() { return rigs.some(function (r) { return r.spin || r.pull; }); }

/** 카메라: 게임 중에는 차례인 총을 옆에서 크게, 아니면 탁자 전체. */
function aimCamera() {
  var active = shownState && shownState.phase === 'playing' ? rigOf(shownState.turnId) : null;
  if (active && !(shownState.guns.filter(function (g) { return g.id === active.id; })[0] || {}).out) {
    var d = active.dir;
    var tx = -d.z;
    var tz = d.x;
    var home = new THREE.Vector3(d.x * ACTIVE_R, ACTIVE_Y, d.z * ACTIVE_R);
    camGoalPos.set(home.x + tx * 10.2, 4.2, home.z + tz * 10.2);
    camGoalLook.set(home.x + d.x * 0.9, ACTIVE_Y - 0.3, home.z + d.z * 0.9);
  } else {
    camGoalPos.copy(OVERVIEW_POS);
    camGoalLook.copy(OVERVIEW_LOOK);
  }
}

var previous = 0;
function frame(now) {
  requestAnimationFrame(frame);
  var dt = Math.min(0.05, Math.max(0, (now - previous) / 1000));
  previous = now;
  rigs.forEach(function (rig) { stepRig(rig, dt); });
  stepEffects(dt);
  if (muzzleLight.intensity > 1) muzzleLight.intensity *= Math.exp(-16 * dt); else muzzleLight.intensity = 0;

  aimCamera();
  var follow = 1 - Math.exp(-(reduced ? 20 : 3.2) * dt);
  camera.position.lerp(camGoalPos, follow);
  camLook.lerp(camGoalLook, follow);
  key.position.set(camera.position.x - 4, camera.position.y + 6, camera.position.z + 4);
  var shake = 0;
  if (cameraKick > 0.002) { shake = cameraKick * 0.32; cameraKick *= Math.exp(-6 * dt); } else cameraKick = 0;
  var shown = camera.position.clone();
  if (shake) shown.add(new THREE.Vector3((Math.random() - 0.5) * shake, (Math.random() - 0.5) * shake, (Math.random() - 0.5) * shake));
  var saved = camera.position.clone();
  camera.position.copy(shown);
  camera.lookAt(camLook);
  var canvas = renderer.domElement;
  var width = canvas.clientWidth;
  var height = canvas.clientHeight;
  var ratio = Math.min(2, window.devicePixelRatio || 1);
  if (width && height && (canvas.width !== Math.floor(width * ratio) || canvas.height !== Math.floor(height * ratio))) {
    renderer.setPixelRatio(ratio);
    renderer.setSize(width, height, false);
    camera.aspect = width / height;
    camera.updateProjectionMatrix();
  }
  renderer.render(scene, camera);
  camera.position.copy(saved);
}

// 3D에서 직접 누르기: 내 차례의 총에서 방아쇠를 누르면 당기고, 실린더를 누르면 돌린다.
var raycaster = new THREE.Raycaster();
function partAt(event) {
  var mine = state && state.you ? rigOf(state.you.id) : null;
  if (!mine || !canAct()) return null;
  var rect = renderer.domElement.getBoundingClientRect();
  var point = new THREE.Vector2((event.clientX - rect.left) / rect.width * 2 - 1, -((event.clientY - rect.top) / rect.height) * 2 + 1);
  raycaster.setFromCamera(point, camera);
  var found = raycaster.intersectObjects(mine.gun.hits, false)[0];
  return found ? found.object.userData.part : null;
}

// ───────────────────────────── 상태 반영 ─────────────────────────────

var queue = [];
var holding = false;
var shownSeq = null;
var shownPhase = null;

function onState(data) {
  queue.push(data);
  pump();
}

function pump() {
  while (!holding && queue.length) {
    var data = queue.shift();
    var seq = data.last ? data.last.seq : 0;
    var fresh = shownSeq !== null && seq > shownSeq && !!data.last;
    shownSeq = seq;
    if (!fresh) { apply(data); continue; }
    var last = data.last;
    var rig = rigOf(last.by);
    if (last.action === 'pull' && rig && !reduced) {
      // 방아쇠가 떨어질 때까지는 이전 화면을 그대로 둔다(결과를 미리 알려 주지 않으려고).
      startPull(rig, last.bang);
      holding = true;
      setTimeout(function () { holding = false; apply(data); pump(); }, (HAMMER_FALL + 0.2) * 1000);
      return;
    }
    if (last.action === 'pull' && rig) startPull(rig, last.bang);
    if (last.action === 'spin' && rig) startSpin(rig, 0, false);
    apply(data);
  }
}

function seatList(data) {
  if (data.guns.length) return data.guns.map(function (g) { return { id: g.id, nickname: g.nickname }; });
  // 시작 전: 나와 준비한 사람의 총을 탁자에 올려 둔다.
  var list = [];
  var me = data.you ? data.players.filter(function (p) { return p.id === data.you.id; })[0] : null;
  if (me) list.push({ id: me.id, nickname: me.nickname });
  data.players.forEach(function (p) { if (p.ready && p.connected !== false && (!me || p.id !== me.id)) list.push({ id: p.id, nickname: p.nickname }); });
  return list.slice(0, 4);
}

function apply(data) {
  skew = data.serverTime - Date.now();
  releaseSending(data);
  state = data;
  shownState = data;
  render();
}

function syncScene() {
  if (!renderer || !state.you) return;
  var seats = seatList(state);
  var keyText = state.you.id + ':' + seats.map(function (s) { return s.id; }).join(',');
  var starting = shownPhase !== null && shownPhase !== 'playing' && state.phase === 'playing';
  if (keyText !== rigKey) { rigKey = keyText; buildRigs(seats); }
  if (starting) rigs.forEach(function (rig, i) { startSpin(rig, i * 0.25, false); }); // 새 게임: 총알을 넣고 실린더를 돌린다
  shownPhase = state.phase;
  rigs.forEach(function (rig) {
    var gun = state.guns.filter(function (g) { return g.id === rig.id; })[0];
    var player = state.players.filter(function (p) { return p.id === rig.id; })[0];
    var name = gun ? gun.nickname : player ? player.nickname : '';
    var status;
    var tone = 'idle';
    if (gun) {
      if (gun.left) { status = '나감'; tone = 'out'; }
      else if (gun.out) { status = '탈락'; tone = 'out'; }
      else if (state.phase === 'playing' && state.turnId === gun.id) { status = '차례 · ' + gun.safe + '번 생존'; tone = 'turn'; }
      else if (state.result && state.result.winners.indexOf(gun.nickname) >= 0) { status = '🏆 승리 · ' + gun.safe + '번 생존'; }
      else status = gun.safe + '번 생존';
    } else status = player && player.ready ? '준비' : '대기';
    paintLabel(rig.label, name, status, tone);
  });
}

// ───────────────────────────── 화면 ─────────────────────────────

function turnName() {
  var found = state.players.filter(function (p) { return p.id === state.turnId; })[0];
  return found ? found.nickname : '';
}

function myGun() { return state && state.you ? state.guns.filter(function (g) { return g.id === state.you.id; })[0] : null; }

/** 지금 내가 조작할 수 있는가(연출 중이거나 서버 답을 기다리는 중이면 안 된다). */
function canAct() {
  return !!state && state.phase === 'playing' && state.you.myTurn && !holding && !anyAnimation() && !sending.length;
}

function percent(value) { return Math.round(value * 100) + '%'; }

function renderControls() {
  if (!state || !state.you) return;
  var you = state.you;
  var gun = myGun();
  var ready = canAct();
  var pulls = gun ? gun.pulls : 0;
  var pullRisk = state.bullets / Math.max(1, state.chambers - pulls);
  $('spin').disabled = !(ready && you.canSpin);
  $('pull').disabled = !ready;
  $('spin-risk').textContent = you.myTurn ? (you.canSpin ? '돌린 뒤 위험 ' + percent(state.bullets / state.chambers) : '이번 차례에 이미 돌림') : turnName() + '님의 차례';
  $('pull-risk').textContent = you.myTurn ? '지금 당기면 위험 ' + percent(pullRisk) : '';
  $('scene').classList.toggle('can-click', ready);
  sending.forEach(function (entry) { entry.button.disabled = true; });
}

function resultHtml() {
  var result = state.result;
  if (!result) return '';
  return '<b>' + escapeHtml(result.message) + '</b><ol>' + result.ranking.map(function (r) {
    return '<li>' + (r.rank === 1 && result.winners.indexOf(r.nickname) >= 0 ? '🏆' : r.rank + '위') + ' ' + escapeHtml(r.nickname) + '</li>';
  }).join('') + '</ol>';
}

var bannerTimer = null;
function banner(text, bang) {
  clearTimeout(bannerTimer);
  $('banner').textContent = text;
  $('banner').classList.toggle('bang', !!bang);
  $('banner').classList.toggle('hidden', !text);
  if (text) bannerTimer = setTimeout(function () { $('banner').classList.add('hidden'); }, 3500);
}

var bannerSeq = null;
function announce() {
  var last = state.last;
  var seq = last ? last.seq : 0;
  var fresh = bannerSeq !== null && seq > bannerSeq && !!last;
  bannerSeq = seq;
  if (!fresh) return;
  if (last.action === 'spin') banner(last.nickname + '님이 실린더를 돌렸습니다.');
  else if (last.bang) banner('탕! ' + last.nickname + '님 탈락', true);
  else banner('철컥… ' + last.nickname + '님은 살아남았습니다.');
}

function render() {
  document.body.dataset.phase = state.phase;
  var you = state.you;
  var playing = state.phase === 'playing';
  $('phase').textContent = PHASE[state.phase] || state.phase;
  var alive = state.guns.filter(function (g) { return !g.out && !g.left; }).length;
  $('alive').textContent = state.guns.length ? alive + '/' + state.guns.length : '-';
  $('lobby').classList.toggle('hidden', playing);
  $('turn-controls').classList.toggle('hidden', !(playing && you.inGame && !you.out));
  $('ready').textContent = you.ready ? '준비 취소' : '준비';
  $('start').disabled = !state.canStart;

  var message;
  if (playing) {
    if (!you.inGame) message = '진행 중인 게임을 구경하고 있습니다. 다음 게임부터 참여할 수 있습니다.';
    else if (you.out) message = '탈락했습니다. 남은 사람들의 승부를 지켜보세요.';
    else if (you.myTurn) message = '내 차례입니다. 실린더를 돌리거나 방아쇠를 당기세요.';
    else message = turnName() + '님의 차례입니다.';
    if (state.paused) message += ' 차례인 사람의 화면이 가려져 있어 제한시간이 멈췄습니다.';
  } else if (state.canStart) message = '준비한 ' + state.readyCount + '명으로 새 게임을 시작할 수 있습니다.';
  else if (state.readyCount > state.maxPlayers) message = state.maxPlayers + '명까지 할 수 있습니다. 준비한 사람을 줄여 주세요. (현재 ' + state.readyCount + '명)';
  else message = '준비를 누르면 시작할 수 있습니다. 혼자서도 할 수 있어요.';
  $('message').textContent = message;

  if (lastHelpPhase !== state.phase) { $('action-help').textContent = DEFAULT_HELP; lastHelpPhase = state.phase; }
  renderTimer();

  setHtml('players', state.players.map(function (p) {
    var gun = state.guns.filter(function (g) { return g.id === p.id; })[0];
    var status;
    if (p.connected === false) status = '끊김';
    else if (!playing) status = p.ready ? '준비' : '대기';
    else if (!p.inGame) status = '구경';
    else if (p.out) status = '탈락';
    else status = p.id === state.turnId ? '차례' : '대기';
    var initial = Array.from(p.nickname)[0] || '나';
    return '<div class="player' + (playing && p.id === state.turnId ? ' turn' : '') + '" data-id="' + p.id + '" data-initial="' + escapeHtml(initial) + '"><b>' + escapeHtml(p.nickname)
      + (p.id === you.id ? ' (나)' : '') + '</b><small>' + (gun ? gun.safe + '번 생존' : '') + '</small><span class="status">' + status + '</span></div>';
  }).join(''));

  $('result').classList.toggle('hidden', !state.result || playing);
  setHtml('result', resultHtml());
  setHtml('history', state.history.slice().reverse().map(function (item) { return '<div>' + escapeHtml(item.text) + '</div>'; }).join(''));
  announce();
  syncScene();
  renderControls();
  renderStartConfirm();
}

function renderTimer() {
  var chip = $('status-chip');
  if (!state || state.phase !== 'playing' || !state.turnEndsAt) {
    chip.textContent = state && state.phase === 'playing' ? '진행 중' : '1~4명';
    chip.classList.remove('low');
    return;
  }
  var now = state.pausedAt !== null ? state.pausedAt : Date.now() + skew;
  var seconds = Math.max(0, Math.ceil((state.turnEndsAt - now) / 1000));
  chip.textContent = (state.paused ? '멈춤 · ' : '') + '남은 시간 ' + seconds + '초';
  chip.classList.toggle('low', seconds <= 10 && !state.paused);
}
setInterval(function () { if (state) renderTimer(); }, 500);
// 연출이 끝나면 버튼을 다시 연다.
setInterval(function () { if (state) renderControls(); }, 200);

function doSpin() {
  if (!canAct() || !state.you.canSpin) return;
  markSending($('spin'), changedFrom(state, function (s) { return s.last ? s.last.seq : 0; }));
  send('spin');
}
function doPull() {
  if (!canAct()) return;
  markSending($('pull'), changedFrom(state, function (s) { return s.last ? s.last.seq : 0; }));
  send('pull');
}

$('spin').onclick = doSpin;
$('pull').onclick = doPull;
$('ready').onclick = function () {
  markSending($('ready'), changedFrom(state, function (s) { return s.you.ready; }));
  send('ready', { ready: !state.you.ready });
};
$('leave').onclick = function (event) { event.preventDefault(); if (socket) socket.leave(); };
$('start').onclick = function () { startConfirmOpen = true; renderStartConfirm(); };
$('start-cancel').onclick = closeStartConfirm;
$('start-go').onclick = function () { closeStartConfirm(); send('start'); };
document.addEventListener('keydown', function (event) { if (event.key === 'Escape' && startConfirmOpen) closeStartConfirm(); });

function showSound() { $('sound').setAttribute('aria-pressed', soundOn ? 'true' : 'false'); $('sound').textContent = soundOn ? '🔊 효과음' : '🔇 효과음 꺼짐'; }
$('sound').onclick = function () {
  soundOn = !soundOn;
  try { localStorage.setItem(SOUND_KEY, soundOn ? 'on' : 'off'); } catch { /* 저장 못 해도 이번 화면에서는 동작한다 */ }
  showSound();
  if (soundOn) sfx.click();
};
showSound();

if (renderer) {
  $('scene').addEventListener('click', function (event) {
    var hit = partAt(event);
    if (hit === 'trigger') doPull();
    else if (hit === 'cylinder') doSpin();
  });
  $('scene').addEventListener('pointermove', function (event) {
    if (event.pointerType !== 'mouse') return;
    $('scene').classList.toggle('can-click', !!partAt(event));
  });
  requestAnimationFrame(frame);
} else {
  $('banner').textContent = '이 브라우저에서는 3D 화면을 열 수 없습니다.';
  $('banner').classList.remove('hidden');
}

document.querySelectorAll('button[data-help]').forEach(function (button) {
  function showHelp() { $('action-help').textContent = button.dataset.help; }
  button.addEventListener('mouseenter', showHelp);
  button.addEventListener('focus', showHelp);
  button.addEventListener('touchstart', showHelp, { passive: true });
});

socket = window.GameSocket.open({
  game: 'roulette',
  tokenKey: TOKEN_KEY,
  nickname: nickname,
  onMessage: function (data) {
    if (data.type === 'error') { releaseSending(); showError(data.message); if (state) render(); return; }
    if (data.type === 'rouletteState') onState(data);
  }
});
