'use strict';

/**
 * 게임 서버를 "켰다 껐다 할 수 있는 물건"으로 만들어 준다.
 *
 * 웹 버전에서는 한 번 켜면 끝이라 굳이 필요 없었지만, Electron 버전에서는 LAN에서
 * 뽑힌 호스트만 이걸 켜고, 호스트가 바뀌면 껐다가 다른 PC가 켠다. 그래서 시작·중지가
 * 되는 형태로 분리했다.
 */

const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const zlib = require('zlib');
const { WebSocketServer } = require('ws');
const { createRoom } = require('./room');
const { createPokerRoom } = require('./poker-room');
const { createBlackjackRoom } = require('./blackjack-room');
const { createHoldemRoom } = require('./holdem-room');
const { createMindRoom } = require('./mind-room');
const { createGalpangRoom } = require('./galpang-room');
const { createYachtRoom } = require('./yacht-room');
const { createClueRoom } = require('./clue-room');
const { createPenguinRoom } = require('./penguin-room');
const { createRouletteRoom } = require('./roulette-room');
const { createKartRoom } = require('./kart-room');
const { createBangRoom } = require('./bang-room');
const { isAllowedOrigin } = require('./origin');
const { validateClientMessage, validateCardGameMessage } = require('./protocol');
const { grantProblem } = require('./room-helpers');
const { log, warn, error } = require('../logger');

/**
 * 카드 게임별 요청 → 방 함수. 요청 형식(web/protocol.js의 CARD_GAME_MESSAGES)과 짝이 맞아야 한다 -
 * 한쪽에만 넣으면 그 요청은 늘 거절된다. test/card-protocol-test.js가 두 표의 짝을 확인한다.
 */
const CARD_GAME_ACTIONS = {
  poker: {
    ready: (room, id, m) => room.setReady(id, m.ready),
    baseBet: (room, id, m) => room.setBaseBet(id, m.amount),
    baseBetVote: (room, id, m) => room.voteBaseBet(id, m.proposalId, m.agree),
    start: (room, id) => room.begin(id),
    call: (room, id) => room.call(id),
    raise: (room, id, m) => room.raise(id, m.amount),
    allin: (room, id) => room.allin(id),
    fold: (room, id) => room.fold(id),
    donate: (room, id, m) => room.donate(id, m.targetId, m.amount),
  },
  blackjack: {
    ready: (room, id, m) => room.setReady(id, m.ready),
    baseBet: (room, id, m) => room.proposeBaseBet(id, m.amount),
    baseBetVote: (room, id, m) => room.voteBaseBet(id, m.proposalId, m.agree),
    start: (room, id) => room.begin(id),
    hit: (room, id) => room.hit(id),
    stand: (room, id) => room.stand(id),
    call: (room, id) => room.call(id),
    raise: (room, id, m) => room.raise(id, m.amount),
    allin: (room, id) => room.allin(id),
    fold: (room, id) => room.fold(id),
    donate: (room, id, m) => room.donate(id, m.targetId, m.amount),
  },
  // 인디언 포커와 같은 요청이다(블라인드 제안도 baseBet으로 받는다 - 기본 배팅금이 곧 빅 블라인드다).
  holdem: {
    ready: (room, id, m) => room.setReady(id, m.ready),
    baseBet: (room, id, m) => room.setBaseBet(id, m.amount),
    baseBetVote: (room, id, m) => room.voteBaseBet(id, m.proposalId, m.agree),
    start: (room, id) => room.begin(id),
    call: (room, id) => room.call(id),
    raise: (room, id, m) => room.raise(id, m.amount),
    allin: (room, id) => room.allin(id),
    fold: (room, id) => room.fold(id),
    donate: (room, id, m) => room.donate(id, m.targetId, m.amount),
  },
  mind: {
    ready: (room, id, m) => room.setReady(id, m.ready),
    start: (room, id) => room.begin(id),
    focus: (room, id, m) => room.focus(id, m.focused !== false),
    pause: (room, id) => room.pause(id),
    play: (room, id) => room.play(id),
    star: (room, id) => room.proposeStar(id),
    starVote: (room, id, m) => room.voteStar(id, m.voteId, m.agree === true),
  },
  // 준비·시작은 다른 게임과 같다. 판을 바꾸는 조작은 모두 명령어 한 줄이고(web/galpang/parser.js), 방이 그것을
  // 과반수 동의를 받는 제안으로 바꾼다. 제안에 대한 찬반은 vote로 보낸다.
  galpang: {
    ready: (room, id, m) => room.setReady(id, m.ready),
    start: (room, id) => room.begin(id),
    vote: (room, id, m) => room.vote(id, m.proposalId, m.agree === true),
    command: (room, id, m) => room.command(id, m.line),
  },
  // 칩이 없는 주사위 게임. 주사위는 서버가 굴리고, 고정할 주사위와 기록할 칸만 받는다.
  yacht: {
    ready: (room, id, m) => room.setReady(id, m.ready),
    start: (room, id) => room.begin(id),
    roll: (room, id) => room.roll(id),
    hold: (room, id, m) => room.hold(id, m.held),
    score: (room, id, m) => room.score(id, m.category),
  },
  // 칩이 없는 얼음 깨기. 무엇이 떨어지는지는 서버가 계산하고, 화면은 깰 칸 번호만 보낸다.
  penguin: {
    ready: (room, id, m) => room.setReady(id, m.ready),
    start: (room, id) => room.begin(id),
    hit: (room, id, m) => room.hit(id, m.cell, m.power),
  },
  // 칩이 없는 러시안룰렛. 총알 위치와 결과는 서버가 정하고, 화면은 돌리기·당기기만 보낸다.
  roulette: {
    ready: (room, id, m) => room.setReady(id, m.ready),
    start: (room, id) => room.begin(id),
    spin: (room, id) => room.spin(id),
    pull: (room, id) => room.pull(id),
  },
  // 칩이 없는 실시간 경주. 화면이 자기 카트의 위치를 보내고, 서버가 확인한 뒤 순위·아이템을 정한다.
  kart: {
    ready: (room, id, m) => room.setReady(id, m.ready),
    start: (room, id) => room.begin(id),
    track: (room, id, m) => room.setTrack(id, m.track),
    bots: (room, id, m) => room.setBots(id, m.on),
    move: (room, id, m) => room.move(id, m),
    use: (room, id) => room.use(id),
    swap: (room, id) => room.swap(id),
    nitro: (room, id) => room.nitro(id),
    look: (room, id, m) => room.setLook(id, m.look),
  },
  // 칩이 없는 뱅!. 덱·손패·역할은 서버만 알고, 화면은 낼 카드와 대상·선택만 보낸다.
  bang: {
    ready: (room, id, m) => room.setReady(id, m.ready),
    start: (room, id) => room.begin(id),
    play: (room, id, m) => room.play(id, m.card, m.target, m.pick),
    respond: (room, id, m) => room.respond(id, m.card),
    flip: (room, id) => room.flip(id),
    choose: (room, id, m) => room.choose(id, m.choice),
    endTurn: (room, id) => room.endTurn(id),
    discard: (room, id, m) => room.discard(id, m.card),
    heal: (room, id, m) => room.heal(id, m.cards),
  },
  // 칩이 없는 보드 추리 게임. 주사위·카드 나누기는 서버가 하고, 화면은 이동할 곳·추측·고발만 보낸다.
  clue: {
    ready: (room, id, m) => room.setReady(id, m.ready),
    start: (room, id) => room.begin(id),
    roll: (room, id) => room.roll(id),
    pick: (room, id, m) => room.pickSuspect(id, typeof m.suspect === 'string' ? m.suspect : null),
    useHint: (room, id, m) => room.useHint(id, m.kind),
    passage: (room, id) => room.passage(id),
    stay: (room, id) => room.stay(id),
    move: (room, id, m) => room.move(id, typeof m.room === 'string' ? { room: m.room } : { x: m.x, y: m.y }),
    suggest: (room, id, m) => room.suggest(id, m.suspect, m.weapon),
    show: (room, id, m) => room.show(id, m.card),
    accuse: (room, id, m) => room.accuse(id, m.suspect, m.weapon, m.room),
    endTurn: (room, id) => room.endTurn(id),
    cheat: (room, id, m) => room.cheatLine(id, m.line),
  },
};

