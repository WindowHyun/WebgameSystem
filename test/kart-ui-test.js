'use strict';

/**
 * 카트 레이싱 화면을 실제 브라우저로 본다(public/kart.html·kart.js).
 *
 *   - 포털에서 들어가 트랙을 고르고 시작한 뒤, 키보드만으로(↑←→·Shift·Space) 세 바퀴를 완주한다.
 *     운전은 화면이 서버로 보내는 위치를 보고 앞쪽 길로 방향키를 누르는 "가짜 손"이 한다.
 *   - 폰(터치)에서는 조작 버튼이 보이고, 두 손가락으로 오래 눌러도 보스 키가 켜지지 않는다.
 *   - 브라우저 오류가 없고, 달리는 동안 가로로 넘치지 않는다.
 *
 * 실행: node test/kart-ui-test.js (Playwright 필요). KART_SHOTS=폴더를 주면 화면을 저장한다.
 */

const path = require('path');
const { chromium } = require('playwright');
const { createGameServer } = require('../web/game-server');

const PORT = 4772;
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
let pass = 0;
let fail = 0;
function check(name, ok, detail) {
  if (ok) { pass += 1; console.log(`  PASS  ${name}`); }
  else { fail += 1; console.log(`  FAIL  ${name}${detail !== undefined ? '  (' + detail + ')' : ''}`); }
}
const shot = async (page, name) => { if (process.env.KART_SHOTS) await page.screenshot({ path: path.join(process.env.KART_SHOTS, `${name}.png`) }); };

/** 주고받는 메시지를 엿보고, window.autopilot이 켜지면 방향키를 대신 누른다. */
function spy() {
  const seen = { state: null, tick: null, move: null, fixes: 0, nitros: 0 };
  window.seen = seen;
  const Native = window.WebSocket;
  window.WebSocket = class extends Native {
    constructor(...args) {
      super(...args);
      this.addEventListener('message', (event) => {
        const data = JSON.parse(event.data);
        if (data.type === 'kartState') seen.state = data;
        if (data.type === 'kartTick') { seen.tick = data; seen.nitros += data.e.filter((e) => e.k === 'nitro').length; }
      });
    }
    send(text) {
      const data = JSON.parse(text);
      if (data.type === 'move') { seen.move = data; seen.fixes = data.fix; }
      super.send(text);
    }
  };
  const held = {};
  const key = (code, down) => {
    if (!!held[code] === down) return;
    held[code] = down;
    document.dispatchEvent(new KeyboardEvent(down ? 'keydown' : 'keyup', { code, bubbles: true, cancelable: true }));
  };
  setInterval(() => {
    if (!window.autopilot || !seen.state || seen.state.phase !== 'playing') return;
    key('ArrowUp', true);
    const { move } = seen;
    if (!move) return;
    const { points } = seen.state.track;
    let near = 0;
    points.forEach((p, i) => { if (Math.hypot(p[0] - move.x, p[1] - move.z) < Math.hypot(points[near][0] - move.x, points[near][1] - move.z)) near = i; });
    const goal = points[(near + 3 + Math.round(move.v / 9)) % points.length];
    const angle = (from) => { const want = Math.atan2(goal[0] - move.x, goal[1] - move.z) - from; return Math.atan2(Math.sin(want), Math.cos(want)); };
    const path = angle(move.a);               // 나아가는 쪽과의 차이
    const turn = path * 0.6 + angle(move.a + move.slip) * 0.4;
    key('ArrowLeft', turn > 0.06);
    key('ArrowRight', turn < -0.06);
    if (!held.ShiftLeft && Math.abs(path) > 0.24) key('ShiftLeft', true);
    else if (held.ShiftLeft && (Math.abs(path) < 0.08 || path * move.slip < 0)) key('ShiftLeft', false);
    key('Space', true); key('Space', false);
  }, 40);
}

// 갤럭시 폰은 S펜 때문에 "hover가 된다, 정밀 포인터다"라고 답한다. 그래도 패드가 나와야 한다.
const GALAXY = 'Mozilla/5.0 (Linux; Android 14; SM-S928N) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Mobile Safari/537.36';
function answersHover() {
  const real = window.matchMedia.bind(window);
  window.matchMedia = (query) => (/hover|pointer/.test(query)
    ? { matches: /hover: hover|pointer: fine/.test(query), addEventListener() {}, addListener() {} } : real(query));
}

