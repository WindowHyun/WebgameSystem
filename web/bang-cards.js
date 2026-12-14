'use strict';

/**
 * 뱅!의 카드 80장·캐릭터 16명·인원별 역할. 규칙 처리는 web/bang-room.js에 있다.
 * 글(이름·설명)은 서버가 상태에 실어 보내므로 화면에는 같은 표가 없다.
 */

// weapon은 사정거리. equip은 내려놓고 계속 쓰는 파란 카드.
const CARDS = {
  bang: { name: '뱅!', icon: '💥', text: '사정거리 안의 한 명을 쏩니다. 한 차례에 1장만 쓸 수 있습니다.' },
  missed: { name: '빗나감!', icon: '💨', text: '뱅!이나 기관총을 피합니다.' },
  beer: { name: '맥주', icon: '🍺', text: '생명력 1 회복. 두 명만 남아도 쓸 수 있습니다. 죽을 피해를 받으면 자동으로 마십니다.' },
  panic: { name: '강탈!', icon: '🫳', text: '거리 1인 사람의 손패 한 장을 무작위로 가져옵니다. 앞에 놓인 장비와 다이너마이트는 가져올 수 없습니다.' },
  catbalou: { name: '캣 벌루', icon: '🗑️', text: '아무나 한 명의 앞에 놓인 장비 한 장을 버리게 합니다. 손패와 다이너마이트는 고를 수 없습니다.' },
  duel: { name: '결투', icon: '⚔️', text: '상대부터 번갈아 뱅!을 냅니다. 먼저 못 내는 사람이 생명력 1을 잃습니다.' },
  store: { name: '잡화점', icon: '🏪', text: '살아 있는 사람 수만큼 카드를 펼치고, 나부터 한 장씩 가져갑니다.' },
  indians: { name: '인디언!', icon: '🏹', text: '나를 뺀 모두가 뱅!을 한 장 버리지 않으면 생명력 1을 잃습니다.' },
  stagecoach: { name: '역마차', icon: '🐎', text: '카드 2장을 뽑습니다.' },
  wellsfargo: { name: '웰스파고', icon: '💰', text: '카드 3장을 뽑습니다.' },
  gatling: { name: '기관총', icon: '🔥', text: '나를 뺀 모두에게 뱅!을 쏩니다.' },
  saloon: { name: '주점', icon: '🍻', text: '살아 있는 모두가 생명력 1을 회복합니다.' },
  barrel: { name: '술통', icon: '🛢️', equip: true, text: '총에 맞을 때 카드를 펼쳐 ♥이면 피합니다.' },
  scope: { name: '조준경', icon: '🔭', equip: true, text: '내가 보는 다른 사람과의 거리가 1 줄어듭니다.' },
  mustang: { name: '야생마', icon: '🐴', equip: true, text: '다른 사람이 보는 나와의 거리가 1 늘어납니다.' },
  jail: { name: '감옥', icon: '⛓️', equip: true, text: '다른 사람 앞에 놓습니다. 그 차례에 ♥을 펼치지 못하면 차례를 건너뜁니다. 보안관에게는 못 씁니다.' },
  dynamite: { name: '다이너마이트', icon: '🧨', equip: true, text: '내 차례마다 카드를 펼쳐 ♠2~9이면 생명력 3을 잃고, 아니면 다음 사람에게 넘어갑니다.' },
  volcanic: { name: '볼캐닉', icon: '🔫', equip: true, weapon: 1, text: '사정거리 1. 뱅!을 몇 장이든 쓸 수 있습니다.' },
  schofield: { name: '스코필드', icon: '🔫', equip: true, weapon: 2, text: '사정거리 2.' },
  remington: { name: '레밍턴', icon: '🔫', equip: true, weapon: 3, text: '사정거리 3.' },
  carabine: { name: '카빈', icon: '🔫', equip: true, weapon: 4, text: '사정거리 4.' },
  winchester: { name: '윈체스터', icon: '🔫', equip: true, weapon: 5, text: '사정거리 5.' },
};

// 원작 80장의 무늬·숫자. 'S10 H4'처럼 적는다(S♠ H♥ D♦ C♣). 판정(술통·감옥·다이너마이트)이 이 값을 쓴다.
const DECK_LIST = {
  bang: 'SA D2 D3 D4 D5 D6 D7 D8 D9 D10 DJ DQ DK DA C2 C3 C4 C5 C6 C7 C8 C9 HQ HK HA',
  missed: 'C10 CJ CQ CK CA S2 S3 S4 S5 S6 S7 S8',
  beer: 'H6 H7 H8 H9 H10 HJ',
  panic: 'HJ HQ HA D8',
  catbalou: 'HK D9 D10 DJ',
  duel: 'DQ SJ C8',
  store: 'C9 SQ',
  indians: 'DK DA',
  stagecoach: 'S9 S9',
  wellsfargo: 'H3',
  gatling: 'H10',
  saloon: 'H5',
  barrel: 'SQ SK',
  scope: 'SA',
  mustang: 'H8 H9',
  jail: 'SJ H4 S10',
  dynamite: 'H2',
  volcanic: 'S10 C10',
  schofield: 'CJ CQ SK',
  remington: 'CK',
  carabine: 'CA',
  winchester: 'S8',
};

