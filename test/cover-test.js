'use strict';

/**
 * [요청] 보스 키 - 우클릭하면 화면 전체가 업무 화면처럼 보이는 그림으로 덮인다.
 *
 *   - 모든 페이지(포털·라이어·포커·블랙잭)에서 우클릭 한 번에 덮이고, 그림이 실제로 뜬다
 *   - 브라우저 탭 제목도 게임 이름 대신 그림에 맞는 제목으로 바뀐다
 *   - 다시 우클릭하거나 Esc를 누르면 원래 화면·제목으로 돌아온다
 *   - 가려진 동안 누른 키는 게임으로 새지 않는다
 *   - 라이어 참가자 목록 우클릭(강퇴 메뉴)은 그대로 둔다
 *   - 카드 게임 기부 창은 왼쪽 클릭으로 계속 열린다
 *   - 폰 길게 누르기로는 덮이지 않는다
 *   - [요청] 폰은 두 손가락을 함께 대고 1.5초 누르고 있으면 모두의 화면을 가린다(한 번 더 하면 돌아온다).
 *     짧은 톡·두 엄지가 잠깐 겹친 것·1.5초 전에 뗀 것·확대·세 손가락·오래 대고 있던 엄지에 나중에
 *     닿은 손가락으로는 바뀌지 않는다. 누르던 참가자 줄이 다시 그려져도 손가락을 놓치지 않는다.
 *     스크롤을 막는 touchmove 리스너는 재는 동안에만 붙는다
 *   - 누르고 있던 중에 남이 가리면 손을 떼도 풀리지 않는다(그림 위에서 시작한 누르기만 푼다)
 *   - [요청] 세로로 든 폰은 모바일 쇼핑몰 화면(5장 중 무작위)으로 가린다. 가로로 돌린 폰,
 *     PC의 세로 창(좁혀도), 세로로 든 태블릿은 PC 쇼핑몰 화면이다
 *   - [모바일] 폰(우클릭·Esc가 없다)은 남이 가린 화면을 한 번 눌러 푼다. 연달아 누른 손가락은
 *     드러난 버튼을 누르지 않는다. 데스크톱 마우스 왼쪽 클릭으로는 풀리지 않는다
 *   - [요청] 한 명이 가리면 접속한 모든 사람(다른 게임·포털 포함)의 화면도 가려진다.
 *     돌아오는 것은 각자 하고, 누가 가렸는지 관리 로그에 남는다
 *   - [요청] 가려진 동안은 그 사람을 기다리는 제한시간도 멈추고, 화면의 남은 시간도 멈춰 보인다
 *   - [요청] 우클릭은 누가 어디서 누르든 무조건 모두의 화면을 가린다(포털·입력칸 위·연달아 눌러도)
 */

const { chromium, devices } = require('playwright');
const { createGameServer } = require('../web/game-server');

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
let pass = 0;
let fail = 0;
function check(name, ok, detail) {
  if (ok) { pass += 1; console.log(`  PASS  ${name}`); }
  else { fail += 1; console.log(`  FAIL  ${name}${detail ? '  (' + detail + ')' : ''}`); }
}
const COVER = `(() => {
  const el = document.getElementById('boss-cover');
  if (!el) return null;
  const img = el.querySelector('img');
  const box = el.getBoundingClientRect();
  return { src: img.getAttribute('src'), loaded: img.complete && img.naturalWidth > 0,
    full: box.width === innerWidth && box.height === innerHeight, title: document.title };
})()`;

async function enter(browser, port, game, name, options) {
  const context = await browser.newContext(options || { viewport: { width: 1440, height: 900 } });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  await page.goto(`http://127.0.0.1:${port}/`);
  await page.fill('#nickname', name);
  await page.press('#nickname', 'Enter');
  if (game) {
    await page.click(`.game-card.${game}`);
    // 포털에서 들어가면 라이어도 자동으로 입장한다.
    await page.waitForSelector(game === 'liar' ? '#screen-game:not(.hidden)' : '#players .player', { timeout: 15000 });
  }
  page.errors = errors;
  return page;
}

