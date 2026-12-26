'use strict';

/**
 * 카드 게임 요청 형식 검사(web/protocol.js의 validateCardGameMessage).
 *
 *   - 화면(public/poker.js·blackjack.js·holdem.js·mind.js·galpang.js·yacht.js·clue.js·penguin.js·roulette.js·kart.js)이 실제로 보내는 요청은 모두 통과한다.
 *     여기서 막히면 그 버튼이 통째로 안 먹는다.
 *   - 형식이 틀린 요청(모르는 type, 문자열 불리언, 객체 ID, 너무 긴 이름 등)은 방에 닿기 전에 거절한다.
 *   - 게임마다 자기 요청만 받는다(포커에 hit, 블랙잭에 starVote 등은 거절).
 *   - 형식 검사 표(web/protocol.js)와 방이 처리하는 표(web/game-server.js)가 같은 요청을 말한다.
 *     한쪽에만 추가하면 "검사는 통과했는데 아무 일도 안 일어나는" 요청이나 "처리는 되는데 늘
 *     거절되는" 버튼이 생긴다.
 *
 * 실행: node test/card-protocol-test.js
 */

const { validateCardGameMessage, CARD_GAME_MESSAGES } = require('../web/protocol');
const { CARD_GAME_ACTIONS } = require('../web/game-server');

let pass = 0;
let fail = 0;
function check(name, ok, detail) {
  if (ok) { pass += 1; console.log(`  PASS  ${name}`); }
  else { fail += 1; console.log(`  FAIL  ${name}${detail ? '  (' + detail + ')' : ''}`); }
}

