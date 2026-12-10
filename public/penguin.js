/**
 * 펭귄 얼음 깨기 화면. 판정과 붕괴 계산은 모두 서버(web/penguin-room.js, web/penguin-ice.js)가 한다.
 * 이 화면은 받은 상태를 3D(three.js)로 그리고, 서버가 알려 준 순서대로 떨어지는 장면을 보여 준다.
 */
import * as THREE from './three.module.min.js';

var NAME_KEY = 'game-portal-nickname';
var TOKEN_KEY = 'penguin-game-token';
var nickname = sessionStorage.getItem(NAME_KEY);
if (!nickname) { location.href = '/'; }

var state = null;
var DEFAULT_HELP = '버튼에 마우스를 올리거나 선택하면 기능 설명이 표시됩니다.';
var lastHelpPhase = null;
var picked = null; // 고른 얼음 칸(아직 깨기 전)
var skew = 0;
var PHASE = { lobby: '대기 중', playing: '진행 중', result: '게임 종료' };

function $(id) { return document.getElementById(id); }
function escapeHtml(value) { var el = document.createElement('div'); el.textContent = value; return el.innerHTML; }

var socket = null;
function send(type, extra) { if (socket) socket.send(type, extra); }

var errorTimer = null;
function showError(text) {
  $('error').textContent = text;
  $('error').style.display = 'block';
  clearTimeout(errorTimer);
  errorTimer = setTimeout(function () { $('error').style.display = 'none'; }, 3000);
}

/** 내용이 바뀔 때만 다시 그린다(주사위 애니메이션이 남의 조작마다 다시 돌지 않게). */
var drawn = {};
function setHtml(id, html) {
  if (drawn[id] === html) return;
  drawn[id] = html;
  $(id).innerHTML = html;
}

/**
 * 누르는 즉시 눌림 표시를 하고 반영될 때까지 버튼을 잠근다(서버까지 왕복하는 동안 두 번 눌러 주사위가
 * 두 번 굴러가는 것을 막는다). 잠금은 settled(다음 상태)가 true이거나 오류가 오거나 잠시 지나면 푼다.
 */
