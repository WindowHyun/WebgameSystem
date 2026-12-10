/**
 * 러시안룰렛 화면. 총알이 어디 있는지, 탕인지 철컥인지는 모두 서버(web/roulette-room.js)가 정한다.
 * 이 화면은 받은 상태를 3D(three.js)로 그리고, 서버가 알려 준 결과대로 실린더가 돌고 방아쇠가 당겨지는 장면을 보여 준다.
 * 결과(탕/철컥)는 방아쇠가 떨어지는 순간까지 화면에 반영하지 않는다(미리 알려 주지 않으려고).
 */
import * as THREE from './three.module.min.js';

var NAME_KEY = 'game-portal-nickname';
var TOKEN_KEY = 'roulette-game-token';
var SOUND_KEY = 'roulette-sound';
var MEME_KEY = 'roulette-memes';
var MEME_COUNT = 8;      // public/roulette-meme-1.jpg ~ 8.jpg
var MEME_MS = 1800;      // 방아쇠를 당긴 뒤 짤이 떠 있는 시간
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
  thud: function () { var ctx = audioContext(); if (!ctx) return; thump(ctx, 95, 38, 0.3, 0.55); burst(ctx, { type: 'lowpass', from: 600, to: 120, seconds: 0.25, volume: 0.35 }); },
  bang: function () {
    var ctx = audioContext(); if (!ctx) return;
    burst(ctx, { type: 'highpass', from: 1500, seconds: 0.12, volume: 0.9 });
    burst(ctx, { type: 'lowpass', from: 5000, to: 160, seconds: 0.7, volume: 1 });
    thump(ctx, 110, 28, 0.45, 1);
  },
};

// ───────────────────────────── 3D 장면 ─────────────────────────────

var reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
var TIME = reduced ? 0.3 : 1;   // 동작 길이 배율(움직임 줄이기 설정이면 짧게)
var TABLE_R = 7;
var FIG_R = 8.6;        // 참가자(마네킹)가 앉은 자리
var FLOOR = -2.3;
var FS = 1.3;           // 마네킹 크기
var GS = 0.78;          // 총 크기
var REST_R = 4.4;       // 쉬는 총: 탁자 위에 눕혀 놓고 총구가 가운데를 향한다
var REST_Y = 0.58;
var HEAD_Y = FLOOR + 4.5 * FS; // 머리 중심 높이
var HEAD_R = 0.68 * FS;
var STEP = Math.PI / 3; // 약실 하나
var HAMMER_FALL = 0.85; // 짤이 없을 때: 방아쇠를 당기기 시작한 뒤 공이치기가 떨어지는 순간(초)
var MEME_FALL = MEME_MS / 1000 + 0.3; // 짤이 있을 때: 짤이 사라지고 곧바로 발사된다
var SQUEEZE = 0.8;      // 공이치기가 떨어지기 전 방아쇠를 실제로 당기는 시간(초)
var PULL_END = 1.7;
var CAM_D = 10.8;       // 차례인 사람을 정면에서 비추는 거리
var UP = new THREE.Vector3(0, 1, 0);

function clamp(v, lo, hi) { return Math.min(hi, Math.max(lo, v)); }
function smooth(a, b, v) { var k = clamp((v - a) / (b - a), 0, 1); return k * k * (3 - 2 * k); }
function easeOutCubic(k) { return 1 - Math.pow(1 - clamp(k, 0, 1), 3); }
function easeInOut(k) { k = clamp(k, 0, 1); return k < 0.5 ? 4 * k * k * k : 1 - Math.pow(-2 * k + 2, 3) / 2; }
function wrapAngle(a) { while (a > Math.PI) a -= 2 * Math.PI; while (a < -Math.PI) a += 2 * Math.PI; return a; }

var renderer = null;
try { renderer = new THREE.WebGLRenderer({ canvas: $('scene'), antialias: true }); } catch { renderer = null; }
if (renderer) { renderer.toneMapping = THREE.ACESFilmicToneMapping; renderer.toneMappingExposure = 1.05; }

var scene = new THREE.Scene();
scene.background = new THREE.Color(0x0e0707);
scene.fog = new THREE.Fog(0x0e0707, 38, 70);
(function backdrop() {
  var c = document.createElement('canvas');
  c.width = 4; c.height = 256;
  var g = c.getContext('2d');
  var grad = g.createLinearGradient(0, 0, 0, 256);
  grad.addColorStop(0, '#07040a');
  grad.addColorStop(0.45, '#1c0f12');
  grad.addColorStop(0.58, '#3a1c14');   // 지평선 쪽은 따뜻하게
  grad.addColorStop(0.7, '#150a0a');
  grad.addColorStop(1, '#070404');
  g.fillStyle = grad;
  g.fillRect(0, 0, 4, 256);
  var texture = new THREE.CanvasTexture(c);
  texture.colorSpace = THREE.SRGBColorSpace;
  var dome = new THREE.Mesh(new THREE.SphereGeometry(55, 24, 16), new THREE.MeshBasicMaterial({ map: texture, side: THREE.BackSide, fog: false }));
  scene.add(dome);
  scene.background = null;
})();
var camera = new THREE.PerspectiveCamera(38, 1, 0.1, 100);
var OVERVIEW_POS = new THREE.Vector3(0, 23, 21);
var OVERVIEW_LOOK = new THREE.Vector3(0, -0.5, 1.4);
var camLook = OVERVIEW_LOOK.clone();
var cam = { c: 0, theta: 0 }; // c: 0이면 탁자 전체, 1이면 차례인 사람 정면. theta: 비추는 자리의 각도
var cameraKick = 0;
camera.position.copy(OVERVIEW_POS);
camera.lookAt(camLook);

scene.add(new THREE.HemisphereLight(0xffe9d6, 0x3a2020, 0.9));
var key = new THREE.DirectionalLight(0xfff1de, 1.5);
key.position.set(-5, 14, 10);
scene.add(key);
var lamp = new THREE.PointLight(0xffb066, 240, 26, 1.6);
lamp.position.set(0, 9, 0);
scene.add(lamp);
var muzzleLight = new THREE.PointLight(0xffa640, 0, 14, 1.4);
scene.add(muzzleLight);