const ID = 'a1b2c3d4e5f60718';
const TOKEN = 'f'.repeat(36);
// 화면이 보내는 모양 그대로(금액 칸을 비우면 Number('')=0, 글자를 넣으면 NaN → JSON에서 null).
const COMMON = [
  { type: 'ping' },
  { type: 'cover' },
  { type: 'coverState', covered: true },
  { type: 'coverState', covered: false },
  { type: 'join', nickname: '김하늘', token: null },
  { type: 'join', nickname: '김하늘', token: TOKEN },
  { type: 'join', nickname: '😀'.repeat(12) },
  // iPhone 한글 입력기는 입력칸의 24자 제한을 넘기는 일이 있다. 받아 두고 방이 24자로 자른다.
  { type: 'join', nickname: '가'.repeat(30) },
  { type: 'ready', ready: true },
  { type: 'leave' },
  { type: 'start' },
];
const BETTING = [
  { type: 'baseBet', amount: 1000 },
  { type: 'baseBet', amount: 0 },
  { type: 'baseBet', amount: null },
  { type: 'baseBetVote', proposalId: ID, agree: true },
  { type: 'call' },
  { type: 'raise', amount: 100 },
  { type: 'raise', amount: 150.5 },
  { type: 'allin' },
  { type: 'fold' },
  { type: 'donate', targetId: ID, amount: 100 },
];
const SENT = {
  poker: [...COMMON, ...BETTING],
  blackjack: [...COMMON, ...BETTING, { type: 'hit' }, { type: 'stand' }],
  // 인디언 포커와 같은 요청이다(기본 배팅금이 곧 빅 블라인드).
  holdem: [...COMMON, ...BETTING],
  mind: [
    ...COMMON,
    { type: 'focus', focused: true },
    { type: 'focus', focused: false },
    { type: 'focus' },
    { type: 'pause' },
    { type: 'play' },
    { type: 'star' },
    { type: 'starVote', voteId: ID, agree: false },
  ],
  // 준비·시작은 다른 게임과 같고, 판을 바꾸는 조작은 모두 명령어 한 줄이다. 제안에 대한 찬반은 vote(Enter만 친 빈 줄도 받는다).
  galpang: [
    ...COMMON,
    { type: 'vote', proposalId: ID, agree: true },
    { type: 'vote', proposalId: ID, agree: false },
    { type: 'command', line: 'remove 3 5' },
    { type: 'command', line: 'guess 5' },
    { type: 'command', line: 'next' },
    { type: 'command', line: '' },
    { type: 'command', line: '가'.repeat(100) },
  ],
  // 주사위 게임: 굴리기·고정할 주사위(5개 각각 true/false)·기록할 칸.
  yacht: [
    ...COMMON,
    { type: 'roll' },
    { type: 'hold', held: [true, false, false, true, false] },
    { type: 'hold', held: [false, false, false, false, false] },
    { type: 'score', category: 'yacht' },
    { type: 'score', category: 'littleStraight' },
  ],
  penguin: [
    ...COMMON,
    { type: 'hit', cell: 0, power: 0 },
    { type: 'hit', cell: 36, power: 1 },
  ],
  roulette: [
    ...COMMON,
    { type: 'spin' },
    { type: 'pull' },
  ],
  kart: [
    ...COMMON,
    { type: 'track', track: 'meadow' },
    { type: 'bots', on: false },
    { type: 'move', x: 1.25, z: -40, a: 3.1, v: 30, slip: 0.5, flags: 3, fix: 0 },
    { type: 'move', x: 1.25, z: -40, a: 3.1, v: 30, slip: 0.5, flags: 3, fix: 0, t: 1200, bump: [2, 3.5, -1] },
    { type: 'use' },
    { type: 'swap' },
    { type: 'nitro' },
    { type: 'look', look: 3 },
  ],
  bang: [
    ...COMMON,
    { type: 'play', card: 'c1' },
    { type: 'play', card: 'c1', target: ID },
    { type: 'play', card: 'c1', target: ID, pick: 'hand' },
    { type: 'respond', card: 'c2' },
    { type: 'respond', card: null },
    { type: 'choose', choice: 'deck' },
    { type: 'endTurn' },
    { type: 'discard', card: 'c3' },
    { type: 'heal', cards: ['c1', 'c2'] },
  ],
  // 보드 추리 게임: 굴리기·비밀 통로·이동(방 또는 칸)·추측·카드 보여 주기·고발·차례 끝내기.
  clue: [
    ...COMMON,
    { type: 'roll' },
    { type: 'pick', suspect: 'plum' },
    { type: 'pick', suspect: null },
    { type: 'pick' },
    { type: 'passage' },
    { type: 'stay' },
    { type: 'useHint', kind: 'peek' },
    { type: 'useHint', kind: 'extraSuggest' },
    { type: 'move', room: 'library' },
    { type: 'move', x: 7, y: 3 },
    { type: 'move', x: 0, y: 0 },
    { type: 'suggest', suspect: 'plum', weapon: 'rope' },
    { type: 'show', card: 'dagger' },
    { type: 'accuse', suspect: 'green', weapon: 'rope', room: 'kitchen' },
    { type: 'endTurn' },
  ],
};

for (const [game, messages] of Object.entries(SENT)) {
  const rejected = messages.map((m) => [m, validateCardGameMessage(game, m)]).filter(([, why]) => why);
  check(`${game}: 화면이 보내는 요청 ${messages.length}가지는 모두 통과한다`, rejected.length === 0,
    rejected.map(([m, why]) => `${JSON.stringify(m)} → ${why}`).join(' / '));
}

