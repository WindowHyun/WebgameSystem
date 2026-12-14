'use strict';

/**
 * 뱅!(3~7명). 돈이나 칩은 걸지 않는다. 덱·남의 손패·숨긴 역할은 서버만 안다.
 * 카드와 캐릭터 목록은 web/bang-cards.js.
 *
 * [4~7명] 원작 기본판 규칙 그대로다. 보안관만 역할을 공개하고 생명력이 1 많으며 감옥에 갇히지 않는다.
 *
 * [3명]
 *   - 역할 4장(보안관, 무법자 2, 배신자) 중 3장을 나눠 갖고 1장은 남는다. 모두 숨긴 채 시작하고 첫 순서는 무작위다.
 *   - 보안관 카드가 남으면(무법자 2 + 배신자) 배신자가 보안관과 똑같은 역할을 한다.
 *   - 3바퀴를 돌고 4바퀴가 시작될 때 역할을 모두 공개한다.
 *   - 공개 전에 보안관(역할을 대신하는 배신자 포함)이 죽으면 승자 없이 끝난다.
 *   - 공개 후 보안관 + 무법자 2명: 보안관은 생명력 +1, 감옥에 갇히지 않는다. 승패는 원작과 같다.
 *   - 공개 후 보안관 + 무법자 + 배신자: 보안관에게 혜택이 없다. 보안관이 가장 먼저 죽으면 승자 없이 끝나고,
 *     1대1에서 죽으면 남은 사람이 이긴다.
 *
 * [서버가 알아서 하는 것] 술통·럭키 듀크·블랙 잭 판정, 죽을 피해를 받을 때 맥주(와 시드 케첨의 회복).
 * [시간] 내 차례 90초(조작할 때마다 다시), 대응 30초. 넘기면 서버가 대신 진행한다.
 */

const crypto = require('crypto');
const { createSafeTimeout, uniqueName } = require('./room-helpers');
const { cleanNickname } = require('./protocol');
const { createCoverPause } = require('./cover-pause');
const { CARDS, CHARACTERS, ROLES, ROLES_BY_COUNT, buildDeck } = require('./bang-cards');

const MIN_PLAYERS = 2;
const MAX_PLAYERS = 7;
const ROOM_CAPACITY = 10; // 뛰는 7명 + 구경 자리
const REVEAL_ROUND = 4;   // 3명: 이 바퀴가 시작될 때 역할 공개
const SUIT_MARK = { S: '♠', H: '♥', D: '♦', C: '♣' };

const cardLabel = (card) => `${CARDS[card.key].name}(${SUIT_MARK[card.suit]}${card.rank})`;
const discardable = (card) => card.key !== 'dynamite';
const isHeart = (card) => card.suit === 'H';
const isExplosion = (card) => card.suit === 'S' && Number(card.rank) >= 2 && Number(card.rank) <= 9;

