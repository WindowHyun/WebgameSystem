'use strict';

/**
 * 러시안룰렛(1~4명). 돈이나 칩은 걸지 않는다. 총알이 어느 약실에 있는지는 서버만 안다
 * (화면에는 "안전하게 당긴 횟수"만 보낸다).
 *
 * [규칙]
 *   - 참가자마다 자기 리볼버가 있다. 약실은 6개이고 총알은 1발이며, 게임을 시작할 때 서버가 무작위 약실에 넣고 돌린다.
 *   - 차례가 오면 (원하면 한 번) 실린더를 돌려 약실을 새로 섞고, 방아쇠를 당긴다. 자기 총을 자기에게 쏜다.
 *       · 돌리지 않고 당기면 지난번에 비어 있던 약실 다음 칸이라 점점 위험해진다(총알 1발이면 6번 안에는 반드시 나온다).
 *       · 돌리고 당기면 늘 6분의 1이다.
 *   - 총알이 나오면 그 사람은 탈락이고, 마지막 한 명이 살아남아 이긴다.
 *   - 혼자 하면 총알이 나올 때 끝나고, 몇 번 살아남았는지가 기록이다.
 *   - 차례마다 제한시간(기본 30초)이 있고, 넘기면 서버가 돌리지 않고 방아쇠를 대신 당긴다. 보스 키로 가린 사람의 차례는 멈춘다.
 *   - 연결이 끊긴 사람이 유예(기본 30초) 안에 돌아오지 않으면 게임에서 빠진다.
 */

const crypto = require('crypto');
const { createSafeTimeout, uniqueName } = require('./room-helpers');
const { cleanNickname } = require('./protocol');
const { createCoverPause } = require('./cover-pause');

const MIN_PLAYERS = 1;
const MAX_PLAYERS = 4;
const ROOM_CAPACITY = 8; // 뛰는 4명 + 구경 자리
const CHAMBERS = 6;
const BULLETS = 1;
// 탕 소리와 쓰러지는 장면만큼 다음 차례의 시간을 더 준다.
const BANG_EXTRA_MS = 3000;