const BAD = [
  ['객체가 아닌 요청', 'poker', null],
  ['배열', 'poker', []],
  ['type 없음', 'poker', { amount: 100 }],
  ['모르는 type', 'poker', { type: 'nonsense' }],
  ['프로토타입 이름 type', 'poker', { type: '__proto__' }],
  ['문자열 금액', 'poker', { type: 'raise', amount: '100' }],
  ['객체 금액', 'blackjack', { type: 'donate', targetId: ID, amount: { $gt: 0 } }],
  ['객체 ID', 'poker', { type: 'baseBetVote', proposalId: { $ne: null }, agree: true }],
  ['빈 ID', 'mind', { type: 'starVote', voteId: '', agree: true }],
  ['문자열 불리언(ready)', 'poker', { type: 'ready', ready: 'true' }],
  ['문자열 불리언(focused)', 'mind', { type: 'focus', focused: 'yes' }],
  ['문자열 불리언(covered)', 'blackjack', { type: 'coverState', covered: 1 }],
  ['빈 이름', 'mind', { type: 'join', nickname: '   ' }],
  ['너무 긴 이름', 'poker', { type: 'join', nickname: 'x'.repeat(65) }],
  ['너무 긴 토큰', 'blackjack', { type: 'join', nickname: '갑', token: 'x'.repeat(65) }],
  ['포커에 블랙잭 요청', 'poker', { type: 'hit' }],
  ['홀덤에 블랙잭 요청', 'holdem', { type: 'stand' }],
  ['홀덤에 더 마인드 요청', 'holdem', { type: 'play' }],
  ['홀덤의 문자열 금액', 'holdem', { type: 'raise', amount: '100' }],
  ['홀덤의 객체 ID 투표', 'holdem', { type: 'baseBetVote', proposalId: { $ne: null }, agree: true }],
  ['홀덤에 갈팡질팡 명령', 'holdem', { type: 'command', line: 'next' }],
  ['블랙잭에 더 마인드 요청', 'blackjack', { type: 'starVote', voteId: ID, agree: true }],
  ['더 마인드에 배팅 요청', 'mind', { type: 'raise', amount: 100 }],
  ['갈팡질팡의 준비는 불리언이어야 한다', 'galpang', { type: 'ready', ready: 'true' }],
  ['갈팡질팡 투표에 ID 없음', 'galpang', { type: 'vote', agree: true }],
  ['갈팡질팡 투표에 객체 ID', 'galpang', { type: 'vote', proposalId: { $ne: null }, agree: true }],
  ['갈팡질팡 투표의 찬반이 문자열', 'galpang', { type: 'vote', proposalId: ID, agree: 'true' }],
  ['갈팡질팡에 수리검 투표 요청', 'galpang', { type: 'starVote', voteId: ID, agree: true }],
  ['갈팡질팡에 더 마인드 요청', 'galpang', { type: 'play' }],
  ['야추다이스에 배팅 요청', 'yacht', { type: 'raise', amount: 100 }],
  ['야추다이스 고정이 4개뿐', 'yacht', { type: 'hold', held: [true, false, true, false] }],
  ['야추다이스 고정이 6개', 'yacht', { type: 'hold', held: [true, false, true, false, true, false] }],
  ['야추다이스 고정이 불리언이 아님', 'yacht', { type: 'hold', held: [1, 0, 1, 0, 1] }],
  ['야추다이스 고정이 배열이 아님', 'yacht', { type: 'hold', held: 'ttttt' }],
  ['야추다이스 고정 없음', 'yacht', { type: 'hold' }],
  ['야추다이스 칸 이름 없음', 'yacht', { type: 'score' }],
  ['야추다이스 칸 이름이 객체', 'yacht', { type: 'score', category: { $ne: null } }],
  ['야추다이스 칸 이름이 빈 문자열', 'yacht', { type: 'score', category: '' }],
  ['야추다이스 칸 이름이 너무 김', 'yacht', { type: 'score', category: 'x'.repeat(65) }],
  ['포커에 야추다이스 요청', 'poker', { type: 'roll' }],
  ['카트 위치가 문자열', 'kart', { type: 'move', x: '1', z: 0, a: 0, v: 0, slip: 0, flags: 0, fix: 0 }],
  ['카트 위치가 null(NaN)', 'kart', { type: 'move', x: null, z: 0, a: 0, v: 0, slip: 0, flags: 0, fix: 0 }],
  ['카트 위치가 터무니없이 멈', 'kart', { type: 'move', x: 1e9, z: 0, a: 0, v: 0, slip: 0, flags: 0, fix: 0 }],
  ['카트 부딪힘에 힘이 문자열', 'kart', { type: 'move', x: 1, z: 0, a: 0, v: 0, slip: 0, flags: 0, fix: 0, bump: [1, '5', 0] }],
  ['카트 캐릭터가 소수', 'kart', { type: 'look', look: 1.5 }],
  ['카트 트랙이 객체', 'kart', { type: 'track', track: { $ne: null } }],
  ['뱅에 카드 없이 쓰기', 'bang', { type: 'play' }],
  ['뱅 대상이 객체', 'bang', { type: 'play', card: 'c1', target: { $ne: null } }],
  ['뱅 대응에 카드 항목 없음', 'bang', { type: 'respond' }],
  ['뱅 회복 카드가 1장', 'bang', { type: 'heal', cards: ['c1'] }],
  ['클루에 배팅 요청', 'clue', { type: 'raise', amount: 100 }],
  ['클루 힌트 카드 사용에 종류 없음', 'clue', { type: 'useHint' }],
  ['클루 힌트 카드 종류가 객체', 'clue', { type: 'useHint', kind: { $ne: null } }],
  ['클루 힌트 카드 종류가 너무 김', 'clue', { type: 'useHint', kind: 'x'.repeat(65) }],
  ['클루 말 선택이 객체', 'clue', { type: 'pick', suspect: { $ne: null } }],
  ['클루 말 선택이 숫자', 'clue', { type: 'pick', suspect: 5 }],
  ['클루 말 선택 이름이 너무 김', 'clue', { type: 'pick', suspect: 'x'.repeat(65) }],
  ['클루 이동에 목적지 없음', 'clue', { type: 'move' }],
  ['클루 이동 칸이 소수', 'clue', { type: 'move', x: 1.5, y: 2 }],
  ['클루 이동 칸이 문자열', 'clue', { type: 'move', x: '1', y: '2' }],
  ['클루 이동 칸이 음수', 'clue', { type: 'move', x: -1, y: 2 }],
  ['클루 이동 방이 객체', 'clue', { type: 'move', room: { $ne: null } }],
  ['클루 추측에 흉기 없음', 'clue', { type: 'suggest', suspect: 'plum' }],
  ['클루 추측 범인이 객체', 'clue', { type: 'suggest', suspect: { $ne: null }, weapon: 'rope' }],
  ['클루 고발에 장소 없음', 'clue', { type: 'accuse', suspect: 'plum', weapon: 'rope' }],
  ['클루 카드 이름이 너무 김', 'clue', { type: 'show', card: 'x'.repeat(65) }],
  ['클루 카드 이름 없음', 'clue', { type: 'show' }],
  ['야추다이스에 클루 요청', 'yacht', { type: 'suggest', suspect: 'plum', weapon: 'rope' }],
  ['클루에 야추다이스 요청', 'clue', { type: 'hold', held: [true, true, true, true, true] }],
  ['줄이 없는 명령', 'galpang', { type: 'command' }],
  ['숫자 명령', 'galpang', { type: 'command', line: 5 }],
  ['객체 명령', 'galpang', { type: 'command', line: { $gt: '' } }],
  ['너무 긴 명령(101자)', 'galpang', { type: 'command', line: 'x'.repeat(101) }],
  ['포커에 갈팡질팡 명령', 'poker', { type: 'command', line: 'next' }],
  ['모르는 게임', 'liar', { type: 'ping' }],
  ['프로토타입 이름 게임', '__proto__', { type: 'ping' }],
];
for (const [name, game, msg] of BAD) {
  const why = validateCardGameMessage(game, msg);
  check(`거절: ${name}`, typeof why === 'string' && why.length > 0, `${JSON.stringify(msg)} → ${why}`);
}