async function basic(page, label) {
  const before = await page.title();
  await page.mouse.click(700, 60, { button: 'right' });
  await wait(250);
  const shown = await page.evaluate(COVER);
  check(`${label}: 우클릭하면 화면 전체가 덮인다`, !!shown && shown.full, JSON.stringify(shown));
  check(`${label}: 그림이 실제로 뜬다`, !!shown && shown.loaded && /^cover-\d+\.webp$/.test(shown.src), JSON.stringify(shown));
  check(`${label}: 탭 제목이 게임 이름이 아니다`, !!shown && shown.title !== before && /올리브영/.test(shown.title), shown && shown.title);
  await page.mouse.click(700, 60, { button: 'right' });
  await wait(200);
  check(`${label}: 다시 우클릭하면 원래 화면·제목으로 돌아온다`, !(await page.evaluate(COVER)) && (await page.title()) === before);
  await page.mouse.click(700, 60, { button: 'right' });
  await page.keyboard.press('Escape');
  await wait(200);
  check(`${label}: Esc로도 돌아온다`, !(await page.evaluate(COVER)));
}

// 서버 로그(관리 로그)를 엿보기 위해 붙잡는다. 화면에는 그대로 흘려보낸다.
const serverLog = [];
const originalError = console.error;
console.error = (...args) => { serverLog.push(args.join(' ')); originalError(...args); };