async function enter(browser, nickname, options, init) {
  const context = await browser.newContext(options || {});
  const page = await context.newPage();
  page.errors = [];
  page.on('pageerror', (e) => page.errors.push(String(e)));
  page.on('console', (m) => { if (m.type() === 'error') page.errors.push(m.text()); });
  await page.addInitScript(spy);
  if (init) await page.addInitScript(init);
  await page.goto(`http://127.0.0.1:${PORT}/`);
  await page.fill('#nickname', nickname);
  await page.press('#nickname', 'Enter');
  await page.click('.game-card.kart');
  await page.waitForSelector('#players .player', { timeout: 15000 });
  return page;
}

(async () => {
  const server = createGameServer({ port: PORT, host: '127.0.0.1' });
  await server.start();
  const browser = await chromium.launch();
  try {
    const page = await enter(browser, '김하늘', { viewport: { width: 1000, height: 700 } });
    check('트랙이 여섯 개다', (await page.locator('#tracks button').count()) === 6);
    for (const track of ['beach', 'city', 'volcano', 'snow', 'desert', 'meadow']) {
      await page.click(`[data-track=${track}]`);
      await page.waitForSelector(`[data-track=${track}][aria-pressed=true]`);
      await wait(600);
      await shot(page, `lobby-${track}`);
    }
    check('트랙을 고르면 버튼과 위쪽 이름이 바뀐다', (await page.textContent('#track-name')) === '초원 서킷');

    await page.click('[data-look="4"]');
    await page.waitForSelector('[data-look="4"][aria-pressed=true]');
    check('캐릭터를 고를 수 있다', await page.evaluate(() => window.seen.state.players[0].look === 4));
    await page.click('#ready');
    await page.click('#start:not([disabled])');
    check('시작 전에 컴퓨터 카트 수를 알려 준다', /컴퓨터 카트 3대/.test(await page.textContent('#start-confirm-ready')));
    await page.click('#start-go');
    await page.waitForSelector('#hud:not(.hidden)');
    await wait(1200);
    check('카운트다운이 보인다', /^[123]$/.test(await page.textContent('#count')));
    await shot(page, 'countdown');
    // 출발 부스터: "2"가 떠 있을 때 눌러 출발할 때까지 누르고 있는다
    await page.waitForFunction(() => document.getElementById('count').textContent === '2', null, { timeout: 4000 });
    await page.keyboard.down('ArrowUp');
    await page.waitForFunction(() => /출발 부스터!/.test(document.getElementById('banner').textContent), null, { timeout: 4000 }).then(() => check('"2"가 떠 있을 때 ↑를 누르고 있으면 출발 부스터', true), () => check('"2"가 떠 있을 때 ↑를 누르고 있으면 출발 부스터', false));
    await page.evaluate(() => { window.autopilot = true; });
    await wait(9000);
    await shot(page, 'race');
    check('출발한 뒤에는 카운트다운이 사라진다', !(await page.isVisible('#count')));
    // 마침 아이템에 맞거나 부딪혀 느린 순간일 수 있으니 조금 기다려 본다.
    const fast = await page.waitForFunction(() => Number(document.getElementById('speed').textContent) > 60, null, { timeout: 6000 }).then(() => true, () => false);
    check('키를 누르면 달린다', fast, await page.textContent('#speed'));

    // 구경꾼: 진행 중에 들어온 폰
    const phone = await enter(browser, '박서준', { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, userAgent: GALAXY }, answersHover);
    await phone.waitForSelector('#join-next', { state: 'visible' });
    check('진행 중에 들어온 사람은 구경하며 다음 판을 예약할 수 있다', await phone.isVisible('#hud') && !(await phone.isVisible('#pad')));
    await wait(1500);
    await shot(phone, 'spectator');
    await phone.click('#join-next');

    await page.waitForFunction(() => window.seen.state.phase === 'result', null, { timeout: 240000 });
    const result = await page.evaluate(() => ({ ranking: window.seen.state.result.ranking, me: window.seen.state.you.id, fixes: window.seen.fixes }));
    const mine = result.ranking.find((r) => r.id === result.me);
    check('키보드 운전으로 세 바퀴를 완주한다', !!mine && mine.time !== null, JSON.stringify(mine));
    check('정상 운전은(아이템 키를 연타해도) 서버가 되돌리지 않는다', result.fixes === 0, result.fixes);
    console.log(`        기록 ${mine && mine.time}ms, ${mine && mine.rank}위 / ${result.ranking.map((r) => `${r.nickname} ${r.time}`).join(', ')}`);
    await wait(500);
    check('결과표가 뜬다', (await page.locator('#result tr').count()) === 5);
    check('그림에 깨지는 글자(이모지)를 쓰지 않는다', !(await page.evaluate(() => /\p{Extended_Pictographic}/u.test(document.body.innerText))));
    check('드리프트로 게이지를 채워 부스터를 얻는다', await page.evaluate(() => window.seen.nitros > 0));
    await shot(page, 'result');

    check('컴퓨터 카트의 기록도 모두 나온다', result.ranking.every((r) => r.time !== null));

    // 폰: 구경하던 사람이 다음 경주를 뛴다
    await page.evaluate(() => { window.autopilot = false; });
    await phone.click('#start:not([disabled])');
    await phone.click('#start-go');
    await phone.waitForSelector('#pad:not(.hidden)');
    check('폰에서는 경주 화면이 화면을 채우고 넘치지 않는다', await phone.evaluate(() => {
      const box = document.getElementById('stage').getBoundingClientRect();
      return Math.round(box.width) === 390 && Math.round(box.bottom) === 844 && document.documentElement.scrollWidth <= 390;
    }));
    await wait(4500);
    // Ctrl(아이템)을 누른 채 W를 눌러도 가속되고, 달리는 중에 탭이 닫히려 하면 한 번 묻는다.
    await page.keyboard.up('ArrowUp');
    await wait(1500);
    const still = Number(await page.textContent('#speed'));
    await page.keyboard.down('Control');
    await page.keyboard.down('w');
    await wait(900);
    check('Ctrl을 누른 채 W로 가속할 수 있다', Number(await page.textContent('#speed')) > still, `${still} → ${await page.textContent('#speed')}`);
    check('Ctrl+W가 탭을 닫는다고 알려 준다', /Ctrl\+W/.test(await page.textContent('#banner')));
    await page.keyboard.up('w');
    await page.keyboard.up('Control');
    let asked = '';
    page.once('dialog', (dialog) => { asked = dialog.type(); dialog.dismiss(); });
    await page.close({ runBeforeUnload: true });
    await wait(500);
    check('달리는 중에 탭을 닫으려 하면 나갈지 물어본다', asked === 'beforeunload' && !page.isClosed(), asked);
    const before = await phone.evaluate(() => window.seen.move);
    const cdp = await phone.context().newCDPSession(phone);
    const center = (key) => phone.evaluate((k) => { const r = document.querySelector(`#pad [data-key=${k}]`).getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; }, key);
    const [left, drift] = [await center('left'), await center('drift')];
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ ...left, id: 1 }, { ...drift, id: 2 }] });
    await wait(2000);
    const during = await phone.evaluate(() => ({ move: window.seen.move, down: document.querySelectorAll('#pad .down').length, cover: window.bossCover.isShown() }));
    await shot(phone, 'phone-race');
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    check('폰은 저절로 달리고 두 버튼을 같이 누를 수 있다', during.down === 2 && !!before && Math.hypot(during.move.x - before.x, during.move.z - before.z) > 5);
    check('핸들과 드리프트를 오래 눌러도 보스 키가 켜지지 않는다', during.cover === false);
    check('손을 떼면 버튼도 풀린다', (await phone.locator('#pad .down').count()) === 0);

    // 보스 키: 한 명이 가리면 모두 멈춘다
    await page.click('#scene', { button: 'right' });
    await wait(500);
    check('화면을 가리면 경주가 멈춘다', await phone.evaluate(() => window.seen.tick.paused && window.bossCover.isShown()));
    check('브라우저 오류가 없다', page.errors.length + phone.errors.length === 0, [...page.errors, ...phone.errors].join(' | '));
  } catch (err) {
    check(`예외 없음: ${err.message}`, false);
  } finally {
    await browser.close();
    await server.stop();
  }
  console.log(`\n결과: ${pass} 통과, ${fail} 실패`);
  process.exit(fail ? 1 : 0);
})();