// 서버가 게임과 상관없이 먼저 처리하는 요청(web/game-server.js의 카드 게임 연결 처리).
const BUILT_IN = ['ping', 'cover', 'coverState', 'join', 'leave'];
const sameList = (a, b) => JSON.stringify([...a].sort()) === JSON.stringify([...b].sort());
check('형식 검사 표와 처리 표가 같은 게임들을 말한다', sameList(Object.keys(CARD_GAME_MESSAGES), Object.keys(CARD_GAME_ACTIONS)),
  `검사 ${Object.keys(CARD_GAME_MESSAGES)} / 처리 ${Object.keys(CARD_GAME_ACTIONS)}`);
for (const game of Object.keys(CARD_GAME_MESSAGES)) {
  const accepted = Object.keys(CARD_GAME_MESSAGES[game]).filter((type) => !BUILT_IN.includes(type));
  const handled = Object.keys(CARD_GAME_ACTIONS[game] || {});
  check(`${game}: 형식 검사가 받는 요청과 방이 처리하는 요청이 같다`, sameList(accepted, handled),
    `검사만: ${accepted.filter((t) => !handled.includes(t)).join(',') || '-'} / 처리만: ${handled.filter((t) => !accepted.includes(t)).join(',') || '-'}`);
  const missing = BUILT_IN.filter((type) => !(type in CARD_GAME_MESSAGES[game]));
  check(`${game}: 서버가 먼저 처리하는 요청(ping·보스 키·참가·나가기)도 검사를 통과한다`, missing.length === 0, missing.join(','));
}
// 방이 받은 이름은 글자 단위로 24자까지만 쓴다.
{
  const { createPokerRoom } = require('../web/poker-room');
  const { createBlackjackRoom } = require('../web/blackjack-room');
  const { createHoldemRoom } = require('../web/holdem-room');
  const { createMindRoom } = require('../web/mind-room');
  const { createGalpangRoom } = require('../web/galpang-room');
  const { createYachtRoom } = require('../web/yacht-room');
  const { createClueRoom } = require('../web/clue-room');
  const { createPenguinRoom } = require('../web/penguin-room');
  const { createRouletteRoom } = require('../web/roulette-room');
  const { createKartRoom } = require('../web/kart-room');
  const { createBangRoom } = require('../web/bang-room');
  for (const [game, create] of [['poker', createPokerRoom], ['blackjack', createBlackjackRoom], ['holdem', createHoldemRoom], ['mind', createMindRoom], ['galpang', createGalpangRoom], ['yacht', createYachtRoom], ['clue', createClueRoom], ['penguin', createPenguinRoom], ['roulette', createRouletteRoom], ['bang', createBangRoom], ['kart', createKartRoom]]) {
    const room = create({ onChange() {}, onAction() {} });
    try {
      const joined = room.join({ nickname: '가'.repeat(30) });
      const emoji = room.join({ nickname: '😀'.repeat(30) });
      // [리뷰] 여러 코드 포인트로 된 글자(가족 이모지 = 사람 셋을 잇는 ZWJ 조합, 국기 = 두 글자 조합)도
      // 한 글자로 센다. 예전에는 코드 포인트로 잘라 24번째에 걸린 가족·국기 이모지가 반으로 갈렸다.
      const family = '👨‍👩‍👧';
      const flag = '🇰🇷';
      const combined = room.join({ nickname: '나'.repeat(23) + family + flag });
      const names = [joined, emoji, combined].map((r) => (r && r.playerId ? room.stateFor(r.playerId).players.find((p) => p.id === r.playerId).nickname : null));
      check(`${game}: 긴 이름은 24글자로 잘라 들어간다(이모지도 반으로 쪼개지지 않는다)`,
        names[0] === '가'.repeat(24) && names[1] === '😀'.repeat(24), names.map((n) => n && `${Array.from(n).length}자`).join(', '));
      check(`${game}: 가족·국기 이모지처럼 합쳐진 글자도 한 글자로 세고 갈라지지 않는다`,
        names[2] === '나'.repeat(23) + family, JSON.stringify(names[2]));
    } finally {
      if (room.dispose) room.dispose();
    }
  }
}

// 라이어 방도 같은 자르기(web/protocol.js의 cleanNickname)를 쓴다.
{
  const { createRoom } = require('../web/room');
  const room = createRoom({ onChange() {} });
  try {
    const flag = '🇰🇷';
    const r = room.join({ nickname: '라'.repeat(23) + flag + flag });
    const me = r && r.playerId ? room.stateFor(r.playerId).players.find((p) => p.id === r.playerId) : null;
    check('라이어: 국기 이모지가 24번째에 걸려도 반으로 갈라지지 않는다', !!me && me.nickname === '라'.repeat(23) + flag, JSON.stringify(me && me.nickname));
  } finally {
    if (room.dispose) room.dispose();
  }
}

console.log(`\n카드 게임 요청 형식: ${pass}개 통과, ${fail}개 실패`);
process.exit(fail ? 1 : 0);
