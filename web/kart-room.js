'use strict';

/**
 * 카트 레이싱(1~6명, 실시간). 돈이나 칩은 걸지 않는다. 트랙은 web/kart-track.js.
 *
 * [누가 무엇을 정하나]
 *   - 내 카트의 움직임은 내 화면(public/kart.js·kart-drive.js)이 계산해 1초에 9번쯤 보낸다. 서버까지 왕복을 기다리면 핸들이 늦다.
 *   - 서버는 그 위치가 낼 수 있는 속도 안인지, 벽 안인지, 트랙을 따라왔는지 확인하고 아니면 되돌린다(fix).
 *   - 바퀴 수·순위·아이템·맞음·완주 시각과 컴퓨터 카트는 모두 서버가 정한다.
 *   - 부딪힘: 사람은 자기 화면에서 튕기고, 상대가 받을 힘을 위치와 함께 보낸다(bump). 상대가 사람이면 그 화면에 전하고
 *     컴퓨터면 여기서 밀친다. 컴퓨터끼리·컴퓨터가 사람을 받는 것은 separate()가 떼어 놓는다.
 *   - 위치마다 "언제의 위치인지"를 같이 보내(나이), 받는 화면이 그만큼 앞을 내다봐 서로 같은 자리에 보이게 한다.
 *
 * [규칙]
 *   - 3바퀴를 먼저 도는 사람이 이긴다. 사람이 4명보다 적으면 컴퓨터 카트가 자리를 채운다(끌 수 있다).
 *   - 첫 사람이 완주하면 나머지는 30초 안에 들어와야 한다. 사람이 모두 들어왔으면 컴퓨터 카트를 10초까지 기다린다.
 *   - 보스 키로 화면을 가린 선수가 있으면 경주가 멈추고(한 경주에 합쳐서 3분까지), 돌아오면 3초를 세고 다시 달린다.
 *   - 연결이 끊긴 사람이 유예(기본 30초) 안에 돌아오지 않으면 경주에서 빠진다.
 *
 * 경주 시계(clock)는 카운트다운과 멈춤을 뺀 시간(ms)이다. 모든 효과의 끝나는 때는 이 시계로 적는다.
 */

const crypto = require('crypto');
const { TRACKS, PAD_RADIUS, HALF, SHOULDER, LIMIT, poseAt, locate, gap } = require('./kart-track');
const { createSafeTimeout, uniqueName } = require('./room-helpers');
const { cleanNickname } = require('./protocol');
const { error: logError } = require('../logger');

const MIN_PLAYERS = 1;
const MAX_PLAYERS = 6;
const ROOM_CAPACITY = 12; // 달리는 6명 + 구경 자리
const FILL_TO = 4;        // 컴퓨터 카트로 채우는 대수
const LAPS = 3;
const TICK_MS = 100;
const COUNTDOWN_MS = 4000;
const RESUME_MS = 3000;
const CLOSE_MS = 30000;          // 첫 사람이 완주한 뒤 기다리는 시간
const MAX_RACE_MS = 6 * 60000;   // 아무도 완주하지 않아도 여기서 끝낸다
const MAX_PAUSE_MS = 3 * 60000;

// 화면의 최고 속도(부스터)는 초당 42. 네트워크 흔들림을 봐 조금 넉넉히 준다.
const MAX_SPEED = 48;
const BUDGET_MS = 1500;          // 이만큼 밀린 움직임까지는 한꺼번에 받아 준다
const PICK_RADIUS = 2.6;
const BOX_RESPAWN_MS = 4000;
const SPIN_MS = 1300;
const IMMUNE_MS = 3200;
const SHIELD_MS = 8000;
const BANANA_RADIUS = 2;
const BANANA_MAX = 24;
const MISSILE_SPEED = 58;
const MISSILE_MS = 5000;
const BOMB_MS = 1400;            // 물폭탄이 날아가는 시간(떨어질 자리를 보고 피할 수 있게)
const BOMB_RADIUS = 5.5;
const SLOTS = 2;                 // 들고 있을 수 있는 아이템 수
const BOTS_CLOSE_MS = 10000;     // 사람이 모두 완주한 뒤 컴퓨터 카트를 기다리는 시간
const END_MS = 2500;             // 모두 완주한 뒤 결과로 넘어가기까지
const KART_WIDTH = 1.6;
const KART_LENGTH = 2.4;
const MAX_BUMP = 16;
const NITRO_MS = 2000;           // 드리프트 게이지로 부스터를 얻는 가장 짧은 간격
const LOOKS = 6;                 // 고를 수 있는 캐릭터 수(public/kart.js의 LOOKS)
const BOT_NAMES = ['번개봇', '바람봇', '구름봇'];
const BOT_SKILL = [31.5, 29.8, 28]; // 컴퓨터 카트의 빠르기(잘함·보통·서툶)
const ITEMS = ['boost', 'banana', 'missile', 'shield', 'bomb'];

const round = (v, scale = 100) => Math.round(v * scale) / scale;

