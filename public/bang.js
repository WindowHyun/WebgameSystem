/**
 * 뱅! 화면. 규칙과 판정은 전부 서버(web/bang-room.js)가 한다 - 이 화면은 받은 상태를 그리고, 고른 카드·대상을
 * 서버에 전할 뿐이다. 어떤 카드를 누구에게 쓸 수 있는지도 서버가 상태에 담아 준다.
 */
(function () {
  'use strict';

  var NAME_KEY = 'game-portal-nickname';
  var TOKEN_KEY = 'bang-game-token';
  var nickname = sessionStorage.getItem(NAME_KEY);
  if (!nickname) { location.href = '/'; return; }

  var state = null;
  var picked = null;      // 손에서 고른 카드 id
  var aimed = null;       // 강탈·캣 벌루의 대상(어느 카드를 가져올지 고르는 중)
  var healing = null;     // 시드 케첨: 버리려고 고른 카드 id 목록. 고르는 중이 아니면 null
  var skew = 0;
  var flipSeen = null;       // 마지막으로 보여 준 판정 번호(접속·새로고침 때 이미 지난 판정은 다시 띄우지 않는다)
  var flipTimer = null;
  var rouletteSeen = null;   // 마지막으로 보여 준 룰렛 번호(접속·새로고침 때 이미 끝난 룰렛은 다시 돌리지 않는다)
  var rouletteTimers = [];
  var spinning = false;      // 룰렛이 아직 도는 중(멈추기 전에는 첫 차례를 드러내지 않는다)
  var WHEEL_COLORS = ['#c0392b', '#e0a526', '#2e8b57', '#1f6fb2', '#7b3f9e', '#d9693b', '#3f8f9e'];
  var WHEEL_DARK = { '#e0a526': true };

  function $(id) { return document.getElementById(id); }
  function escapeHtml(value) { var el = document.createElement('div'); el.textContent = value; return el.innerHTML.replace(/"/g, '&quot;'); }

  $('rules-copy').innerHTML = $('rules').innerHTML;

  var socket = null;
  function send(type, extra) { if (socket) socket.send(type, extra); }

  var errorTimer = null;
  function showError(text) {
    $('error').textContent = text;
    $('error').style.display = 'block';
    clearTimeout(errorTimer);
    errorTimer = setTimeout(function () { $('error').style.display = 'none'; }, 3000);
  }

  var drawn = {};
  function setHtml(id, html) {
    if (drawn[id] === html) return;
    drawn[id] = html;
    $(id).innerHTML = html;
  }

  var PHASE = { lobby: '대기 중', playing: '진행 중', result: '게임 종료' };

  function seatById(id) { return state.seats.filter(function (s) { return s.id === id; })[0] || null; }
  function nameOf(id) { var s = seatById(id); return s ? s.nickname : ''; }
  function handCard(id) { return state.you.hand.filter(function (c) { return c.id === id; })[0] || null; }

  /** 마우스를 올리면 보이는 설명(data-tip). 제목은 첫 줄, 나머지는 설명. */
  function tip(title, text) { return ' data-tip="' + escapeHtml(title + '\n' + text) + '"'; }
  function cardTip(c) { return tip(c.icon + ' ' + c.name + (c.suit ? '  ' + c.rank + c.suit : ''), c.text); }

  var art = window.BangArt;
  function cardFace(c) {
    return art.face(c.key, escapeHtml(c.name), c.rank + c.suit, c.suit === '♥' || c.suit === '♦');
  }
  function blue(key) { return art.blue(key) ? ' blue' : ''; }

  function seatHtml(s) {
    var you = state.you;
    var card = picked && !healing ? handCard(picked) : null;
    var targetable = you.myTurn && you.stage === 'play' && card && card.targets.indexOf(s.id) >= 0;
    var cls = 'bang-seat' + (s.id === state.turnId ? ' turn' : '') + (s.id === state.waitingId && s.id !== state.turnId ? ' waiting' : '')
      + (!s.alive ? ' dead' : '') + (targetable ? ' targetable' : '') + (s.id === aimed ? ' aimed' : '') + (s.id === you.id ? ' mine' : '');
    var hearts = '';
    for (var i = 0; i < s.maxHp; i += 1) hearts += i < s.hp ? '●' : '○';
    var role = s.roleName
      ? '<span class="role role-' + s.role + (s.rolePublic ? '' : ' secret') + '">' + escapeHtml(s.roleName) + (s.rolePublic ? '' : ' (나만 봄)') + '</span>'
      : '<span class="role">정체 숨김</span>';
    var equip = s.equip.map(function (c) {
      var range = art.range(c.key);
      return '<span class="chip"' + cardTip(c) + '>' + c.icon + ' ' + escapeHtml(c.name) + (range ? ' <b>🎯' + range + '</b>' : '') + '</span>';
    }).join('');
    var meta = s.alive ? '손패 ' + s.handCount + '장' + (s.distance !== null ? ' · 거리 ' + s.distance : '') : (s.left ? '나감' : '탈락');
    return '<' + (targetable ? 'button type="button"' : 'div') + ' class="' + cls + '" data-id="' + s.id + '">'
      + '<span class="who">' + escapeHtml(s.nickname) + (s.id === you.id ? ' (나)' : '') + '</span>'
      + role
      + '<span class="character"' + tip('🤠 ' + s.character.name, s.character.text) + '>' + escapeHtml(s.character.name) + '</span>'
      + '<span class="hp" aria-label="생명력 ' + s.hp + ' / ' + s.maxHp + '">' + hearts + '</span>'
      + '<span class="meta">' + meta + '</span>'
      + (equip ? '<span class="equip">' + equip + '</span>' : '')
      + '</' + (targetable ? 'button' : 'div') + '>';
  }

  /** 지금 손패에서 누를 수 있는 카드인가. */
  function selectable(c) {
    var you = state.you;
    if (state.phase !== 'playing') return false;
    if (you.choice) return you.choice.kind === 'respond' && you.choice.cards.indexOf(c.id) >= 0;
    return you.myTurn;
  }

  function handHtml() {
    var you = state.you;
    return you.hand.map(function (c) {
      var can = selectable(c);
      // 남을 기다릴 때(idle)는 카드를 그대로 보여 주고, 내가 고를 때만 못 쓰는 카드를 흐리게 한다.
      var idle = !you.myTurn && !you.choice;
      var dim = !idle && (!can || (!healing && you.myTurn && you.stage === 'play' && !c.use));
      var on = healing ? healing.indexOf(c.id) >= 0 : picked === c.id;
      return '<button type="button" class="bang-card' + blue(c.key) + (dim ? ' dim' : '') + (idle ? ' idle' : '') + (on ? ' picked' : '') + '"' + cardTip(c) + ' data-id="' + c.id + '" aria-pressed=""' + (on ? 'true' : 'false') + '"' + (state.phase === 'playing' ? '' : ' disabled') + '>' + cardFace(c) + '</button>';
    }).join('');
  }

  function choiceButton(choice, label, key, tipAttr) {
    return '<button type="button" class="bang-card choice' + blue(key) + '"' + (tipAttr || '') + ' data-choice="' + choice + '">' + label + '</button>';
  }
  function cardChoice(c) { return choiceButton(c.id, cardFace(c), c.key, cardTip(c)); }

  /** 손패 위의 안내 칸: 대응·고르기·강탈 대상 카드. */
  function promptHtml() {
    var you = state.you;
    var choice = you.choice;
    if (choice && choice.kind === 'respond') {
      var source = nameOf(state.waiting.sourceId);
      var what = { bang: '뱅!을 쐈습니다', gatling: '기관총을 쐈습니다', indians: '인디언!을 불렀습니다', duel: '결투 중입니다' }[choice.type];
      return '<p><strong>' + escapeHtml(source) + '</strong>님이 ' + what + '. ' + choice.wants + ' 카드' + (choice.need > 1 ? ' ' + choice.need + '장' : '') + '을 내거나 맞으세요.'
        + (choice.cards.length ? '' : ' <em>낼 카드가 없습니다.</em>') + '</p>';
    }
    if (choice && choice.kind === 'flip') {
      return '<p><strong>' + escapeHtml(choice.what) + '</strong> 판정: 덱을 눌러 카드를 ' + (choice.count > 1 ? '직접 2장 ' : '직접 ') + '뽑으세요.'
        + (choice.count > 1 ? ' (럭키 듀크: 좋은 쪽이 쓰입니다)' : '') + '</p><div class="choices">'
        + '<button type="button" class="bang-card choice flip-deck" data-flip="1"' + tip('덱', '누르면 덱 맨 위에서 판정 카드를 펼칩니다.') + '>' + art.face('deck', '덱', '판정') + '</button></div>';
    }
    if (choice && choice.kind === 'store') {
      return '<p>잡화점: 가져갈 카드를 고르세요.</p><div class="choices">' + choice.cards.map(cardChoice).join('') + '</div>';
    }
    if (choice && choice.kind === 'draw') {
      if (choice.who === 'kit') return '<p>키트 칼슨: <strong>도로 놓을</strong> 카드 1장을 고르세요. 나머지 2장을 가집니다.</p><div class="choices">' + choice.cards.map(cardChoice).join('') + '</div>';
      var from = choice.who === 'pedro'
        ? choiceButton('discard', cardFace(choice.discardTop), choice.discardTop.key, cardTip(choice.discardTop))
        : choice.from.map(function (f) { return choiceButton(f.id, art.face('hand', escapeHtml(f.nickname), '손에서'), undefined, tip(f.nickname + '의 손패', '그 사람의 손에서 무작위 1장을 뽑습니다.')); }).join('');
      return '<p>첫 번째 카드를 어디서 뽑을까요?</p><div class="choices">' + choiceButton('deck', art.face('deck', '덱', '2장'), undefined, tip('덱', '덱 맨 위에서 카드를 뽑습니다.')) + from + '</div>';
    }
    if (aimed && picked) {
      var seat = seatById(aimed);
      var options = seat.equip.filter(function (c) { return c.key !== 'dynamite'; }).map(cardChoice).join('');
      return '<p><strong>' + escapeHtml(seat.nickname) + '</strong>님의 어떤 장비를 버리게 할까요?</p><div class="choices">' + options + '</div>';
    }
    if (state.waiting && state.waiting.storeCards) {
      return '<p>' + escapeHtml(nameOf(state.waitingId)) + '님이 잡화점에서 고르는 중</p><div class="choices">' + state.waiting.storeCards.map(function (c) { return '<span class="bang-card static' + blue(c.key) + '"' + cardTip(c) + '>' + cardFace(c) + '</span>'; }).join('') + '</div>';
    }
    return '';
  }

  function message() {
    var you = state.you;
    if (state.phase !== 'playing') {
      if (state.result) return '지난 판 참가자는 자동으로 준비됩니다. 빠지려면 준비를 취소하세요.' + (state.canStart ? '' : ' (준비 ' + state.readyCount + '명)');
      return state.canStart ? '준비한 ' + state.readyCount + '명으로 시작할 수 있습니다.'
        : state.readyCount > state.maxPlayers ? '뱅!은 ' + state.maxPlayers + '명까지입니다. (준비 ' + state.readyCount + '명)'
          : state.minPlayers + '~' + state.maxPlayers + '명이 준비하면 시작할 수 있습니다. (준비 ' + state.readyCount + '명)';
    }
    var tail = state.paused ? ' 화면이 가려져 있어 제한시간이 멈췄습니다.' : '';
    if (!you.inGame) return '진행 중인 게임을 구경하고 있습니다.' + tail;
    if (you.choice && you.choice.kind === 'flip') return '내가 ' + you.choice.what + ' 판정을 할 차례입니다. 덱을 눌러 카드를 뽑으세요.' + tail;
    if (you.choice) return '내가 고를 차례입니다.' + tail;
    if (!you.alive) return '탈락했습니다. 끝날 때까지 구경합니다.' + tail;
    if (you.myTurn) {
      if (you.stage === 'discard') return '카드를 ' + you.mustDiscard + '장 버려 주세요.' + tail;
      var card = picked ? handCard(picked) : null;
      if (healing) return '버릴 카드 2장을 고르세요.' + tail;
      if (card && card.use === 'target') return '빛나는 사람 중에서 대상을 고르세요.' + tail;
      return '내 차례입니다. 카드를 쓰거나 차례를 끝내세요.' + tail;
    }
    if (state.waiting && state.waiting.kind === 'flip') return nameOf(state.waitingId) + '님이 ' + state.waiting.what + ' 판정 카드를 뽑는 중입니다.' + tail;
    if (state.waitingId !== state.turnId) return nameOf(state.waitingId) + '님의 대응을 기다리는 중입니다.' + tail;
    return nameOf(state.turnId) + '님의 차례입니다.' + tail;
  }

  function renderButtons() {
    var you = state.you;
    var choice = you.choice;
    var use = $('use');
    var take = $('take');
    var end = $('end');
    var heal = $('heal');
    var responding = !!choice && choice.kind === 'respond';
    take.classList.toggle('hidden', !responding);
    end.classList.toggle('hidden', !you.myTurn || you.stage !== 'play');
    heal.classList.toggle('hidden', !you.canHeal);
    heal.textContent = healing ? '회복 취소' : '2장 버리고 회복';
    var card = picked ? handCard(picked) : null;
    var label = '카드를 고르세요';
    var enabled = false;
    if (responding) { label = card ? card.name + ' 내기' : choice.wants + ' 카드를 고르세요'; enabled = !!card; }
    else if (choice && choice.kind === 'flip') label = '위의 덱을 눌러 판정하세요';
    else if (choice) label = '위에서 골라 주세요';
    else if (!you.myTurn) label = '내 차례를 기다리는 중';
    else if (healing) { label = '버리고 회복 (' + healing.length + '/2)'; enabled = healing.length === 2; }
    else if (you.stage === 'discard') { label = card ? card.name + ' 버리기' : '버릴 카드를 고르세요'; enabled = !!card; }
    else if (card) {
      if (card.use === 'self') { label = card.name + ' 쓰기'; enabled = true; }
      else label = card.use === 'target' ? '대상을 고르세요' : '지금은 쓸 수 없습니다';
    }
    use.textContent = label;
    use.disabled = !enabled;
  }

  var startConfirmOpen = false;
  function renderStartConfirm() {
    if (startConfirmOpen && (state.phase === 'playing' || !state.canStart)) startConfirmOpen = false;
    $('start-confirm').classList.toggle('hidden', !startConfirmOpen);
    if (!startConfirmOpen) return;
    var joining = state.players.filter(function (p) { return p.ready && p.connected !== false; });
    var left = state.players.filter(function (p) { return !(p.ready && p.connected !== false); });
    var names = function (list) { return list.map(function (p) { return p.nickname; }).join(', '); };
    $('start-confirm-title').textContent = '준비한 ' + joining.length + '명으로 시작할까요?';
    $('start-confirm-ready').textContent = '준비: ' + names(joining);
    $('start-confirm-waiting').textContent = left.length ? '준비 안 함: ' + names(left) + ' · 이번 게임에서 빠집니다.' : '모두 준비했습니다.';
  }

  function render() {
    var you = state.you;
    var playing = state.phase === 'playing';
    document.body.dataset.phase = state.phase;
    $('phase').textContent = PHASE[state.phase] || state.phase;
    $('round').textContent = playing ? state.round + (state.revealRound ? ' · ' + state.revealRound + '에 공개' : '') : '-';

    // 이제 고를 수 없게 된 선택은 푼다.
    if (picked && !(handCard(picked) && selectable(handCard(picked)))) picked = null;
    if (healing && !you.canHeal) healing = null;
    var card = picked ? handCard(picked) : null;
    if (aimed && !(card && card.targets.indexOf(aimed) >= 0)) aimed = null;

    var showGame = state.seats.length > 0 && (playing || !!state.result);
    $('rules').classList.toggle('hidden', showGame);
    $('game-view').classList.toggle('hidden', !showGame);
    $('lobby').classList.toggle('hidden', playing);
    $('turn-controls').classList.toggle('hidden', !(playing && you.inGame && (you.alive || you.choice)));
    $('ready').textContent = you.ready ? '준비 취소' : '준비';
    $('start').disabled = !state.canStart;
    var note = message();
    if (state.phase !== 'playing' && state.previousFirst) note += ' 순서는 룰렛으로 정하고, 지난 판 첫 순서였던 ' + state.previousFirst.nickname + '님은 이번 판 첫 순서가 되지 않습니다.';
    $('message').textContent = note;
    checkRoulette();
    checkFlip();
    renderTimer();

    setHtml('players', state.players.map(function (p) {
      var seat = playing ? seatById(p.id) : null;
      var status = p.connected === false ? '끊김' : !playing ? (p.ready ? '준비' : '대기') : !seat || !p.inGame ? '구경' : !seat.alive ? '탈락' : p.id === state.turnId ? '차례' : '생존';
      var initial = Array.from(p.nickname)[0] || '나';
      return '<div class="player' + (playing && p.id === state.turnId ? ' turn' : '') + '" data-id="' + p.id + '" data-initial="' + escapeHtml(initial) + '"><b>' + escapeHtml(p.nickname)
        + (p.id === you.id ? ' (나)' : '') + '</b><small>' + (seat ? '생명력 ' + seat.hp : '') + '</small><span class="status">' + status + '</span></div>';
    }).join(''));

    if (showGame) {
      $('result').classList.toggle('hidden', !state.result);
      setHtml('result', state.result ? '<b>' + escapeHtml(state.result.message) + '</b>' + (state.result.winners.length ? '<p>승리: ' + escapeHtml(state.result.winners.join(', ')) + '</p>' : '') : '');
      setHtml('seats', state.seats.map(seatHtml).join(''));
      setHtml('piles', playing ? '<span>덱 ' + state.deckCount + '장</span><span>버린 카드: ' + (state.discardTop ? '<span class="pile-top"' + cardTip(state.discardTop) + '>' + state.discardTop.icon + ' ' + escapeHtml(state.discardTop.name) + ' ' + state.discardTop.suit + state.discardTop.rank + '</span>' : '없음') + '</span>' : '');
      var prompt = playing ? promptHtml() : '';
      $('prompt').classList.toggle('hidden', !prompt);
      setHtml('prompt', prompt);
      var mine = seatById(you.id);
      setHtml('me', playing && mine && you.role
        ? '<p><b class="role role-' + you.role.key + '">' + escapeHtml(you.role.name) + '</b> ' + escapeHtml(you.role.goal) + '</p>'
          + '<p><b' + tip('🤠 ' + mine.character.name, mine.character.text) + '>' + escapeHtml(mine.character.name) + '</b> ' + escapeHtml(mine.character.text) + (mine.alive ? ' · 내 사정거리 ' + you.range : '') + '</p>'
        : '');
      setHtml('hand', playing ? handHtml() : '');
      $('card-note').textContent = card && !healing ? card.name + ': ' + card.text + (you.myTurn && you.stage === 'play' && !card.use && card.why ? ' (' + card.why + ')' : '') : '';
    }
    renderButtons();
    refreshTip();
    setHtml('history', state.history.slice().reverse().map(function (item) { return '<div>' + escapeHtml(item.text) + '</div>'; }).join(''));
    renderStartConfirm();
  }

  function renderTimer() {
    var chip = $('status-chip');
    if (!state || state.phase !== 'playing' || !state.turnEndsAt) {
      chip.textContent = state && state.phase === 'playing' ? '진행 중' : '3~7명';
      chip.classList.remove('low');
      return;
    }
    var now = state.pausedAt !== null && state.pausedAt !== undefined ? state.pausedAt : Date.now() + skew;
    var seconds = Math.max(0, Math.ceil((state.turnEndsAt - now) / 1000));
    chip.textContent = (state.paused ? '멈춤 · ' : '') + '남은 시간 ' + seconds + '초';
    chip.classList.toggle('low', seconds <= 10 && !state.paused);
  }
  setInterval(function () { if (state) renderTimer(); }, 500);

  // 마우스를 올리거나 키보드로 포커스하면 data-tip 설명을 띄운다. 화면이 다시 그려져 대상이 사라지면 지금 위치에서 다시 찾는다.
  var tipBox = document.createElement('div');
  tipBox.className = 'bang-tip';
  tipBox.setAttribute('role', 'tooltip');
  document.body.appendChild(tipBox);
  var tipAnchor = null;
  var pointer = null;
  function hideTip() { tipAnchor = null; tipBox.classList.remove('show'); }
  function showTip(el) {
    var lines = (el.getAttribute('data-tip') || '').split('\n');
    tipAnchor = el;
    tipBox.innerHTML = '<b>' + escapeHtml(lines[0]) + '</b>' + (lines[1] ? '<span>' + escapeHtml(lines.slice(1).join(' ')) + '</span>' : '');
    tipBox.classList.add('show');
    var r = el.getBoundingClientRect();
    var w = tipBox.offsetWidth;
    var h = tipBox.offsetHeight;
    var x = Math.min(Math.max(6, r.left + r.width / 2 - w / 2), document.documentElement.clientWidth - w - 6);
    var y = r.top - h - 8;
    if (y < 6) y = r.bottom + 8;
    tipBox.style.left = x + 'px';
    tipBox.style.top = y + 'px';
  }
  function tipTarget(node) { return node && node.closest ? node.closest('[data-tip]') : null; }
  document.addEventListener('mouseover', function (event) {
    pointer = { x: event.clientX, y: event.clientY };
    var el = tipTarget(event.target);
    if (el) { if (el !== tipAnchor) showTip(el); } else hideTip();
  });
  document.addEventListener('mousemove', function (event) { pointer = { x: event.clientX, y: event.clientY }; });
  document.addEventListener('mouseleave', hideTip);
  document.addEventListener('focusin', function (event) { var el = tipTarget(event.target); if (el) showTip(el); });
  document.addEventListener('focusout', hideTip);
  window.addEventListener('scroll', hideTip, true);
  function refreshTip() {
    if (!tipAnchor || document.body.contains(tipAnchor)) return;
    var under = pointer ? tipTarget(document.elementFromPoint(pointer.x, pointer.y)) : null;
    if (under) showTip(under); else hideTip();
  }

  // ───────────────────────────── 순서 룰렛 ─────────────────────────────

  function reducedMotion() { return !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches); }
  function closeRoulette() {
    rouletteTimers.forEach(clearTimeout);
    rouletteTimers = [];
    $('roulette').classList.add('hidden');
    if (spinning) { spinning = false; if (state) render(); }
  }
  function sector(i, count, radius) {
    var a = 360 / count;
    var p = function (deg) { var r = deg * Math.PI / 180; return (radius * Math.sin(r)).toFixed(2) + ',' + (-radius * Math.cos(r)).toFixed(2); };
    return 'M0,0 L' + p(i * a) + ' A' + radius + ',' + radius + ' 0 ' + (a > 180 ? 1 : 0) + ' 1 ' + p((i + 1) * a) + ' Z';
  }
  /** 서버가 정한 순서(r.order, 첫 사람이 맨 앞)를 바퀴를 돌려 보여 준다. 결과는 서버가 이미 정했고 화면은 거기에 맞춰 멈출 뿐이다. */
  function showRoulette(r, leftMs) {
    var count = r.order.length;
    var a = 360 / count;
    var parts = r.order.map(function (item, i) {
      var mid = i * a + a / 2;
      var flip = mid > 90 && mid < 270;
      var color = WHEEL_COLORS[i % WHEEL_COLORS.length];
      var name = Array.from(item.nickname).slice(0, 6).join('');
      return '<path d="' + sector(i, count, 100) + '" fill="' + color + '" stroke="#fff" stroke-width="2"/>'
        + '<text transform="rotate(' + (flip ? mid + 180 : mid) + ')" x="0" y="' + (flip ? 62 : -62) + '" text-anchor="middle" dominant-baseline="middle" font-size="' + (count <= 4 ? 13 : 11) + '" font-weight="700" fill="' + (WHEEL_DARK[color] ? '#1d1c1d' : '#fff') + '">' + escapeHtml(name) + '</text>';
    }).join('');
    $('wheel').innerHTML = '<g class="spinner" id="wheel-spin">' + parts + '<circle r="9" fill="#1d1c1d" stroke="#fff" stroke-width="2"/></g>';
    $('roulette-title').textContent = '룰렛으로 순서를 정하는 중…';
    // 목록 자리를 처음부터 잡아 두고(멈출 때 카드가 커지며 바퀴가 밀리지 않게) 멈춘 뒤에 보이게 한다.
    var order = $('roulette-order');
    order.classList.remove('shown');
    order.innerHTML = r.order.map(function (item, i) {
      return '<li' + (i === 0 ? ' class="first"' : '') + '><i>' + (i + 1) + '</i>' + escapeHtml(item.nickname) + '</li>';
    }).join('');
    $('roulette').classList.remove('hidden');
    $('roulette-ok').focus();

    var first = r.order[0];
    var jitter = (((r.seq * 37) % 9) - 4) / 10 * a * 0.8; // 칸 한가운데가 아니라 조금 비껴서 서게(모두의 화면이 같게 번호로 정한다)
    var finalDeg = 360 * 4 - a / 2 + jitter;
    var spin = $('wheel-spin');
    // 멈춘 뒤 순서를 읽을 시간(약 2.6초)을 남기고 돈다.
    var spinMs = Math.max(600, Math.min(3600, leftMs - 2600));
    function reveal() {
      $('roulette-title').textContent = first.nickname + '님이 첫 순서입니다!';
      order.classList.add('shown');
      if (spinning) { spinning = false; render(); }
    }
    spinning = !reducedMotion();
    if (!spinning) {
      spin.style.transform = 'rotate(' + finalDeg + 'deg)';
      reveal();
    } else {
      spin.style.transform = 'rotate(0deg)';
      spin.style.transition = 'none';
      void spin.getBoundingClientRect(); // 시작 각도를 먼저 반영한 뒤 돌린다
      spin.style.transition = 'transform ' + spinMs + 'ms cubic-bezier(.12,.62,.12,1)';
      spin.style.transform = 'rotate(' + finalDeg + 'deg)';
      rouletteTimers.push(setTimeout(reveal, spinMs + 150));
    }
    rouletteTimers.push(setTimeout(closeRoulette, Math.max(leftMs, spinMs + 2800)));
  }
  function checkRoulette() {
    var r = state.roulette;
    if (!r || r.seq === rouletteSeen) return;
    rouletteSeen = r.seq;
    var left = r.startedAt + r.durationMs - (Date.now() + skew);
    if (left < 1500 || !r.durationMs) return; // 이미 끝나 가는 룰렛(새로고침·늦은 접속)은 보이지 않는다
    showRoulette(r, left);
  }
  $('roulette-ok').onclick = closeRoulette;

  // ───────────────────────────── 판정 카드 공개 ─────────────────────────────

  /** 방금 펼친 판정 카드를 모두에게 잠깐 보여 준다. */
  function checkFlip() {
    var f = state.flip;
    if (flipSeen === null) { flipSeen = f ? f.seq : 0; return; } // 처음 받은 상태의 지난 판정은 띄우지 않는다
    if (!f || f.seq === flipSeen) return;
    flipSeen = f.seq;
    var cards = f.cards.map(function (c, i) {
      return '<span class="bang-card static' + blue(c.key) + (f.cards.length > 1 && i !== f.chosen ? ' dim' : '') + '"' + cardTip(c) + '>' + cardFace(c) + '</span>';
    }).join('');
    $('flip-show').innerHTML = '<b>' + escapeHtml(f.nickname) + '님의 ' + escapeHtml(f.what) + ' 판정</b><div class="flip-cards">' + cards + '</div>'
      + '<span class="flip-result ' + (f.ok ? 'ok' : 'bad') + '">' + (f.ok ? '성공' : '실패') + '</span>';
    $('flip-show').classList.remove('hidden');
    clearTimeout(flipTimer);
    flipTimer = setTimeout(function () { $('flip-show').classList.add('hidden'); }, 3200);
  }

  function reset() { picked = null; aimed = null; healing = null; }

  $('ready').onclick = function () { send('ready', { ready: !state.you.ready }); };
  $('leave').onclick = function (event) { event.preventDefault(); if (socket) socket.leave(); };
  $('start').onclick = function () { startConfirmOpen = true; renderStartConfirm(); };
  $('start-cancel').onclick = function () { startConfirmOpen = false; renderStartConfirm(); };
  $('start-go').onclick = function () { startConfirmOpen = false; renderStartConfirm(); send('start'); };
  document.addEventListener('keydown', function (event) {
    if (event.key !== 'Escape' || !state) return;
    startConfirmOpen = false;
    reset();
    render();
  });

  $('hand').addEventListener('click', function (event) {
    var button = event.target.closest ? event.target.closest('.bang-card') : null;
    if (!button || !state) return;
    var id = button.getAttribute('data-id');
    var card = handCard(id);
    if (!card || !selectable(card)) return;
    if (healing) {
      var at = healing.indexOf(id);
      if (at >= 0) healing.splice(at, 1);
      else if (healing.length < 2) healing.push(id);
    } else {
      picked = picked === id ? null : id;
      aimed = null;
    }
    render();
  });

  $('seats').addEventListener('click', function (event) {
    var seat = event.target.closest ? event.target.closest('.bang-seat.targetable') : null;
    if (!seat || !state || !picked) return;
    var target = seat.getAttribute('data-id');
    var card = handCard(picked);
    if (!card) return;
    if (card.key === 'panic') {
      send('play', { card: picked, target: target, pick: 'hand' });
      reset();
      render();
      return;
    }
    if (card.key === 'catbalou') {
      aimed = target;
      render();
      if ($('prompt').scrollIntoView) $('prompt').scrollIntoView({ block: 'nearest' });
      return;
    }
    send('play', { card: picked, target: target });
    reset();
    render();
  });

  $('prompt').addEventListener('click', function (event) {
    var flipButton = event.target.closest ? event.target.closest('[data-flip]') : null;
    if (flipButton && state && state.you.choice && state.you.choice.kind === 'flip') { send('flip'); return; }
    var button = event.target.closest ? event.target.closest('[data-choice]') : null;
    if (!button || !state) return;
    var choice = button.getAttribute('data-choice');
    if (state.you.choice) send('choose', { choice: choice });
    else if (aimed && picked) { send('play', { card: picked, target: aimed, pick: choice }); reset(); render(); }
  });

  $('use').onclick = function () {
    var you = state.you;
    if (healing) { if (healing.length === 2) send('heal', { cards: healing }); }
    else if (!picked) return;
    else if (you.choice) send('respond', { card: picked });
    else if (you.stage === 'discard') send('discard', { card: picked });
    else send('play', { card: picked });
    reset();
    render();
  };
  $('take').onclick = function () { reset(); send('respond', { card: null }); };
  $('end').onclick = function () { reset(); send('endTurn'); };
  $('heal').onclick = function () { healing = healing ? null : []; picked = null; aimed = null; render(); };

  document.querySelectorAll('button[data-help]').forEach(function (button) {
    function showHelp() { $('action-help').textContent = button.dataset.help; }
    button.addEventListener('mouseenter', showHelp);
    button.addEventListener('focus', showHelp);
    button.addEventListener('touchstart', showHelp, { passive: true });
  });

  socket = window.GameSocket.open({
    game: 'bang',
    tokenKey: TOKEN_KEY,
    nickname: nickname,
    onMessage: function (data) {
      if (data.type === 'error') { showError(data.message); return; }
      if (data.type === 'bangState') {
        skew = data.serverTime - Date.now();
        // 차례나 기다리는 사람이 바뀌면 고르던 것은 버린다.
        if (state && (state.turnId !== data.turnId || state.waitingId !== data.waitingId)) reset();
        state = data;
        render();
      }
    }
  });
}());