(async () => {
  const port = 4595;
  const server = createGameServer({ port, host: '127.0.0.1' });
  await server.start();
  const browser = await chromium.launch();
  try {
    console.log('\n=== 포털 ===');
    const portal = await enter(browser, port, null, '갑');
    await basic(portal, '포털');
    // 무작위: 여러 번 덮으면 두 그림이 모두 나온다(같은 그림 연속은 피한다).
    const seen = new Set();
    for (let i = 0; i < 6; i += 1) {
      await portal.mouse.click(700, 60, { button: 'right' }); await wait(80);
      seen.add((await portal.evaluate(COVER)).src);
      await portal.mouse.click(700, 60, { button: 'right' }); await wait(80);
    }
    check('그림은 무작위로 바뀐다(여러 번 덮으면 모든 그림이 나온다)', seen.size === 2, [...seen].join(', '));

    console.log('\n=== 라이어 ===');
    const liar = await enter(browser, port, 'liar', '갑');
    const other = await enter(browser, port, 'liar', '을');
    await liar.waitForFunction(() => document.querySelectorAll('#participant-list [data-player-id]').length === 2);
    await wait(400);
    await basic(liar, '라이어');
    // 입력하던 글자가 가려진 동안 게임으로 새지 않는다.
    await liar.click('#chat-input');
    await liar.mouse.click(700, 400, { button: 'right' });
    await liar.keyboard.type('비밀');
    await liar.keyboard.press('Enter');
    await liar.keyboard.press('Escape');
    await wait(300);
    const typed = await liar.inputValue('#chat-input');
    const chat = await other.textContent('#chat-messages');
    check('라이어: 가려진 동안 친 글자는 입력창에도 대화에도 들어가지 않는다', typed === '' && !chat.includes('비밀'), `입력창 "${typed}"`);
    // [요청] 우클릭은 어디서 누르든 무조건 모두의 화면을 가린다 - 입력칸 위도 마찬가지다.
    await liar.locator('#chat-input').click({ button: 'right' });
    await wait(300);
    check('라이어: 입력칸 위 우클릭도 가린다', !!(await liar.evaluate(COVER)));
    check('라이어: 그때 같은 방 사람 화면도 가려진다', !!(await other.evaluate(COVER)));
    await liar.keyboard.press('Escape');
    await other.keyboard.press('Escape');
    await wait(150);
    const profile = liar.locator('#participant-list [data-player-id]').last();
    await profile.click({ button: 'right' });
    await wait(300);
    const menu = await liar.evaluate(() => { const m = document.querySelector('#profile-menu:not(.hidden)'); return !!m && m.textContent.includes('강퇴'); });
    check('라이어: 참가자 목록 우클릭은 그대로 강퇴 메뉴를 연다(덮지 않는다)', menu && !(await liar.evaluate(COVER)));

    console.log('\n=== 포커 ===');
    const pa = await enter(browser, port, 'poker', '갑');
    const pb = await enter(browser, port, 'poker', '을');
    await wait(400);
    await basic(pa, '포커');
    await pa.locator('#players .player').last().click({ button: 'right' });
    await wait(200);
    check('포커: 참가자 줄을 우클릭해도 덮인다(기부 창보다 먼저)', !!(await pa.evaluate(COVER)) && !(await pa.isVisible('#donate')));
    await pa.keyboard.press('Escape');
    await pa.locator('#players .player').last().click();
    await wait(200);
    check('포커: 기부 창은 왼쪽 클릭으로 계속 열린다', await pa.isVisible('#donate'));
    void pb;

    console.log('\n=== 블랙잭 ===');
    const ba = await enter(browser, port, 'blackjack', '갑');
    await basic(ba, '블랙잭');

    console.log('\n=== 폰 ===');
    const phone = await enter(browser, port, 'poker', '병', devices['iPhone 13 Pro']);
    await phone.locator('#table').dispatchEvent('pointerdown', { pointerType: 'touch' });
    await phone.locator('#table').dispatchEvent('contextmenu');
    await wait(200);
    check('폰: 길게 누르기(터치에서 온 우클릭)로는 덮이지 않는다', !(await phone.evaluate(COVER)));

    // [요청] 세로로 든 폰은 모바일 쇼핑몰 화면으로 가린다(PC 캡처를 세로로 꽉 채우면 가운데만 잘려 보였다).
    const phoneSeen = new Set();
    const phoneTitles = new Set();
    let repeated = false;
    let previous = null;
    let firstShown = null;
    // 이 반복은 그림 고르기만 본다. 가림/풀림 알림(coverState)을 서버에 80번 보내면 요청 수 제한
    // (5초에 60개)에 걸려 바로 뒤의 버튼 누르기가 버려지므로, 반복하는 동안은 서버에 알리지 않게 막는다.
    await phone.evaluate(() => {
      window.muteCoverState = (event) => event.stopImmediatePropagation();
      document.addEventListener('boss-cover-state', window.muteCoverState, true);
    });
    for (let i = 0; i < 40; i += 1) {
      await phone.evaluate(() => window.bossCover.show());
      if (i === 0) {
        await phone.waitForFunction(() => { const img = document.querySelector('#boss-cover img'); return img && img.complete && img.naturalWidth > 0; });
        firstShown = await phone.evaluate(COVER);
      }
      const st = await phone.evaluate(COVER);
      phoneSeen.add(st.src);
      phoneTitles.add(st.title);
      if (st.src === previous) repeated = true;
      previous = st.src;
      await phone.keyboard.press('Escape');
    }
    await phone.evaluate(() => document.removeEventListener('boss-cover-state', window.muteCoverState, true));
    check('폰(세로): 모바일 쇼핑몰 화면으로 화면 전체를 가리고 그림이 실제로 뜬다',
      !!firstShown && firstShown.full && firstShown.loaded && [...phoneSeen].every((src) => /^cover-phone-[1-5]\.webp$/.test(src)),
      JSON.stringify(firstShown) + ' ' + [...phoneSeen].join(', '));
    check('폰(세로): 여러 번 가리면 다섯 그림이 모두 나오고 같은 그림이 연달아 나오지 않는다', phoneSeen.size === 5 && !repeated,
      `${phoneSeen.size}종, 연달아 ${repeated}`);
    check('폰(세로): 탭 제목도 그림에 맞는 올리브영 제목이다', [...phoneTitles].every((t) => /올리브영/.test(t)) && phoneTitles.size >= 4, [...phoneTitles].join(' / '));
    for (const [label, device] of [
      ['폰을 가로로 돌리면', devices['iPhone 13 Pro landscape']],
      ['PC에서 창을 반쪽으로 띄운 세로 창은', { viewport: { width: 960, height: 1040 } }],
      ['PC에서 폰 화면 폭만큼 좁힌 세로 창도', { viewport: { width: 720, height: 900 } }],
      ['세로로 든 태블릿은', devices['iPad Mini']],
      // [이슈] 터치 화면 노트북은 "hover가 안 된다"(hover: none)고 답하기도 한다. 예전에는 그래서
      // 창을 좁게 띄우면 PC에서 폰 그림이 떴다. 브라우저가 밝히는 기기 종류(PC)로 가린다.
      ['hover가 안 된다고 답하는 터치 화면 노트북에서 좁힌 세로 창도', { viewport: { width: 720, height: 900 }, isMobile: true, hasTouch: true }],
    ]) {
      const page = await enter(browser, port, null, '구경', device);
      await page.evaluate(() => window.bossCover.show());
      const st = await page.evaluate(COVER);
      check(`${label} PC 쇼핑몰 화면으로 가린다`, !!st && /^cover-\d+\.webp$/.test(st.src), JSON.stringify(st));
      await page.context().close();
    }
    // [이슈] 갤럭시 폰은 S펜·에어 뷰 때문에 "hover가 된다"고 답하기도 한다. 예전에는 그래서 폰에서 PC
    // 그림이 떴다. 터치·hover 흉내 없이 폰 UA만 준 세로 화면도 폰 그림이어야 한다.
    {
      const galaxy = devices['Galaxy S9+'];
      const page = await enter(browser, port, null, '갤럭시', { viewport: galaxy.viewport, userAgent: galaxy.userAgent, deviceScaleFactor: galaxy.deviceScaleFactor });
      const hover = await page.evaluate(() => matchMedia('(hover: hover)').matches);
      await page.evaluate(() => window.bossCover.show());
      const st = await page.evaluate(COVER);
      check('hover가 된다고 답하는 세로 폰(갤럭시)도 모바일 쇼핑몰 화면으로 가린다', hover && !!st && /^cover-phone-[1-5]\.webp$/.test(st.src), `hover ${hover} ${JSON.stringify(st)}`);
      await page.context().close();
    }

    console.log('\n=== 모두의 화면 ===');
    const fromPoker = await enter(browser, port, 'poker', '무');
    const inLiar = await enter(browser, port, 'liar', '기');
    const inBlackjack = await enter(browser, port, 'blackjack', '경');
    const onPortal = await enter(browser, port, null, '신');
    await wait(300);
    await fromPoker.mouse.click(700, 400, { button: 'right' });
    await wait(700);
    const states = await Promise.all([inLiar, inBlackjack, onPortal].map((p) => p.evaluate(COVER)));
    check('포커에서 한 명이 가리면 라이어·블랙잭·포털에 있는 사람 화면도 가려진다',
      states.every((st) => st && st.full && st.loaded), JSON.stringify(states));
    check('다른 사람 탭 제목도 쇼핑몰 제목으로 바뀐다', states.every((st) => st && /올리브영/.test(st.title)));
    await onPortal.keyboard.press('Escape');
    await wait(300);
    check('돌아오는 것은 각자 한다(한 사람이 돌아와도 남의 화면은 그대로)',
      !(await onPortal.evaluate(COVER)) && !!(await inLiar.evaluate(COVER)) && !!(await fromPoker.evaluate(COVER)));
    check('누가 가렸는지 관리 로그에 남는다',
      serverLog.some((l) => l.includes('[보스 키] 포커 무 > 모두의 화면을 가림')), serverLog.filter((l) => l.includes('보스 키')).join(' / '));
    // [모바일] 폰에는 우클릭도 Esc도 없다. 남이 가린 화면은 손가락으로 한 번 누르면 풀린다.
    check('폰: 남이 가린 화면이 폰에도 뜬다', !!(await phone.evaluate(COVER)));
    await fromPoker.mouse.click(700, 400);
    await wait(150);
    check('데스크톱: 마우스 왼쪽 클릭으로는 풀리지 않는다(우클릭·Esc만)', !!(await fromPoker.evaluate(COVER)));
    const readyLabel = () => phone.evaluate(() => document.getElementById('ready').textContent);
    const readyBefore = await readyLabel();
    const readyBox = await phone.evaluate(() => { const r = document.getElementById('ready').getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; });
    await phone.touchscreen.tap(readyBox.x, readyBox.y); // 그림을 한 번 누른다
    await phone.touchscreen.tap(readyBox.x, readyBox.y); // 풀리는지 몰라 연달아 누른 손가락
    await wait(250);
    check('폰: 가린 그림을 한 번 누르면 돌아온다', !(await phone.evaluate(COVER)));
    check('폰: 풀자마자 연달아 누른 손가락은 드러난 버튼을 누르지 않는다', (await readyLabel()) === readyBefore, `${readyBefore} → ${await readyLabel()}`);
    await wait(400);
    await phone.touchscreen.tap(readyBox.x, readyBox.y);
    await wait(300);
    check('폰: 조금 지나면 버튼은 그대로 눌린다', (await readyLabel()) !== readyBefore, await readyLabel());
    await fromPoker.keyboard.press('Escape');
    await fromPoker.mouse.click(700, 400, { button: 'right' });
    await wait(500);
    // 길게 누르기: 헤드리스 Chromium은 실제 폰처럼 길게 누르기를 알아보지 못하므로(떼면 click이 난다)
    // 폰이 보내는 순서(터치 pointerdown → contextmenu)를 그대로 흉내 낸다.
    await phone.locator('#boss-cover').dispatchEvent('pointerdown', { pointerType: 'touch' });
    const menuBlocked = await phone.evaluate(() => {
      const event = new MouseEvent('contextmenu', { bubbles: true, cancelable: true });
      document.getElementById('boss-cover').dispatchEvent(event);
      return event.defaultPrevented;
    });
    check('폰: 가린 그림을 길게 눌러도 풀리지 않고 이미지 저장 메뉴도 뜨지 않는다', !!(await phone.evaluate(COVER)) && menuBlocked);
    await phone.touchscreen.tap(60, 300);
    await wait(250);
    check('폰: 그다음 한 번 누르면 풀린다', !(await phone.evaluate(COVER)));
    // 아래 검사는 포털 화면이 풀려 있어야 한다(방금 다시 가린 것을 되돌린다).
    await onPortal.keyboard.press('Escape');
    // [요청] 포털에서 눌러도 게임 중인 사람까지 가려진다.
    await inLiar.keyboard.press('Escape');
    await wait(150);
    await onPortal.mouse.click(700, 400, { button: 'right' });
    await wait(400);
    check('포털에서 우클릭해도 게임 중인 사람 화면이 가려진다', !!(await onPortal.evaluate(COVER)) && !!(await inLiar.evaluate(COVER)));
    check('포털에서 가린 것도 관리 로그에 남는다', serverLog.some((l) => l.includes('[보스 키] 포털 접속자 > 모두의 화면을 가림')));
    // [요청] 쿨다운 없이 누를 때마다 모두에게 퍼진다 - 방금 누가 가렸어도, 같은 사람이 곧바로 다시 눌러도.
    for (const round of [1, 2]) {
      await inLiar.keyboard.press('Escape');
      await wait(100);
      await inBlackjack.mouse.click(700, 400, { button: 'right' }); // 가려져 있던 자기 화면을 풀고
      await inBlackjack.mouse.click(700, 400, { button: 'right' }); // 곧바로 다시 가린다
      await wait(300);
      check(`1초도 안 돼 다시 눌러도 모두에게 퍼진다 (${round}번째)`, !!(await inLiar.evaluate(COVER)));
    }

    console.log('\n=== 폰: 두 손가락 1.5초 누르기 ===');
    // [요청] 폰에는 우클릭이 없다. 두 손가락(두 엄지)을 함께 대고 1.5초 누르고 있으면 우클릭과 똑같이
    // 모두의 화면을 가린다. 짧은 톡이나 두 엄지가 잠깐 겹친 것으로는 바뀌지 않는다.
    for (const p of [phone, onPortal, fromPoker]) if (await p.evaluate(COVER)) { await p.keyboard.press('Escape'); await wait(100); }
    const touch = await phone.context().newCDPSession(phone);
    const press = (points) => touch.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: points });
    const move = (points) => touch.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: points });
    const release = (remaining = []) => touch.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: remaining });
    const A = { x: 110, y: 330, id: 1 };
    const B = { x: 270, y: 330, id: 2 };
    const covered = async () => !!(await phone.evaluate(COVER));

    await press([A, B]); await wait(80); await release(); await wait(2300);
    check('두 손가락으로 짧게 톡 치면 바뀌지 않는다', !(await covered()));
    await press([A]); await wait(60); await press([A, B]); await wait(60); await release([A]); await wait(60); await release(); await wait(2300);
    check('두 엄지가 잠깐 겹친 것(빠르게 번갈아 누르기)으로는 바뀌지 않는다', !(await covered()));
    await press([A, B]); await wait(1000); await release(); await wait(1500);
    check('1.5초가 되기 전에 떼면 바뀌지 않는다', !(await covered()));
    await press([A, B]); await wait(300); await move([{ ...A, x: A.x - 60 }, { ...B, x: B.x + 60 }]); await wait(2200); await release();
    check('두 손가락으로 벌려 확대하는 동작은 바뀌지 않는다', !(await covered()));
    await press([A, B, { x: 190, y: 480, id: 3 }]); await wait(2300); await release();
    check('세 손가락으로 누르고 있으면 바뀌지 않는다', !(await covered()));
    await press([A, B]); await wait(300); await move([{ ...A, y: A.y + 80 }, { ...B, y: B.y + 80 }]); await wait(2100); await release();
    check('두 손가락을 함께 크게 밀면(스크롤) 바뀌지 않는다', !(await covered()));

    // [이슈] 엄지로 꾹 누르고 있으면 손가락이 구르며 조금씩 밀린다. 예전에는 30px(5mm쯤)만 밀려도 조용히
    // 무효가 되어, 손을 뗐다 다시 눌러야 가려졌다("2초보다 더 길게 눌러야 뜬다").
    await press([A, B]);
    for (let step = 1; step <= 8; step += 1) {
      await wait(200);
      await move([{ ...A, x: A.x + step * 4, y: A.y + step * 2 }, { ...B, x: B.x + step * 3, y: B.y - step * 2 }]); // 끝에 48px·40px
    }
    await wait(700);
    const drifted = await covered();
    await release(); await wait(200);
    check('엄지가 누르는 동안 조금씩 밀려도(40~50px) 1.5초면 가려진다', drifted);
    if (drifted) { await phone.touchscreen.tap(190, 330); await wait(700); }
    // 첫 엄지가 두 번째를 기다리는 동안 밀린 것은 세지 않는다(두 손가락이 다 닿은 때부터 잰다).
    // (혼자 크게 밀리면 브라우저가 스크롤로 가져가므로 기다리는 동안은 조금만 민다)
    await press([A]); await wait(100); await move([{ ...A, x: A.x + 6 }]); await wait(100);
    const A2 = { ...A, x: A.x + 6 };
    await press([A2, B]); await wait(300); await move([{ ...A2, x: A2.x + 27 }, { ...B, x: B.x - 3 }]); await wait(2000); // 닿은 곳부터는 33px, 다 닿은 때부터는 27px
    const waited = await covered();
    await release(); await wait(200);
    check('첫 엄지가 두 번째를 기다리는 동안 밀린 것은 세지 않는다', waited);
    if (waited) { await phone.touchscreen.tap(190, 330); await wait(700); }

    // [이슈] 실제 폰에서는 누르고 버티는 동안 엄지가 조금씩 움직이고, 브라우저가 그걸 확대·스크롤로
    // 가져가며 누르기를 취소해 가려지지 않았다. 재는 동안의 작은 움직임은 브라우저에 넘기지 않고(기본 동작
    // 막음), 크게 벌리면(확대) 평소대로 넘긴다.
    await phone.evaluate(() => { window.__moves = []; document.addEventListener('touchmove', (e) => window.__moves.push(e.defaultPrevented)); });
    await press([A, B]); await wait(200);
    await move([{ ...A, x: A.x + 4, y: A.y - 3 }, { ...B, x: B.x - 4, y: B.y + 3 }]); await wait(100);
    await move([{ ...A, x: A.x - 3, y: A.y + 2 }, { ...B, x: B.x + 3, y: B.y - 2 }]); await wait(100);
    const jitter = await phone.evaluate(() => window.__moves.splice(0));
    await release(); await wait(200);
    check('두 손가락으로 재는 동안 엄지가 조금 움직여도 브라우저가 확대·스크롤로 가져가지 않는다', jitter.length === 2 && jitter.every(Boolean), jitter.join(','));
    await press([A, B]); await wait(200);
    await move([{ ...A, x: A.x - 60 }, { ...B, x: B.x + 60 }]); await wait(100);
    await move([{ ...A, x: A.x - 90 }, { ...B, x: B.x + 90 }]); await wait(100);
    const pinch = await phone.evaluate(() => window.__moves.splice(0));
    await release(); await wait(200);
    check('크게 벌리면(확대) 평소대로 브라우저에 넘긴다', pinch.length === 2 && pinch.every((v) => !v), pinch.join(','));
    // [리뷰] 스크롤을 막을 수 있는(passive가 아닌) touchmove 리스너는 재는 동안에만 붙는다. 늘 붙어 있으면
    // 폰에서 한 손가락 스크롤마다 브라우저가 스크립트를 기다린다.
    const blockingMoves = async () => {
      const { result } = await touch.send('Runtime.evaluate', { expression: 'window' });
      const { listeners } = await touch.send('DOMDebugger.getEventListeners', { objectId: result.objectId });
      return listeners.filter((l) => l.type === 'touchmove' && !l.passive).length;
    };
    const idleMoves = await blockingMoves();
    await press([A, B]); await wait(300);
    const holdMoves = await blockingMoves();
    await release(); await wait(200);
    const afterMoves = await blockingMoves();
    check('스크롤을 막는 touchmove 리스너는 두 손가락으로 재는 동안에만 붙는다',
      idleMoves === 0 && holdMoves === 1 && afterMoves === 0, `평소 ${idleMoves}, 재는 동안 ${holdMoves}, 뗀 뒤 ${afterMoves}`);
    await press([A]); await wait(1500); await press([A, B]); await wait(2300); await release();
    check('오래 대고 있던 엄지에 나중에 닿은 손가락은 바뀌지 않는다', !(await covered()));

    const logBefore = serverLog.length;
    await press([A, B]); await wait(1700); // 1.5초면 가려진다(예전 2초에서 줄였다)
    const held = await phone.evaluate(COVER);
    check('두 손가락을 함께 대고 1.5초 누르고 있으면(떼기 전에) 폰 화면이 모바일 쇼핑몰 화면으로 가려진다',
      !!held && held.full && /^cover-phone-[1-5]\.webp$/.test(held.src), JSON.stringify(held));
    await release(); await wait(300);
    check('손을 떼도 가려진 채로 있다', await covered());
    check('그때 다른 사람 화면도 가려진다(우클릭과 같다)', !!(await onPortal.evaluate(COVER)));
    check('관리 로그에 폰 사용자가 가렸다고 남는다',
      serverLog.slice(logBefore).some((l) => l.includes('[보스 키] 포커 병 > 모두의 화면을 가림')), serverLog.slice(logBefore).filter((l) => l.includes('보스 키')).join(' / '));
    await press([A, B]); await wait(2300); await release(); await wait(300);
    check('한 번 더 두 손가락 1.5초 누르기를 하면 돌아온다(남의 화면은 그대로)', !(await covered()) && !!(await onPortal.evaluate(COVER)));
    await onPortal.keyboard.press('Escape');

    // 누르던 참가자 줄이 그사이 다시 그려져도(상태 갱신) 손가락을 놓치지 않는다.
    const rows = await phone.evaluate(() => [...document.querySelectorAll('#players .player')].slice(0, 2).map((el) => {
      const r = el.getBoundingClientRect(); el.dataset.old = '1'; return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) };
    }));
    const onRows = rows.length === 2 ? [{ ...rows[0], id: 1 }, { ...rows[1], id: 2 }] : [A, B];
    const rerender = () => pb.evaluate(() => document.getElementById('ready').click()); // 다른 사람이 준비를 바꾸면 참가자 줄을 다시 그린다
    const redrawn = () => phone.evaluate(() => !document.querySelector('#players .player[data-old]'));
    await press(onRows); await wait(300); await rerender(); await wait(500);
    const wasRedrawn = await redrawn();
    await release(); await wait(2300);
    check('누르던 참가자 줄이 다시 그려진 뒤 1.5초 전에 떼면 바뀌지 않는다(뗀 손가락을 놓치지 않는다)', wasRedrawn && !(await covered()), `다시 그림 ${wasRedrawn}`);
    await phone.evaluate(() => document.querySelectorAll('#players .player').forEach((el) => { el.dataset.old = '1'; }));
    await press(onRows); await wait(400); await rerender(); await wait(2000);
    check('누르던 참가자 줄이 다시 그려져도 1.5초 누르면 가려진다', (await redrawn()) && await covered());
    await release(); await wait(200);
    await phone.touchscreen.tap(190, 330); await wait(700);
    for (const p of [onPortal, fromPoker, pb]) if (await p.evaluate(COVER)) { await p.keyboard.press('Escape'); await wait(100); }

    // 누르고 있던 중에 남이 가리면, 손을 떼는 순간의 click으로 풀리지 않는다(그림 위에서 시작한 누르기만 푼다).
    await press([A]); await wait(100);
    await fromPoker.mouse.click(700, 400, { button: 'right' }); await wait(500);
    const coveredWhilePressing = await covered();
    await release(); await wait(300);
    check('누르고 있던 중에 남이 가리면, 손을 떼도 그대로 가려져 있다', coveredWhilePressing && await covered(), `누르는 중 ${coveredWhilePressing}`);
    await phone.touchscreen.tap(190, 330); await wait(300);
    check('  그다음 그림을 한 번 누르면 돌아온다', !(await covered()));
    for (const p of [onPortal, fromPoker]) if (await p.evaluate(COVER)) { await p.keyboard.press('Escape'); await wait(100); }

    console.log('\n=== 가려진 동안 제한시간 멈춤 ===');
    // 앞에서 가려진 화면을 모두 돌려 놓고 라이어 판을 시작한다.
    for (const p of [liar, other, inLiar]) if (await p.evaluate(COVER)) { await p.keyboard.press('Escape'); await wait(100); }
    await wait(300);
    await liar.click('#start-btn');
    await liar.waitForFunction(() => window.state && window.state.phase === 'turn' && window.state.round && window.state.round.speaker);
    const speakerId = await liar.evaluate(() => window.state.round.speaker.id);
    const liarPages = [liar, other, inLiar];
    let speakerPage = null;
    for (const p of liarPages) if (await p.evaluate((id) => window.myId === id, speakerId)) speakerPage = p;
    const watcher = liarPages.find((p) => p !== speakerPage && p !== inLiar) || other;
    const metaOf = (p) => p.evaluate(() => (document.getElementById('live-meta') || {}).textContent || '');
    await speakerPage.mouse.click(700, 400, { button: 'right' });
    await wait(500);
    const frozenA = await metaOf(watcher);
    await wait(2200);
    const frozenB = await metaOf(watcher);
    const secondsIn = (text) => Number((/남은 시간 (\d+)초/.exec(text) || [])[1]);
    check('설명 차례인 사람이 가리면 다른 사람 화면에 "멈춤"이 뜬다', frozenA.includes('화면 가림으로 멈춤'), frozenA);
    check('멈춘 동안에는 남은 시간 숫자가 줄지 않는다', secondsIn(frozenA) === secondsIn(frozenB) && secondsIn(frozenA) > 0, `${frozenA} → ${frozenB}`);
    await speakerPage.keyboard.press('Escape');
    await wait(2300);
    const running = await metaOf(watcher);
    check('돌아오면 멈춤이 풀리고 남은 시간이 다시 줄어든다',
      !running.includes('멈춤') && secondsIn(running) < secondsIn(frozenB), `${frozenB} → ${running}`);
    check('관리 로그에 멈춘 사람과 다시 흐른 것이 남는다',
      serverLog.some((l) => l.includes('[라이어]') && l.includes('> 화면 가림 - 제한시간 멈춤'))
      && serverLog.some((l) => l.includes('[라이어] 진행 > 제한시간 다시 흐름')),
      serverLog.filter((l) => l.includes('제한시간')).join(' / '));

    const errors = [portal, liar, other, pa, pb, ba, phone, fromPoker, inLiar, inBlackjack, onPortal].flatMap((p) => p.errors);
    check('브라우저 오류·CSP 위반 없음', errors.length === 0, errors.join(' | '));
  } finally {
    await browser.close();
    await server.stop();
  }
  console.log(`\n보스 키: ${pass}개 통과, ${fail}개 실패`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