function createRouletteRoom(options) {
  const opts = options || {};
  const notify = opts.onChange || (() => {});
  const onAction = opts.onAction || (() => {});
  const act = (who, what) => { try { onAction(who, what); } catch { /* 로그 실패는 무시 */ } };
  const random = opts.random || Math.random;
  const bullets = Number.isInteger(opts.bullets) && opts.bullets >= 1 && opts.bullets < CHAMBERS ? opts.bullets : BULLETS;
  const turnTimeoutMs = Number.isFinite(opts.turnTimeoutMs) ? opts.turnTimeoutMs : 30000;
  const disconnectGraceMs = Number.isFinite(opts.disconnectGraceMs) ? opts.disconnectGraceMs : 30000;
  const safeTimeout = createSafeTimeout('러시안룰렛');

  const players = []; // { id, token, nickname, connected, ready }
  const history = [];
  let phase = 'lobby'; // lobby | playing | result
  // 이번 게임 참가자 { id, nickname, out(탈락), left(빠짐), safe(살아남은 횟수), pulls(마지막으로 돌린 뒤 안전하게 당긴 횟수), spins, gun }
  // gun은 서버만 가진다: { chambers: [bool × 6](총알이 든 약실), pos(지금 발사 위치의 약실) }.
  let seats = [];
  let turn = 0;
  let spunThisTurn = false;
  let last = null;     // 마지막 조작(화면의 연출용): { seq, by, nickname, action: 'spin'|'pull', bang, auto }
  let seq = 0;
  let result = null;   // { winners: [닉네임], ranking: [{ id, nickname, rank }], message }
  let outOrder = [];   // 탈락한 순서의 id
  const dropTimers = new Map();

  const makeId = () => crypto.randomBytes(8).toString('hex');
  const makeToken = () => crypto.randomBytes(18).toString('hex');
  const note = (text) => { history.push({ text, timestamp: Date.now() }); if (history.length > 40) history.shift(); };
  const find = (id) => players.find((p) => p.id === id);
  const seatOf = (id) => seats.find((s) => s.id === id);
  const nameOf = (id) => (find(id) || seatOf(id) || {}).nickname || '(나간 참가자)';
  const alive = () => seats.filter((s) => !s.out && !s.left);
  const currentSeat = () => (phase === 'playing' ? seats[turn] || null : null);
  const inGame = (id) => { const seat = seatOf(id); return phase === 'playing' && !!seat && !seat.left; };
  const pick = (n) => Math.min(n - 1, Math.floor(random() * n));
  const shuffleOrder = opts.shuffleOrder !== false;

  /** 시작 순서를 섞는다(Fisher-Yates). 먼저 당기는 사람이 불리하므로 입장 순서로 고정하지 않는다. */
  function shuffled(list) {
    const out = list.slice();
    if (!shuffleOrder) return out;
    for (let i = out.length - 1; i > 0; i -= 1) {
      const j = pick(i + 1);
      [out[i], out[j]] = [out[j], out[i]];
    }
    return out;
  }

  const pause = createCoverPause({
    setTimer: safeTimeout, clearTimer: clearTimeout, unref: true, maxPauseMs: opts.maxCoverPauseMs,
    isWaitingOn: (id) => { const seat = currentSeat(); return !!seat && seat.id === id && !!find(id) && find(id).connected; },
    onExpire: () => changed(),
  });
  const clock = pause.timer;

  function changed() {
    const turned = pause.sync();
    if (turned && turned.paused) act(turned.paused.map(nameOf).join(', '), '화면 가림 - 제한시간 멈춤');
    else if (turned) act('진행', `제한시간 다시 흐름 (${Math.round(turned.resumedAfterMs / 1000)}초 멈춤${turned.expired ? ', 멈출 수 있는 최대 시간 초과' : ''})`);
    notify();
  }

  const uniqueNickname = (value, exceptId) => uniqueName(new Set(players.filter((p) => p.id !== exceptId).map((p) => p.nickname)), value, makeId);

  // ───────────────────────────── 총 ─────────────────────────────

  /** 새 총: 총알을 무작위 약실에 넣고 실린더를 돌린다. */
  function loadGun() {
    const chambers = new Array(CHAMBERS).fill(false);
    for (let placed = 0; placed < bullets;) {
      const slot = pick(CHAMBERS);
      if (!chambers[slot]) { chambers[slot] = true; placed += 1; }
    }
    return { chambers, pos: pick(CHAMBERS) };
  }

  function spinGun(seat) {
    seat.gun.pos = pick(CHAMBERS);
    seat.pulls = 0;
    seat.spins += 1;
  }

  /** 방아쇠를 당긴다. 총알이 나오면 true. */
  function pullGun(seat) {
    const gun = seat.gun;
    if (gun.chambers[gun.pos]) return true;
    gun.pos = (gun.pos + 1) % CHAMBERS;
    seat.pulls += 1;
    seat.safe += 1;
    return false;
  }

  // ───────────────────────────── 진행 ─────────────────────────────

  function armTurnTimer(extraMs = 0) {
    clock.clear();
    const seat = currentSeat();
    if (!seat || turnTimeoutMs <= 0) return;
    clock.start(() => autoPlay(seat.id), turnTimeoutMs + extraMs);
  }

  /** 아직 살아 있는 다음 사람에게 차례를 넘긴다. */
  function advance(extraMs) {
    for (let step = 1; step <= seats.length; step += 1) {
      const index = (turn + step) % seats.length;
      if (!seats[index].out && !seats[index].left) { turn = index; break; }
    }
    spunThisTurn = false;
    armTurnTimer(extraMs);
  }

  /** 여럿이면 한 명이 남을 때, 혼자면 그 사람이 없어질 때 끝난다. */
  const over = () => alive().length <= (seats.length > 1 ? 1 : 0);

  function finish() {
    clock.clear();
    const solo = seats.length === 1;
    const winner = solo ? null : alive()[0] || null;
    // 순위: 남은 사람이 1위, 늦게 탈락한 사람일수록 위. 중간에 나간 사람은 넣지 않는다.
    const order = [winner && winner.id, ...outOrder.slice().reverse()].filter((id) => id && !seatOf(id).left);
    const ranking = order.map((id, index) => ({ id, nickname: nameOf(id), rank: index + 1 }));
    let message = winner ? `게임 끝! ${nameOf(winner.id)}님이 끝까지 살아남았습니다.` : '함께하던 사람이 모두 빠져 게임을 마칩니다.';
    if (solo && !seats[0].left) message = `게임 끝! 총알이 나오기까지 ${seats[0].safe}번 살아남았습니다.`;
    phase = 'result';
    result = { winners: winner ? [nameOf(winner.id)] : [], ranking, message };
    // 뛴 사람은 다음 판도 자동 준비(나간 사람 제외), 안 뛴 사람은 눌러 둔 "다음 판 참가"를 유지한다.
    for (const p of players) p.ready = seatOf(p.id) ? !seatOf(p.id).left : p.ready;
    note(message);
    act('결과', message);
  }

  function doSpin(seat, auto) {
    spinGun(seat);
    spunThisTurn = true;
    seq += 1;
    last = { seq, by: seat.id, nickname: nameOf(seat.id), action: 'spin', bang: false, auto: !!auto };
    act(nameOf(seat.id), '실린더를 돌림');
    note(`${nameOf(seat.id)}님이 실린더를 돌렸습니다.`);
  }

  function doPull(seat, auto) {
    const spun = spunThisTurn;
    const bang = pullGun(seat);
    seq += 1;
    last = { seq, by: seat.id, nickname: nameOf(seat.id), action: 'pull', bang, auto: !!auto };
    act(nameOf(seat.id), `${auto ? '시간 초과 - 대신 ' : ''}방아쇠를 당김${spun ? ' (돌린 뒤)' : ''} → ${bang ? '탕! 탈락' : '철컥, 살아남음'}`);
    if (!bang) {
      note(`${nameOf(seat.id)}님이 방아쇠를 당겼습니다. 철컥, 살아남았습니다. (${seat.safe}번째)`);
      advance();
      return;
    }
    seat.out = true;
    outOrder.push(seat.id);
    note(`${nameOf(seat.id)}님이 방아쇠를 당겼습니다. 탕! 탈락했습니다.`);
    if (over()) { finish(); return; }
    advance(BANG_EXTRA_MS);
  }

  function autoPlay(id) {
    const seat = currentSeat();
    if (!seat || seat.id !== id) return;
    note(`${nameOf(id)}님의 시간이 지나 방아쇠를 대신 당겼습니다.`);
    doPull(seat, true);
    changed();
  }

  function removeFromGame(player, why) {
    const seat = seatOf(player.id);
    if (phase !== 'playing' || !seat || seat.left) return;
    const wasTurn = currentSeat() === seat;
    seat.left = true;
    note(`${player.nickname}님이 ${why} 게임에서 빠졌습니다.`);
    act(player.nickname, `게임에서 빠짐 (${why})`);
    if (over()) finish();
    else if (wasTurn) advance();
  }

  // ───────────────────────────── 참가 ─────────────────────────────

  const cancelDrop = (id) => { const timer = dropTimers.get(id); if (timer) clearTimeout(timer); dropTimers.delete(id); };

  function removeSeat(player) {
    cancelDrop(player.id);
    pause.forget(player.id);
    const index = players.indexOf(player);
    if (index >= 0) players.splice(index, 1);
    if (!players.some((p) => p.connected)) resetRoom();
  }

  function resetRoom() {
    for (const timer of dropTimers.values()) clearTimeout(timer);
    dropTimers.clear();
    pause.reset();
    players.length = 0; history.length = 0; seats = []; outOrder = [];
    turn = 0; phase = 'lobby'; last = null; result = null; spunThisTurn = false;
  }

  function join({ nickname, token }) {
    const clean = cleanNickname(nickname);
    if (!clean) return { error: '닉네임을 입력해 주세요.' };
    const restored = token ? players.find((p) => p.token === token) : null;
    if (restored) {
      cancelDrop(restored.id);
      restored.connected = true;
      restored.nickname = uniqueNickname(clean, restored.id);
      act(restored.nickname, '재접속');
      changed();
      return { playerId: restored.id, token: restored.token, restored: true };
    }
    if (players.length >= ROOM_CAPACITY) return { error: `방이 가득 찼습니다. (최대 ${ROOM_CAPACITY}명)` };
    const player = { id: makeId(), token: makeToken(), nickname: uniqueNickname(clean), connected: true, ready: false };
    players.push(player);
    act(player.nickname, `입장${phase === 'playing' ? ' (진행 중 - 다음 게임부터)' : ''}`);
    changed();
    return { playerId: player.id, token: player.token, restored: false };
  }

  function disconnect(id) {
    const player = find(id);
    if (!player || !player.connected) return;
    player.connected = false;
    pause.forget(id);
    act(player.nickname, '연결 끊김');
    if (inGame(id)) {
      const seconds = Math.max(1, Math.round(disconnectGraceMs / 1000));
      note(`${player.nickname}님의 연결이 끊겼습니다. ${seconds}초 안에 돌아오지 않으면 게임에서 빠집니다.`);
    }
    if (!players.some((p) => p.connected)) { resetRoom(); changed(); return; }
    const timer = safeTimeout(() => {
      dropTimers.delete(id);
      const still = find(id);
      if (!still || still.connected) return;
      act(still.nickname, '자리 정리 (돌아오지 않음)');
      removeFromGame(still, '돌아오지 않아');
      removeSeat(still);
      changed();
    }, Math.max(0, disconnectGraceMs));
    dropTimers.set(id, timer);
    changed();
  }

  function leave(id) {
    const player = find(id);
    if (!player) return;
    act(player.nickname, '나감');
    removeFromGame(player, '방을 나가');
    removeSeat(player);
    changed();
  }

  function setCovered(id, covered) {
    if (!find(id)) return;
    pause.set(id, covered === true);
    changed();
  }

  // ───────────────────────────── 조작 ─────────────────────────────

  function rosterList() {
    return players.map((p) => ({ id: p.id, nickname: p.nickname, connected: p.connected, chips: null, ready: !!p.ready, inRound: inGame(p.id) }));
  }

  function setReady(id, ready) {
    if (phase === 'playing' && inGame(id)) return '게임이 끝난 뒤에 준비할 수 있습니다.';
    const player = find(id);
    if (!player) return '참가자를 찾을 수 없습니다.';
    player.ready = !!ready;
    changed();
    return null;
  }

  const readyPlayers = () => players.filter((p) => p.connected && p.ready);

  function begin(id) {
    const starter = find(id);
    if (!starter || !starter.connected) return '방에 참가한 뒤 시작할 수 있습니다.';
    if (phase === 'playing') return '이미 게임이 진행 중입니다.';
    const going = shuffled(readyPlayers());
    if (going.length < MIN_PLAYERS) return '준비한 참가자가 없습니다. 준비를 눌러 주세요.';
    if (going.length > MAX_PLAYERS) return `러시안룰렛은 ${MAX_PLAYERS}명까지 할 수 있습니다. 준비한 사람을 ${MAX_PLAYERS}명 이하로 맞춰 주세요.`;
    seats = going.map((p) => ({ id: p.id, nickname: p.nickname, out: false, left: false, safe: 0, pulls: 0, spins: 0, gun: loadGun() }));
    outOrder = [];
    turn = 0; last = null; result = null; spunThisTurn = false;
    phase = 'playing';
    for (const p of players) p.ready = false;
    note(`${going.length}명이 게임을 시작합니다. (${going.map((p) => p.nickname).join(', ')}) 총알 ${bullets}발을 넣고 실린더를 돌렸습니다.`);
    act(starter.nickname, `게임 시작 (${going.length}명: ${going.map((p) => p.nickname).join(', ')})`);
    armTurnTimer();
    changed();
    return null;
  }

  function spin(id) {
    if (phase !== 'playing') return '진행 중인 게임이 없습니다.';
    const seat = currentSeat();
    if (!seat || seat.id !== id) return '내 차례가 아닙니다.';
    if (spunThisTurn) return '이번 차례에는 이미 실린더를 돌렸습니다. 방아쇠를 당겨 주세요.';
    doSpin(seat, false);
    changed();
    return null;
  }

  function pull(id) {
    if (phase !== 'playing') return '진행 중인 게임이 없습니다.';
    const seat = currentSeat();
    if (!seat || seat.id !== id) return '내 차례가 아닙니다.';
    doPull(seat, false);
    changed();
    return null;
  }

  // ───────────────────────────── 상태 ─────────────────────────────

  function stateFor(id) {
    const me = find(id);
    const turnSeat = currentSeat();
    const mine = !!me && !!turnSeat && turnSeat.id === id;
    const readyCount = readyPlayers().length;
    return {
      type: 'rouletteState',
      phase,
      serverTime: Date.now(),
      chambers: CHAMBERS,
      bullets,
      turnId: turnSeat ? turnSeat.id : null,
      // 총알 위치는 보내지 않는다. 화면은 순서·살아남은 횟수·돌린 뒤 당긴 횟수만 안다.
      guns: seats.map((s) => ({ id: s.id, nickname: nameOf(s.id), out: s.out, left: s.left, safe: s.safe, pulls: s.pulls, spins: s.spins })),
      last,
      turnEndsAt: phase === 'playing' ? clock.endsAt() : null,
      paused: pause.pausedAt() !== null,
      pausedAt: pause.pausedAt(),
      minPlayers: MIN_PLAYERS,
      maxPlayers: MAX_PLAYERS,
      readyCount,
      canStart: !!me && phase !== 'playing' && readyCount >= MIN_PLAYERS && readyCount <= MAX_PLAYERS,
      result,
      history: history.slice(-12),
      you: me ? { id: me.id, ready: me.ready, inGame: inGame(me.id), out: !!(seatOf(me.id) && seatOf(me.id).out), myTurn: mine, canSpin: mine && !spunThisTurn } : null,
      players: players.filter((p) => p.connected || inGame(p.id)).map((p) => ({
        id: p.id, nickname: p.nickname, connected: p.connected, ready: p.ready, inGame: inGame(p.id), out: inGame(p.id) && seatOf(p.id).out,
      })),
    };
  }

  function dispose() {
    for (const timer of dropTimers.values()) clearTimeout(timer);
    dropTimers.clear();
    pause.dispose();
  }

  return {
    join, disconnect, leave, setCovered, setReady, begin, spin, pull, rosterList, stateFor, dispose,
    _debug: () => ({ players, seats, phase, turn }), // 테스트용. 서버는 쓰지 않는다.
    status: () => ({ phase, playerCount: players.filter((p) => p.connected).length }),
  };
}

module.exports = { createRouletteRoom, MIN_PLAYERS, MAX_PLAYERS, CHAMBERS };
