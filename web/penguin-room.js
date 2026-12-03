'use strict';

/**
 * 펭귄 얼음 깨기(1~4명). 돈이나 칩은 걸지 않는다. 얼음의 버팀·붕괴 계산은 web/penguin-ice.js.
 *
 * [규칙]
 *   - 차례대로 얼음 한 칸을 골라 원하는 세기로 두드린다(펭귄 바로 밑 가운데 칸은 못 두드린다).
 *   - 혼자 하면 펭귄이 빠질 때 끝나고, 몇 번 두드렸는지가 기록이다.
 *   - 버티지 못하게 된 얼음은 함께 떨어진다. 펭귄을 떨어뜨린 사람은 탈락한다.
 *   - 두 명 이상 남으면 새 얼음판으로 다음 판을 하고(탈락한 사람의 다음 사람부터), 마지막 한 명이 이긴다.
 *   - 차례마다 제한시간(기본 30초)이 있고, 넘기면 서버가 무작위 얼음을 약하게 두드린다. 보스 키로 가린 사람의 차례는 멈춘다.
 *   - 연결이 끊긴 사람이 유예(기본 30초) 안에 돌아오지 않으면 게임에서 빠진다.
 */

const crypto = require('crypto');
const ice = require('./penguin-ice');
const { createSafeTimeout, uniqueName } = require('./room-helpers');
const { cleanNickname } = require('./protocol');
const { createCoverPause } = require('./cover-pause');

const MIN_PLAYERS = 1;
const MAX_PLAYERS = 4;
const ROOM_CAPACITY = 8; // 뛰는 4명 + 구경 자리
// 펭귄이 빠진 다음 차례는 화면의 낙하 장면만큼 시간을 더 준다.
const COLLAPSE_EXTRA_MS = 3000;