// 금속이 반짝이도록 작은 스튜디오 조명(부드러운 상자 조명 몇 개)을 반사 환경으로 쓴다.
if (renderer) {
  var envScene = new THREE.Scene();
  envScene.background = new THREE.Color(0x1d1210);
  [[0, 12, 0, 22, 0.5, 22, 0xffffff, 3.2], [-14, 4, 6, 0.5, 9, 14, 0xffe2c0, 2.4], [14, 3, -4, 0.5, 8, 12, 0xbcd6ff, 1.6], [0, 5, -14, 22, 9, 0.5, 0xffd9a8, 1.4]].forEach(function (b) {
    var box = new THREE.Mesh(new THREE.BoxGeometry(b[3], b[4], b[5]), new THREE.MeshBasicMaterial({ color: new THREE.Color(b[6]).multiplyScalar(b[7]) }));
    box.position.set(b[0], b[1], b[2]);
    envScene.add(box);
  });
  var pmrem = new THREE.PMREMGenerator(renderer);
  scene.environment = pmrem.fromScene(envScene, 0.03).texture;
  scene.environmentIntensity = 0.85;
  pmrem.dispose();
}

// 탁자
var felt = new THREE.Mesh(new THREE.CylinderGeometry(TABLE_R, TABLE_R, 0.5, 64), new THREE.MeshStandardMaterial({ color: 0x14583a, roughness: 0.95 }));
felt.position.y = -0.25;
scene.add(felt);
var rim = new THREE.Mesh(new THREE.TorusGeometry(TABLE_R + 0.1, 0.42, 16, 72), new THREE.MeshStandardMaterial({ color: 0x4a2a14, roughness: 0.55 }));
rim.rotation.x = Math.PI / 2;
scene.add(rim);
var floor = new THREE.Mesh(new THREE.CircleGeometry(40, 48), new THREE.MeshStandardMaterial({ color: 0x1a1010, roughness: 1 }));
floor.rotation.x = -Math.PI / 2;
floor.position.y = FLOOR;
scene.add(floor);
var leg = new THREE.Mesh(new THREE.CylinderGeometry(1.6, 2.4, 1.9, 24), new THREE.MeshStandardMaterial({ color: 0x2c170b, roughness: 0.7 }));
leg.position.y = FLOOR + 0.95 - 0.1;
scene.add(leg);

// 효과용 질감(둥근 빛, 불꽃)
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
function puff(position, kind, dirVec) {
  if (reduced && kind === 'smoke') return;
  var material = new THREE.SpriteMaterial({ map: kind === 'flash' ? flashTexture : smokeTexture, transparent: true, depthWrite: false, blending: kind === 'flash' ? THREE.AdditiveBlending : THREE.NormalBlending, opacity: 1 });
  var sprite = new THREE.Sprite(material);
  sprite.position.copy(position);
  scene.add(sprite);
  var push = dirVec || new THREE.Vector3();
  effects.push(kind === 'flash'
    ? { sprite: sprite, time: 0, life: 0.16, vx: push.x * 3, vy: 0, vz: push.z * 3, from: 2.2, to: 4.4, opacity: 1 }
    : { sprite: sprite, time: 0, life: 1.5 + Math.random() * 0.6, vx: push.x * (1 + Math.random()) + (Math.random() - 0.5) * 0.6, vy: 0.7 + Math.random() * 0.8, vz: push.z * (1 + Math.random()) + (Math.random() - 0.5) * 0.6, from: 0.7, to: 2.6 + Math.random() * 1.4, opacity: 0.75 });
}
function stepEffects(dt) {
  effects = effects.filter(function (fx) {
    fx.time += dt;
    var k = Math.min(1, fx.time / fx.life);
    fx.sprite.scale.setScalar(lerp(fx.from, fx.to, Math.sqrt(k)));
    fx.sprite.material.opacity = fx.opacity * (1 - k) * (1 - k);
    fx.sprite.position.x += fx.vx * dt; fx.sprite.position.y += fx.vy * dt; fx.sprite.position.z += fx.vz * dt;
    fx.vx *= Math.exp(-1.5 * dt); fx.vz *= Math.exp(-1.5 * dt);
    if (k >= 1) { scene.remove(fx.sprite); fx.sprite.material.dispose(); return false; }
    return true;
  });
}

// ── 리볼버 ──────────────────────────────────────────────────────────
// 총구가 +x, 위가 +y, 카메라 쪽이 +z. 실린더는 x축을 중심으로 돈다. 프레임·손잡이는 옆모습 윤곽을 뽑아 만들어 둥글게 다듬는다.
var BLUED = new THREE.MeshStandardMaterial({ color: 0x59636e, metalness: 0.9, roughness: 0.28 });
var NICKEL = new THREE.MeshStandardMaterial({ color: 0xb9c0c8, metalness: 0.9, roughness: 0.26 });
var DARK = new THREE.MeshStandardMaterial({ color: 0x14171b, metalness: 0.5, roughness: 0.5 });
var BRASS = new THREE.MeshStandardMaterial({ color: 0xc9a24a, metalness: 0.85, roughness: 0.32 });
var WOOD = new THREE.MeshStandardMaterial({ color: 0x6e3b1a, roughness: 0.5 });
var HOLE = new THREE.MeshBasicMaterial({ color: 0x050505 });
var HIDDEN = new THREE.MeshBasicMaterial({ visible: false });