function createBangRoom(options) {
  const opts = options || {};
  const notify = opts.onChange || (() => {});
  const onAction = opts.onAction || (() => {});
  const act = (who, what) => { try { onAction(who, what); } catch { /* 로그 실패는 무시 */ } };
  const random = opts.random || Math.random;
  const turnTimeoutMs = Number.isFinite(opts.turnTimeoutMs) ? opts.turnTimeoutMs : 90000;
  const respondTimeoutMs = Number.isFinite(opts.respondTimeoutMs) ? opts.respondTimeoutMs : 30000;
  const disconnectGraceMs = Number.isFinite(opts.disconnectGraceMs) ? opts.disconnectGraceMs : 45000;
  const rouletteMs = Number.isFinite(opts.rouletteMs) ? opts.rouletteMs : 5000; // 화면이 순서 룰렛을 돌려 보여 주는 시간. 그동안 첫 차례의 제한시간은 흐르지 않는다.
  const safeTimeout = createSafeTimeout('뱅');

  const players = []; // { id, token, nickname, connected, ready }
  const history = [];
  let phase = 'lobby'; // lobby | playing | result
  let seats = [];      // { id, nickname, role, character, hp, maxHp, hand[], equip[], alive, left, shown(역할 공개) }
  let deck = [];       // 맨 뒤가 맨 위
  let discard = [];    // 맨 뒤가 맨 위
  let turn = 0;
  let startIndex = 0;
  let roulette = null;     // 이번 판 순서를 정한 룰렛 { seq, startedAt, durationMs, firstId, order[] }
  let rouletteSeq = 0;
  let rouletteEndsAt = 0;
  let lastFirstId = null;  // 직전 판의 첫 순서. 이번 판 첫 순서가 되지 못한다.
  let lastFlip = null;     // 가장 최근에 펼친 판정 { seq, id, nickname, what, cards[], chosen, ok }. 모두에게 보여 준다.
  let flipSeq = 0;
  let round = 1;
  let stage = 'play';  // play | discard (남의 응답을 기다릴 때는 pending이 있다)
  let bangUsed = false;
  // 누군가의 선택을 기다리는 중:
  //   { kind: 'respond', playerId, type: 'bang'|'gatling'|'indians'|'duel', sourceId, need, queue[], starterId }
  //   { kind: 'store', playerId, cards[], queue[] }
  //   { kind: 'draw', playerId, who: 'jesse'|'pedro'|'kit', cards[] }
  let pending = null;
  let lawmanId = null;  // 보안관 역할을 하는 사람(3명에서 보안관 카드가 남으면 배신자)
  let revealed = false; // 3명: 역할을 공개했는가. 4명 이상은 처음부터 true(보안관 공개)
  let result = null;    // { winners: [닉네임], message }
  const dropTimers = new Map();

  const makeId = () => crypto.randomBytes(8).toString('hex');
  const makeToken = () => crypto.randomBytes(18).toString('hex');
  const note = (text) => { history.push({ text, timestamp: Date.now() }); if (history.length > 60) history.shift(); };
  const find = (id) => players.find((p) => p.id === id);
  const seatOf = (id) => seats.find((s) => s.id === id);
  const alive = () => seats.filter((s) => s.alive);
  const turnSeat = () => (phase === 'playing' ? seats[turn] || null : null);
  const inGame = (id) => { const s = seatOf(id); return phase === 'playing' && !!s && !s.left; };
  const pick = (n) => Math.min(n - 1, Math.floor(random() * n));
  const three = () => seats.length === 3;
  const duel = () => seats.length === 2; // 2명: 역할 없이 능력 카드만 받고 끝까지 싸운다

  function shuffled(list) {
    const out = list.slice();
    for (let i = out.length - 1; i > 0; i -= 1) {
      const j = pick(i + 1);
      [out[i], out[j]] = [out[j], out[i]];
    }
    return out;
  }

  /** 지금 누구의 선택을 기다리는가. */
  const waitingId = () => {
    if (phase !== 'playing') return null;
    if (pending) return pending.playerId;
    const s = turnSeat();
    return s ? s.id : null;
  };

  const pause = createCoverPause({
    setTimer: safeTimeout, clearTimer: clearTimeout, unref: true, maxPauseMs: opts.maxCoverPauseMs,
    isWaitingOn: (id) => waitingId() === id && !!find(id) && find(id).connected,
    onExpire: () => changed(),
  });
  const clock = pause.timer;

  function changed() {
    const turned = pause.sync();
    if (turned && turned.paused) act(turned.paused.map((id) => (find(id) || {}).nickname).join(', '), '화면 가림 - 제한시간 멈춤');
    else if (turned) act('진행', `제한시간 다시 흐름 (${Math.round(turned.resumedAfterMs / 1000)}초 멈춤)`);
    notify();
  }

  const uniqueNickname = (value, exceptId) => uniqueName(new Set(players.filter((p) => p.id !== exceptId).map((p) => p.nickname)), value, makeId);

  // ───────────────────────────── 카드 ─────────────────────────────

  function drawCard() {
    if (!deck.length) {
      if (discard.length <= 1) return null;
      const top = discard.pop();
      deck = shuffled(discard);
      discard = [top];
      note('카드가 떨어져 버린 카드를 섞었습니다.');
    }
    return deck.pop() || null;
  }

  function drawTo(seat, count) {
    for (let i = 0; i < count; i += 1) {
      const card = drawCard();
      if (card) seat.hand.push(card);
    }
  }

  function takeFromHand(seat, cardId) {
    const index = seat.hand.findIndex((c) => c.id === cardId);
    return index < 0 ? null : seat.hand.splice(index, 1)[0];
  }

  const equipped = (seat, key) => seat.equip.find((c) => c.key === key);

  function takeEquip(seat, cardId) {
    const index = seat.equip.findIndex((c) => c.id === cardId);
    return index < 0 ? null : seat.equip.splice(index, 1)[0];
  }

  /** 카드를 펼쳐 판정한다. good(카드)이 참이면 유리한 결과. 럭키 듀크는 2장 중 유리한 것을 쓴다. */
  function check(seat, what, good) {
    const flipped = [];
    for (let i = 0; i < (seat.character === 'lucky' ? 2 : 1); i += 1) {
      const card = drawCard();
      if (card) { flipped.push(card); discard.push(card); }
    }
    if (!flipped.length) return false;
    const chosen = flipped.find(good) || flipped[0];
    const ok = good(chosen);
    flipSeq += 1;
    lastFlip = { seq: flipSeq, id: seat.id, nickname: seat.nickname, what, cards: flipped.map(cardView), chosen: flipped.indexOf(chosen), ok };
    note(`${seat.nickname}님의 ${what} 판정: ${flipped.map(cardLabel).join(', ')} → ${ok ? '성공' : '실패'}`);
    return ok;
  }

  /** 판정할 사람이 덱을 눌러 직접 카드를 펼치게 기다린다. 펼친 결과로 then(성공 여부)이 이어진다. */
  function askFlip(seat, what, good, then, extra) {
    pending = { kind: 'flip', playerId: seat.id, what, good, then, ...extra };
  }

  function doFlip(seat) {
    const p = pending;
    pending = null;
    p.then(check(seat, p.what, p.good));
  }

  // ───────────────────────────── 거리 ─────────────────────────────

  function distance(from, to) {
    if (from === to) return 0;
    const ring = alive();
    const a = ring.indexOf(from);
    const b = ring.indexOf(to);
    if (a < 0 || b < 0) return null;
    const gap = Math.abs(a - b);
    let d = Math.min(gap, ring.length - gap);
    if (equipped(to, 'mustang')) d += 1;
    if (to.character === 'paul') d += 1;
    if (equipped(from, 'scope')) d -= 1;
    if (from.character === 'rose') d -= 1;
    return Math.max(1, d);
  }

  const weaponRange = (seat) => seat.equip.reduce((range, c) => CARDS[c.key].weapon || range, 1);
  const unlimitedBang = (seat) => seat.character === 'willy' || !!equipped(seat, 'volcanic');
  const actsAsBang = (seat, card) => card.key === 'bang' || (seat.character === 'janet' && card.key === 'missed');
  const actsAsMissed = (seat, card) => card.key === 'missed' || (seat.character === 'janet' && card.key === 'bang');

  /** 감옥에 갇히지 않는 보안관인가. 3명이면 공개 후 무법자가 2명일 때만. */
  function jailImmune(seat) {
    if (!revealed || seat.id !== lawmanId) return false;
    return !three() || twoOutlaws();
  }
  const twoOutlaws = () => seats.filter((s) => s.role === 'outlaw').length === 2;

  /**
   * 내 차례에 이 카드를 어떻게 쓸 수 있는가.
   * @returns { use: 'self' } 대상 없이 · { use: 'target', targets } 대상 고르기 · { use: null, why }
   */
  function usage(seat, card) {
    const others = alive().filter((s) => s !== seat);
    const aim = (list, why) => (list.length ? { use: 'target', targets: list.map((s) => s.id) } : { use: null, why });
    const key = card.key;
    if (actsAsBang(seat, card)) {
      if (bangUsed && !unlimitedBang(seat)) return { use: null, why: '뱅!은 한 차례에 한 번만 쓸 수 있습니다.' };
      return aim(others.filter((s) => distance(seat, s) <= weaponRange(seat)), '사정거리 안에 아무도 없습니다.');
    }
    if (key === 'missed') return { use: null, why: '빗나감!은 총에 맞을 때 씁니다.' };
    if (key === 'beer') {
      return seat.hp < seat.maxHp ? { use: 'self' } : { use: null, why: '생명력이 가득합니다.' };
    }
    if (key === 'panic') return aim(others.filter((s) => distance(seat, s) <= 1 && s.hand.length > 0), '거리 1에 손패가 있는 사람이 없습니다.');
    if (key === 'catbalou') return aim(others.filter((s) => s.equip.some(discardable)), '버리게 할 장비를 가진 사람이 없습니다.');
    if (key === 'duel') return aim(others, '상대가 없습니다.');
    if (key === 'jail') return aim(others.filter((s) => !jailImmune(s) && !equipped(s, 'jail')), '감옥에 보낼 수 있는 사람이 없습니다.');
    if (CARDS[key].equip && equipped(seat, key)) return { use: null, why: '같은 카드가 이미 앞에 있습니다.' };
    return { use: 'self' };
  }

  // ───────────────────────────── 시간 ─────────────────────────────

  function arm() {
    clock.clear();
    const id = waitingId();
    if (!id) return;
    const ms = pending && pending.kind !== 'draw' ? respondTimeoutMs : turnTimeoutMs;
    // 룰렛이 도는 동안은 첫 차례의 시간이 흐르지 않는다.
    if (ms > 0) clock.start(() => timeout(id), ms + Math.max(0, rouletteEndsAt - Date.now()));
  }

  function timeout(id) {
    if (waitingId() !== id) return;
    const seat = seatOf(id);
    note(`${seat.nickname}님의 시간이 지나 대신 진행합니다.`);
    act(seat.nickname, '시간 초과 - 자동 진행');
    if (pending && pending.kind === 'flip') doFlip(seat);
    else if (pending && pending.kind === 'respond') doRespond(seat, null);
    else if (pending && pending.kind === 'store') doStorePick(seat, pending.cards[0].id);
    else if (pending && pending.kind === 'draw') doDrawChoice(seat, pending.who === 'kit' ? pending.cards[0].id : 'deck');
    else {
      while (seat.hand.length > seat.hp) discard.push(seat.hand.splice(pick(seat.hand.length), 1)[0]);
      nextTurn();
    }
    done();
  }

  /** 조작 하나가 끝난 뒤: 수지 라파예트, 다음 제한시간, 알림. */
  function done() {
    if (phase === 'playing' && !pending) {
      for (const s of alive()) if (s.character === 'suzy' && !s.hand.length) drawTo(s, 1);
    }
    arm();
    changed();
  }

  // ───────────────────────────── 차례 ─────────────────────────────

  function reveal() {
    revealed = true;
    for (const s of seats) s.shown = true;
    const lawman = seatOf(lawmanId);
    note(`역할 공개! ${seats.map((s) => `${s.nickname}: ${ROLES[s.role].name}`).join(' · ')}`);
    if (twoOutlaws()) {
      if (lawman.alive) {
        lawman.maxHp += 1;
        lawman.hp += 1;
        const jail = equipped(lawman, 'jail');
        if (jail) discard.push(takeEquip(lawman, jail.id));
        const stand = lawman.role === 'renegade' ? '배신자가 보안관 역할을 합니다. ' : '';
        note(`${stand}${lawman.nickname}님은 생명력이 1 늘고 감옥에 갇히지 않습니다.`);
      }
    } else {
      note('무법자와 배신자는 서로 상대를 먼저 없애야 합니다. 보안관이 가장 먼저 죽으면 승자 없이 끝납니다.');
    }
    act('진행', '역할 공개');
  }

  function nextTurn() {
    if (phase !== 'playing') return;
    pending = null;
    let index = turn;
    for (let step = 0; step < seats.length; step += 1) {
      index = (index + 1) % seats.length;
      if (index === startIndex) {
        round += 1;
        if (three() && !revealed && round >= REVEAL_ROUND) reveal();
      }
      if (seats[index].alive) break;
    }
    turn = index;
    beginTurn();
  }

  function beginTurn() {
    const seat = seats[turn];
    stage = 'play';
    bangUsed = false;
    pending = null;
    stepDynamite(seat);
  }

  /** 차례 시작 1단계: 다이너마이트 판정(차례인 사람이 직접 뽑는다). */
  function stepDynamite(seat) {
    const dynamite = equipped(seat, 'dynamite');
    if (!dynamite) { stepJail(seat); return; }
    askFlip(seat, '다이너마이트', (c) => !isExplosion(c), (ok) => {
      if (ok) {
        const ring = alive();
        const at = ring.indexOf(seat);
        const next = ring.slice(at + 1).concat(ring.slice(0, at)).find((s) => !equipped(s, 'dynamite'));
        if (next) {
          next.equip.push(takeEquip(seat, dynamite.id));
          note(`다이너마이트가 ${next.nickname}님에게 넘어갔습니다.`);
        }
      } else {
        discard.push(takeEquip(seat, dynamite.id));
        note(`다이너마이트가 터졌습니다! ${seat.nickname}님이 생명력 3을 잃습니다.`);
        damage(seat, 3, null);
        if (phase !== 'playing') return;
        if (!seat.alive) { nextTurn(); return; }
      }
      stepJail(seat);
    });
  }

  /** 차례 시작 2단계: 감옥 탈출 판정, 그다음 카드 뽑기. */
  function stepJail(seat) {
    const jail = equipped(seat, 'jail');
    if (!jail) { drawPhase(seat); return; }
    discard.push(takeEquip(seat, jail.id));
    askFlip(seat, '감옥 탈출', isHeart, (ok) => {
      if (!ok) {
        note(`${seat.nickname}님은 감옥에 갇혀 차례를 건너뜁니다.`);
        nextTurn();
        return;
      }
      drawPhase(seat);
    });
  }

  function drawPhase(seat) {
    if (seat.character === 'kit') {
      const cards = [drawCard(), drawCard(), drawCard()].filter(Boolean);
      if (cards.length === 3) { pending = { kind: 'draw', playerId: seat.id, who: 'kit', cards }; return; }
      seat.hand.push(...cards);
      return;
    }
    const canJesse = seat.character === 'jesse' && alive().some((s) => s !== seat && s.hand.length);
    const canPedro = seat.character === 'pedro' && discard.length > 0;
    if (canJesse || canPedro) {
      pending = { kind: 'draw', playerId: seat.id, who: canJesse ? 'jesse' : 'pedro', cards: [] };
      return;
    }
    drawTo(seat, 1);
    const second = drawCard();
    if (!second) return;
    seat.hand.push(second);
    if (seat.character === 'blackjack' && (second.suit === 'H' || second.suit === 'D')) {
      note(`블랙 잭: 두 번째 카드가 ${cardLabel(second)}라 1장을 더 뽑았습니다.`);
      drawTo(seat, 1);
    }
  }

  function doDrawChoice(seat, choice) {
    const p = pending;
    if (p.who === 'kit') {
      const back = p.cards.find((c) => c.id === choice);
      if (!back) return '도로 놓을 카드를 골라 주세요.';
      seat.hand.push(...p.cards.filter((c) => c !== back));
      deck.push(back);
    } else if (choice === 'deck') {
      drawTo(seat, 2);
    } else if (p.who === 'pedro' && choice === 'discard') {
      const top = discard.pop();
      seat.hand.push(top);
      note(`${seat.nickname}님이 버린 카드에서 ${cardLabel(top)}를 가져왔습니다.`);
      drawTo(seat, 1);
    } else {
      const from = p.who === 'jesse' ? seatOf(choice) : null;
      if (!from || from === seat || !from.alive || !from.hand.length) return '카드를 뽑을 곳을 골라 주세요.';
      seat.hand.push(from.hand.splice(pick(from.hand.length), 1)[0]);
      note(`${seat.nickname}님이 ${from.nickname}님의 손에서 카드를 1장 가져왔습니다.`);
      drawTo(seat, 1);
    }
    pending = null;
    return null;
  }

  // ───────────────────────────── 피해·탈락·승패 ─────────────────────────────

  /** 죽을 피해를 받았을 때 맥주(와 시드 케첨의 능력)로 버틸 수 있으면 자동으로 버틴다. */
  function rescue(seat) {
    const beers = seat.hand.filter((c) => c.key === 'beer');
    const pairs = seat.character === 'sid' ? Math.floor((seat.hand.length - beers.length) / 2) : 0;
    const need = 1 - seat.hp;
    if (beers.length + pairs < need) return;
    for (const beer of beers) {
      if (seat.hp > 0) break;
      discard.push(takeFromHand(seat, beer.id));
      seat.hp += 1;
      note(`${seat.nickname}님이 맥주를 마시고 버텼습니다.`);
    }
    while (seat.hp <= 0) {
      discard.push(...seat.hand.splice(0, 2));
      seat.hp += 1;
      note(`${seat.nickname}님이 카드 2장을 버리고 버텼습니다.`);
    }
  }

  function damage(seat, amount, source) {
    seat.hp -= amount;
    if (seat.hp <= 0) rescue(seat);
    if (seat.hp <= 0) { eliminate(seat, source); return; }
    if (seat.character === 'bart') {
      drawTo(seat, amount);
      note(`${seat.nickname}님이 피해를 입고 카드를 ${amount}장 뽑았습니다.`);
    }
    if (seat.character === 'gringo' && source && source !== seat) {
      for (let i = 0; i < amount && source.hand.length; i += 1) {
        seat.hand.push(source.hand.splice(pick(source.hand.length), 1)[0]);
        note(`${seat.nickname}님이 ${source.nickname}님의 손에서 카드를 1장 가져왔습니다.`);
      }
    }
  }

  function eliminate(seat, source) {
    seat.alive = false;
    seat.hp = 0;
    seat.shown = true;
    note(`${seat.nickname}님이 쓰러졌습니다. 역할은 ${ROLES[seat.role].name}였습니다.`);
    act(seat.nickname, `탈락 (${ROLES[seat.role].name})`);
    const cards = seat.hand.splice(0).concat(seat.equip.splice(0));
    const vulture = alive().find((s) => s.character === 'vulture');
    if (vulture && cards.length) {
      vulture.hand.push(...cards);
      note(`${vulture.nickname}님이 남은 카드 ${cards.length}장을 가져갔습니다.`);
    } else discard.push(...cards);

    const over = verdict(seat);
    if (over) { finish(over); return; }

    if (!source || source === seat || !source.alive) return;
    if (seat.role === 'outlaw') {
      drawTo(source, 3);
      note(`${source.nickname}님이 무법자를 잡아 카드 3장을 받았습니다.`);
    } else if (seat.role === 'deputy' && source.id === lawmanId) {
      discard.push(...source.hand.splice(0), ...source.equip.splice(0));
      note(`보안관 ${source.nickname}님이 부관을 쏴서 카드를 모두 버립니다.`);
    }
  }

  /** dead가 방금 탈락했을 때 게임이 끝나는가. 끝나면 { winners: [seat], message }. */
  function verdict(dead) {
    const left = alive();
    const outlaws = seats.filter((s) => s.role === 'outlaw');
    if (duel()) {
      if (left.length === 1) return { winners: left, message: `마지막까지 살아남은 ${left[0].nickname}님의 승리!` };
      return null;
    }
    if (three()) {
      const lawman = seatOf(lawmanId);
      if (!lawman.alive) {
        if (!revealed) return { winners: [], message: '역할 공개 전에 보안관이 죽었습니다. 승자 없이 끝납니다.' };
        if (outlaws.length === 2) return { winners: outlaws, message: '보안관이 쓰러졌습니다. 무법자의 승리!' };
        if (dead === lawman && left.length === 1) return { winners: left, message: `1대1에서 보안관이 쓰러졌습니다. ${ROLES[left[0].role].name} ${left[0].nickname}님의 승리!` };
        return { winners: [], message: '보안관이 가장 먼저 죽었습니다. 승자 없이 끝납니다.' };
      }
      if (left.length === 1) return { winners: [lawman], message: `마지막까지 살아남은 ${lawman.nickname}님의 승리!` };
      return null;
    }
    if (!seatOf(lawmanId).alive) {
      if (left.length === 1 && left[0].role === 'renegade') return { winners: left, message: `배신자 ${left[0].nickname}님의 승리!` };
      return { winners: outlaws, message: '보안관이 쓰러졌습니다. 무법자의 승리!' };
    }
    if (!left.some((s) => s.role === 'outlaw' || s.role === 'renegade')) {
      return { winners: seats.filter((s) => s.role === 'sheriff' || s.role === 'deputy'), message: '무법자와 배신자가 모두 쓰러졌습니다. 보안관의 승리!' };
    }
    return null;
  }

  function finish({ winners, message }) {
    clock.clear();
    phase = 'result';
    pending = null;
    for (const s of seats) s.shown = true;
    result = { winners: winners.map((s) => s.nickname), message };
    // 뛴 사람은 다음 판도 자동 준비(나간 사람 제외), 안 뛴 사람은 눌러 둔 "다음 판 참가"를 유지한다.
    for (const p of players) p.ready = seatOf(p.id) ? !seatOf(p.id).left : p.ready;
    note(message);
    act('결과', `${message}${winners.length ? ` (${result.winners.join(', ')})` : ''}`);
  }

  // ───────────────────────────── 공격·대응 ─────────────────────────────

  /** 대기 중인 선택이 끝났다. 차례인 사람이 쓰러졌으면 넘긴다. */
  function resume() {
    pending = null;
    if (phase === 'playing' && !seats[turn].alive) nextTurn();
  }

  /** 총·인디언의 다음 대상에게 대응을 묻는다. 술통으로 피하면 건너뛴다. */
  function nextTarget(attack) {
    const source = seatOf(attack.sourceId);
    while (attack.queue.length) {
      const target = seatOf(attack.queue.shift());
      if (!target || !target.alive) continue;
      const need = attack.type === 'bang' && source.character === 'slab' ? 2 : 1;
      defend(attack, target, need, attack.type === 'indians' ? 2 : 0);
      return;
    }
    resume();
  }

  /** 총을 맞는 사람의 방어: 술통·주르도네 판정(그 사람이 직접 뽑는다) → 남은 장수만큼 대응을 묻는다. */
  function defend(attack, target, need, stage) {
    if (stage < 1 && equipped(target, 'barrel')) {
      askFlip(target, '술통', isHeart, (ok) => defend(attack, target, ok ? need - 1 : need, 1), { attack });
      return;
    }
    if (stage < 2 && need > 0 && target.character === 'jourdonnais') {
      askFlip(target, '주르도네', isHeart, (ok) => defend(attack, target, ok ? need - 1 : need, 2), { attack });
      return;
    }
    if (need <= 0) { note(`${target.nickname}님이 총알을 피했습니다.`); nextTarget(attack); return; }
    pending = { kind: 'respond', playerId: target.id, type: attack.type, sourceId: attack.sourceId, need, queue: attack.queue };
  }

  /** cardId가 null이면 맞는다. */
  function doRespond(seat, cardId) {
    const p = pending;
    const wantsMissed = p.type === 'bang' || p.type === 'gatling';
    const other = seatOf(p.sourceId);
    if (cardId !== null) {
      const card = seat.hand.find((c) => c.id === cardId);
      if (!card || !(wantsMissed ? actsAsMissed(seat, card) : actsAsBang(seat, card))) return `${wantsMissed ? '빗나감!' : '뱅!'} 카드를 골라 주세요.`;
      discard.push(takeFromHand(seat, cardId));
      note(`${seat.nickname}님이 ${cardLabel(card)}를 냈습니다.`);
      if (p.type === 'duel') {
        pending = { ...p, playerId: other.id, sourceId: seat.id };
      } else if (p.need > 1) {
        pending = { ...p, need: p.need - 1 };
      } else nextTarget(p);
      return null;
    }
    note(`${seat.nickname}님이 생명력 1을 잃었습니다.`);
    // 내가 건 결투에서 내가 지면 상대가 나를 공격한 것으로 치지 않는다(현상금·엘 그링고 없음).
    const attacker = p.type === 'duel' && p.starterId === seat.id ? null : other;
    pending = null;
    damage(seat, 1, attacker);
    if (phase !== 'playing') return null;
    if (p.type === 'duel') resume();
    else nextTarget(p);
    return null;
  }

  function doStorePick(seat, cardId) {
    const p = pending;
    const index = p.cards.findIndex((c) => c.id === cardId);
    if (index < 0) return '가져갈 카드를 골라 주세요.';
    const [card] = p.cards.splice(index, 1);
    seat.hand.push(card);
    note(`${seat.nickname}님이 잡화점에서 ${cardLabel(card)}를 가져갔습니다.`);
    nextShopper(p);
    return null;
  }

  function nextShopper(store) {
    while (store.queue.length && store.cards.length) {
      const next = seatOf(store.queue.shift());
      if (next && next.alive) { pending = { ...store, playerId: next.id }; return; }
    }
    discard.push(...store.cards);
    resume();
  }

  // ───────────────────────────── 카드 쓰기 ─────────────────────────────

  /** 살아 있는 다른 사람들(내 다음 사람부터 차례 순). */
  function othersFrom(seat) {
    const ring = alive();
    const at = ring.indexOf(seat);
    return ring.slice(at + 1).concat(ring.slice(0, at));
  }

  function doPlay(seat, card, target, wanted) {
    takeFromHand(seat, card.id);
    const key = actsAsBang(seat, card) ? 'bang' : card.key;
    note(`${seat.nickname}님이 ${cardLabel(card)}를 ${target ? `${target.nickname}님에게 ` : ''}썼습니다.`);
    act(seat.nickname, `${CARDS[card.key].name}${target ? ` → ${target.nickname}` : ''}`);

    if (CARDS[card.key].equip) {
      if (card.key === 'jail') { target.equip.push(card); return; }
      if (CARDS[card.key].weapon) {
        const old = seat.equip.find((c) => CARDS[c.key].weapon);
        if (old) discard.push(takeEquip(seat, old.id));
      }
      seat.equip.push(card);
      return;
    }
    discard.push(card);
    if (key === 'bang') {
      bangUsed = true;
      nextTarget({ type: 'bang', sourceId: seat.id, queue: [target.id] });
    } else if (key === 'gatling' || key === 'indians') {
      nextTarget({ type: key, sourceId: seat.id, queue: othersFrom(seat).map((s) => s.id) });
    } else if (key === 'duel') {
      pending = { kind: 'respond', playerId: target.id, type: 'duel', sourceId: seat.id, starterId: seat.id, need: 1, queue: [] };
    } else if (key === 'beer') {
      seat.hp = Math.min(seat.maxHp, seat.hp + 1);
    } else if (key === 'saloon') {
      for (const s of alive()) s.hp = Math.min(s.maxHp, s.hp + 1);
    } else if (key === 'stagecoach') {
      drawTo(seat, 2);
    } else if (key === 'wellsfargo') {
      drawTo(seat, 3);
    } else if (key === 'store') {
      const cards = alive().map(() => drawCard()).filter(Boolean);
      nextShopper({ kind: 'store', cards, queue: [seat.id, ...othersFrom(seat).map((s) => s.id)] });
    } else if (key === 'panic' || key === 'catbalou') {
      // 강탈!은 손패만, 캣 벌루는 앞에 놓인 장비만 건드린다. 돌아가는 다이너마이트는 둘 다 못 건드린다.
      if (key === 'panic') {
        const taken = target.hand.splice(pick(target.hand.length), 1)[0];
        seat.hand.push(taken);
        note(`${seat.nickname}님이 ${target.nickname}님의 손의 카드 1장을 가져왔습니다.`);
      } else {
        const taken = takeEquip(target, wanted);
        discard.push(taken);
        note(`${target.nickname}님이 ${cardLabel(taken)}를 버렸습니다.`);
      }
    }
  }

  // ───────────────────────────── 조작 ─────────────────────────────

  /** 내 차례에 직접 하는 조작인지 확인한다. */
  function myTurn(id) {
    if (phase !== 'playing') return { error: '진행 중인 게임이 없습니다.' };
    const seat = turnSeat();
    if (!seat || seat.id !== id) return { error: '내 차례가 아닙니다.' };
    if (pending) return { error: '다른 선택을 기다리는 중입니다.' };
    return { seat };
  }

  function play(id, cardId, targetId, wanted) {
    const { seat, error } = myTurn(id);
    if (error) return error;
    if (stage !== 'play') return '카드를 버리는 중입니다.';
    const card = seat.hand.find((c) => c.id === cardId);
    if (!card) return '손에 없는 카드입니다.';
    const how = usage(seat, card);
    if (!how.use) return how.why;
    let target = null;
    if (how.use === 'target') {
      if (!how.targets.includes(targetId)) return '대상을 골라 주세요.';
      target = seatOf(targetId);
      if (card.key === 'panic' || card.key === 'catbalou') {
        if (card.key === 'panic' && wanted !== undefined && wanted !== null && wanted !== 'hand') return '강탈!은 손패만 가져올 수 있습니다. 장비는 가져올 수 없습니다.';
        if (card.key === 'panic') {
          if (!target.hand.length) return '가져올 손패가 없습니다.';
        } else if (!target.equip.some((c) => c.id === wanted && discardable(c))) {
          return '캣 벌루는 앞에 놓인 장비(다이너마이트 제외)만 버리게 할 수 있습니다.';
        }
      }
    }
    doPlay(seat, card, target, wanted);
    done();
    return null;
  }

  function respond(id, cardId) {
    if (phase !== 'playing' || !pending || pending.kind !== 'respond' || pending.playerId !== id) return '지금은 대응할 것이 없습니다.';
    const problem = doRespond(seatOf(id), cardId || null);
    if (problem) return problem;
    done();
    return null;
  }

  /** 판정할 차례인 사람이 덱을 눌러 카드를 직접 펼친다(술통·감옥·다이너마이트·주르도네). */
  function flip(id) {
    if (phase !== 'playing' || !pending || pending.kind !== 'flip' || pending.playerId !== id) return '지금은 펼칠 카드가 없습니다.';
    doFlip(seatOf(id));
    done();
    return null;
  }

  function choose(id, choice) {
    if (phase !== 'playing' || !pending || pending.kind === 'respond' || pending.kind === 'flip' || pending.playerId !== id) return '지금은 고를 것이 없습니다.';
    const problem = pending.kind === 'store' ? doStorePick(seatOf(id), choice) : doDrawChoice(seatOf(id), choice);
    if (problem) return problem;
    done();
    return null;
  }

  function endTurn(id) {
    const { seat, error } = myTurn(id);
    if (error) return error;
    if (seat.hand.length > seat.hp) {
      if (stage === 'discard') return `카드를 ${seat.hand.length - seat.hp}장 더 버려 주세요.`;
      stage = 'discard';
    } else nextTurn();
    done();
    return null;
  }

  function discardCard(id, cardId) {
    const { seat, error } = myTurn(id);
    if (error) return error;
    if (stage !== 'discard') return '차례를 마칠 때 버릴 수 있습니다.';
    const card = takeFromHand(seat, cardId);
    if (!card) return '손에 없는 카드입니다.';
    discard.push(card);
    if (seat.hand.length <= seat.hp) nextTurn();
    done();
    return null;
  }

  /** 시드 케첨: 카드 2장을 버리고 생명력 1 회복. */
  function heal(id, cardIds) {
    const { seat, error } = myTurn(id);
    if (error) return error;
    if (seat.character !== 'sid') return '이 능력은 시드 케첨만 쓸 수 있습니다.';
    if (seat.hp >= seat.maxHp) return '생명력이 가득합니다.';
    if (!Array.isArray(cardIds) || new Set(cardIds).size !== 2 || !cardIds.every((c) => seat.hand.some((h) => h.id === c))) return '버릴 카드 2장을 골라 주세요.';
    for (const c of cardIds) discard.push(takeFromHand(seat, c));
    seat.hp += 1;
    note(`${seat.nickname}님이 카드 2장을 버리고 생명력을 회복했습니다.`);
    if (stage === 'discard' && seat.hand.length <= seat.hp) nextTurn();
    done();
    return null;
  }

  // ───────────────────────────── 참가 ─────────────────────────────

  const cancelDrop = (id) => { const timer = dropTimers.get(id); if (timer) clearTimeout(timer); dropTimers.delete(id); };

  function removeFromGame(player, why) {
    const seat = seatOf(player.id);
    if (phase !== 'playing' || !seat || seat.left) return;
    seat.left = true;
    note(`${player.nickname}님이 ${why} 게임에서 빠졌습니다.`);
    act(player.nickname, `게임에서 빠짐 (${why})`);
    if (!seat.alive) return;
    const wasTurn = turnSeat() === seat;
    const waited = pending && pending.playerId === seat.id ? pending : null;
    eliminate(seat, null);
    if (phase !== 'playing') return;
    if (wasTurn) {
      if (pending && pending.cards) discard.push(...pending.cards);
      nextTurn();
    } else if (waited) {
      pending = null;
      if (waited.kind === 'flip') { if (waited.attack) nextTarget(waited.attack); else nextTurn(); }
      else if (waited.kind === 'store') nextShopper(waited);
      else if (waited.type === 'duel') resume();
      else nextTarget(waited);
    } else if (pending && pending.type === 'duel' && pending.sourceId === seat.id) {
      resume(); // 결투 상대가 나갔으면 결투는 없던 일이 된다
    } else return; // 다른 사람을 기다리던 중이면 그 제한시간을 그대로 둔다
    arm();
  }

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
    players.length = 0; history.length = 0; seats = []; deck = []; discard = [];
    phase = 'lobby'; pending = null; result = null; lawmanId = null; revealed = false;
    roulette = null; lastFirstId = null; rouletteEndsAt = 0; lastFlip = null;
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
    if (inGame(id) && seatOf(id).alive) {
      note(`${player.nickname}님의 연결이 끊겼습니다. ${Math.max(1, Math.round(disconnectGraceMs / 1000))}초 안에 돌아오지 않으면 게임에서 빠집니다.`);
    }
    if (!players.some((p) => p.connected)) { resetRoom(); changed(); return; }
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
    changed();
  }

  function setCovered(id, covered) {
    if (!find(id)) return;
    pause.set(id, covered === true);
    changed();
  }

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
    if (going.length < MIN_PLAYERS) return `뱅!은 ${MIN_PLAYERS}명부터 할 수 있습니다.`;
    if (going.length > MAX_PLAYERS) return `뱅!은 ${MAX_PLAYERS}명까지 할 수 있습니다. 준비한 사람을 ${MAX_PLAYERS}명 이하로 맞춰 주세요.`;
    const count = going.length;
    const roles = count === 2 ? ['duelist', 'duelist'] : shuffled(ROLES_BY_COUNT[count]).slice(0, count);
    const characters = shuffled(Object.keys(CHARACTERS));
    deck = shuffled(buildDeck());
    discard = [];
    seats = going.map((p, i) => {
      const hp = CHARACTERS[characters[i]].hp;
      return { id: p.id, nickname: p.nickname, role: roles[i], character: characters[i], hp, maxHp: hp, hand: [], equip: [], alive: true, left: false, shown: false };
    });
    // 첫 순서는 룰렛(무작위)으로 정한다. 직전 판의 첫 순서였던 사람은 이번 판 첫 순서가 되지 못한다(그 사람이 이번 판에 안 뛰면 상관없다).
    const eligible = seats.map((s, i) => i).filter((i) => seats[i].id !== lastFirstId);
    const first = (eligible.length ? eligible : seats.map((s, i) => i))[pick(eligible.length || count)];
    // 4명 이상은 보안관이 먼저 시작하므로, 룰렛으로 뽑힌 사람이 보안관이 되도록 역할을 맞바꾼다.
    if (count > 3) {
      const at = seats.findIndex((s) => s.role === 'sheriff');
      [seats[first].role, seats[at].role] = [seats[at].role, seats[first].role];
    }
    const lawman = count === 2 ? null : seats.find((s) => s.role === 'sheriff') || seats.find((s) => s.role === 'renegade');
    lawmanId = lawman ? lawman.id : null;
    revealed = count !== 3;
    if (count === 2) for (const s of seats) s.shown = true;
    else if (revealed) {
      lawman.shown = true;
      lawman.hp += 1;
      lawman.maxHp += 1;
    }
    for (const s of seats) drawTo(s, s.hp);
    startIndex = first;
    turn = startIndex;
    lastFirstId = seats[first].id;
    rouletteSeq += 1;
    rouletteEndsAt = rouletteMs > 0 ? Date.now() + rouletteMs : 0;
    roulette = rouletteMs > 0
      ? { seq: rouletteSeq, startedAt: Date.now(), durationMs: rouletteMs, firstId: seats[first].id, order: seats.map((s, i) => seats[(first + i) % count]).map((s) => ({ id: s.id, nickname: s.nickname })) }
      : null;
    round = 1;
    result = null;
    phase = 'playing';
    for (const p of players) p.ready = false;
    history.length = 0;
    note(`${count}명이 게임을 시작합니다. 룰렛으로 순서를 정했습니다: ${seats.map((s, i) => seats[(first + i) % count]).map((s, i) => `${i + 1}번 ${s.nickname}`).join(', ')}`);
    note(`${seats[turn].nickname}님부터입니다.`);
    if (count === 2) note('2명은 역할 없이 능력 카드만 받고 겨룹니다. 먼저 쓰러지는 쪽이 집니다.');
    if (count === 3) note(`역할은 ${REVEAL_ROUND}바퀴째가 시작될 때 공개합니다. 그전에 보안관이 죽으면 승자 없이 끝납니다.`);
    act(starter.nickname, `게임 시작 (${count}명: ${seats.map((s) => s.nickname).join(', ')})`);
    beginTurn();
    done();
    return null;
  }

  // ───────────────────────────── 상태 ─────────────────────────────

  const cardView = (c) => ({ id: c.id, key: c.key, name: CARDS[c.key].name, icon: CARDS[c.key].icon, text: CARDS[c.key].text, suit: SUIT_MARK[c.suit], rank: c.rank });

  /** 나에게 필요한 선택. 남의 손패·펼친 카드는 넣지 않는다. */
  function choiceFor(seat) {
    if (!pending || !seat || pending.playerId !== seat.id) return null;
    if (pending.kind === 'respond') {
      const wantsMissed = pending.type === 'bang' || pending.type === 'gatling';
      return {
        kind: 'respond', type: pending.type, need: pending.need, wants: wantsMissed ? '빗나감!' : '뱅!',
        cards: seat.hand.filter((c) => (wantsMissed ? actsAsMissed(seat, c) : actsAsBang(seat, c))).map((c) => c.id),
      };
    }
    if (pending.kind === 'store') return { kind: 'store', cards: pending.cards.map(cardView) };
    if (pending.kind === 'flip') return { kind: 'flip', what: pending.what, count: seat.character === 'lucky' ? 2 : 1 };
    return {
      kind: 'draw', who: pending.who,
      cards: pending.cards.map(cardView),
      discardTop: pending.who === 'pedro' ? cardView(discard[discard.length - 1]) : null,
      from: pending.who === 'jesse' ? alive().filter((s) => s !== seat && s.hand.length).map((s) => ({ id: s.id, nickname: s.nickname })) : [],
    };
  }

  function stateFor(id) {
    const me = find(id);
    const mySeat = me && phase !== 'lobby' ? seatOf(me.id) : null;
    const current = turnSeat();
    const acting = !!mySeat && !!current && current === mySeat && !pending;
    const readyCount = readyPlayers().length;
    const waiting = waitingId();
    return {
      type: 'bangState',
      phase,
      serverTime: Date.now(),
      flip: phase === 'playing' ? lastFlip : null, // 방금 펼친 판정 카드(모두에게 보여 준다)
      roulette: phase === 'playing' ? roulette : null, // 이번 판 순서를 정한 룰렛(화면이 돌려 보여 준다)
      // 다음 판 첫 순서에서 빠질 사람. 그 사람이 준비하지 않았으면(다음 판에 안 뛰면) 제한이 없으니 알리지 않는다.
      previousFirst: lastFirstId && find(lastFirstId) && find(lastFirstId).ready ? { id: lastFirstId, nickname: find(lastFirstId).nickname } : null,
      round,
      revealRound: phase === 'playing' && !revealed ? REVEAL_ROUND : null,
      turnId: current ? current.id : null,
      waitingId: waiting,
      waiting: pending ? { kind: pending.kind, what: pending.what || null, type: pending.type || null, sourceId: pending.sourceId || null, storeCards: pending.kind === 'store' ? pending.cards.map(cardView) : null } : null,
      turnEndsAt: phase === 'playing' ? clock.endsAt() : null,
      paused: pause.pausedAt() !== null,
      pausedAt: pause.pausedAt(),
      deckCount: deck.length,
      discardTop: discard.length ? cardView(discard[discard.length - 1]) : null,
      seats: seats.map((s) => ({
        id: s.id,
        nickname: s.nickname,
        character: { name: CHARACTERS[s.character].name, text: CHARACTERS[s.character].text },
        hp: s.hp,
        maxHp: s.maxHp,
        handCount: s.hand.length,
        equip: s.equip.map(cardView),
        alive: s.alive,
        left: s.left,
        role: s.shown || s === mySeat ? s.role : null,
        roleName: s.shown || s === mySeat ? ROLES[s.role].name : null,
        rolePublic: s.shown,
        distance: mySeat && mySeat.alive && s.alive && s !== mySeat ? distance(mySeat, s) : null,
      })),
      minPlayers: MIN_PLAYERS,
      maxPlayers: MAX_PLAYERS,
      readyCount,
      canStart: !!me && phase !== 'playing' && readyCount >= MIN_PLAYERS && readyCount <= MAX_PLAYERS,
      result,
      history: history.slice(-20),
      you: me ? {
        id: me.id,
        ready: me.ready,
        inGame: inGame(me.id),
        alive: !!(mySeat && mySeat.alive),
        role: mySeat ? { key: mySeat.role, name: ROLES[mySeat.role].name, goal: roleGoal(mySeat) } : null,
        range: mySeat ? weaponRange(mySeat) : null,
        hand: mySeat ? mySeat.hand.map((c) => {
          const how = acting && stage === 'play' ? usage(mySeat, c) : { use: null, why: '' };
          return { ...cardView(c), use: how.use, targets: how.targets || [], why: how.why || '' };
        }) : [],
        myTurn: acting,
        stage: acting ? stage : null,
        mustDiscard: acting && stage === 'discard' ? mySeat.hand.length - mySeat.hp : 0,
        canHeal: acting && mySeat.character === 'sid' && mySeat.hp < mySeat.maxHp && mySeat.hand.length >= 2,
        choice: phase === 'playing' ? choiceFor(mySeat) : null,
      } : null,
      players: players.filter((p) => p.connected || inGame(p.id)).map((p) => ({
        id: p.id, nickname: p.nickname, connected: p.connected, ready: p.ready, inGame: inGame(p.id),
      })),
    };
  }

  function roleGoal(seat) {
    if (duel()) return ROLES.duelist.goal;
    if (!three()) return ROLES[seat.role].goal;
    if (!revealed) {
      // 배신자에게는 보안관 카드가 남았든 아니든 같은 글을 보인다(글이 다르면 남은 카드를 알게 된다).
      const stand = seat.role === 'renegade' ? ' 보안관 카드가 남았다면 당신이 보안관 역할을 합니다.' : '';
      return `${REVEAL_ROUND}바퀴째에 역할이 공개됩니다. 그전에 보안관이 죽으면 승자가 없습니다.${stand}`;
    }
    if (twoOutlaws()) return seat.id === lawmanId ? '당신이 보안관입니다. 무법자 두 명을 모두 없애면 승리합니다.' : '보안관을 없애면 승리합니다.';
    if (seat.role === 'sheriff') return '무법자와 배신자를 모두 없애면 승리합니다.';
    return `${seat.role === 'outlaw' ? '배신자' : '무법자'}를 먼저 없앤 뒤 1대1에서 보안관을 이기면 승리합니다.`;
  }

  function dispose() {
    for (const timer of dropTimers.values()) clearTimeout(timer);
    dropTimers.clear();
    pause.dispose();
  }

  return {
    join, disconnect, leave, setCovered, setReady, begin, play, respond, flip, choose, endTurn, discard: discardCard, heal, rosterList, stateFor, dispose,
    // 테스트용. 서버는 쓰지 않는다.
    _debug: () => ({ players, seats, phase, turn, round, pending, deck, discard, revealed, lawmanId, stage, result }),
    status: () => ({ phase, playerCount: players.filter((p) => p.connected).length }),
  };
}

module.exports = { createBangRoom, MIN_PLAYERS, MAX_PLAYERS, REVEAL_ROUND };