const PUBLIC_DIR = path.join(__dirname, '..', 'public');

// [S-2] 한 사람이 보낼 수 있는 요청 수 제한. 악의가 아니라 화면 쪽 버그로도
// 무한 루프가 돌 수 있다. 넉넉하게 잡되 폭주는 끊는다.
const RATE_WINDOW_MS = 5000;
const RATE_MAX = 60;

// [S-4] 같은 IP가 소켓을 계속 열어 정원(방 8명·관전 16명, 카드게임 5명)을 독점하거나
// 하트비트 순회 비용을 불필요하게 늘리는 것을 막는다. 사내망 공유 IP나 같은 사람이
// 탭을 여러 개 여는 정상적인 경우까지 막지 않도록 넉넉하게 잡는다.
const MAX_CONNECTIONS_PER_IP = 30;

// [E-3] 연결 유지 확인. 두 가지를 한꺼번에 해결한다.
//   1) 사내망 방화벽/프록시는 조용한 TCP 연결을 1분 안팎에 끊어 버린다. 이 게임은
//      남의 설명을 듣는 60초 동안 아무 데이터도 오가지 않아서 딱 그 시간에 끊겼다.
//   2) 반쯤 죽은 연결(전원이 나갔거나 케이블이 빠진)은 close 이벤트가 몇 분씩 안 온다.
//      그동안 그 사람 자리를 계속 기다리게 된다.
const PING_MS = 25000;
const PONG_GRACE = 2; // 이 횟수만큼 응답이 없으면 죽은 연결로 본다
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.jpg': 'image/jpeg',
  '.js': 'text/javascript; charset=utf-8',
  '.woff2': 'font/woff2',
};

// Render에서는 같은 프로세스가 정적 화면과 게임 소켓을 함께 제공한다. 정적 파일을
// 요청할 때마다 디스크에서 읽지 않고 시작 시 한 번만 읽어 둔다. 텍스트 파일의 gzip
// 결과도 재사용하므로 모바일 회선의 초기 다운로드와 서버 CPU 사용량을 함께 줄인다.
const STATIC_FILES = new Map();
for (const name of fs.readdirSync(PUBLIC_DIR)) {
  const file = path.join(PUBLIC_DIR, name);
  if (!fs.statSync(file).isFile()) continue;
  const body = fs.readFileSync(file);
  const type = MIME[path.extname(name)] || 'application/octet-stream';
  const compressible = /^(text\/|application\/(javascript|json))/.test(type);
  STATIC_FILES.set(name, {
    body,
    gzip: compressible ? zlib.gzipSync(body, { level: zlib.constants.Z_BEST_SPEED }) : null,
    type,
    etag: `"${crypto.createHash('sha256').update(body).digest('base64url').slice(0, 16)}"`,
  });
}