function buildDeck() {
  const deck = [];
  for (const [key, list] of Object.entries(DECK_LIST)) {
    for (const code of list.split(' ')) deck.push({ id: `c${deck.length + 1}`, key, suit: code[0], rank: code.slice(1) });
  }
  return deck;
}

const CHARACTERS = {
  bart: { name: '바트 캐시디', hp: 4, text: '생명력을 잃을 때마다 카드를 1장 뽑습니다.' },
  blackjack: { name: '블랙 잭', hp: 4, text: '뽑는 두 번째 카드가 ♥·♦이면 공개하고 1장 더 뽑습니다.' },
  janet: { name: '캘러미티 자넷', hp: 4, text: '뱅!을 빗나감!으로, 빗나감!을 뱅!으로 쓸 수 있습니다.' },
  gringo: { name: '엘 그링고', hp: 3, text: '다른 사람에게 피해를 입으면 그 사람 손에서 카드를 1장 가져옵니다.' },
  jesse: { name: '제시 존스', hp: 4, text: '첫 번째 카드를 다른 사람의 손에서 뽑을 수 있습니다.' },
  jourdonnais: { name: '주르도네', hp: 4, text: '술통을 늘 가진 것처럼 총을 피할 기회가 있습니다.' },
  kit: { name: '키트 칼슨', hp: 4, text: '카드 3장을 보고 2장을 가진 뒤 1장은 도로 올려놓습니다.' },
  lucky: { name: '럭키 듀크', hp: 4, text: '카드를 펼쳐 판정할 때 2장을 펼쳐 좋은 것을 고릅니다.' },
  paul: { name: '폴 리그레트', hp: 3, text: '다른 사람이 보는 거리가 1 늘어납니다.' },
  pedro: { name: '페드로 라미레즈', hp: 4, text: '첫 번째 카드를 버린 카드 맨 위에서 가져올 수 있습니다.' },
  rose: { name: '로즈 둘란', hp: 4, text: '다른 사람을 보는 거리가 1 줄어듭니다.' },
  sid: { name: '시드 케첨', hp: 4, text: '카드 2장을 버리고 생명력 1을 회복할 수 있습니다.' },
  slab: { name: '슬랩 더 킬러', hp: 4, text: '내 뱅!을 피하려면 빗나감!이 2장 필요합니다.' },
  suzy: { name: '수지 라파예트', hp: 4, text: '손에 카드가 없으면 1장을 뽑습니다.' },
  vulture: { name: '벌처 샘', hp: 4, text: '죽은 사람의 카드를 모두 가져옵니다.' },
  willy: { name: '윌리 더 키드', hp: 4, text: '뱅!을 몇 장이든 쓸 수 있습니다.' },
};

const ROLES = {
  sheriff: { name: '보안관', goal: '무법자와 배신자를 모두 없애면 승리합니다.' },
  deputy: { name: '부관', goal: '보안관을 지키고 무법자와 배신자를 모두 없애면 승리합니다.' },
  outlaw: { name: '무법자', goal: '보안관을 없애면 승리합니다.' },
  duelist: { name: '결투자', goal: '역할 없이 능력 카드만으로 겨룹니다. 상대를 먼저 쓰러뜨리면 승리합니다.' },
  renegade: { name: '배신자', goal: '혼자 끝까지 살아남으면 승리합니다. 보안관은 마지막에 없애야 합니다.' },
};

const ROLES_BY_COUNT = {
  // 3명은 이 4장 중 3장을 나눠 갖는다(1장은 남는다).
  3: ['sheriff', 'outlaw', 'outlaw', 'renegade'],
  4: ['sheriff', 'renegade', 'outlaw', 'outlaw'],
  5: ['sheriff', 'renegade', 'outlaw', 'outlaw', 'deputy'],
  6: ['sheriff', 'renegade', 'outlaw', 'outlaw', 'outlaw', 'deputy'],
  7: ['sheriff', 'renegade', 'outlaw', 'outlaw', 'outlaw', 'deputy', 'deputy'],
};

module.exports = { CARDS, CHARACTERS, ROLES, ROLES_BY_COUNT, buildDeck };