function extrude(shape, depth, bevel) {
  var geometry = new THREE.ExtrudeGeometry(shape, { depth: depth, bevelEnabled: true, bevelSize: bevel, bevelThickness: bevel, bevelSegments: 3, curveSegments: 14 });
  geometry.translate(0, 0, -depth / 2);
  return geometry;
}
var GEO = null;
function gunGeometry() {
  if (GEO) return GEO;
  var frame = new THREE.Shape();
  frame.moveTo(-1.40, 0.98);
  frame.lineTo(0.64, 0.98);
  frame.lineTo(0.64, 0.80);
  frame.lineTo(-0.52, 0.80);
  frame.lineTo(-0.52, -0.30);
  frame.lineTo(-0.80, -0.40);
  frame.lineTo(-1.46, -0.40);
  frame.quadraticCurveTo(-1.50, 0.35, -1.46, 0.80);
  frame.quadraticCurveTo(-1.50, 0.95, -1.40, 0.98);
  var grip = new THREE.Shape();
  grip.moveTo(-0.72, -0.30);
  grip.lineTo(-1.02, -1.74);
  grip.quadraticCurveTo(-1.34, -1.92, -1.70, -1.72);
  grip.quadraticCurveTo(-1.66, -0.9, -1.56, -0.24);
  grip.lineTo(-0.72, -0.30);
  var hammer = new THREE.Shape();
  hammer.moveTo(-0.07, 0);
  hammer.lineTo(0.08, 0);
  hammer.lineTo(0.07, 0.22);
  hammer.lineTo(-0.02, 0.36);
  hammer.quadraticCurveTo(-0.16, 0.44, -0.32, 0.38);
  hammer.lineTo(-0.30, 0.30);
  hammer.quadraticCurveTo(-0.16, 0.30, -0.12, 0.2);
  hammer.lineTo(-0.09, 0);
  var trigger = new THREE.Shape();
  trigger.moveTo(-0.035, 0.1);
  trigger.lineTo(0.035, 0.1);
  trigger.quadraticCurveTo(0.05, -0.2, 0.09, -0.36);
  trigger.lineTo(0.0, -0.38);
  trigger.quadraticCurveTo(-0.05, -0.2, -0.035, 0.1);
  GEO = {
    frame: extrude(frame, 0.3, 0.035),
    grip: extrude(grip, 0.4, 0.06),
    hammer: extrude(hammer, 0.1, 0.012),
    trigger: extrude(trigger, 0.07, 0.01),
    barrel: new THREE.CylinderGeometry(0.115, 0.14, 2.3, 28),
    cylinder: new THREE.CylinderGeometry(0.56, 0.56, 0.9, 40),
    collar: new THREE.CylinderGeometry(0.585, 0.585, 0.07, 40),
    guard: new THREE.TorusGeometry(0.28, 0.04, 10, 24, Math.PI),
    hole: new THREE.CircleGeometry(0.15, 24),
    ring: new THREE.RingGeometry(0.15, 0.19, 24),
  };
  return GEO;
}

function part(geometry, material, x, y, z) {
  var mesh = new THREE.Mesh(geometry, material);
  mesh.position.set(x, y, z);
  return mesh;
}
function alongX(mesh) { mesh.rotation.z = Math.PI / 2; return mesh; }
function capsule(radius, length, material, x, y, z, rotX, rotY, rotZ) {
  var mesh = new THREE.Mesh(new THREE.CapsuleGeometry(radius, length, 6, 12), material);
  mesh.position.set(x, y, z);
  mesh.rotation.set(rotX || 0, rotY || 0, rotZ || 0);
  return mesh;
}