function createPenguinRoom(options) {
  const opts = options || {};
  const notify = opts.onChange || (() => {});
  const onAction = opts.onAction || (() => {});
  const act = (who, what) => { try { onAction(who, what); } catch { /* 로그 실패는 무시 */ } };
  const random = opts.random || Math.random;
  const turnTimeoutMs = Number.isFinite(opts.turnTimeoutMs) ? opts.turnTimeoutMs : 30000;
  const disconnectGraceMs = Number.isFinite(opts.disconnectGraceMs) ? opts.disconnectGraceMs : 30000;
  const safeTimeout = createSafeTimeout('펭귄 얼음 깨기');

  const players = []; // { id, token, nickname, connected, ready }
  const history = [];
  let phase = 'lobby'; // lobby | playing | result
  let seats = [];      // 이번 게임 참가자 { id, nickname, out(펭귄을 떨어뜨림), left(빠짐) }
  let turn = 0;
  let board = null;
  let round = 0;
  let last = null;     // 마지막으로 깬 결과(화면의 낙하 장면용)
  let seq = 0;
  let result = null;   // { winners: [닉네임], ranking: [{ id, nickname, rank }], message }
  let outOrder = [];   // 탈락한 순서의 id
  let hits = 0;        // 이번 게임에서 두드린 횟수(혼자 할 때의 기록)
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
    armTurnTimer(extraMs);
  }

  function newBoard() {
    board = ice.createIce(random);
    round += 1;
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
    if (solo && !seats[0].left) message = `게임 끝! ${hits}번째 두드림에 펭귄이 빠졌습니다.`;
    phase = 'result';
    result = { winners: winner ? [nameOf(winner.id)] : [], ranking, message };
    // 뛴 사람은 다음 판도 자동 준비(나간 사람 제외), 안 뛴 사람은 눌러 둔 "다음 판 참가"를 유지한다.
    for (const p of players) p.ready = seatOf(p.id) ? !seatOf(p.id).left : p.ready;
    note(message);
    act('결과', message);
  }

  /** 지금 차례인 사람이 cell을 power 세기로 두드린다(두드릴 수 있는 칸인지는 부르는 쪽이 확인한다). */
  function strike(seat, cell, power, auto) {
    const before = board.present.slice();
    const outcome = ice.hit(board, cell, power, random);
    seq += 1;
    hits += 1;
    last = { seq, by: seat.id, nickname: nameOf(seat.id), cell, power: outcome.power, before, fallen: outcome.fallen, penguinFell: outcome.penguinFell, auto: !!auto };
    const count = outcome.fallen.length;
    act(nameOf(seat.id), `${auto ? '시간 초과 - 자동으로 ' : ''}${cell}번 얼음 세기 ${Math.round(outcome.power * 100)}%${count ? `, ${count}개 떨어짐` : ''}${outcome.penguinFell ? ' → 펭귄 추락' : ''}`);
    if (!outcome.penguinFell) {
      if (count > 1) note(`${nameOf(seat.id)}님이 두드리자 ${count}개가 떨어졌습니다.`);
      advance();
      return;
    }
    seat.out = true;
    outOrder.push(seat.id);
    note(`${nameOf(seat.id)}님이 펭귄을 떨어뜨렸습니다.`);
    if (over()) { finish(); return; }
    newBoard();
    advance(COLLAPSE_EXTRA_MS);
  }

  function autoPlay(id) {
    const seat = currentSeat();
    if (!seat || seat.id !== id) return;
    const cells = ice.hittable(board);
    note(`${nameOf(id)}님의 시간이 지나 얼음을 대신 두드렸습니다.`);
    strike(seat, cells[Math.min(cells.length - 1, Math.floor(random() * cells.length))], 0.4, true);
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
    players.length = 0; history.length = 0; seats = []; outOrder = []; hits = 0;
    turn = 0; round = 0; phase = 'lobby'; board = null; last = null; result = null;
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
    const going = readyPlayers();
    if (going.length < MIN_PLAYERS) return '준비한 참가자가 없습니다. 준비를 눌러 주세요.';
    if (going.length > MAX_PLAYERS) return `펭귄 얼음 깨기는 ${MAX_PLAYERS}명까지 할 수 있습니다. 준비한 사람을 ${MAX_PLAYERS}명 이하로 맞춰 주세요.`;
    seats = going.map((p) => ({ id: p.id, nickname: p.nickname, out: false, left: false }));
    outOrder = [];
    hits = 0;
    turn = 0; round = 0; last = null; result = null;
    phase = 'playing';
    newBoard();
    for (const p of players) p.ready = false;
    note(`${going.length}명이 게임을 시작합니다. (${going.map((p) => p.nickname).join(', ')})`);
    act(starter.nickname, `게임 시작 (${going.length}명: ${going.map((p) => p.nickname).join(', ')})`);
    armTurnTimer();
    changed();
    return null;
  }

  function hit(id, cell, power) {
    if (phase !== 'playing') return '진행 중인 게임이 없습니다.';
    const seat = currentSeat();
    if (!seat || seat.id !== id) return '내 차례가 아닙니다.';
    if (!ice.canHit(board, cell)) return '두드릴 수 없는 얼음입니다.';
    if (!Number.isFinite(power) || power < 0 || power > 1) return '세기를 확인해 주세요.';
    strike(seat, cell, power, false);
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
      type: 'penguinState',
      phase,
      serverTime: Date.now(),
      cells: ice.CELLS,
      center: ice.CENTER,
      round,
      turnId: turnSeat ? turnSeat.id : null,
      present: board ? board.present.slice() : ice.CELLS.map(() => true),
      // 처짐(0~1): 얼마나 아슬아슬해 보이는지
      sag: board ? board.sag.map((v) => Math.round(Math.min(1, v / 6) * 100) / 100) : ice.CELLS.map(() => 0),
      dent: board ? board.dent.map((v) => Math.round(v * 100) / 100) : ice.CELLS.map(() => 0),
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
      you: me ? { id: me.id, ready: me.ready, inGame: inGame(me.id), out: !!(seatOf(me.id) && seatOf(me.id).out), myTurn: mine } : null,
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
    join, disconnect, leave, setCovered, setReady, begin, hit, rosterList, stateFor, dispose,
    _debug: () => ({ players, seats, phase, turn, round, board }), // 테스트용. 서버는 쓰지 않는다.
    status: () => ({ phase, playerCount: players.filter((p) => p.connected).length }),
  };
}

module.exports = { createPenguinRoom, MIN_PLAYERS, MAX_PLAYERS };