function createGameServer(options) {
  const opts = options || {};
  const port = opts.port;
  const bindHost = opts.host || '0.0.0.0';
  const pingMs = opts.pingMs || PING_MS; // 테스트에서 짧게 잡으려고 주입받는다
  const maxConnectionsPerIp = opts.maxConnectionsPerIp || MAX_CONNECTIONS_PER_IP; // 테스트에서 낮춰 잡으려고 주입받는다

  const clients = new Set(); // { ws, playerId }
  /**
   * [리뷰 P2-02] 카드 게임(포커·블랙잭·홀덤·더 마인드·갈팡질팡·야추다이스). 게임마다 다른 것은 이 표에 모았다 - 방송·하트비트·
   * 보스 키 전파·포털 상태·정리가 모두 이 표를 돈다. 카드 게임을 하나 더 넣을 때는 여기와
   * CARD_GAME_ACTIONS, web/protocol.js의 CARD_GAME_MESSAGES만 고치면 된다.
   *   label      연결·요청 로그 이름   logLabel   관리 로그 이름   portalLabel 포털 채널 이름
   */
  const CARD_GAMES = {
    poker: { label: '포커', logLabel: '포커', portalLabel: '인디언 포커', create: createPokerRoom, actions: CARD_GAME_ACTIONS.poker, clients: new Set(), room: null },
    blackjack: { label: '블랙잭', logLabel: '블랙잭', portalLabel: '블랙잭 21', create: createBlackjackRoom, actions: CARD_GAME_ACTIONS.blackjack, clients: new Set(), room: null },
    holdem: { label: '홀덤', logLabel: '홀덤', portalLabel: '텍사스 홀덤', create: createHoldemRoom, actions: CARD_GAME_ACTIONS.holdem, clients: new Set(), room: null },
    mind: { label: '더 마인드', logLabel: '마인드', portalLabel: '더 마인드', create: createMindRoom, actions: CARD_GAME_ACTIONS.mind, clients: new Set(), room: null },
    galpang: { label: '갈팡질팡', logLabel: '갈팡질팡', portalLabel: '갈팡질팡', create: createGalpangRoom, actions: CARD_GAME_ACTIONS.galpang, clients: new Set(), room: null },
    yacht: { label: '야추다이스', logLabel: '야추다이스', portalLabel: '야추다이스', create: createYachtRoom, actions: CARD_GAME_ACTIONS.yacht, clients: new Set(), room: null },
    penguin: { label: '펭귄 얼음 깨기', logLabel: '펭귄', portalLabel: '펭귄 얼음 깨기', create: createPenguinRoom, actions: CARD_GAME_ACTIONS.penguin, clients: new Set(), room: null },
    roulette: { label: '러시안룰렛', logLabel: '룰렛', portalLabel: '러시안룰렛', create: createRouletteRoom, actions: CARD_GAME_ACTIONS.roulette, clients: new Set(), room: null },
    kart: { label: '카트 레이싱', logLabel: '카트', portalLabel: '카트 레이싱', create: createKartRoom, actions: CARD_GAME_ACTIONS.kart, clients: new Set(), room: null },
    clue: { label: '클루', logLabel: '클루', portalLabel: '클루', create: createClueRoom, actions: CARD_GAME_ACTIONS.clue, clients: new Set(), room: null },
    bang: { label: '뱅!', logLabel: '뱅', portalLabel: '뱅!', create: createBangRoom, actions: CARD_GAME_ACTIONS.bang, clients: new Set(), room: null },
  };
  const cardGames = () => Object.values(CARD_GAMES);
  const portalClients = new Set();
  // 라이어·카드 게임·포털에 붙어 있는 모든 연결(하트비트·보스 키 전파용).
  const everyClient = () => [...clients, ...cardGames().flatMap((game) => [...game.clients]), ...portalClients];
  const ipConnectionCounts = new Map(); // ip -> 현재 열려 있는 소켓 수
  let server = null;
  let wss = null;
  let room = null;
  let pingTimer = null;
  let initialized = false;

  /** 보냈으면 true. 닫힌 연결이거나 전송이 실패했으면 false(호출한 쪽은 대개 무시한다). */
  function sendTo(ws, payload) {
    if (ws.readyState !== ws.OPEN) return false;
    try {
      ws.send(JSON.stringify(payload));
      return true;
    } catch (err) {
      warn(`[전송 실패] ${err.message}`);
      return false;
    }
  }

  /** 상태가 바뀌면 접속자 각각에게 "그 사람 몫으로 걸러낸" 전체 상태를 다시 보낸다. */
  function broadcastState() {
    if (!room) return;
    for (const client of clients) {
      if (!client.playerId) continue;
      sendTo(client.ws, room.stateFor(client.playerId));
    }
    broadcastPortal();
  }

  /**
   * 갈팡질팡 상태에는 결과 글(output)과 개인 답(reply)이 번호(seq)와 함께 실린다. 화면은 번호가 올라갈 때만 글을 읽는데,
   * 투표 한 표·참가자 한 명이 바뀔 때마다 모두에게 같은 글 전체를 다시 보낼 이유가 없다. 이 연결에 이미 보낸 번호의 글은
   * 줄을 비우고 repeat 표시를 단다(번호는 남긴다 - 화면이 번호로 새 글을 알아본다). 연결이 새로 붙으면 기록이 없어서
   * 처음에는 전부 간다. 글이 없는 다른 카드 게임의 상태는 그대로 지나간다.
   * 줄인 상태와 함께 "이 상태를 보내고 나면 보낸 것으로 칠 번호"를 돌려준다. 전송이 성공했을 때만 기록해야 한다 -
   * 못 보낸 글을 보낸 것으로 치면 그 글은 화면에 영영 안 뜬다.
   */
  function withoutRepeatedText(client, state) {
    const before = client.sentText && client.sentText.playerId === client.playerId ? client.sentText : { playerId: client.playerId };
    const sent = { ...before };
    let slim = state;
    for (const key of ['output', 'reply']) {
      const part = state[key];
      if (!part || !Number.isInteger(part.seq)) { sent[key] = null; continue; }
      if (sent[key] === part.seq) slim = { ...slim, [key]: { seq: part.seq, title: null, lines: [], repeat: true } };
      else sent[key] = part.seq;
    }
    return { slim, sent };
  }

  /** 카드 게임 상태 한 건을 그 연결에 보낸다(이미 보낸 글은 줄인다). 보내지 못했으면 기록하지 않는다. */
  function sendCardState(client, state) {
    const { slim, sent } = withoutRepeatedText(client, state);
    if (sendTo(client.ws, slim)) client.sentText = sent;
  }

  /**
   * 카드 게임 상태를 접속자 각각에게 "그 사람 몫으로" 보낸다. onlyId를 주면 그 참가자에게만 보낸다 -
   * 한 사람에게만 답하는 경우(갈팡질팡의 도움말·목록·입력 오류)에 남의 화면까지 다시 보낼 이유가 없다.
   */
  function broadcastCardGame(game, onlyId) {
    if (!game.room) return;
    for (const client of game.clients) {
      if (!client.playerId || (onlyId && client.playerId !== onlyId)) continue;
      const state = game.room.stateFor(client.playerId);
      if (state) sendCardState(client, state);
    }
    broadcastPortal();
  }

  /** 실시간 게임의 움직임. 모두에게 같은 내용이라 한 번만 글로 바꾼다. */
  function broadcastTick(game, payload) {
    const json = JSON.stringify(payload);
    for (const { ws, playerId } of game.clients) {
      if (!playerId || ws.readyState !== ws.OPEN) continue;
      try { ws.send(json); } catch (err) { warn(`[전송 실패] ${err.message}`); }
    }
  }

  /** 포털에 보여 줄 게임별 인원·상태. 방이 아직 다 만들어지기 전이면 null. */
  function portalPayload() {
    if (!room || cardGames().some((game) => !game.room)) return null;
    const liar = room._debug();
    const label = (info) => info.phase !== 'lobby' && info.phase !== 'result' ? '진행중' : (info.playerCount ? '진행 대기중' : '대기중');
    const liarCount = [...clients].filter((c) => c.playerId).length;
    const games = { liar: { label: '라이어 게임', playerCount: liarCount, status: label({ phase: liar.phase, playerCount: liarCount }) } };
    for (const [key, game] of Object.entries(CARD_GAMES)) {
      const info = game.room.status();
      games[key] = { label: game.portalLabel, playerCount: info.playerCount, status: label(info) };
    }
    return { type: 'games', games };
  }

  /**
   * 포털 접속자에게 인원·상태를 보낸다. 같은 내용이면 다시 보내지 않는다 - 갈팡질팡은 명령·투표 한 번마다
   * 상태가 알려져서, 그때마다 포털 접속자 전원에게 똑같은 글을 보내게 된다.
   */
  let lastPortalJson = null;
  function broadcastPortal() {
    const payload = portalPayload();
    if (!payload) return;
    const json = JSON.stringify(payload);
    if (json === lastPortalJson) return;
    lastPortalJson = json;
    for (const client of portalClients) sendTo(client.ws, payload);
  }

  // ───────────────────────────── /order (운영자 화면) ─────────────────────────────
  // 접속자·진행 중인 게임·보유 칩을 보고, 지정한 참가자에게 칩을 넣어 준다(기부가 아니라 새로 넣는 돈이다).
  // 열쇠나 로그인은 없다: 주소(/order)를 아는 사람은 누구나 보고 입금할 수 있다. 다만 입금(POST)은 JSON(Content-Type:
  // application/json)만 받는다. 다른 사이트의 폼은 그 형식을 보낼 수 없어서(브라우저가 미리 확인을 요구하고 이 서버는
  // 허락하지 않는다) 방문자 몰래 대신 입금시킬 수 없다.
  const ORDER_BODY_MAX = 2048;

  function sendJson(req, res, status, body) {
    res.writeHead(status, Object.assign({ 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }, securityHeaders(req)));
    res.end(JSON.stringify(body));
  }

  /** 지금 방 전체의 접속자·진행 상황·칩. 카드나 정답 같은 게임 정보는 넣지 않는다. */
  function orderSnapshot() {
    const running = (phase) => phase !== 'lobby' && phase !== 'result';
    const games = [{
      key: 'liar', label: '라이어 게임', phase: room._debug().phase, chips: false,
      running: running(room._debug().phase), players: room.rosterList(),
    }];
    for (const [key, game] of Object.entries(CARD_GAMES)) {
      const info = game.room.status();
      games.push({ key, label: game.portalLabel, phase: info.phase, chips: typeof game.room.grant === 'function', running: running(info.phase), players: game.room.rosterList() });
    }
    // 포털 목록과 같은 순서로 보여 준다(CARD_GAMES 정의 순서와 달랐다).
    const ORDER = ['liar', 'poker', 'blackjack', 'holdem', 'mind', 'galpang', 'clue', 'bang', 'yacht', 'penguin', 'roulette', 'kart'];
    const rank = (key) => { const i = ORDER.indexOf(key); return i < 0 ? ORDER.length : i; };
    games.sort((a, b) => rank(a.key) - rank(b.key));
    return { games, portal: portalClients.size, serverTime: Date.now() };
  }

  /** 운영자 POST 본문(JSON만, 2KB까지)을 읽어 callback에 넘긴다. 형식이 틀리거나 너무 크면 여기서 끝낸다. */
  function readOrderBody(req, res, callback) {
    if (!/^application\/json\b/i.test(String(req.headers['content-type'] || ''))) { sendJson(req, res, 415, { error: 'JSON으로 보내 주세요.' }); return; }
    let size = 0;
    const chunks = [];
    let tooBig = false;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > ORDER_BODY_MAX) { tooBig = true; req.destroy(); return; }
      chunks.push(chunk);
    });
    req.on('error', () => {});
    req.on('end', () => {
      if (tooBig) return;
      let body;
      try { body = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { body = null; }
      callback(body);
    });
  }

  function orderDeposit(req, res, body) {
    const game = body && typeof body.game === 'string' && Object.prototype.hasOwnProperty.call(CARD_GAMES, body.game) ? CARD_GAMES[body.game] : null;
    if (!game || typeof game.room.grant !== 'function') { sendJson(req, res, 400, { error: '칩을 쓰는 게임을 골라 주세요.' }); return; }
    if (typeof body.playerId !== 'string') { sendJson(req, res, 400, { error: '입금할 참가자를 골라 주세요.' }); return; }
    const amount = body.amount;
    const problem = typeof amount === 'number' ? grantProblem(amount) : '입금액은 숫자여야 합니다.';
    if (problem) { sendJson(req, res, 400, { error: problem }); return; }
    const failure = game.room.grant(body.playerId, amount);
    if (failure) { sendJson(req, res, 400, { error: failure }); return; }
    log(`[관리] ${game.logLabel} 입금 ${amount.toLocaleString()}원 → ${cleanLogText(nicknameOf(game.room, body.playerId))} (요청 ${remoteIp(req)})`);
    sendJson(req, res, 200, { ok: true, state: orderSnapshot() });
  }

  /**
   * 운영자가 참가자를 방에서 내보낸다(자리를 비우고 응답이 없는 사람이 판을 막을 때).
   * 본인이 "나가기"를 누른 것과 같이 처리한다: 연결에서 자리를 먼저 떼고 방에서 뺀 뒤 연결을 닫는다.
   * 막는 것이 아니라서 같은 사람이 다시 접속하면 새로 들어올 수 있다.
   */
  function orderKick(req, res, body) {
    const key = body && typeof body.game === 'string' ? body.game : '';
    const isLiar = key === 'liar';
    const game = !isLiar && Object.prototype.hasOwnProperty.call(CARD_GAMES, key) ? CARD_GAMES[key] : null;
    if (!isLiar && !game) { sendJson(req, res, 400, { error: '게임을 골라 주세요.' }); return; }
    if (typeof body.playerId !== 'string') { sendJson(req, res, 400, { error: '내보낼 참가자를 골라 주세요.' }); return; }
    const target = isLiar ? room : game.room;
    const entry = target.rosterList().find((p) => p.id === body.playerId);
    if (!entry) { sendJson(req, res, 400, { error: '이미 나간 참가자입니다.' }); return; }
    const message = '운영자에 의해 방에서 퇴장되었습니다. 다시 들어오려면 새로 접속해 주세요.';
    for (const client of isLiar ? clients : game.clients) {
      if (client.playerId !== body.playerId) continue;
      client.playerId = null; // 닫힐 때 "끊김"으로 다시 처리되지 않게 먼저 뗀다
      client.kicked = true;
      sendTo(client.ws, { type: 'kicked', message });
      client.ws.close(4003, 'kicked');
    }
    target.leave(body.playerId);
    log(`[관리] ${isLiar ? '라이어' : game.logLabel} 강퇴 → ${cleanLogText(entry.nickname)} (요청 ${remoteIp(req)})`);
    sendJson(req, res, 200, { ok: true, state: orderSnapshot() });
  }

  function handleOrderApi(req, res, requested) {
    if (!room) { sendJson(req, res, 503, { error: '서버가 아직 준비되지 않았습니다.' }); return; }
    if (requested === '/order/api/state' && (req.method === 'GET' || req.method === 'HEAD')) {
      sendJson(req, res, 200, orderSnapshot());
      return;
    }
    if ((requested === '/order/api/deposit' || requested === '/order/api/kick') && req.method === 'POST') {
      readOrderBody(req, res, (body) => {
        if (requested === '/order/api/kick') orderKick(req, res, body);
        else orderDeposit(req, res, body);
      });
      return;
    }
    sendJson(req, res, 404, { error: '없는 주소입니다.' });
  }

  function handleHttp(req, res) {
    const requested = (req.url || '/').split('?')[0];
    if (requested.startsWith('/order/api/')) { handleOrderApi(req, res, requested); return; }
    if (requested === '/healthz') {
      res.writeHead(200, Object.assign({ 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }, securityHeaders(req)));
      res.end('{"ok":true}');
      return;
    }
    const name = requested === '/' ? 'index.html' : (requested === '/order' || requested === '/order/') ? 'order.html' : requested === '/favicon.ico' ? 'favicon.png' : path.basename(requested); // 브라우저가 알아서 찾는 /favicon.ico도 같은 아이콘으로
    const asset = STATIC_FILES.get(name);
    if (!asset) {
      res.writeHead(404, Object.assign({ 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' }, securityHeaders(req)));
      res.end('없는 파일입니다.');
      return;
    }

    // HTML은 항상 재검증하고, 이름이 고정된 JS/CSS도 짧게만 캐시한다. 폰트와 이미지는
    // 내용 변경이 드물어 오래 캐시한다. ETag가 같으면 본문을 다시 보내지 않는다.
    if (req.headers['if-none-match'] === asset.etag) {
      res.writeHead(304, Object.assign({ ETag: asset.etag, 'Cache-Control': cacheControl(name) }, securityHeaders(req)));
      res.end();
      return;
    }
    const useGzip = asset.gzip && /\bgzip\b/.test(req.headers['accept-encoding'] || '');
    const headers = Object.assign({
      'Content-Type': asset.type,
      'Content-Length': useGzip ? asset.gzip.length : asset.body.length,
      'Cache-Control': cacheControl(name),
      ETag: asset.etag,
    }, securityHeaders(req));
    if (useGzip) {
      headers['Content-Encoding'] = 'gzip';
      headers.Vary = 'Accept-Encoding';
    }
    res.writeHead(200, headers);
    res.end(req.method === 'HEAD' ? undefined : (useGzip ? asset.gzip : asset.body));
  }

  /**
   * [S-7] 모든 응답에 붙는 보안 헤더.
   *
   * CSP를 이렇게 빡빡하게 걸 수 있는 건 이 앱의 화면에 인라인 <script>도, style="..."도,
   * onclick="..."도 하나도 없기 때문이다(전부 외부 .js에서 addEventListener/.onclick으로
   * 붙인다). 나중에 인라인을 하나라도 추가하면 그 자리에서 크게 깨지므로 바로 눈치챈다.
   *
   * frame-ancestors 'none' - 이 게임은 업무 화면으로 위장하는 게 목적인데, 남의 페이지가
   * iframe으로 이걸 품으면 클릭재킹으로 남의 차례를 대신 눌러 줄 수 있다.
   * connect-src 'self' - 같은 출처의 wss:도 여기에 포함된다(WebSocket 주소가 이 서버뿐).
   */
  function securityHeaders(req) {
    const headers = {
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'no-referrer',
      'Content-Security-Policy': [
        "default-src 'self'",
        "script-src 'self'",
        "style-src 'self'",
        "img-src 'self' data:",
        "font-src 'self'",
        "connect-src 'self'",
        "base-uri 'self'",
        "form-action 'self'",
        "object-src 'none'",
        "frame-ancestors 'none'",
      ].join('; '),
    };
    // HSTS는 평문 HTTP에서는 브라우저가 무시하고, LAN/Electron 실행은 http라 걸면 안 된다.
    // Render는 x-forwarded-proto로 원래 프로토콜을 알려 준다.
    if (req.headers['x-forwarded-proto'] === 'https') {
      headers['Strict-Transport-Security'] = 'max-age=31536000; includeSubDomains';
    }
    return headers;
  }

  function cacheControl(name) {
    if (name.endsWith('.html')) return 'no-cache';
    if (/\.(woff2|png|webp)$/.test(name)) return 'public, max-age=31536000, immutable';
    return 'public, max-age=300, must-revalidate';
  }

  /**
   * [E-3] 25초마다 살아 있는지 묻는다. 조용한 연결이 방화벽에 끊기는 것을 막고,
   * 이미 죽은 연결은 여기서 걸러 낸다(close를 기다리면 몇 분씩 걸린다).
   */
  function startHeartbeat() {
    pingTimer = setInterval(() => {
      for (const client of everyClient()) {
        if (client.missedPongs >= PONG_GRACE) {
          warn(`[연결 끊김] ${client.playerId || '미참가'} 응답이 없어 정리합니다`);
          try { client.ws.terminate(); } catch { /* 이미 닫힘 */ }
          continue;
        }
        client.missedPongs += 1;
        try { client.ws.ping(); } catch { /* 이미 닫힘 */ }
      }
    }, pingMs);
    // 이 타이머 때문에 프로세스가 안 죽는 일이 없게 한다.
    if (typeof pingTimer.unref === 'function') pingTimer.unref();
  }

  function handleConnection(ws, req) {
    // 작은 턴 메시지를 즉시 전송해 Nagle 지연을 피한다.
    if (ws._socket && typeof ws._socket.setNoDelay === 'function') ws._socket.setNoDelay(true);

    const ip = remoteIp(req);
    const openFromIp = ipConnectionCounts.get(ip) || 0;
    if (openFromIp >= maxConnectionsPerIp) {
      warn(`[연결 거절] ${ip} 동시 연결 ${openFromIp}개로 정원(${maxConnectionsPerIp}) 초과`);
      // 아래의 정상 경로와 달리 여기는 'error' 리스너를 달 기회가 없다. 듣는 사람이 없는
      // 'error'는 ws가 그대로 던져 uncaughtException까지 올라가므로, 끊는 소켓에도 반드시
      // 하나 달아 둔다(끊는 중에 상대가 먼저 죽으면 ECONNRESET이 흔히 올라온다).
      ws.on('error', () => {});
      ws.close(1013, '연결이 너무 많습니다. 잠시 후 다시 시도해 주세요.');
      return;
    }
    ipConnectionCounts.set(ip, openFromIp + 1);
    ws.on('close', () => {
      const left = (ipConnectionCounts.get(ip) || 1) - 1;
      if (left <= 0) ipConnectionCounts.delete(ip); else ipConnectionCounts.set(ip, left);
    });

    const game = new URL(req.url || '/', 'http://localhost').searchParams.get('game') || 'liar';
    if (game === 'portal') {
      const client = { ws, ip, playerId: null, windowStart: 0, count: 0, missedPongs: 0 };
      portalClients.add(client);
      ws.on('error', () => {});
      ws.on('pong', () => { client.missedPongs = 0; });
      ws.on('close', () => portalClients.delete(client));
      // 포털 소켓은 join이 없어 다른 경로의 속도 제한을 안 탄다 - ping만 받는 용도라
      // 별도로 없어도 된다고 생각했는데, 그래서 여기만 빠르게 프레임을 퍼부어도 막을 게
      // 없었다. 다른 경로와 같은 기준(5초에 60개)을 그대로 적용한다.
      ws.on('message', (raw) => {
        const now = Date.now();
        if (now - client.windowStart > RATE_WINDOW_MS) { client.windowStart = now; client.count = 0; }
        client.count += 1;
        if (client.count > RATE_MAX) return;
        try {
          const type = JSON.parse(raw).type;
          if (type === 'ping') sendTo(ws, { type: 'pong' });
          else if (type === 'cover') broadcastCover(client, '포털 접속자');
        } catch {}
      });
      // 새로 붙은 포털 접속자에게는 지금 상태를 바로 보낸다(바뀐 게 없어도).
      const current = portalPayload();
      if (current) sendTo(ws, current);
      return;
    }
    if (Object.hasOwn(CARD_GAMES, game)) { handleCardGameConnection(ws, ip, game); return; }
    const client = { ws, ip, playerId: null, windowStart: 0, count: 0, missedPongs: 0 };
    clients.add(client);

    // 듣는 사람이 없으면 소켓 오류 하나로 프로세스 전체가 죽는다.
    ws.on('error', (err) => { warn(`[연결 오류] ${ip} ${err.message}`); });
    ws.on('pong', () => { client.missedPongs = 0; });
    ws.on('close', () => {
      clients.delete(client);
      // stop() 중이면 room은 이미 없다. 호스트가 물러나면서 서버를 내릴 때 이 경로가
      // 반드시 지나가므로, 여기서 null을 참조하면 인계 때마다 프로세스가 죽는다.
      if (room && client.playerId) room.disconnect(client.playerId);
    });

    ws.on('message', (raw) => {
      // [E-3] 여기서 예외가 나면 ws가 그대로 위로 던져 프로세스가 죽는다. 그러면 요청을
      // 보낸 한 사람이 아니라 접속자 전원이 동시에 튕긴다. 한 번의 잘못된 요청이
      // 판 전체를 날리지 않도록 여기서 잡는다.
      try {
        handleMessage(client, ws, raw);
      } catch (err) {
        error(`[요청 처리 실패] ${client.ip} ${client.playerId || '미참가'} ${err && err.stack ? err.stack : err}`);
        sendTo(ws, { type: 'error', message: '요청을 처리하지 못했습니다. 다시 시도해 주세요.' });
      }
    });
  }

  function handleMessage(client, ws, raw) {
    // 서버를 내리는 중이면 방이 이미 없다(호스트를 넘길 때 이 경로를 지난다).
    if (!room || client.kicked) return;

    // [S-2] 창 하나가 서버를 독차지하지 못하게 한다.
    const now = Date.now();
    if (now - client.windowStart > RATE_WINDOW_MS) {
      client.windowStart = now;
      client.count = 0;
    }
    client.count += 1;
    if (client.count > RATE_MAX) {
      if (client.count === RATE_MAX + 1) {
        warn(`[속도 제한] ${client.ip} ${client.playerId || '미참가'} 연결이 너무 많이 보냅니다 - 잠시 무시합니다`);
        sendTo(ws, { type: 'error', message: '요청이 너무 많습니다. 잠시 후 다시 시도해 주세요.' });
      }
      return;
    }

    let msg;
    try { msg = JSON.parse(raw); } catch { return; }

    const invalid = validateClientMessage(msg);
    if (invalid) {
      warn(`[요청 무시] ${cleanLogText(invalid)}`);
      sendTo(ws, { type: 'error', message: '잘못된 요청입니다.' });
      return;
    }

    // [E-3] 화면 쪽 확인. 브라우저는 WebSocket ping 프레임을 자바스크립트로 볼 수
    // 없어서, 화면이 스스로 살아 있는지 확인하려면 이렇게 주고받아야 한다.
    if (msg.type === 'ping') { sendTo(ws, { type: 'pong' }); return; }
    // [보스 키] 참가 전(이름 입력 화면)에도 가릴 수 있어야 한다.
    if (msg.type === 'cover') { broadcastCover(client, `라이어 ${nicknameOf(room, client.playerId)}`); return; }
    // [보스 키] 내 화면이 가려졌다/돌아왔다. 가려진 동안은 나를 기다리는 제한시간이 멈춘다.
    if (msg.type === 'coverState') { if (client.playerId) room.setCovered(client.playerId, msg.covered); return; }

    if (msg.type === 'join') {
      // 한 연결이 참가를 두 번 보내면 앞서 잡았던 자리가 주인 없이 남는다. 연결이
      // 끊길 때 정리되는 건 마지막 자리 하나뿐이라, 앞 자리는 "접속 중"인 채로
      // 영영 목록에 남아 인원수와 시작 조건까지 어긋나게 만든다.
      if (client.playerId) {
        sendTo(ws, { type: 'error', message: '이미 참가한 연결입니다.' });
        return;
      }
      const joined = room.join({ nickname: msg.nickname, token: msg.token, spectator: msg.spectator });
      // 정원이 찬 경우. 자리를 잡지 못했으므로 playerId를 붙이지 않는다.
      if (joined.error) {
        warn(`[참가 거절] ${client.ip} ${joined.error}`);
        sendTo(ws, { type: 'error', message: joined.error });
        return;
      }
      // 같은 토큰을 들고 있던 이전 연결(모바일 백그라운드로 조용히 죽었거나, 정말로
      // 다른 창)이 있다면 여기서 끊어 낸다. room.join()은 이제 연결 상태와 관계없이
      // 토큰이 같으면 같은 자리를 내주므로, 자리를 안 뺏기려는 판단은 소켓 쪽에서 한다.
      replaceConnection(clients, client, joined.playerId);
      client.playerId = joined.playerId;
      // 토큰은 브라우저가 저장해 두었다가 새로고침·재접속 때 같은 자리로 돌아오는 데 쓴다.
      sendTo(ws, { type: 'welcome', playerId: joined.playerId, token: joined.token });
      sendTo(ws, room.stateFor(joined.playerId));
      log(`[참가] ${joined.restored ? '재접속' : '신규'} ${joined.playerId} ${client.ip}`);
      return;
    }

    if (!client.playerId) {
      sendTo(ws, { type: 'error', message: '먼저 닉네임을 입력하고 접속해 주세요.' });
      return;
    }

    // 나가기는 "돌아오지 않는다"는 선언이라 자리를 남기지 않는다. 소켓이 끊겨서
    // 사라지는 것(disconnect)과 달리 10초 유예도 주지 않는다.
    if (msg.type === 'leave') {
      const goneId = client.playerId;
      client.playerId = null;
      room.leave(goneId);
      log(`[퇴장] ${goneId}`);
      return;
    }

    let reason = null;
    if (msg.type === 'mode') reason = room.setMode(client.playerId, msg.spectator);
    else if (msg.type === 'kick') reason = room.requestKick(client.playerId, msg.targetId);
    else if (msg.type === 'kickVote') reason = room.voteKick(client.playerId, msg.proposalId, msg.agree);
    else if (msg.type === 'start') reason = room.start(client.playerId);
    else if (msg.type === 'chat') reason = room.say(client.playerId, msg.text);
    else if (msg.type === 'callVote') reason = room.callVote(client.playerId);
    else if (msg.type === 'proposalVote') reason = room.respondProposal(client.playerId, msg.agree);
    else if (msg.type === 'vote') reason = room.vote(client.playerId, msg.targetId);
    else if (msg.type === 'guess') reason = room.guess(client.playerId, msg.word);

    // 거절 사유는 요청한 사람에게만 알린다. 눌러도 아무 일이 없으면 원인을 알 수 없다.
    if (reason) sendTo(ws, { type: 'error', message: reason });
  }

  /**
   * [S-1] Origin 검사. 브라우저가 보내는 Origin만 본다.
   *   - 브라우저 버전: 이 서버가 내려준 페이지 → 이 서버의 주소
   *   - Electron 버전: 로컬 화면 서버 → http://127.0.0.1:<포트>
   *   - Node 클라이언트(테스트 등)는 Origin을 안 보내므로 통과시킨다
   */
  function allowOrigin(info) {
    const allowed = isAllowedOrigin(info, opts.allowedOrigins || []);
    if (!allowed) warn('[접속 거절] 허용되지 않은 출처');
    return allowed;
  }

  /**
   * [S-4] Render 같은 리버스 프록시 뒤에서는 req.socket.remoteAddress가 프록시 자신의
   * 주소라, 실제 클라이언트를 구분하려면 프록시가 붙여 준 헤더를 봐야 한다.
   *
   * 순서가 중요하다. Render(*.onrender.com)는 Cloudflare 뒤에 있고, Cloudflare는 진짜
   * 클라이언트 IP를 CF-Connecting-IP에 넣는다. 반면 X-Forwarded-For는 "클라이언트가
   * 먼저 채워 보내면 그 값이 맨 앞에 남는" 헤더라, 맨 앞만 읽으면 브라우저가 부르는
   * 대로 믿게 된다. 그래서 CF-Connecting-IP를 먼저 본다.
   *
   * 다만 어느 쪽도 인증된 값은 아니다(오리진에 직접 붙으면 둘 다 위조할 수 있다).
   * 이 값은 인가 판단이 아니라 동시 연결 수를 세고 로그에 남기는 용도일 뿐이므로,
   * 위조되더라도 그 카운터 하나가 무력화될 뿐 다른 보안 경계를 넘지 못한다.
   */
  function remoteIp(req) {
    const forwarded = req.headers['x-forwarded-for'];
    return sanitizeIp(req.headers['cf-connecting-ip']
      || (forwarded ? forwarded.split(',')[0] : null)
      || (req.socket && req.socket.remoteAddress));
  }

  /**
   * [S-4] 위 헤더들은 전부 클라이언트가 적어 보낼 수 있는 문자열이다. 그대로 쓰면 두 가지가
   * 샌다. (1) 로그 - `[참가] ... ${ip}` 줄에 임의의 글자가 그대로 들어가 로그를 위조할 수
   * 있다. (2) ipConnectionCounts의 키 - 아무 길이의 문자열이 키가 된다. IP 모양이 아닌
   * 값은 전부 'unknown' 한 칸으로 몰아넣는다.
   */
  function sanitizeIp(value) {
    const text = String(value == null ? '' : value).trim();
    // IPv4/IPv6 최대 길이(::ffff:255.255.255.255 포함)는 45자다.
    if (!text || text.length > 45 || !/^[0-9a-fA-F.:]+$/.test(text)) return 'unknown';
    return text;
  }

  /**
   * [관리 로그] 게임 방이 알려 주는 행동을 "[포커] 김하늘 > 콜 100원" 한 줄로 남긴다.
   *
   * 닉네임은 참가자가 마음대로 적는 글자라 줄바꿈이 들어갈 수 있다. 그대로 쓰면
   * "김하늘\n[포커] 박서준 > 올인 1,000,000원" 같은 닉네임 하나로 없던 줄을 로그에
   * 끼워 넣을 수 있다(IP 쪽의 sanitizeIp와 같은 문제). 제어 문자는 공백으로 바꾼다.
   */
  const cleanLogText = (value) => Array.from(String(value == null ? '' : value), (ch) => {
    const code = ch.codePointAt(0);
    return code < 0x20 || code === 0x7f || code === 0x2028 || code === 0x2029 ? ' ' : ch;
  }).join('');
  function actionLogger(game) {
    return (who, what) => log(`[${game}] ${cleanLogText(who)} > ${cleanLogText(what)}`);
  }

  /**
   * [보스 키] 한 명이 우클릭으로 화면을 가리면, 접속한 모든 사람(포털·라이어·포커·블랙잭·더 마인드)의
   * 화면도 같이 가린다. 같은 사무실에서 여럿이 하다가 누가 다가오면, 먼저 본 사람이 누르는
   * 순간 모두가 가려져야 한다. 돌아오는 것은 각자 한다 - 한 사람이 먼저 돌아왔다고 남의
   * 화면까지 풀리면 안 된다.
   *
   * [요청] 누가 어디서 누르든(포털·게임 참가 전 포함) 무조건 모두의 화면을 가린다.
   * 한때 게임에 참가한 사람만, 같은 사람은 3초에 한 번, 전체는 1초에 한 번으로 막았는데,
   * 그러면 급하게 누른 우클릭이 남의 화면을 못 가리는 때가 생긴다. 막지 않는다.
   * 화면 쪽은 이미 가려져 있으면 그대로 두므로 여러 번 와도 문제없다. 연타 폭주는
   * 연결마다 걸린 요청 수 제한(5초에 60개)이 막는다. 누가 가렸는지는 관리 로그에 남긴다.
   */
  function nicknameOf(gameRoom, playerId) {
    try {
      const view = gameRoom && playerId ? gameRoom.stateFor(playerId) : null;
      const me = view && view.players ? view.players.find((p) => p.id === playerId) : null;
      return me ? me.nickname : '미참가자';
    } catch { return '알 수 없음'; }
  }
  function broadcastCover(from, label) {
    log(`[보스 키] ${cleanLogText(label)} > 모두의 화면을 가림`);
    for (const client of everyClient()) {
      if (client !== from) sendTo(client.ws, { type: 'cover' });
    }
  }

  function initialize() {
      if (initialized) return;
      initialized = true;
      // 규칙 타이머(설명 시간 초과, 투표 마감 등)에서 예외가 나도 프로세스가 죽지
      // 않게 감싼다. 죽으면 접속자 전원이 동시에 튕긴다.
      const guardedTimer = (fn, ms) => setTimeout(() => {
        try { fn(); } catch (err) {
          error(`[진행 처리 실패] ${err && err.stack ? err.stack : err}`);
        }
      }, ms);
      room = createRoom({ onChange: broadcastState, setTimer: guardedTimer, onAction: actionLogger('라이어'),
        onKick: (id) => {
          for (const client of clients) {
            if (client.playerId !== id) continue;
            client.playerId = null;
            client.kicked = true;
            sendTo(client.ws, { type: 'kicked', message: '다수결로 방에서 퇴장되었습니다. 접속 버튼을 누르면 바로 다시 입장할 수 있습니다.' });
            client.ws.close(4003, 'kicked');
          }
        },
      });
      for (const [key, game] of Object.entries(CARD_GAMES)) {
        const roomOptions = { onChange: (id) => broadcastCardGame(game, id), onAction: actionLogger(game.logLabel) };
        // 카트 레이싱: 1초에 10번 모두에게 같은 움직임을 보낸다. 상태 방송과 달리 포털·개인별 거르기가 필요 없다.
        if (key === 'kart') roomOptions.onTick = (payload) => broadcastTick(game, payload);
        // 테스트에서만: 갈팡질팡의 판을 고정한다(정답을 맞히는 경로를 보려면 정답을 알아야 한다). 실제 서버는 주지 않는다.
        if (key === 'galpang' && opts.galpangSeed !== undefined) roomOptions.seed = opts.galpangSeed;
        // 테스트에서만: 끊긴 참가자를 투표 인원으로 기다리는 시간(기본 30초)을 줄인다.
        if (key === 'galpang' && opts.galpangVoteGraceMs !== undefined) roomOptions.voteGraceMs = opts.galpangVoteGraceMs;
        // 테스트에서만: 홀덤에서 카드를 나눈 뒤 첫 차례를 미루는 "카드 확인 시간"(기본 2초)을 바꾼다. 0이면 곧바로 시작한다.
        if (key === 'holdem' && opts.holdemPeekMs !== undefined) roomOptions.peekMs = opts.holdemPeekMs;
        // 개발·시험용 치트(클루). 서버를 CLUE_CHEATS=1 로 켠 때만 켜진다. 배포 서버에서는 켜지 않는다.
        if (key === 'clue') roomOptions.cheats = opts.clueCheats !== undefined ? opts.clueCheats === true : process.env.CLUE_CHEATS === '1';
        game.room = game.create(roomOptions);
      }
      startHeartbeat();
      server = http.createServer(handleHttp);
      // [S-1] 이 서버는 자기가 내려준 화면(같은 출처)이나 Electron 창(로컬 출처)만
      // 상대한다. 참가자가 열어 둔 아무 웹페이지가 붙어 오는 것(CSWSH)을 막는다.
      // [M3] 기본값이 100MB다. 이 게임이 주고받는 가장 큰 메시지는 300자 채팅이라
      // 그만한 프레임을 받아 줄 이유가 없다. 화면 쪽 버그 하나로 서버 메모리가
      // 통째로 물리는 일을 막는다.
      // 상태 메시지가 작고 빈도가 낮아 per-message 압축 협상 비용이 이득보다 크다.
      wss = new WebSocketServer({ server, verifyClient: allowOrigin, maxPayload: 16 * 1024, perMessageDeflate: false });
      wss.on('connection', handleConnection);

      // 'error'는 듣는 사람이 없으면 그대로 던져져 프로세스를 죽인다. start()도 자기 몫의
      // 리스너를 달지만, Vercel은 start() 대신 getHttpServer()로 들어오므로 그 경로에는
      // 아무도 없었다. 기본 안전망은 여기(두 경로가 반드시 지나는 곳)에 둔다.
      server.on('error', (err) => warn(`[HTTP 서버 오류] ${err.message}`));
      wss.on('error', (err) => warn(`[WebSocket 서버 오류] ${err.message}`));
  }

  /**
   * [리뷰 P2-02] 카드 게임 소켓 처리. 세 게임이 같은 틀이다: 요청 수 제한 → JSON 해석 → 형식 검사 →
   * 확인(ping)·보스 키 → 참가 → 게임별 요청. 예전에는 거의 같은 코드가 게임마다 한 벌씩 있어서,
   * 공통 부분(보스 키, 요청 수 제한 등)을 고칠 때마다 세 곳을 따로 맞춰야 했다.
   */
  function handleCardGameConnection(ws, ip, key) {
    const game = CARD_GAMES[key];
    const client = { ws, ip, playerId: null, windowStart: 0, count: 0, missedPongs: 0 };
    game.clients.add(client);
    ws.on('error', (err) => warn(`[${game.label} 연결 오류] ${ip} ${err.message}`));
    ws.on('pong', () => { client.missedPongs = 0; });
    ws.on('close', () => {
      game.clients.delete(client);
      if (game.room && client.playerId) game.room.disconnect(client.playerId);
    });
    ws.on('message', (raw) => {
      try {
        const now = Date.now();
        if (now - client.windowStart > RATE_WINDOW_MS) { client.windowStart = now; client.count = 0; }
        client.count += 1;
        if (client.count > RATE_MAX) return;
        let msg;
        try { msg = JSON.parse(raw); } catch { return; }
        const invalid = validateCardGameMessage(key, msg);
        if (invalid) {
          warn(`[${game.label} 요청 무시] ${ip} ${cleanLogText(invalid)}`);
          sendTo(ws, { type: 'error', message: '잘못된 요청입니다.' });
          return;
        }
        const room = game.room;
        if (msg.type === 'ping') { sendTo(ws, { type: 'pong' }); return; }
        if (msg.type === 'cover') { broadcastCover(client, `${game.label} ${nicknameOf(room, client.playerId)}`); return; }
        if (msg.type === 'coverState') { if (client.playerId) room.setCovered(client.playerId, msg.covered === true); return; }
        if (msg.type === 'join') {
          if (client.playerId) return;
          const joined = room.join({ nickname: msg.nickname, token: msg.token });
          if (joined.error) { warn(`[${game.label} 참가 거절] ${ip} ${joined.error}`); sendTo(ws, { type: 'error', message: joined.error }); return; }
          replaceConnection(game.clients, client, joined.playerId);
          client.playerId = joined.playerId;
          sendTo(ws, { type: 'welcome', playerId: joined.playerId, token: joined.token });
          sendCardState(client, room.stateFor(joined.playerId));
          return;
        }
        if (!client.playerId) { sendTo(ws, { type: 'error', message: '먼저 입장해 주세요.' }); return; }
        // 연결에서 자리를 먼저 떼고 방에서 뺀다. 거꾸로 하면 방이 알리는 상태가 방금 나간
        // 사람에게도 가서("나"가 없는 상태) 그 화면에서 오류가 났다(라이어의 leave와 같은 순서).
        if (msg.type === 'leave') {
          const gone = client.playerId;
          client.playerId = null;
          room.leave(gone);
          sendTo(ws, { type: 'left' });
          return;
        }
        const action = Object.hasOwn(game.actions, msg.type) ? game.actions[msg.type] : null;
        const reason = action ? action(room, client.playerId, msg) : '지원하지 않는 요청입니다.';
        if (reason) sendTo(ws, { type: 'error', message: reason });
      } catch (err) {
        error(`[${game.label} 요청 실패] ${ip} ${client.playerId || '미참가'} ${err && err.stack ? err.stack : err}`);
        sendTo(ws, { type: 'error', message: '요청을 처리하지 못했습니다.' });
      }
    });
  }

  function replaceConnection(gameClients, incoming, playerId) {
    for (const existing of gameClients) {
      if (existing === incoming || existing.playerId !== playerId) continue;
      // close 이벤트가 새로 복구된 자리를 다시 끊김 처리하지 않게 먼저 연결을 떼어 낸다.
      existing.playerId = null;
      sendTo(existing.ws, { type: 'replaced', message: '같은 참가자가 다른 연결에서 다시 접속했습니다.' });
      existing.ws.close(4001, 'replaced');
    }
  }

  function start() {
    return new Promise((resolve, reject) => {
      if (server) { resolve(); return; }
      initialize();

      // ws는 http 서버의 error를 WebSocketServer로도 다시 올린다. 한쪽만 들으면
      // 나머지 한쪽이 "듣는 사람 없는 error"가 되어 결국 스택 트레이스로 죽는다.
      let settled = false;
      const onError = (err) => {
        if (settled) return;
        settled = true;
        cleanup();
        reject(err);
      };
      server.on('error', onError);
      wss.on('error', onError);

      server.listen(port, bindHost, () => {
        if (settled) return;
        settled = true;
        log(`[서버 시작] 포트 ${port} (${bindHost})`);
        resolve();
      });
    });
  }

  function cleanup() {
    if (room) room.dispose();
    for (const game of cardGames()) if (game.room) game.room.dispose();
    if (pingTimer) { clearInterval(pingTimer); pingTimer = null; }
    for (const client of clients) {
      try { client.ws.terminate(); } catch { /* 이미 끊김 */ }
    }
    clients.clear();
    for (const client of [...cardGames().flatMap((game) => [...game.clients]), ...portalClients]) {
      try { client.ws.terminate(); } catch { /* 이미 닫힘 */ }
    }
    for (const game of cardGames()) game.clients.clear();
    portalClients.clear();
    lastPortalJson = null;
    if (wss) { try { wss.close(); } catch { /* 무시 */ } wss = null; }
    if (server) { try { server.close(); } catch { /* 무시 */ } server = null; }
    room = null;
    for (const game of cardGames()) game.room = null;
    initialized = false;
  }

  function stop() {
    return new Promise((resolve) => {
      if (!server) { resolve(); return; }
      log('[서버 중지]');
      cleanup();
      // 소켓이 완전히 닫힐 틈을 준다. 같은 포트를 바로 다시 열 수 있어야 한다.
      setTimeout(resolve, 100);
    });
  }

  return {
    start,
    stop,
    // Vercel WebSocket Function은 포트를 직접 열지 않고 http.Server를 export한다.
    // LAN/Electron 실행 경로는 기존 start()를 그대로 사용한다.
    getHttpServer() {
      initialize();
      return server;
    },
    port,
    isRunning: () => server !== null,
    playerCount: () => [...clients].filter((c) => c.playerId).length,
  };
}

module.exports = { createGameServer, CARD_GAME_ACTIONS };