function makeGun(accent, skin) {
  var g = gunGeometry();
  var root = new THREE.Group();   // 자리·방향
  var body = new THREE.Group();   // 눕히기·기울이기·반동
  root.add(body);
  root.scale.setScalar(GS);

  body.add(new THREE.Mesh(g.frame, BLUED));
  body.add(new THREE.Mesh(g.grip, WOOD));
  var medallion = part(new THREE.CylinderGeometry(0.1, 0.1, 0.02, 20), new THREE.MeshStandardMaterial({ color: accent, metalness: 0.4, roughness: 0.4 }), -1.28, -1.0, 0.215);
  medallion.rotation.x = Math.PI / 2;
  body.add(medallion);
  var frameFoot = part(new THREE.BoxGeometry(0.46, 0.12, 0.28), BLUED, -0.55, -0.34, 0);
  body.add(frameFoot);
  var barrel = alongX(part(g.barrel, BLUED, 1.6, 0.54, 0));  // 앞쪽이 가늘다(+x가 위로 가도록 뒤집힘)
  barrel.rotation.z = -Math.PI / 2;
  body.add(barrel);
  var muzzleRing = alongX(part(new THREE.CylinderGeometry(0.14, 0.14, 0.05, 28), DARK, 2.72, 0.54, 0));
  body.add(muzzleRing);
  body.add(part(new THREE.BoxGeometry(1.1, 0.2, 0.2), BLUED, 1.1, 0.3, 0));                                       // 총열 아래 받침
  body.add(alongX(part(new THREE.CylinderGeometry(0.055, 0.055, 1.25, 12), NICKEL, 1.25, 0.08, 0)));              // 탄피 빼는 막대
  var sight = part(new THREE.BoxGeometry(0.11, 0.14, 0.07), DARK, 2.58, 0.76, 0);
  body.add(sight);
  body.add(part(new THREE.BoxGeometry(0.2, 0.06, 0.1), DARK, -1.34, 1.0, 0));                                     // 뒷가늠자

  var guard = part(g.guard, BLUED, -0.58, -0.34, 0);
  guard.rotation.z = Math.PI;
  body.add(guard);
  var triggerPivot = new THREE.Group();                                                                              // 방아쇠(위쪽이 축)
  triggerPivot.position.set(-0.6, -0.04, 0);
  triggerPivot.add(new THREE.Mesh(g.trigger, DARK));
  body.add(triggerPivot);
  var hammerPivot = new THREE.Group();                                                                               // 공이치기(아래쪽이 축)
  hammerPivot.position.set(-1.34, 0.9, 0);
  hammerPivot.add(new THREE.Mesh(g.hammer, DARK));
  body.add(hammerPivot);

  // 실린더: 겉의 홈이 돌아가는 것이 보이고, 앞뒤 면에 약실 구멍 6개가 있다(총알은 보이지 않는다).
  var cylinder = new THREE.Group();
  cylinder.position.set(0, 0.2, 0);
  cylinder.add(alongX(part(g.cylinder, NICKEL, 0, 0, 0)));
  [0.46, -0.46].forEach(function (x) { cylinder.add(alongX(part(g.collar, NICKEL, x, 0, 0))); });
  for (var k = 0; k < 6; k += 1) {
    var angle = k * STEP;
    var cy = Math.cos(angle) * 0.34;
    var cz = Math.sin(angle) * 0.34;
    [0.452, -0.452].forEach(function (x) {
      var hole = part(g.hole, HOLE, x, cy, cz);
      hole.rotation.y = x > 0 ? Math.PI / 2 : -Math.PI / 2;
      cylinder.add(hole);
      var ring = part(g.ring, BRASS, x * 1.002, cy, cz);
      ring.rotation.y = hole.rotation.y;
      cylinder.add(ring);
    });
    // 약실 사이의 홈(둥근 오목)
    var flute = part(new THREE.BoxGeometry(0.62, 0.05, 0.16), DARK, 0, Math.cos(angle + STEP / 2) * 0.556, Math.sin(angle + STEP / 2) * 0.556);
    flute.rotation.x = -(angle + STEP / 2);
    cylinder.add(flute);
  }
  body.add(cylinder);

  // 손(총과 함께 움직인다): 손바닥 + 손잡이 앞을 감싼 손가락 셋 + 엄지 + 방아쇠에 건 검지
  var hand = new THREE.Group();
  var palm = new THREE.Mesh(new THREE.SphereGeometry(0.5, 24, 18), skin);
  palm.scale.set(0.62, 1.1, 0.7);
  palm.position.set(-1.48, -0.95, 0.12);
  hand.add(palm);
  [[-0.76, -0.62], [-0.82, -0.94], [-0.88, -1.26]].forEach(function (f) {
    hand.add(capsule(0.17, 0.46, skin, f[0] - 0.08, f[1], 0.04, Math.PI / 2, 0, 0)); // 손잡이 앞을 가로로 감싼다
  });
  hand.add(capsule(0.15, 0.42, skin, -1.02, -0.2, 0.3, 0, 0, -1.15));                  // 엄지: 프레임 옆을 따라 앞으로
  var finger = new THREE.Group();                                                      // 검지: 방아쇠 쪽으로 뻗는다
  finger.position.set(-0.98, -0.3, 0.2);
  finger.add(capsule(0.14, 0.34, skin, 0.2, -0.08, 0, 0, 0, -1.2));
  hand.add(finger);
  body.add(hand);
  var wrist = new THREE.Object3D();                                                    // 팔이 이어지는 곳
  wrist.position.set(-1.9, -1.32, 0.1);
  body.add(wrist);

  // 누를 수 있는 곳(보이지 않는 상자): 방아쇠 주변과 실린더
  var triggerHit = part(new THREE.BoxGeometry(0.9, 0.95, 0.6), HIDDEN, -0.6, -0.15, 0);
  triggerHit.userData.part = 'trigger';
  var cylinderHit = part(new THREE.CylinderGeometry(0.62, 0.62, 1.05, 16), HIDDEN, 0, 0.2, 0);
  cylinderHit.rotation.z = Math.PI / 2;
  cylinderHit.userData.part = 'cylinder';
  body.add(triggerHit, cylinderHit);

  return { root: root, body: body, cylinder: cylinder, trigger: triggerPivot, hammer: hammerPivot, finger: finger, hand: hand, wrist: wrist, hits: [triggerHit, cylinderHit] };
}

// ── 마네킹 ──────────────────────────────────────────────────────────
// 몸(lean)은 바닥을 축으로 쓰러지고, 머리(head)는 목을 축으로 움직인다. 팔은 어깨-팔꿈치-손목 두 마디로, 매 프레임 손목 위치에 맞춰 푼다.
var SHOULDER_X = 1.1;
var SHOULDER_Y = 3.15;
var ARM_1 = 1.95;
var ARM_2 = 1.85;

function makeFigure(color) {
  var group = new THREE.Group();   // 바닥 자리·바라보는 방향
  var lean = new THREE.Group();
  lean.scale.setScalar(FS);
  group.add(lean);
  var shirt = new THREE.MeshStandardMaterial({ color: color, roughness: 0.7 });
  var skin = new THREE.MeshStandardMaterial({ color: 0xe3c7a8, roughness: 0.6 });
  lean.add(part(new THREE.CylinderGeometry(0.95, 1.05, 3.2, 24), shirt, 0, 1.6, 0));
  var shoulders = part(new THREE.SphereGeometry(0.98, 24, 16), shirt, 0, 3.2, 0);
  shoulders.scale.set(1.35, 0.5, 0.85);
  lean.add(shoulders);
  lean.add(part(new THREE.CylinderGeometry(0.28, 0.32, 0.4, 14), skin, 0, 3.7, 0));
  var head = new THREE.Group();    // 목 위치가 축
  head.position.set(0, 3.85, 0);
  head.add(part(new THREE.SphereGeometry(0.68, 28, 20), skin, 0, 0.65, 0));
  [-1, 1].forEach(function (side) {
    head.add(part(new THREE.SphereGeometry(0.075, 12, 8), DARK, side * 0.24, 0.73, 0.6));          // 눈
    var brow = part(new THREE.BoxGeometry(0.2, 0.035, 0.05), DARK, side * 0.24, 0.87, 0.62);       // 눈썹(걱정스러운 모양)
    brow.rotation.z = -side * 0.22;
    head.add(brow);
    head.add(part(new THREE.SphereGeometry(0.1, 12, 8), skin, side * 0.69, 0.62, 0));              // 귀
  });
  head.add(part(new THREE.SphereGeometry(0.09, 12, 8), skin, 0, 0.6, 0.67));                       // 코
  var mouth = part(new THREE.BoxGeometry(0.22, 0.04, 0.05), DARK, 0, 0.36, 0.64);
  head.add(mouth);
  lean.add(head);

  var cloth = new THREE.MeshStandardMaterial({ color: color, roughness: 0.7 });
  var limbGeometry = new THREE.CylinderGeometry(1, 1, 1, 14);
  var ballGeometry = new THREE.SphereGeometry(1, 14, 10);
  function arm() {
    var parts = { upper: new THREE.Mesh(limbGeometry, cloth), fore: new THREE.Mesh(limbGeometry, cloth), elbow: new THREE.Mesh(ballGeometry, cloth), shoulder: new THREE.Mesh(ballGeometry, cloth), hand: new THREE.Mesh(ballGeometry, skin) };
    return parts;
  }
  return { group: group, lean: lean, head: head, mouth: mouth, shirt: shirt, cloth: cloth, skin: skin, arms: { right: arm(), left: arm() }, materials: [shirt, cloth, skin] };
}