function createKartRoom(options) {
  const opts = options || {};
  const notify = opts.onChange || (() => {});
  const onTick = opts.onTick || (() => {});
  const onAction = opts.onAction || (() => {});
  const act = (who, what) => { try { onAction(who, what); } catch { /* 로그 실패는 무시 */ } };
  const random = opts.random || Math.random;
  const now = opts.now || Date.now;
  const disconnectGraceMs = Number.isFinite(opts.disconnectGraceMs) ? opts.disconnectGraceMs : 30000;
  const safeTimeout = createSafeTimeout('카트 레이싱');

  const players = []; // { id, token, nickname, connected, ready, covered, look }
  const history = [];
  const dropTimers = new Map();
  let phase = 'lobby'; // lobby | playing | result
  let trackId = 'meadow';
  let botsOn = true;
  let karts = [];
  let raceNo = 0;
  let clock = 0;
  let hold = 0;        // 남은 카운트다운(ms). 0보다 크면 시계가 멈춰 있다.
  let paused = false;
  let pauseUsed = 0;
  let lastTickAt = 0;
  let closeAt = null;
  let boxes = [];      // 상자마다 다시 나타나는 때(clock)
  let bananas = [];    // { id, x, z, by, armedAt }
  let missiles = [];   // { id, s, lat, by, target, until }
  let bombs = [];      // { id, s, lat, by, landAt }
  let events = [];     // 다음 틱에 실어 보낼 일(맞음·부스터…)
  let nextId = 1;
  let result = null;
  let timer = null;

  const makeId = () => crypto.randomBytes(8).toString('hex');
  const makeToken = () => crypto.randomBytes(18).toString('hex');
  const note = (text) => { history.push({ text, timestamp: now() }); if (history.length > 40) history.shift(); };
  const find = (id) => players.find((p) => p.id === id);
  const kartOf = (id) => karts.find((k) => k.id === id);
  const inGame = (id) => { const kart = kartOf(id); return phase === 'playing' && !!kart && !kart.left; };
  const track = () => TRACKS[trackId];
  const running = () => phase === 'playing' && !paused && hold <= 0;
  const clockNow = () => (running() ? clock + Math.max(0, Math.min(TICK_MS * 5, now() - lastTickAt)) : clock);
  const uniqueNickname = (value, exceptId) => uniqueName(new Set(players.filter((p) => p.id !== exceptId).map((p) => p.nickname)), value, makeId);
  const timeText = (ms) => `${Math.floor(ms / 60000)}:${(ms % 60000 / 1000).toFixed(2).padStart(5, '0')}`;
  const changed = () => notify();

  // ───────────────────────────── 경주 ─────────────────────────────

  function makeKart(owner, slot, bot) {
    const s = -7 - Math.floor(slot / 2) * 6 - (slot % 2) * 2.5;
    const lat = slot % 2 ? 3 : -3;
    return {
      id: owner.id, nickname: owner.nickname, bot, slot, look: owner.look, ...poseAt(track(), s, lat), v: 0, slip: 0, flags: 0,
      s, lat, budget: 1, movedAt: 0, sentAt: 0, bumpAt: -1000, push: 0, dodge: 0, fix: 0, hits: 0, items: [], itemAt: 0, nitroAt: -NITRO_MS,
      shieldUntil: 0, spinUntil: 0, immuneUntil: 0, boostUntil: 0,
      lap: 0, lapAt: 0, bestLap: null, finishedAt: null, left: false,
      skill: bot ? BOT_SKILL[slot % BOT_SKILL.length] + random() * 1.2 : 0, aim: lat, aimUntil: 0,
    };
  }

  /** 순위대로: 완주한 순서 → 달린 거리 → 빠진 사람. */
  function standing() {
    return karts.slice().sort((a, b) => (a.left - b.left)
      || ((a.finishedAt === null) - (b.finishedAt === null))
      || (a.finishedAt !== null ? a.finishedAt - b.finishedAt : b.s - a.s));
  }

  function crossed(kart, at) {
    const lap = Math.floor(kart.s / track().length);
    if (lap <= kart.lap) return;
    const took = at - kart.lapAt;
    kart.lap = lap;
    kart.lapAt = at;
    if (kart.bestLap === null || took < kart.bestLap) kart.bestLap = took;
    if (lap < LAPS || kart.finishedAt !== null) return;
    kart.finishedAt = at;
    kart.items = [];
    const place = standing().indexOf(kart) + 1;
    events.push({ k: 'finish', i: karts.indexOf(kart), n: place });
    note(`${kart.nickname} ${place}위로 완주! (${timeText(at)})`);
    if (!kart.bot) {
      act(kart.nickname, `${place}위 완주 (${timeText(at)})`);
      if (closeAt === null) closeAt = at + CLOSE_MS;
    }
    settleClose();
    changed();
  }

  /** 달리는 사람이 남아 있지 않으면 컴퓨터 카트를 조금 기다렸다가, 모두 들어왔으면 곧 결과로 넘어간다. */
  function settleClose() {
    if (phase !== 'playing') return;
    const humans = karts.filter((k) => !k.bot && !k.left);
    if (!humans.length) { finish(); return; }
    if (!humans.every((k) => k.finishedAt !== null)) return;
    const wait = karts.every((k) => k.left || k.finishedAt !== null) ? END_MS : BOTS_CLOSE_MS;
    closeAt = Math.min(closeAt === null ? Infinity : closeAt, clock + wait);
  }

  function finish() {
    if (phase !== 'playing') return;
    stopTimer();
    const order = standing().filter((k) => !k.left);
    // 기다려도 못 들어온 컴퓨터 카트는 남은 거리로 예상 기록을 적는다(about).
    const guess = (k) => (k.bot && order[0].finishedAt !== null ? Math.round(clock + Math.max(0, LAPS * track().length - k.s) / (k.skill * 0.9) * 1000) : null);
    const ranking = order.map((k, index) => ({ id: k.id, nickname: k.nickname, bot: k.bot, look: k.look, rank: index + 1,
      time: k.finishedAt !== null ? k.finishedAt : guess(k), about: k.finishedAt === null && k.bot, bestLap: k.bestLap }));
    const winner = ranking[0];
    phase = 'result';
    result = {
      winners: winner && winner.time !== null ? [winner.nickname] : [],
      ranking, trackName: track().name,
      message: !ranking.some((r) => !r.bot) ? '함께하던 사람이 모두 빠져 경주를 마칩니다.'
        : winner.time !== null ? `경주 끝! ${winner.nickname}${winner.bot ? '이' : '님이'} 1위로 들어왔습니다.` : '경주 끝! 완주한 사람이 없습니다.',
    };
    for (const p of players) p.ready = kartOf(p.id) ? !kartOf(p.id).left : p.ready;
    note(result.message);
    act('결과', result.message);
    paused = false;
    changed();
  }

  function hit(kart, by, what) {
    if (kart.finishedAt !== null || kart.left || clock < kart.immuneUntil) return false;
    const event = { i: karts.indexOf(kart), by, w: what };
    if (clock < kart.shieldUntil) {
      kart.shieldUntil = 0;
      kart.immuneUntil = clock + 1000;
      events.push({ k: 'block', ...event });
    } else {
      kart.spinUntil = clock + SPIN_MS;
      kart.immuneUntil = clock + IMMUNE_MS;
      kart.boostUntil = 0;
      kart.hits += 1;
      events.push({ k: 'hit', ...event });
    }
    return true;
  }

  /** 뒤처질수록 부스터·미사일, 앞설수록 바나나·방패가 잘 나온다. */
  function drawItem(kart) {
    const active = standing().filter((k) => !k.left);
    const behind = active.length > 1 ? active.indexOf(kart) / (active.length - 1) : 0.5;
    const weights = [1 + behind * 3, 3 - behind * 2, behind * 2.5, 2 - behind, 0.6 + behind * 1.4];
    let pick = random() * weights.reduce((sum, w) => sum + w, 0);
    for (let i = 0; i < ITEMS.length; i += 1) { pick -= weights[i]; if (pick < 0) return ITEMS[i]; }
    return ITEMS[0];
  }

  /** 카트가 (x0, z0)에서 지금 자리까지 오는 동안 닿은 상자와 바나나. */
  function touch(kart, x0, z0) {
    if (kart.finishedAt !== null || kart.left) return;
    const dx = kart.x - x0;
    const dz = kart.z - z0;
    const square = dx * dx + dz * dz;
    const away = (x, z) => {
      const t = square ? Math.max(0, Math.min(1, ((x - x0) * dx + (z - z0) * dz) / square)) : 0;
      return Math.hypot(x0 + dx * t - x, z0 + dz * t - z);
    };
    if (kart.items.length < SLOTS) {
      const index = track().boxes.findIndex(([x, z], i) => boxes[i] <= clock && away(x, z) < PICK_RADIUS);
      if (index >= 0) {
        boxes[index] = clock + BOX_RESPAWN_MS;
        kart.items.push(drawItem(kart));
        kart.itemAt = clock + botWait(); // 컴퓨터가 쓰는 때
        events.push({ k: 'pick', i: karts.indexOf(kart) });
      }
    }
    const slipped = bananas.find((b) => (b.by !== kart.id || clock >= b.armedAt) && away(b.x, b.z) < BANANA_RADIUS);
    if (slipped && hit(kart, kartIndex(slipped.by), 'banana')) bananas.splice(bananas.indexOf(slipped), 1);
  }
  const kartIndex = (id) => karts.findIndex((k) => k.id === id);

  const botWait = () => 2000 + random() * 4000;

  function fire(kart) {
    const item = kart.items.shift();
    const i = karts.indexOf(kart);
    kart.itemAt = clock + botWait();
    if (item === 'boost') kart.boostUntil = clock + 2000;
    if (item === 'shield') kart.shieldUntil = clock + SHIELD_MS;
    if (item === 'banana') {
      const back = poseAt(track(), kart.s - 3.5, kart.lat);
      bananas.push({ id: nextId++, x: round(back.x), z: round(back.z), by: kart.id, armedAt: clock + 1200 });
      if (bananas.length > BANANA_MAX) bananas.shift();
    }
    if (item === 'missile') {
      const order = standing().filter((k) => !k.left && k.finishedAt === null);
      const ahead = order[order.indexOf(kart) - 1];
      missiles.push({ id: nextId++, s: kart.s + 3, lat: kart.lat, by: kart.id, target: ahead ? ahead.id : null, until: clock + MISSILE_MS });
    }
    if (item === 'bomb') {
      // 앞 카트가 갈 자리로 던진다. 앞에 아무도 없으면 조금 앞에 떨어진다.
      const order = standing().filter((k) => !k.left && k.finishedAt === null);
      const ahead = order[order.indexOf(kart) - 1];
      const near = ahead && ahead.s - kart.s < 160 ? ahead : null;
      bombs.push({ id: nextId++, s: near ? near.s + near.v * BOMB_MS / 1000 * 0.9 : kart.s + 40, lat: near ? near.lat : kart.lat, by: kart.id, target: near ? near.id : null, landAt: clock + BOMB_MS });
    }
    events.push({ k: 'use', i, w: item });
  }

  function stepMissiles(dt) {
    missiles = missiles.filter((m) => {
      if (clock >= m.until) return false;
      const target = m.target && kartOf(m.target);
      const step = MISSILE_SPEED * dt;
      if (target) m.lat += Math.max(-9 * dt, Math.min(9 * dt, target.lat - m.lat));
      const from = m.s;
      m.s += step;
      const struck = karts.find((k) => {
        if (k.id === m.by || k.left || k.finishedAt !== null || Math.abs(k.lat - m.lat) > 2.6) return false;
        const d = gap(track(), k.s, from);
        return d > -1.5 && d < step + 1.5;
      });
      if (!struck) return true;
      hit(struck, kartIndex(m.by), 'missile');
      return false;
    });
  }

  function stepBombs() {
    bombs = bombs.filter((bomb) => {
      if (clock < bomb.landAt) return true;
      const at = poseAt(track(), bomb.s, bomb.lat);
      events.push({ k: 'splash', x: round(at.x), z: round(at.z) });
      for (const k of karts) if (k.id !== bomb.by && Math.hypot(k.x - at.x, k.z - at.z) < BOMB_RADIUS) hit(k, kartIndex(bomb.by), 'bomb');
      return false;
    });
  }

  /** 길을 막고 있는 느린 카트가 앞에 있으면 넓은 쪽 옆으로 비켜 갈 자리. 없으면 null. */
  function wayAround(kart) {
    const ahead = karts.find((k) => {
      if (k === kart || k.left || k.finishedAt !== null || k.v > kart.v + 1 || Math.abs(k.lat - kart.lat) > KART_WIDTH + 0.6) return false;
      const d = gap(track(), k.s, kart.s);
      return d > 0 && d < 7 + Math.max(0, kart.v - k.v) * 1.3;
    });
    if (!ahead) return null;
    const beside = (side) => ahead.lat + side * (KART_WIDTH + 1.2);
    const near = Math.sign(kart.lat - ahead.lat) || 1;
    return Math.abs(beside(near)) < HALF - 0.6 ? beside(near) : beside(-near);
  }

  function stepBot(kart, dt) {
    if (clock >= kart.aimUntil) { kart.aim = (random() * 2 - 1) * 5; kart.aimUntil = clock + 1800 + random() * 2500; }
    const around = wayAround(kart);
    if (around !== null) { kart.aim = around; kart.aimUntil = clock + 700; kart.dodge = clock + 700; }
    // 앞쪽 길이 굽은 만큼 줄인다.
    const here = poseAt(track(), kart.s, 0).a;
    const there = poseAt(track(), kart.s + 14, 0).a;
    const bend = Math.abs(Math.atan2(Math.sin(there - here), Math.cos(there - here)));
    // 앞선 사람과 너무 벌어지지 않게 조금 맞춰 준다.
    const lead = karts.reduce((max, k) => (k.bot || k.left ? max : Math.max(max, k.s)), -Infinity);
    const mercy = Number.isFinite(lead) ? Math.max(-0.1, Math.min(0.08, (lead - kart.s) / 900)) : 0;
    let goal = kart.skill * (1 + mercy) * (1 - Math.min(0.25, bend * 0.25));
    if (clock < kart.boostUntil) goal = 38;
    if (clock < kart.spinUntil) goal = 3;
    if (kart.finishedAt !== null) goal = kart.s > LAPS * track().length + 25 + kart.slot * 4 ? 0 : 14;
    const rate = goal < kart.v ? 30 : 13;
    kart.v += Math.max(-rate * dt, Math.min(rate * dt, goal - kart.v));
    const quick = (clock < kart.dodge ? 7 : 3) * dt;
    kart.drift = Math.max(-quick, Math.min(quick, kart.aim - kart.lat)) * Math.max(0.3, Math.min(1, kart.v / 10));
    kart.lat = Math.max(1 - LIMIT, Math.min(LIMIT - 1, kart.lat + kart.drift + kart.push * dt));
    kart.push *= Math.exp(-4 * dt);
    // 안쪽으로 돌면 더 짧은 길이다: 중심선 거리로 바꾼다.
    kart.wasS = kart.s;
    kart.s += kart.v * dt;
  }

  /** 겹친 카트를 떼어 놓는다. 여기서 옮기는 것은 컴퓨터 카트뿐이다(사람은 자기 화면에서 비켜난다). */
  function separate() {
    const racing = karts.filter((k) => !k.left && k.finishedAt === null);
    racing.forEach((a, i) => racing.slice(i + 1).forEach((b) => {
      if (!a.bot && !b.bot) return;
      const ds = gap(track(), b.s, a.s);
      const dl = b.lat - a.lat;
      const [deepS, deepL] = [KART_LENGTH - Math.abs(ds), KART_WIDTH - Math.abs(dl)];
      if (deepS <= 0 || deepL <= 0) return;
      const share = a.bot && b.bot ? 0.5 : 1;
      // 한 틱에 2~3m씩 움직이므로 겹친 깊이만으로는 모른다. 방금 전까지 앞뒤로 떨어져 있었으면 앞뒤로 받은 것이다.
      const wasApart = Math.abs(gap(track(), b.bot ? b.wasS : b.s, a.bot ? a.wasS : a.s)) >= KART_LENGTH * 0.9;
      if (Math.abs(dl) > KART_WIDTH * 0.75 || (!wasApart && deepL / KART_WIDTH < deepS / KART_LENGTH)) { // 옆구리
        const side = Math.sign(dl) || 1;
        if (a.bot) { a.lat -= side * deepL * share; a.push -= side * 1.5; }
        if (b.bot) { b.lat += side * deepL * share; b.push += side * 1.5; }
        return;
      }
      const [rear, front] = ds > 0 ? [a, b] : [b, a];
      const closing = Math.max(0, rear.v - front.v);
      if (rear.bot && !front.bot && closing > 3 && clock - rear.bumpAt > 400) { // 사람을 뒤에서 받았다: 그 사람 화면에서 앞으로 밀리게 한다
        rear.bumpAt = clock;
        const { a: way } = poseAt(track(), front.s, 0);
        const power = Math.min(MAX_BUMP, closing * 0.5);
        events.push({ k: 'bump', i: karts.indexOf(front), by: karts.indexOf(rear), x: round(Math.sin(way) * power), z: round(Math.cos(way) * power) });
      }
      if (rear.bot) { rear.s -= deepS * share; rear.v = Math.max(0, Math.min(rear.v, front.v) - closing * 0.2); }
      if (front.bot) { front.s += deepS * share; front.v = Math.min(MAX_SPEED - 6, front.v + closing * 0.4); }
    }));
  }

  /** 옮긴 자리를 좌표로 바꾸고, 지나온 길에서 닿은 것들을 본다. */
  function settleBot(kart, dt) {
    const { x, z } = kart;
    const pose = poseAt(track(), kart.s, kart.lat);
    kart.x = pose.x; kart.z = pose.z;
    kart.a = pose.a - (dt ? Math.atan2(kart.drift / dt, Math.max(8, kart.v)) : 0);
    kart.flags = clock < kart.boostUntil ? 1 : 0;
    kart.sentAt = clock;
    if (kart.boostUntil < clock + 900 && track().pads.some((p) => Math.abs(p.lat - kart.lat) < PAD_RADIUS && Math.abs(gap(track(), p.s, kart.s)) < 2)) kart.boostUntil = clock + 900;
    crossed(kart, clock);
    touch(kart, x, z);
    if (kart.items.length && clock >= kart.itemAt && kart.finishedAt === null) fire(kart);
  }

  /** 사람이 자기 화면에서 다른 카트를 들이받았다. bump: [자리 번호, 상대가 받을 힘 x, z]. */
  function bumped(kart, [index, x, z]) {
    const other = karts[index];
    if (!other || other === kart || other.left || other.finishedAt !== null || kart.finishedAt !== null || clock - kart.bumpAt < 250) return;
    if (Math.hypot(other.x - kart.x, other.z - kart.z) > 9) return;
    kart.bumpAt = clock;
    const power = Math.hypot(x, z);
    const k = power > MAX_BUMP ? MAX_BUMP / power : 1;
    if (other.bot) {
      const { a } = poseAt(track(), other.s, 0);
      other.v = Math.max(0, Math.min(MAX_SPEED - 6, other.v + (x * Math.sin(a) + z * Math.cos(a)) * k));
      other.push = Math.max(-10, Math.min(10, other.push + (z * Math.sin(a) - x * Math.cos(a)) * k)); // 오른쪽이 +
    } else events.push({ k: 'bump', i: index, by: karts.indexOf(kart), x: round(x * k), z: round(z * k) });
  }

  // ───────────────────────────── 시계 ─────────────────────────────

  function shouldPause() {
    return pauseUsed < MAX_PAUSE_MS && karts.some((k) => {
      const player = !k.bot && !k.left && k.finishedAt === null && find(k.id);
      return player && player.connected && player.covered;
    });
  }

  /** 가린 사람이 생기거나 모두 돌아왔는지 다시 본다. */
  function syncPause() {
    if (phase !== 'playing') return;
    const want = shouldPause();
    if (want === paused) return;
    paused = want;
    if (paused) act(karts.map((k) => find(k.id)).filter((p) => p && p.covered).map((p) => p.nickname).join(', '), '화면 가림 - 경주 멈춤');
    else { hold = Math.max(hold, RESUME_MS); act('진행', '경주 다시 시작'); }
  }

  function tick() {
    if (phase !== 'playing') return;
    const at = now();
    const ms = Math.max(0, Math.min(TICK_MS * 5, at - lastTickAt)); // 서버가 잠깐 멈췄어도 순간이동하지 않는다
    lastTickAt = at;
    if (paused) {
      pauseUsed += ms;
      syncPause();
    } else if (hold > 0) {
      hold = Math.max(0, hold - ms);
    } else {
      clock += ms;
      const dt = ms / 1000;
      const bots = karts.filter((k) => k.bot);
      bots.forEach((kart) => stepBot(kart, dt));
      separate();
      bots.forEach((kart) => settleBot(kart, dt));
      for (const kart of karts) if (!kart.bot) touch(kart, kart.x, kart.z); // 서 있는 카트에 바나나가 놓이거나 상자가 다시 나타난 경우
      stepMissiles(dt);
      stepBombs();
      if (phase === 'playing' && ((closeAt !== null && clock >= closeAt) || clock >= MAX_RACE_MS)) finish();
    }
    onTick(snapshot());
    events = [];
  }

  /** 매 틱 모두에게 보내는 움직임. 자리 번호는 상태의 karts와 같은 순서다. */
  function snapshot() {
    const order = standing();
    return {
      type: 'kartTick', n: raceNo, t: Math.round(clock), hold: Math.round(hold), paused,
      left: closeAt === null ? null : Math.max(0, Math.round(closeAt - clock)),
      // [x, z, 방향, 속도, 미끄러짐, 표시(1 부스터·2 드리프트·4 방패·8 미끄러지는 중), 바퀴, 순위, 아이템들, 되돌림 번호, 맞은 횟수, 가장 빠른 바퀴, 위치의 나이(ms)]
      k: karts.map((k) => [round(k.x), round(k.z), round(k.a, 1000), round(k.v, 10), round(k.slip),
        k.flags | (clock < k.shieldUntil ? 4 : 0) | (clock < k.spinUntil ? 8 : 0),
        Math.max(0, Math.min(LAPS, k.lap)), order.indexOf(k) + 1, k.items, k.fix, k.hits, k.bestLap === null ? null : Math.round(k.bestLap), Math.max(0, Math.round(clock - k.sentAt))]),
      gone: boxes.reduce((list, until, i) => { if (until > clock) list.push(i); return list; }, []),
      b: bananas.map((b) => [b.id, b.x, b.z]),
      m: missiles.map((m) => { const p = poseAt(track(), m.s, m.lat); return [m.id, round(p.x), round(p.z), round(p.a, 1000), kartIndex(m.target)]; }),
      w: bombs.map((w) => { const p = poseAt(track(), w.s, w.lat); return [w.id, round(p.x), round(p.z), Math.round(w.landAt - clock), kartIndex(w.by), kartIndex(w.target)]; }),
      e: events,
    };
  }

  function stopTimer() { if (timer) clearInterval(timer); timer = null; }
  function startTimer() {
    stopTimer();
    lastTickAt = now();
    if (opts.manual) return; // 테스트에서 시계를 직접 돌린다
    timer = setInterval(() => {
      try { tick(); } catch (err) { logError(`[카트 레이싱 진행 처리 실패] ${err && err.stack ? err.stack : err}`); }
    }, TICK_MS);
    if (timer.unref) timer.unref();
  }

  // ───────────────────────────── 참가 ─────────────────────────────

  function removeFromGame(player, why) {
    const kart = kartOf(player.id);
    if (phase !== 'playing' || !kart || kart.left) return;
    kart.left = true;
    note(`${player.nickname}님이 ${why} 경주에서 빠졌습니다.`);
    act(player.nickname, `경주에서 빠짐 (${why})`);
    settleClose();
  }

  const cancelDrop = (id) => { const drop = dropTimers.get(id); if (drop) clearTimeout(drop); dropTimers.delete(id); };

  function removeSeat(player) {
    cancelDrop(player.id);
    const index = players.indexOf(player);
    if (index >= 0) players.splice(index, 1);
    if (!players.some((p) => p.connected)) resetRoom();
  }

  function resetRoom() {
    stopTimer();
    for (const drop of dropTimers.values()) clearTimeout(drop);
    dropTimers.clear();
    players.length = 0; history.length = 0; karts = []; boxes = []; bananas = []; missiles = []; bombs = []; events = [];
    phase = 'lobby'; trackId = 'meadow'; botsOn = true; paused = false; hold = 0; clock = 0; closeAt = null; result = null;
  }

  /** 아직 아무도 안 고른 캐릭터(모두 쓰는 중이면 무작위). */
  function freeLook(taken = players.map((p) => p.look)) {
    const free = Array.from({ length: LOOKS }, (_, i) => i).filter((i) => !taken.includes(i));
    return free.length ? free[0] : Math.floor(random() * LOOKS);
  }

  function join({ nickname, token }) {
    const clean = cleanNickname(nickname);
    if (!clean) return { error: '닉네임을 입력해 주세요.' };
    const restored = token ? players.find((p) => p.token === token) : null;
    if (restored) {
      cancelDrop(restored.id);
      restored.connected = true;
      restored.covered = false;
      restored.nickname = uniqueNickname(clean, restored.id);
      const kart = kartOf(restored.id);
      if (kart) kart.nickname = restored.nickname;
      act(restored.nickname, '재접속');
      syncPause();
      changed();
      return { playerId: restored.id, token: restored.token, restored: true };
    }
    if (players.length >= ROOM_CAPACITY) return { error: `방이 가득 찼습니다. (최대 ${ROOM_CAPACITY}명)` };
    const player = { id: makeId(), token: makeToken(), nickname: uniqueNickname(clean), connected: true, ready: false, covered: false, look: freeLook() };
    players.push(player);
    act(player.nickname, `입장${phase === 'playing' ? ' (진행 중 - 다음 경주부터)' : ''}`);
    changed();
    return { playerId: player.id, token: player.token, restored: false };
  }

  function disconnect(id) {
    const player = find(id);
    if (!player || !player.connected) return;
    player.connected = false;
    player.covered = false;
    act(player.nickname, '연결 끊김');
    if (!players.some((p) => p.connected)) { resetRoom(); changed(); return; }
    const kart = kartOf(id);
    if (inGame(id)) {
      kart.v = 0;
      note(`${player.nickname}님의 연결이 끊겼습니다. ${Math.max(1, Math.round(disconnectGraceMs / 1000))}초 안에 돌아오지 않으면 경주에서 빠집니다.`);
    }
    syncPause();
    dropTimers.set(id, safeTimeout(() => {
      dropTimers.delete(id);
      const still = find(id);
      if (!still || still.connected) return;
      act(still.nickname, '자리 정리 (돌아오지 않음)');
      removeFromGame(still, '돌아오지 않아');
      removeSeat(still);
      changed();
    }, Math.max(0, disconnectGraceMs)));
    changed();
  }

  function leave(id) {
    const player = find(id);
    if (!player) return;
    act(player.nickname, '나감');
    removeFromGame(player, '방을 나가');
    removeSeat(player);
    syncPause();
    changed();
  }

  function setCovered(id, covered) {
    const player = find(id);
    if (!player) return;
    player.covered = covered === true;
    syncPause();
    changed();
  }

  // ───────────────────────────── 조작 ─────────────────────────────

  function rosterList() {
    return players.map((p) => ({ id: p.id, nickname: p.nickname, connected: p.connected, chips: null, ready: !!p.ready, inRound: inGame(p.id) }));
  }

  function setReady(id, ready) {
    if (inGame(id)) return '경주가 끝난 뒤에 준비할 수 있습니다.';
    const player = find(id);
    if (!player) return '참가자를 찾을 수 없습니다.';
    player.ready = !!ready;
    changed();
    return null;
  }

  function setTrack(id, wanted) {
    if (phase === 'playing') return '경주 중에는 트랙을 바꿀 수 없습니다.';
    if (!Object.hasOwn(TRACKS, wanted)) return '없는 트랙입니다.';
    if (trackId === wanted) return null;
    trackId = wanted;
    karts = []; // 지난 경주의 자리는 새 트랙에 맞지 않는다
    act(find(id).nickname, `트랙 선택: ${track().name}`);
    changed();
    return null;
  }

  function setLook(id, look) {
    if (inGame(id)) return '경주 중에는 바꿀 수 없습니다.';
    if (!Number.isInteger(look) || look < 0 || look >= LOOKS) return '없는 캐릭터입니다.';
    find(id).look = look;
    changed();
    return null;
  }

  function setBots(id, on) {
    if (phase === 'playing') return '경주 중에는 바꿀 수 없습니다.';
    botsOn = on === true;
    changed();
    return null;
  }

  const readyPlayers = () => players.filter((p) => p.connected && p.ready);

  function begin(id) {
    const starter = find(id);
    if (!starter || !starter.connected) return '방에 참가한 뒤 시작할 수 있습니다.';
    if (phase === 'playing') return '이미 경주가 진행 중입니다.';
    const going = readyPlayers();
    if (going.length < MIN_PLAYERS) return '준비한 참가자가 없습니다. 준비를 눌러 주세요.';
    if (going.length > MAX_PLAYERS) return `카트 레이싱은 ${MAX_PLAYERS}명까지 할 수 있습니다. 준비한 사람을 ${MAX_PLAYERS}명 이하로 맞춰 주세요.`;
    // 출발 자리는 섞되, 컴퓨터를 앞줄에 세운다(사람이 제치며 달리게).
    const humans = going.map((p) => ({ p, key: random() })).sort((a, b) => a.key - b.key).map((entry) => entry.p);
    const looks = humans.map((p) => p.look);
    const bots = botsOn ? BOT_NAMES.slice(0, Math.max(0, FILL_TO - humans.length)).map((nickname, i) => { const look = freeLook(looks); looks.push(look); return { id: `bot-${i}`, nickname, look }; }) : [];
    raceNo += 1;
    karts = [...bots, ...humans].map((owner, slot) => makeKart(owner, slot, slot < bots.length));
    clock = 0; hold = COUNTDOWN_MS; paused = false; pauseUsed = 0; closeAt = null; result = null;
    boxes = track().boxes.map(() => 0); bananas = []; missiles = []; bombs = []; events = [];
    phase = 'playing';
    for (const p of players) p.ready = false;
    note(`${track().name}에서 ${going.length}명이 출발합니다. (${going.map((p) => p.nickname).join(', ')})`);
    act(starter.nickname, `경주 시작 (${track().name}, ${going.length}명: ${going.map((p) => p.nickname).join(', ')}${bots.length ? `, 컴퓨터 ${bots.length}대` : ''})`);
    startTimer();
    syncPause();
    changed();
    return null;
  }

  /** 내 카트의 새 위치. 말이 안 되는 위치면 받지 않고 되돌림 번호를 올린다(다음 틱에 화면이 제자리로 간다). */
  function move(id, m) {
    const kart = kartOf(id);
    // 경주가 막 끝났거나 되돌리는 중에 늦게 도착한 위치는 조용히 버린다.
    if (phase !== 'playing' || !kart || kart.left || m.fix !== kart.fix) return null;
    const at = clockNow();
    const passed = Math.max(0, at - kart.movedAt);
    kart.movedAt = Math.max(kart.movedAt, at);
    const sentAt = Number.isFinite(m.t) ? Math.max(at - 400, Math.min(at, m.t)) : at;
    const cap = MAX_SPEED * BUDGET_MS / 1000;
    kart.budget = Math.min(cap, kart.budget + passed / 1000 * MAX_SPEED * (clock < kart.spinUntil ? 0.35 : 1));
    const distance = Math.hypot(m.x - kart.x, m.z - kart.z);
    const spot = distance <= kart.budget ? locate(track(), m.x, m.z, kart.s) : null;
    if (!spot || spot.distance > LIMIT + 1) {
      kart.fix += 1;
      kart.v = 0;
      return null;
    }
    kart.budget = Math.max(0, kart.budget - distance);
    const { x, z } = kart;
    kart.s += gap(track(), spot.s, kart.s);
    kart.lat = spot.lat;
    kart.x = m.x; kart.z = m.z; kart.a = m.a; kart.v = m.v; kart.slip = m.slip; kart.flags = m.flags & 3; kart.sentAt = sentAt;
    if (m.bump) bumped(kart, m.bump);
    crossed(kart, at);
    if (phase === 'playing') touch(kart, x, z);
    return null;
  }

  function use(id) {
    const kart = kartOf(id);
    // 아이템 버튼은 연타하기 쉽다. 쓸 수 없는 때는 오류 창을 띄우지 않고 넘어간다.
    if (!running() || !kart || kart.left || !kart.items.length || kart.finishedAt !== null || clock < kart.spinUntil) return null;
    fire(kart);
    return null;
  }

  /** 들고 있는 두 아이템의 순서를 바꾼다. */
  function swap(id) {
    const kart = kartOf(id);
    if (phase === 'playing' && kart && !kart.left && kart.items.length === 2) kart.items.reverse();
    return null;
  }

  /** 드리프트 게이지를 가득 채웠다. 게이지는 화면이 재므로, 여기서는 너무 자주 얻지 못하게만 막는다. */
  function nitro(id) {
    const kart = kartOf(id);
    if (!running() || !kart || kart.left || kart.finishedAt !== null || kart.items.length >= SLOTS || clock - kart.nitroAt < NITRO_MS) return null;
    kart.nitroAt = clock;
    kart.items.push('boost');
    events.push({ k: 'nitro', i: karts.indexOf(kart) });
    return null;
  }

  // ───────────────────────────── 상태 ─────────────────────────────

  function stateFor(id) {
    const me = find(id);
    const readyCount = readyPlayers().length;
    const t = track();
    return {
      type: 'kartState',
      phase,
      serverTime: now(),
      raceNo,
      laps: LAPS,
      trackId,
      tracks: Object.values(TRACKS).map((x) => ({ id: x.id, name: x.name, level: x.level, map: x.points.filter((_, i) => i % 4 === 0).map((p) => p.map(Math.round)) })),
      track: { points: t.points, boxes: t.boxes, pads: t.pads.map((p) => [p.x, p.z, p.a]), padRadius: PAD_RADIUS, half: HALF, shoulder: SHOULDER },
      bots: botsOn,
      karts: karts.map((k) => ({ id: k.id, nickname: k.nickname, bot: k.bot, look: k.look, left: k.left, finished: k.finishedAt })),
      now: phase === 'lobby' ? null : { ...snapshot(), e: [] },
      minPlayers: MIN_PLAYERS,
      maxPlayers: MAX_PLAYERS,
      readyCount,
      canStart: !!me && phase !== 'playing' && readyCount >= MIN_PLAYERS && readyCount <= MAX_PLAYERS,
      result,
      history: history.slice(-12),
      you: me ? { id: me.id, ready: me.ready, inGame: inGame(me.id) } : null,
      players: players.filter((p) => p.connected || inGame(p.id)).map((p) => ({
        id: p.id, nickname: p.nickname, connected: p.connected, ready: p.ready, inGame: inGame(p.id), look: p.look,
      })),
    };
  }

  function dispose() {
    stopTimer();
    for (const drop of dropTimers.values()) clearTimeout(drop);
    dropTimers.clear();
  }

  return {
    join, disconnect, leave, setCovered, setReady, setTrack, setLook, setBots, begin, move, use, swap, nitro, rosterList, stateFor, dispose,
    _debug: () => ({ players, karts, phase, clock, hold, paused, closeAt, bananas, missiles, bombs, boxes, tick, fire, track: track() }), // 테스트용
    status: () => ({ phase, playerCount: players.filter((p) => p.connected).length }),
  };
}

module.exports = { createKartRoom, MIN_PLAYERS, MAX_PLAYERS, LAPS };