var sending = [];
var sendingTimer = null;
function markSending(button, settled) {
  button.classList.add('sending');
  button.disabled = true;
  sending.push({ button: button, settled: settled });
  clearTimeout(sendingTimer);
  sendingTimer = setTimeout(function () { releaseSending(); if (state) render(); }, 1500);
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
/** 누른 순간의 상태와 비교해 pick(상태)가 바뀌었거나 차례·단계가 바뀌었으면 반영된 것이다. */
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

// ───────────────────────────── 3D 장면 ─────────────────────────────

var SIZE = 1;          // 육각형 한 변
var DEPTH = 1.1;       // 얼음 두께
var GRAVITY = 14;
var WATER_Y = -5;      // 물 표면 높이
var reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;

var renderer = null;
try { renderer = new THREE.WebGLRenderer({ canvas: $('scene'), antialias: true }); } catch { renderer = null; }

var scene = new THREE.Scene();
scene.background = new THREE.Color(0x0b3552);
var camera = new THREE.PerspectiveCamera(36, 1, 0.1, 100);
var CAMERA_HOME = new THREE.Vector3(0, 23, 15.5);
var CAMERA_TARGET = new THREE.Vector3(0, -0.4, 0);
var cameraKick = 0;    // 카메라 흔들림 세기(시간이 지나면 잦아든다)
camera.position.copy(CAMERA_HOME);
camera.lookAt(CAMERA_TARGET);
scene.add(new THREE.HemisphereLight(0xffffff, 0x30506a, 1.7));
var sun = new THREE.DirectionalLight(0xffffff, 1.4);
sun.position.set(-6, 12, 5);
scene.add(sun);

var water = new THREE.Mesh(new THREE.CircleGeometry(14, 48), new THREE.MeshStandardMaterial({ color: 0x1b6f95, roughness: 0.35 }));
water.rotation.x = -Math.PI / 2;
water.position.y = WATER_Y;
scene.add(water);

// 물에 빠질 때의 물보라: 퍼지는 물결 + 튀는 물방울
var effects = [];     // { kind, mesh, time, ... }
var rippleGeometry = new THREE.RingGeometry(0.55, 0.68, 40);
var dropGeometry = new THREE.SphereGeometry(0.1, 8, 6);
var dropMaterial = new THREE.MeshBasicMaterial({ color: 0xd7f2ff });
function splash(x, z, size) {
  if (reduced) return;
  [1, 1.7].forEach(function (scale, n) {
    var material = new THREE.MeshBasicMaterial({ color: 0xcfefff, transparent: true, opacity: 0.85, depthWrite: false });
    var ring = new THREE.Mesh(rippleGeometry, material);
    ring.rotation.x = -Math.PI / 2;
    ring.position.set(x, WATER_Y + 0.03, z);
    scene.add(ring);
    effects.push({ kind: 'ripple', mesh: ring, material: material, time: -n * 0.12, size: size * scale });
  });
  var count = Math.round(6 + size * 6);
  for (var i = 0; i < count; i += 1) {
    var angle = Math.random() * Math.PI * 2;
    var out = (0.4 + Math.random() * 1.4) * size;
    var drop = new THREE.Mesh(dropGeometry, dropMaterial);
    drop.position.set(x, WATER_Y, z);
    scene.add(drop);
    effects.push({ kind: 'drop', mesh: drop, time: 0, vx: Math.cos(angle) * out, vz: Math.sin(angle) * out, vy: 3 + Math.random() * 4 * size });
  }
}

function stepEffects(dt) {
  effects = effects.filter(function (effect) {
    effect.time += dt;
    var done;
    if (effect.kind === 'ripple') {
      var k = Math.max(0, effect.time) / 1.0;
      var s = effect.size * (0.6 + k * 3.2);
      effect.mesh.scale.set(s, s, s);
      effect.material.opacity = 0.85 * Math.max(0, 1 - k) * Math.max(0, 1 - k);
      effect.mesh.visible = effect.time >= 0;
      done = k >= 1;
    } else {
      effect.vy -= GRAVITY * 0.8 * dt;
      effect.mesh.position.x += effect.vx * dt;
      effect.mesh.position.y += effect.vy * dt;
      effect.mesh.position.z += effect.vz * dt;
      var life = Math.max(0.01, 1 - effect.time / 1.1);
      effect.mesh.scale.setScalar(life);
      done = effect.mesh.position.y < WATER_Y || effect.time > 1.1;
    }
    if (done) {
      scene.remove(effect.mesh);
      if (effect.material) effect.material.dispose();
    }
    return !done;
  });
}

var blocks = [];      // { mesh, home, base }
var worn = new THREE.Color(0x3f6f8f);
var penguin = null;
var anim = null;      // 낙하 장면 { items: [{ object, delay, vy, spin }], time, until }
var shownSeq = null;  // 마지막으로 보여 준 결과 번호
var hover = null;

function position(cell) {
  return new THREE.Vector3(SIZE * Math.sqrt(3) * (cell.q + cell.r / 2), 0, SIZE * 1.5 * cell.r);
}

function ball(radius, color, sx, sy, sz, x, y, z) {
  var mesh = new THREE.Mesh(new THREE.SphereGeometry(radius, 24, 18), new THREE.MeshStandardMaterial({ color: color, roughness: 0.6 }));
  mesh.scale.set(sx, sy, sz);
  mesh.position.set(x, y, z);
  return mesh;
}

var wings = [];       // 펭귄 날개(떨어질 때 파닥인다)
function flap(amount) {
  wings.forEach(function (wing) { wing.rotation.z = wing.userData.side * (0.35 + amount); });
}

function makePenguin() {
  var group = new THREE.Group();
  group.add(ball(0.7, 0x1d2430, 1, 1.35, 0.95, 0, 0.95, 0));     // 몸
  group.add(ball(0.55, 0xf5f7fa, 0.95, 1.3, 0.7, 0, 0.82, 0.34)); // 배
  group.add(ball(0.5, 0x1d2430, 1, 1, 1, 0, 2.05, 0.02));         // 머리
  [-1, 1].forEach(function (side) {
    group.add(ball(0.13, 0xffffff, 1, 1, 0.6, side * 0.18, 2.17, 0.44));
    group.add(ball(0.065, 0x111111, 1, 1, 0.6, side * 0.18, 2.17, 0.53));
    var wing = ball(0.35, 0x1d2430, 0.35, 1.4, 0.7, side * 0.72, 1.05, 0);
    wing.rotation.z = side * 0.35;
    wing.userData.side = side;
    wings.push(wing);
    group.add(wing);
    group.add(ball(0.22, 0xf29a2e, 1, 0.4, 1.5, side * 0.3, 0.08, 0.35));
  });
  var beak = new THREE.Mesh(new THREE.ConeGeometry(0.16, 0.38, 16), new THREE.MeshStandardMaterial({ color: 0xf29a2e }));
  beak.rotation.x = Math.PI / 2;
  beak.position.set(0, 1.98, 0.62);
  group.add(beak);
  return group;
}

function build() {
  if (blocks.length) return;
  // 꼭짓점이 위·아래를 향하는 육각기둥. 살짝 작게 만들어 금이 보이게 한다.
  var geometry = new THREE.CylinderGeometry(SIZE * 0.96, SIZE * 0.9, DEPTH, 6);
  var edges = new THREE.EdgesGeometry(geometry);
  state.cells.forEach(function (cell, i) {
    var color = [0xd8f3ff, 0xa9ddf5, 0xc3e8fb][((cell.q - cell.r) % 3 + 3) % 3];
    var mesh = new THREE.Mesh(geometry, new THREE.MeshStandardMaterial({ color: color, roughness: 0.25, metalness: 0.05 }));
    mesh.add(new THREE.LineSegments(edges, new THREE.LineBasicMaterial({ color: 0x4f9fc4 })));
    mesh.userData.cell = i;
    scene.add(mesh);
    blocks.push({ mesh: mesh, home: position(cell), base: color });
  });
  // 바깥 틀: 가장자리 얼음 바로 바깥 칸들
  var frameGeometry = new THREE.CylinderGeometry(SIZE, SIZE, DEPTH * 1.25, 6);
  var frameMaterial = new THREE.MeshStandardMaterial({ color: 0xe0662f, roughness: 0.55 });
  for (var q = -4; q <= 4; q += 1) {
    for (var r = -4; r <= 4; r += 1) {
      if (Math.max(Math.abs(q), Math.abs(r), Math.abs(q + r)) !== 4) continue;
      var rim = new THREE.Mesh(frameGeometry, frameMaterial);
      rim.position.copy(position({ q: q, r: r }));
      scene.add(rim);
    }
  }
  penguin = makePenguin();
  scene.add(penguin);
}

/** 얼음 높이: 하중으로 처진 만큼 + 두드려 눌린 만큼 내려간다. */
function depthOf(from, i) {
  return -((from.sag ? from.sag[i] : 0) * 0.4 + (from.dent ? from.dent[i] : 0) * 0.65);
}

/** present·sag·dent대로 얼음을 제자리에 놓는다. */
function place(present, from) {
  blocks.forEach(function (block, i) {
    block.mesh.visible = !!present[i];
    block.mesh.position.copy(block.home);
    block.mesh.position.y = depthOf(from, i);
    block.mesh.rotation.set(0, 0, 0);
  });
  var center = blocks[state.center].mesh.position;
  penguin.visible = !!present[state.center]; // 게임이 끝난 판에는 펭귄이 이미 빠졌다
  penguin.position.set(center.x, center.y + DEPTH / 2, center.z);
  penguin.rotation.set(0, 0, 0);
  penguin.scale.set(1, 1, 1);
  flap(0);
  paint();
}

function paint() {
  var canPick = !anim && state && state.phase === 'playing' && state.you.myTurn;
  blocks.forEach(function (block, i) {
    var ok = canPick && i !== state.center && state.present[i];
    if (ok && i === picked) block.mesh.material.color.setHex(0xecb22e);
    else if (ok && i === hover) block.mesh.material.color.setHex(0xfff0bd);
    // 많이 눌린 얼음일수록 어두워진다.
    else block.mesh.material.color.setHex(block.base).lerp(worn, (state && state.dent ? state.dent[i] : 0) * 0.7);
  });
}

/** 서버가 알려 준 순서대로 떨어뜨린다. 끝나면 지금 상태의 얼음판을 놓는다. */
function playFall(last, old) {
  anim = null;
  place(last.before, old);
  var step = reduced ? 0 : 0.22;
  var items = last.fallen.map(function (f) {
    var home = blocks[f.cell].home;
    var away = Math.hypot(home.x, home.z) || 1;
    var drift = reduced ? 0 : 0.25 + Math.random() * 0.6; // 가운데에서 바깥쪽으로 조금 밀리며 떨어진다
    return {
      object: blocks[f.cell].mesh,
      // 같은 순서로 떨어지는 얼음도 조금씩 시차를 둔다(와르르 느낌).
      delay: f.wave * step + (reduced ? 0 : Math.random() * 0.07),
      wobble: reduced ? 0 : 0.12,
      vy: 0,
      vx: home.x / away * drift + (Math.random() - 0.5) * 0.4,
      vz: home.z / away * drift + (Math.random() - 0.5) * 0.4,
      spin: [(Math.random() - 0.5) * 3.2, (Math.random() - 0.5) * 3.2],
      splash: 1,
    };
  });
  var lastDelay = items.reduce(function (max, item) { return Math.max(max, item.delay); }, 0);
  // 펭귄은 얼음이 사라지면 잠깐 버둥거리다가 앞으로 기울며 빠진다.
  if (last.penguinFell) {
    items.push({
      object: penguin, delay: lastDelay + step, wobble: reduced ? 0 : 0.4, vy: reduced ? 0 : 2.5,
      vx: 0, vz: reduced ? 0 : 1.2, spin: [2.2, 0.7], splash: 1.6, flap: !reduced,
    });
  }
  if (!reduced) cameraKick = Math.min(1, 0.15 + last.power * 0.25 + (last.penguinFell ? 0.5 : Math.min(0.3, last.fallen.length * 0.08)));
  // 떨어지지 않은 얼음 중 더 눌린 것은 세기만큼 출렁이며 내려앉는다(새 얼음판이 열리는 때는 빼고).
  var shakes = [];
  if (!last.penguinFell && !reduced) {
    blocks.forEach(function (block, i) {
      if (!state.present[i]) return;
      var from = block.mesh.position.y;
      var to = depthOf(state, i);
      var jolt = i === last.cell ? 0.15 + last.power * 0.5 : Math.min(0.2, Math.abs(to - from));
      if (jolt > 0.01) shakes.push({ object: block.mesh, from: from, to: to, jolt: jolt });
    });
  }
  anim = {
    items: items, shakes: shakes, time: 0, power: last.power, fell: last.penguinFell,
    until: reduced ? 0.5 : Math.max(0.8, lastDelay + (last.penguinFell ? 2.4 : 1.1)),
  };
  paint();
  var count = last.fallen.length;
  banner(last.penguinFell ? '풍덩! ' + last.nickname + '님이 펭귄을 떨어뜨렸습니다.'
    : count > 1 ? '와르르! ' + count + '개가 떨어졌습니다.'
      : count ? '얼음이 떨어졌습니다.' : '얼음이 내려앉았지만 버팁니다.');
}

var bannerTimer = null;
function banner(text) {
  clearTimeout(bannerTimer);
  $('banner').textContent = text;
  $('banner').classList.toggle('hidden', !text);
  if (text) bannerTimer = setTimeout(function () { $('banner').classList.add('hidden'); }, 3500);
}

var shown = null; // 화면에 놓여 있는 상태(처짐·눌림)

function syncScene() {
  if (!renderer) return;
  build();
  var seq = state.last ? state.last.seq : 0;
  // 처음 받은 상태(접속·재접속)의 결과는 이미 지난 일이라 다시 보여 주지 않는다.
  var fresh = shownSeq !== null && seq > shownSeq;
  shownSeq = seq;
  if (fresh) playFall(state.last, shown);
  else if (!anim) place(state.present, state);
  shown = { sag: state.sag, dent: state.dent };
}

var previous = 0;
function frame(now) {
  requestAnimationFrame(frame);
  var dt = Math.min(0.05, Math.max(0, (now - previous) / 1000));
  previous = now;
  if (anim) {
    anim.time += dt;
    anim.items.forEach(function (item) {
      var t = anim.time - item.delay;
      if (t < 0 || !item.object.visible) return;
      // 떨어지기 직전: 금이 가듯 떨다가(펭귄은 날개를 파닥이며 버둥거리다가) 놓친다.
      if (t < item.wobble) {
        var ramp = t / item.wobble;
        item.object.rotation.z = Math.sin(t * 70) * 0.05 * ramp;
        item.object.rotation.x = Math.cos(t * 55) * 0.04 * ramp;
        if (item.flap) flap(Math.sin(t * 38) * 0.55);
        return;
      }
      item.vy -= GRAVITY * dt;
      var pos = item.object.position;
      var inWater = pos.y < WATER_Y;
      if (inWater && item.splash) {
        splash(pos.x, pos.z, item.splash);
        if (!reduced) cameraKick = Math.min(1, cameraKick + (item.object === penguin ? 0.35 : 0.06));
        item.splash = 0; // 한 번만
      }
      if (inWater) { // 물에 들어가면 물이 잡아 끌어 느려진다.
        var drag = Math.exp(-5 * dt);
        item.vy *= drag; item.vx *= drag; item.vz *= drag;
      }
      pos.x += item.vx * dt;
      pos.y += item.vy * dt;
      pos.z += item.vz * dt;
      item.object.rotation.x += item.spin[0] * dt;
      item.object.rotation.z += item.spin[1] * dt;
      if (item.flap) flap(Math.sin(t * 30) * 0.6);
      if (pos.y < WATER_Y - 3) item.object.visible = false;
    });
    // 두드린 얼음과 둘레: 한 번에 내려가지 않고 용수철처럼 출렁이며 자리를 잡는다.
    anim.shakes.forEach(function (shake) {
      var t = anim.time;
      var settle = shake.to + (shake.from - shake.to) * Math.exp(-7 * t);
      var bounce = shake.jolt * Math.exp(-5 * t) * Math.sin(17 * t);
      shake.object.position.y = settle - bounce;
      if (shake.object === blocks[state.center].mesh) {
        penguin.position.y = shake.object.position.y + DEPTH / 2;
        // 펭귄도 얼음이 출렁이는 대로 몸을 가눈다.
        var sway = Math.exp(-4 * t) * (0.06 + anim.power * 0.14);
        penguin.rotation.z = Math.sin(t * 21) * sway;
        penguin.rotation.x = Math.sin(t * 17 + 1) * sway * 0.6;
        flap(Math.sin(t * 24) * Math.exp(-4 * t) * (0.1 + anim.power * 0.3));
      }
    });
    if (anim.time >= anim.until) { anim = null; place(state.present, state); renderControls(); }
  } else if (penguin && penguin.visible && !reduced) {
    // 가만히 서 있을 때도 숨 쉬듯 살짝 흔들린다.
    var breath = now / 1000;
    penguin.scale.y = 1 + Math.sin(breath * 2.2) * 0.012;
    penguin.rotation.z = Math.sin(breath * 1.3) * 0.018;
  }
  stepEffects(dt);
  if (cameraKick > 0.002) {
    var amp = cameraKick * 0.22;
    camera.position.set(CAMERA_HOME.x + (Math.random() - 0.5) * amp, CAMERA_HOME.y + (Math.random() - 0.5) * amp, CAMERA_HOME.z + (Math.random() - 0.5) * amp);
    camera.lookAt(CAMERA_TARGET);
    cameraKick *= Math.exp(-7 * dt);
  } else if (cameraKick) {
    cameraKick = 0;
    camera.position.copy(CAMERA_HOME);
    camera.lookAt(CAMERA_TARGET);
  }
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

var raycaster = new THREE.Raycaster();
function cellAt(event) {
  var rect = renderer.domElement.getBoundingClientRect();
  var point = new THREE.Vector2((event.clientX - rect.left) / rect.width * 2 - 1, -((event.clientY - rect.top) / rect.height) * 2 + 1);
  raycaster.setFromCamera(point, camera);
  var meshes = blocks.filter(function (b) { return b.mesh.visible; }).map(function (b) { return b.mesh; });
  var found = raycaster.intersectObjects(meshes, false)[0];
  return found ? found.object.userData.cell : null;
}

if (renderer) {
  $('scene').addEventListener('click', function (event) {
    if (!state || anim || charge || state.phase !== 'playing' || !state.you.myTurn) return;
    var cell = cellAt(event);
    if (cell === null || cell === state.center) return;
    picked = picked === cell ? null : cell;
    paint();
    renderControls();
  });
  $('scene').addEventListener('pointermove', function (event) {
    if (!state || event.pointerType !== 'mouse') return;
    var cell = cellAt(event);
    if (cell !== hover) { hover = cell; paint(); }
  });
  requestAnimationFrame(frame);
} else {
  $('banner').textContent = '이 브라우저에서는 3D 화면을 열 수 없습니다.';
  $('banner').classList.remove('hidden');
}

// ───────────────────────────── 화면 ─────────────────────────────

function turnName() {
  var found = state.players.filter(function (p) { return p.id === state.turnId; })[0];
  return found ? found.nickname : '';
}

function renderControls() {
  var you = state.you;
  $('hit').disabled = !you.myTurn || picked === null || !!anim;
  $('hit-label').textContent = !you.myTurn ? turnName() + '님의 차례' : picked === null ? '두드릴 얼음을 고르세요' : charge ? '떼면 두드립니다' : '꾹 눌러 힘 모으기';
  if (charge && ($('hit').disabled || charge.cell !== picked)) stopCharge();
  sending.forEach(function (entry) { entry.button.disabled = true; });
}

function resultHtml() {
  var result = state.result;
  if (!result) return '';
  return '<b>' + escapeHtml(result.message) + '</b><ol>' + result.ranking.map(function (r) {
    return '<li>' + (r.rank === 1 ? '🏆' : r.rank + '위') + ' ' + escapeHtml(r.nickname) + '</li>';
  }).join('') + '</ol>';
}

function render() {
  document.body.dataset.phase = state.phase;
  var you = state.you;
  var playing = state.phase === 'playing';
  $('phase').textContent = PHASE[state.phase] || state.phase;
  $('round').textContent = playing ? state.round + '번째' : '-';
  if (!(playing && you.myTurn && picked !== null && state.present[picked])) picked = null;
  $('lobby').classList.toggle('hidden', playing);
  document.body.dataset.myturn = playing && you.myTurn ? '1' : '';
  $('turn-controls').classList.toggle('hidden', !(playing && you.inGame && !you.out));
  $('ready').textContent = you.ready ? '준비 취소' : '준비';
  $('start').disabled = !state.canStart;

  var message;
  if (playing) {
    if (!you.inGame) message = '진행 중인 게임을 구경하고 있습니다. 다음 게임부터 참여할 수 있습니다.';
    else if (you.out) message = '탈락했습니다. 남은 사람들의 승부를 지켜보세요.';
    else if (you.myTurn) message = '내 차례입니다. 얼음을 고르고 버튼을 꾹 눌러 세기를 정하세요.';
    else message = turnName() + '님의 차례입니다.';
    if (state.paused) message += ' 차례인 사람의 화면이 가려져 있어 제한시간이 멈췄습니다.';
  } else if (state.canStart) message = '준비한 ' + state.readyCount + '명으로 새 게임을 시작할 수 있습니다.';
  else if (state.readyCount > state.maxPlayers) message = state.maxPlayers + '명까지 할 수 있습니다. 준비한 사람을 줄여 주세요. (현재 ' + state.readyCount + '명)';
  else message = '준비를 누르면 시작할 수 있습니다. 혼자서도 할 수 있어요.';
  $('message').textContent = message;

  if (lastHelpPhase !== state.phase) { $('action-help').textContent = DEFAULT_HELP; lastHelpPhase = state.phase; }
  renderTimer();

  setHtml('players', state.players.map(function (p) {
    var status;
    if (p.connected === false) status = '끊김';
    else if (!playing) status = p.ready ? '준비' : '대기';
    else if (!p.inGame) status = '구경';
    else if (p.out) status = '탈락';
    else status = p.id === state.turnId ? '차례' : '대기';
    var initial = Array.from(p.nickname)[0] || '나';
    return '<div class="player' + (playing && p.id === state.turnId ? ' turn' : '') + '" data-id="' + p.id + '" data-initial="' + escapeHtml(initial) + '"><b>' + escapeHtml(p.nickname)
      + (p.id === you.id ? ' (나)' : '') + '</b><small></small><span class="status">' + status + '</span></div>';
  }).join(''));

  $('result').classList.toggle('hidden', !state.result || playing);
  setHtml('result', resultHtml());
  setHtml('history', state.history.slice().reverse().map(function (item) { return '<div>' + escapeHtml(item.text) + '</div>'; }).join(''));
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

$('ready').onclick = function () {
  markSending($('ready'), changedFrom(state, function (s) { return s.you.ready; }));
  send('ready', { ready: !state.you.ready });
};
$('leave').onclick = function (event) { event.preventDefault(); if (socket) socket.leave(); };
$('start').onclick = function () { startConfirmOpen = true; renderStartConfirm(); };
$('start-cancel').onclick = closeStartConfirm;
$('start-go').onclick = function () { closeStartConfirm(); send('start'); };
document.addEventListener('keydown', function (event) { if (event.key === 'Escape' && startConfirmOpen) closeStartConfirm(); });
// 꾹 누르면 게이지가 차고(CHARGE_MS에 가득), 떼면 그 세기로 두드린다.
var CHARGE_MS = 1500;
var charge = null; // { cell, start, timer }

function powerNow() { return Math.min(1, (performance.now() - charge.start) / CHARGE_MS); }
function gauge(power) {
  $('power-fill').style.width = Math.round(power * 100) + '%';
  $('power-text').textContent = '세기 ' + Math.round(power * 100) + '%' + (power === 0 ? '' : power < 0.35 ? ' · 약하게' : power < 0.7 ? ' · 보통' : ' · 세게');
}
function stopCharge() {
  if (!charge) return;
  clearInterval(charge.timer);
  charge = null;
  gauge(0);
}
function startCharge() {
  if (charge || $('hit').disabled || picked === null) return;
  charge = { cell: picked, start: performance.now(), timer: setInterval(function () { gauge(powerNow()); }, 30) };
  renderControls();
}
function release() {
  if (!charge) return;
  var cell = charge.cell;
  var power = Math.round(powerNow() * 100) / 100;
  stopCharge();
  gauge(power);
  markSending($('hit'), changedFrom(state, function (s) { return s.last ? s.last.seq : 0; }));
  send('hit', { cell: cell, power: power });
}
function cancelCharge() { stopCharge(); if (state) renderControls(); }

$('hit').addEventListener('pointerdown', function (event) {
  if (event.button !== 0) return;
  if (this.setPointerCapture) this.setPointerCapture(event.pointerId);
  startCharge();
});
$('hit').addEventListener('pointerup', release);
$('hit').addEventListener('pointercancel', cancelCharge);
$('hit').addEventListener('blur', cancelCharge);
$('hit').addEventListener('contextmenu', function (event) { event.preventDefault(); });
$('hit').addEventListener('keydown', function (event) {
  if (event.key !== ' ' && event.key !== 'Enter') return;
  event.preventDefault();
  if (!event.repeat) startCharge();
});
$('hit').addEventListener('keyup', function (event) {
  if (event.key === ' ' || event.key === 'Enter') release();
});

document.querySelectorAll('button[data-help]').forEach(function (button) {
  function showHelp() { $('action-help').textContent = button.dataset.help; }
  button.addEventListener('mouseenter', showHelp);
  button.addEventListener('focus', showHelp);
  button.addEventListener('touchstart', showHelp, { passive: true });
});

socket = window.GameSocket.open({
  game: 'penguin',
  tokenKey: TOKEN_KEY,
  nickname: nickname,
  onMessage: function (data) {
    if (data.type === 'error') { releaseSending(); showError(data.message); if (state) render(); return; }
    if (data.type === 'penguinState') {
      skew = data.serverTime - Date.now();
      releaseSending(data);
      state = data;
      render();
    }
  }
});