var tmpA = new THREE.Vector3();
var tmpB = new THREE.Vector3();
var tmpC = new THREE.Vector3();
function limb(mesh, a, b, radius) {
  tmpC.copy(b).sub(a);
  var length = tmpC.length() || 0.001;
  mesh.position.copy(a).addScaledVector(tmpC, 0.5);
  mesh.quaternion.setFromUnitVectors(UP, tmpC.multiplyScalar(1 / length));
  mesh.scale.set(radius, length, radius);
}
/** 어깨 S에서 손목 T까지 닿는 두 마디 팔의 팔꿈치 위치. pole 쪽으로 구부러진다. */
function elbowOf(S, T, pole) {
  var toward = tmpA.copy(T).sub(S);
  var reach = clamp(toward.length(), 0.2, ARM_1 + ARM_2 - 0.05);
  toward.normalize();
  var along = (ARM_1 * ARM_1 - ARM_2 * ARM_2 + reach * reach) / (2 * reach);
  var height = Math.sqrt(Math.max(0, ARM_1 * ARM_1 - along * along));
  var side = tmpB.copy(pole).addScaledVector(toward, -pole.dot(toward)).normalize();
  return new THREE.Vector3().copy(S).addScaledVector(toward, along).addScaledVector(side, height);
}

// ── 자리·연출 상태 ───────────────────────────────────────────────────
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

var rigs = [];       // 자리마다 { id, index, dir, gun, fig, label, prog(들린 정도 0~1), fallP(쓰러진 정도 0~1), cyl(실린더 각도), rx/rv(반동 용수철), spin, pull, ... }
var rigKey = '';
var shownState = null; // 지금 화면에 반영된 상태

function yawOf(dx, dz) { return Math.atan2(-dz, dx); }

function clearRigs() {
  rigs.forEach(function (rig) {
    scene.remove(rig.gun.root);
    scene.remove(rig.fig.group);
    scene.remove(rig.label.sprite);
    ['right', 'left'].forEach(function (side) { var a = rig.fig.arms[side]; scene.remove(a.upper, a.fore, a.elbow, a.shoulder, a.hand); });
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
    var d = { x: Math.sin(theta), z: Math.cos(theta) };
    var t = { x: -d.z, z: d.x };    // 가운데에서 이 자리를 볼 때 화면의 오른쪽
    var accent = SEAT_COLORS[index % SEAT_COLORS.length];
    var fig = makeFigure(accent);
    var gun = makeGun(accent, fig.skin);
    fig.group.position.set(d.x * FIG_R, FLOOR, d.z * FIG_R);
    fig.group.rotation.y = Math.atan2(-d.x, -d.z);
    var label = labelSprite();
    label.sprite.position.set(d.x * FIG_R + t.x * 3.5, HEAD_Y - 0.4, d.z * FIG_R + t.z * 3.5); // 마네킹 옆(총을 드는 반대쪽) - 몸과 총을 가리지 않는다
    scene.add(gun.root, fig.group, label.sprite);
    ['right', 'left'].forEach(function (side) { var a = fig.arms[side]; scene.add(a.upper, a.fore, a.elbow, a.shoulder, a.hand); });
    // 겨눈 자세: 오른손(화면 왼쪽)으로 총을 잡아 총구를 관자놀이에 댄다. 총은 머리 옆으로 길게 뻗는다.
    var muzzle = { x: d.x * FIG_R - t.x * (HEAD_R + 0.06), y: HEAD_Y + 0.05, z: d.z * FIG_R - t.z * (HEAD_R + 0.06) };
    var reach = 2.74 * GS;
    var aim = { x: muzzle.x - t.x * reach, y: muzzle.y - 0.54 * GS, z: muzzle.z - t.z * reach, yaw: yawOf(t.x, t.z) };
    var rest = { x: d.x * REST_R, z: d.z * REST_R, yaw: yawOf(-d.x, -d.z) };
    rigs.push({
      id: seat.id, index: index, dir: d, tang: t, gun: gun, fig: fig, label: label, aim: aim, rest: rest, dYaw: wrapAngle(aim.yaw - rest.yaw),
      prog: 0, fallP: 0, cyl: Math.floor(Math.random() * 6) * STEP, rx: 0, rv: 0, drop: 0, tension: 0, flinch: 0, nod: 0, spin: null, pull: null, seed: Math.random() * 100, thudded: false,
    });
  });
}

function rigOf(id) { return rigs.filter(function (r) { return r.id === id; })[0] || null; }

/** 실린더를 돌리는 연출: 총을 아래로 내려 손으로 튕기듯 돌리고, 마찰로 점점 느려지며 약실마다 딸깍거린다. */
function startSpin(rig, delay, quick) {
  var turns = quick ? 1 : 4 + Math.floor(Math.random() * 3);
  var to = rig.cyl + turns * 2 * Math.PI + Math.floor(Math.random() * 6) * STEP;
  rig.spin = { from: rig.cyl, to: to, time: -(delay || 0), dur: (quick ? 1.1 : 2.1) * TIME, quick: !!quick };
  if (!quick && !reduced) sfx.cock();
}

