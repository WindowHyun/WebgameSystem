'use strict';

/**
 * 뱅! 화면을 실제 브라우저로 본다(public/bang.html·bang.js).
 *
 *   - 포털에서 들어가 3명이 준비·시작하면 자리·손패·내 역할이 보이고 남의 역할은 숨겨진다.
 *   - 화면 조작만으로(카드 누르기 → 대상 누르기/버튼) 게임이 끝까지 간다.
 *   - 좁은 폰 화면에서도 가로로 넘치지 않고, 브라우저 오류가 없다.
 *
 * 실행: node test/bang-ui-test.js (Playwright 필요). BANG_SHOTS=폴더를 주면 화면을 저장한다.
 */

const path = require('path');
const { chromium } = require('playwright');
const { createGameServer } = require('../web/game-server');

const PORT = 4763;
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
let pass = 0;
let fail = 0;
function check(name, ok, detail) {
  if (ok) { pass += 1; console.log(`  PASS  ${name}`); }
  else { fail += 1; console.log(`  FAIL  ${name}${detail ? '  (' + detail + ')' : ''}`); }
}
const shot = async (page, name) => { if (process.env.BANG_SHOTS) await page.screenshot({ path: path.join(process.env.BANG_SHOTS, `${name}.png`), fullPage: true }); };

async function enter(browser, nickname, viewport) {
  const context = await browser.newContext(viewport ? { viewport } : {});
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  await page.goto(`http://127.0.0.1:${PORT}/`);
  await page.fill('#nickname', nickname);
  await page.press('#nickname', 'Enter');
  page.errors = errors;
  await page.click('.game-card.bang');
  await page.waitForSelector('#players .player', { timeout: 15000 });
  return page;
}

/** 이 화면에서 지금 할 수 있는 조작 하나를 한다. 한 게 있으면 그 이름. */
const step = (page) => page.evaluate(() => {
  const visible = (el) => !!el && el.offsetParent !== null;
  const press = (el, what) => { el.click(); return what; };
  const $ = (id) => document.getElementById(id);
  if (document.body.dataset.phase !== 'playing') return null;
  const flip = document.querySelector('#prompt [data-flip]');
  if (visible(flip)) return press(flip, 'flip');
  const choice = document.querySelector('#prompt [data-choice]');
  if (visible(choice)) return press(choice, 'choose');
  const use = $('use');
  const take = $('take');
  if (visible(take)) {
    if (!use.disabled) return press(use, 'respond');
    const answer = document.querySelector('#hand .bang-card:not(.dim):not(.idle):not(.picked)');
    if (answer) return press(answer, 'pick');
    return press(take, 'take');
  }
  if (!use.disabled) return press(use, 'use');
  const target = document.querySelector('#seats .bang-seat.targetable');
  if (target) return press(target, 'target');
  const cards = [...document.querySelectorAll('#hand .bang-card:not(.dim):not(.idle):not(.picked)')];
  if (cards.length) return press(cards[0], 'pick');
  if (visible($('end'))) return press($('end'), 'end');
  return null;
});

(async () => {
  const server = createGameServer({ port: PORT, host: '127.0.0.1' });
  await server.start();
  const browser = await chromium.launch();
  try {
    console.log('\n=== 입장과 시작 ===');
    const a = await enter(browser, '김하늘', { width: 1280, height: 900 });
    const b = await enter(browser, '박서준', { width: 1280, height: 900 });
    const c = await enter(browser, '이도윤', { width: 375, height: 812 });
    const pages = [a, b, c];
    check('규칙 안내에 3명 특별 규칙이 있다', /4바퀴째/.test(await a.textContent('#rules')));
    await shot(a, '1-lobby');
    for (const p of pages) await p.click('#ready');
    await a.waitForFunction(() => !document.getElementById('start').disabled);
    await a.click('#start');
    await a.click('#start-go');
    for (const p of pages) await p.waitForSelector('#game-view:not(.hidden) .bang-seat');

    for (const p of pages) {
      const view = await p.evaluate(() => ({
        seats: document.querySelectorAll('#seats .bang-seat').length,
        hidden: [...document.querySelectorAll('#seats .bang-seat:not(.mine) .role')].map((r) => r.textContent),
        cards: document.querySelectorAll('#hand .bang-card').length,
        me: document.getElementById('me').textContent,
        overflow: document.documentElement.scrollWidth - window.innerWidth,
      }));
      check('자리 3개와 내 손패·역할이 보이고 남의 역할은 숨겨진다', view.seats === 3 && view.cards >= 3 && view.me.length > 10 && view.hidden.every((t) => t === '정체 숨김'), JSON.stringify(view));
      check('가로로 넘치지 않는다', view.overflow <= 0, String(view.overflow));
    }
    await shot(a, '2-start-desktop');
    await shot(c, '3-start-phone');

    console.log('\n=== 화면 조작으로 끝까지 ===');
    const done = new Set();
    let shots = 0;
    const until = Date.now() + 90000;
    while (Date.now() < until) {
      let moved = false;
      for (const p of pages) {
        if (shots < 1 && await p.isVisible('#take')) { await shot(p, '4-respond'); shots += 1; }
        const what = await step(p);
        if (what) { done.add(what); moved = true; await wait(40); }
      }
      if (await a.evaluate(() => document.body.dataset.phase === 'result')) break;
      if (!moved) await wait(60);
    }
    const phase = await a.evaluate(() => document.body.dataset.phase);
    check('게임이 끝까지 간다', phase === 'result', `${phase} ${[...done].join(',')} / ${await a.textContent('#message')}`);
    check('카드 쓰기·대상 고르기·대응이 모두 화면에서 됐다', ['pick', 'use', 'target', 'end'].every((k) => done.has(k)) && (done.has('take') || done.has('respond')), [...done].join(','));
    if (phase === 'result') {
      check('결과가 보이고 다음 판이 준비된다', await a.isVisible('#result') && await a.isVisible('#lobby'));
      await shot(a, '5-result');
    }
    const errors = pages.flatMap((p) => p.errors);
    check('브라우저 오류가 없다', errors.length === 0, errors.join(' | '));
  } catch (err) {
    check('시험이 중간에 멈추지 않는다', false, err.stack || err.message);
  } finally {
    await browser.close();
    await server.stop();
  }
  console.log(`\n${pass}개 통과, ${fail}개 실패`);
  process.exit(fail ? 1 : 0);
})();