/** 방아쇠를 당기는 연출. 짤이 떠 있다 사라진 직후(짤을 끄면 곧바로) 공이치기가 떨어지며 결과(탕/철컥)가 나온다. */
function startPull(rig, bang) {
  var withMeme = memeOn && !reduced;
  var hf = (withMeme ? MEME_FALL : HAMMER_FALL) * TIME;
  rig.pull = { time: 0, bang: bang, from: rig.cyl, impact: false, ratcheted: false, hf: hf, squeeze: Math.min(SQUEEZE * TIME, hf), end: hf + (PULL_END - HAMMER_FALL) * TIME };
  if (withMeme) showMeme();
}

function stepRig(rig, dt, now) {
  var gunState = shownState ? shownState.guns.filter(function (g) { return g.id === rig.id; })[0] : null;
  var turn = !!shownState && shownState.phase === 'playing' && shownState.turnId === rig.id;
  var out = !!gunState && gunState.out;
  var active = turn && !!gunState && !out;

  // 들어 올리기/내려놓기: 시간에 비례해 움직이고(쓰러진 사람의 총은 빨리 떨어진다) 모양은 포즈에서 곡선으로 준다.
  var speed = active ? 1 / (1.25 * TIME) : out ? 1 / (0.5 * TIME) : 1 / (0.95 * TIME);
  rig.prog += clamp((active ? 1 : 0) - rig.prog, -speed * dt, speed * dt);
  rig.fallP += clamp((out ? 1 : 0) - rig.fallP, -dt / (0.4 * TIME), dt / (1.5 * TIME));
  rig.nod *= Math.exp(-5 * dt);
  rig.flinch *= Math.exp(-3.2 * dt);

  // 반동: 용수철
  rig.rv += (-260 * rig.rx - 15 * rig.rv) * dt;
  rig.rx += rig.rv * dt;
  if (Math.abs(rig.rx) < 0.0005 && Math.abs(rig.rv) < 0.01) { rig.rx = 0; rig.rv = 0; }

  var triggerPull = 0;
  var hammerAngle = 0;
  var fingerBack = 0;
  rig.drop = 0;
  if (rig.spin) {
    var s = rig.spin;
    s.time += dt;
    var flick = Math.min(0.28 * TIME, s.dur * 0.3);              // 총을 내리고 튕기는 시간
    var k = clamp((s.time - flick) / (s.dur - flick), 0, 1);
    var before = rig.cyl;
    rig.cyl = lerp(s.from, s.to, 1 - Math.pow(1 - k, 3.4));      // 처음엔 빠르고 마찰로 점점 느려진다
    var ticks = Math.floor(rig.cyl / STEP) - Math.floor(before / STEP);
    if (ticks > 0 && !reduced && s.time > 0) sfx.tick(Math.max(0.3, 1 - k));
    // 손에 든 총은 아래로 내려졌다가 다 돌면 다시 올라온다.
    rig.drop = s.quick ? 0 : smooth(0, flick, s.time) * (1 - smooth(s.dur - 0.5 * TIME, s.dur, s.time));
    if (s.time >= s.dur) { rig.cyl = s.to; rig.spin = null; }
  }
  if (rig.pull) {
    var p = rig.pull;
    p.time += dt;
    var u = p.time / p.hf;                                       // 1이면 공이치기가 떨어진다
    rig.tension = Math.min(1, u);                                // 기다리는 동안 손이 점점 더 떨린다
    if (u < 1) {
      // 짤이 떠 있는 동안은 숨을 고르고, 마지막 squeeze초 동안 방아쇠를 서서히 당긴다(공이치기가 젖혀지며 실린더가 한 칸 돈다)
      var s2 = clamp((p.time - (p.hf - p.squeeze)) / p.squeeze, 0, 1);
      var pulled = Math.pow(smooth(0, 1, s2), 1.15);
      hammerAngle = 0.95 * Math.min(1, pulled * 1.15);
      triggerPull = pulled;
      rig.cyl = p.from + STEP * smooth(0.3, 0.78, s2);
      if (!p.ratcheted && s2 > 0.42) { p.ratcheted = true; if (!reduced) sfx.cock(); }
    } else {
      var since = p.time - p.hf;
      hammerAngle = 0.95 * (1 - smooth(0, 0.05, since));
      triggerPull = 1 - smooth(0.2, 0.55, since);
      rig.cyl = p.from + STEP;
      rig.tension = Math.max(0, 1 - since * 3);
      if (!p.impact) {
        p.impact = true;
        if (p.bang) fire(rig); else { sfx.click(); rig.nod = 1; rig.rv += -1.6; }
      }
    }
    fingerBack = triggerPull;
    if (p.time >= p.end) { rig.pull = null; rig.tension = 0; }
  }
  if (out && rig.fallP > 0.6 && !rig.thudded) { rig.thudded = true; if (!reduced) sfx.thud(); }
  if (!out) rig.thudded = false;

  rig.gun.cylinder.rotation.x = rig.cyl;
  rig.gun.trigger.rotation.z = -0.62 * triggerPull;          // 방아쇠는 뒤(손쪽)로 당겨진다
  rig.gun.hammer.rotation.z = hammerAngle;                   // 공이치기는 뒤로 젖혀진다
  rig.gun.finger.position.x = -0.98 - 0.1 * fingerBack;
  poseRig(rig, now);
  poseFigure(rig, now);
  poseArms(rig);
}

/** 총: 탁자 위에 누워 있다가 → 들려 → 머리 옆으로 와서 → (돌릴 땐 아래로) → 반동. */
function poseRig(rig, now) {
  var p = rig.prog;
  var lift = easeOutCubic(p);      // 먼저 위로 뜨고
  var move = easeInOut(p);         // 그다음 머리 쪽으로 간다
  var x = lerp(rig.rest.x, rig.aim.x, move);
  var z = lerp(rig.rest.z, rig.aim.z, move);
  var y = lerp(REST_Y, rig.aim.y, lift) + Math.sin(Math.PI * move) * 0.45;
  var yaw = rig.rest.yaw + rig.dYaw * move;
  var roll = -Math.PI / 2 * (1 - easeOutCubic(Math.min(1, p * 1.6)));
  var pitch = 0;
  // 돌리는 동안: 총을 몸 앞쪽 아래로 내려 총구를 숙인다(카메라 쪽으로 살짝 기울여 실린더가 잘 보이게)
  var sp = rig.drop * smooth(0.7, 1, p);
  y -= 1.15 * sp; x -= rig.dir.x * 0.5 * sp; z -= rig.dir.z * 0.5 * sp;
  pitch -= 0.55 * sp;
  // 손떨림: 방아쇠를 당길수록 커진다
  var held = smooth(0.9, 1, p);
  var shake = held * (0.006 + 0.03 * rig.tension);
  var tx = Math.sin(now * 31 + rig.seed) + Math.sin(now * 17 + rig.seed * 2) * 0.6;
  var ty = Math.sin(now * 27 + rig.seed * 3) + Math.sin(now * 13 + rig.seed) * 0.6;
  x += tx * shake * rig.tang.x; z += tx * shake * rig.tang.z; y += ty * shake;
  pitch += ty * shake * 0.5;
  // 반동: 총구가 번쩍 들리고 총이 뒤로 밀린다
  pitch += rig.rx * 0.75 * held;
  x -= rig.tang.x * rig.rx * 0.45 * held; z -= rig.tang.z * rig.rx * 0.45 * held;
  rig.gun.root.position.set(x, y, z);
  rig.gun.root.rotation.y = yaw;
  rig.gun.body.rotation.set(roll, 0, pitch);
  rig.gun.hand.visible = p > 0.04;
}

/** 쓰러지는 정도만큼 마네킹을 뒤로 눕히고 어둡게 한다. 머리는 총이 겨눠질 때 살짝 움츠리고, 탕/철컥 직후 움찔한다. */
function poseFigure(rig, now) {
  var fall = easeInOut(rig.fallP);
  var aimed = smooth(0.8, 1, rig.prog) * (1 - rig.fallP);
  rig.fig.lean.rotation.x = -fall * 1.2;
  rig.fig.lean.position.y = -fall * 0.2;
  var head = rig.fig.head;
  head.rotation.z = -aimed * 0.1 * (1 + rig.tension) + (rig.rx * 0.12);   // 총 반대쪽으로 고개를 살짝 기울인다
  head.rotation.x = -rig.flinch * 0.5 + rig.nod * 0.28 - fall * 0.5;       // 탕이면 뒤로 젖히고, 철컥이면 안도하듯 숙인다
  head.rotation.y = aimed * 0.0;
  rig.fig.mouth.scale.set(1 - rig.tension * 0.3, 1 + rig.tension * 1.2 + rig.flinch * 3, 1);
  var gray = new THREE.Color(0x2a1a1a);
  rig.fig.materials.forEach(function (m, i) {
    var base = i === 2 ? 0xe3c7a8 : SEAT_COLORS[rig.index % SEAT_COLORS.length];
    m.color.setHex(base).lerp(gray, fall * 0.7);
  });
  // 숨 쉬는 듯한 미세한 움직임
  rig.fig.lean.scale.y = FS * (1 + Math.sin(now * 1.9 + rig.seed) * 0.006 * (1 - fall));
}

var sTmp = new THREE.Vector3();
var hTmp = new THREE.Vector3();
var wTmp = new THREE.Vector3();
var poleTmp = new THREE.Vector3();
/** 오른팔은 손목(총 손잡이)을 따라가고, 총을 들지 않았을 땐 몸 옆에 늘어뜨린다. 왼팔은 늘 늘어져 있다. */
function poseArms(rig) {
  var fig = rig.fig;
  fig.group.updateMatrixWorld(true);
  rig.gun.root.updateMatrixWorld(true);
  var holding = smooth(0.0, 0.45, rig.prog) * (1 - smooth(0.0, 0.5, rig.fallP));
  ['right', 'left'].forEach(function (side) {
    var sign = side === 'right' ? -1 : 1;           // 몸의 x축은 화면 오른쪽(+)이 왼손
    var a = fig.arms[side];
    sTmp.set(sign * SHOULDER_X, SHOULDER_Y, 0);
    fig.lean.localToWorld(sTmp);
    hTmp.set(sign * (SHOULDER_X + 0.25), 0.9, 0.5);
    fig.lean.localToWorld(hTmp);
    var wrist = hTmp;
    if (side === 'right' && holding > 0.001) {
      rig.gun.wrist.getWorldPosition(wTmp);
      wrist = hTmp.lerp(wTmp, holding);
    }
    poleTmp.set(rig.tang.x * sign * 0.5 + rig.dir.x * 0.6, -0.9, rig.tang.z * sign * 0.5 + rig.dir.z * 0.6);
    var elbow = elbowOf(sTmp, wrist, poleTmp);
    limb(a.upper, sTmp, elbow, 0.36);
    limb(a.fore, elbow, wrist, 0.3);
    a.shoulder.position.copy(sTmp); a.shoulder.scale.setScalar(0.42);
    a.elbow.position.copy(elbow); a.elbow.scale.setScalar(0.34);
    a.hand.position.copy(wrist); a.hand.scale.setScalar(0.3);
    a.hand.visible = !(side === 'right' && holding > 0.5);   // 총을 쥔 손은 총의 손 모델이 대신한다
  });
}

function muzzlePosition(rig) {
  rig.gun.body.updateWorldMatrix(true, false);
  return rig.gun.body.localToWorld(new THREE.Vector3(2.78, 0.54, 0));
}


// ── 짤: 방아쇠를 당기면 무대를 덮고, MEME_MS 뒤에 사라진다(그 직후 발사) ──
var memeOn = true;
try { memeOn = localStorage.getItem(MEME_KEY) !== 'off'; } catch { memeOn = true; }
var memeTimer = null;
var memeLast = -1;
var memePreloaded = false;
function memeUrl(n) { return 'roulette-meme-' + n + '.jpg'; }
function preloadMemes() {
  if (memePreloaded) return;
  memePreloaded = true;
  for (var n = 1; n <= MEME_COUNT; n += 1) { var img = new Image(); img.src = memeUrl(n); }
}
function showMeme() {
  var pick = Math.floor(Math.random() * MEME_COUNT);
  if (pick === memeLast) pick = (pick + 1) % MEME_COUNT;
  memeLast = pick;
  var box = $('meme');
  var img = $('meme-img');
  img.src = memeUrl(pick + 1);
  // 애니메이션을 처음부터 다시 돌린다
  box.classList.remove('hidden', 'leaving');
  img.style.animation = 'none'; void img.offsetWidth; img.style.animation = '';
  clearTimeout(memeTimer);
  memeTimer = setTimeout(hideMeme, MEME_MS);
}
function hideMeme() {
  clearTimeout(memeTimer);
  var box = $('meme');
  if (box.classList.contains('hidden')) return;
  box.classList.add('leaving');
  memeTimer = setTimeout(function () { box.classList.add('hidden'); box.classList.remove('leaving'); }, 130);
}

var flashTimer = null;
function fire(rig) {
  sfx.bang();
  rig.rv = 17;             // 반동
  rig.flinch = 1;
  var at = muzzlePosition(rig);
  var out = new THREE.Vector3(rig.tang.x, 0, rig.tang.z);   // 총구가 향한 쪽으로 연기가 번진다
  puff(at, 'flash', out);
  [0, 1, 2, 3, 4].forEach(function (n) { setTimeout(function () { if (rig.gun.root.parent) puff(at.clone().add(new THREE.Vector3((Math.random() - 0.5) * 0.3, n * 0.12, (Math.random() - 0.5) * 0.3)), 'smoke', out); }, n * 80); });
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

/** 카메라: 게임 중에는 차례인 사람을 정면에서 비추고(총이 옆모습으로 보인다), 아니면 탁자 전체. */
function focusRig() {
  var firing = rigs.filter(function (r) { return r.pull; })[0];
  if (firing) return firing;
  if (!shownState || shownState.phase !== 'playing') return null;
  var turn = rigOf(shownState.turnId);
  var gunState = turn && shownState.guns.filter(function (g) { return g.id === turn.id; })[0];
  return turn && gunState && !gunState.out ? turn : null;
}

var camGoal = new THREE.Vector3();
var lookGoal = new THREE.Vector3();
var closePos = new THREE.Vector3();
var closeLook = new THREE.Vector3();
function aimCamera(dt) {
  var focus = focusRig();
  if (focus) cam.theta += wrapAngle(Math.atan2(focus.dir.x, focus.dir.z) - cam.theta) * (1 - Math.exp(-3 * dt));
  cam.c += ((focus ? 1 : 0) - cam.c) * (1 - Math.exp(-(focus ? 2.6 : 2.2) * dt));
  var dx = Math.sin(cam.theta);
  var dz = Math.cos(cam.theta);
  var tx = -dz;
  var tz = dx;
  closePos.set(dx * (FIG_R - CAM_D), HEAD_Y + 1.1, dz * (FIG_R - CAM_D));
  closeLook.set(dx * FIG_R - tx * 1.9, HEAD_Y - 0.15, dz * FIG_R - tz * 1.9);
  var e = easeInOut(cam.c);
  // 클로즈업에서는 이름표를 완전히 지운다. 흐리게 남기면 몸과 총 위에 겹쳐 글자도 그림도 안 읽힌다.
  rigs.forEach(function (rig) { rig.label.sprite.material.opacity = Math.max(0, 1 - 2 * e); });
  camGoal.copy(OVERVIEW_POS).lerp(closePos, e);
  lookGoal.copy(OVERVIEW_LOOK).lerp(closeLook, e);
  camera.position.copy(camGoal);
  camLook.copy(lookGoal);
}

var previous = 0;
function frame(now) {
  requestAnimationFrame(frame);
  var dt = Math.min(0.05, Math.max(0, (now - previous) / 1000));
  previous = now;
  var seconds = now / 1000;
  rigs.forEach(function (rig) { stepRig(rig, dt, seconds); });
  stepEffects(dt);
  if (muzzleLight.intensity > 1) muzzleLight.intensity *= Math.exp(-16 * dt); else muzzleLight.intensity = 0;

  aimCamera(dt);
  key.position.set(camera.position.x - 4, camera.position.y + 6, camera.position.z + 4);
  var shake = 0;
  if (cameraKick > 0.002) { shake = cameraKick * 0.3; cameraKick *= Math.exp(-6 * dt); } else cameraKick = 0;
  if (shake) camera.position.add(new THREE.Vector3((Math.random() - 0.5) * shake, (Math.random() - 0.5) * shake, (Math.random() - 0.5) * shake));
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
      setTimeout(function () { holding = false; apply(data); pump(); }, rig.pull.hf * 1000 + 200);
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
  document.body.dataset.myturn = playing && you.myTurn ? '1' : '';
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

function showMemes() { $('memes').setAttribute('aria-pressed', memeOn ? 'true' : 'false'); $('memes').textContent = memeOn ? '🖼 짤' : '🖼 짤 꺼짐'; }
$('memes').onclick = function () {
  memeOn = !memeOn;
  try { localStorage.setItem(MEME_KEY, memeOn ? 'on' : 'off'); } catch { /* 저장 못 해도 이번 화면에서는 동작한다 */ }
  showMemes();
  if (memeOn) preloadMemes(); else hideMeme();
};
showMemes();
if (memeOn) preloadMemes();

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
