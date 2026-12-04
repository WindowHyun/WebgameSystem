'use strict';

/**
 * [이슈] 인디언 포커에서 폴드하면 남은 판이 보이지 않았다.
 * 화면이 "폴드했습니다. 남은 판을 관전하고 있습니다."라고 하면서 테이블(상대 카드)을 통째로 지웠다.
 * 서버는 폴드한 사람에게도 남은 사람의 카드를 보내는데(web/poker-room.js stateFor), 화면이 그것을 버렸다.
 *
 *   - 폴드한 사람의 화면에도 이번 판 참가자의 카드가 그대로 보인다(남의 카드는 앞면, 내 카드는 뒷면).
 *   - 폴드하지 않은 사람 화면은 그대로다.
 *   - 판 도중에 들어온 사람(이번 판 카드를 받지 않음)은 계속 테이블을 볼 수 없다.
 *
 * 실행: node test/poker-fold-spectate-test.js
 */

const { chromium } = require('playwright');
const { createGameServer } = require('../web/game-server');

const PORT = 4763;
let pass = 0;
let fail = 0;
const check = (name, ok, extra) => { if (ok) { pass += 1; console.log(`  PASS  ${name}`); } else { fail += 1; console.log(`  FAIL  ${name} ${extra || ''}`); } };
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function until(condition, label) {
  for (let i = 0; i < 100; i += 1) { if (await condition()) return; await wait(100); }
  throw new Error(`기다리다 시간 초과: ${label}`);
}

async function open(browser, name) {
  const ctx = await browser.newContext();
  const page = await ctx.newPage();
  await page.addInitScript((n) => sessionStorage.setItem('game-portal-nickname', n), name);
  await page.goto(`http://127.0.0.1:${PORT}/poker.html`);
  await page.waitForSelector('#players .player');
  return page;
}
/** 화면에 놓인 카드: [{ name, hidden }] */
const table = (page) => page.$$eval('#cards .seat', (seats) => seats.map((seat) => ({ name: seat.querySelector('b').textContent, hidden: !!seat.querySelector('.hidden-card'), folded: seat.classList.contains('folded') })));

(async () => {
  const server = createGameServer({ port: PORT, host: '127.0.0.1' });
  await server.start();
  const browser = await chromium.launch();
  try {
    const pages = [];
    for (const name of ['가나', '다라', '마바']) pages.push(await open(browser, name));
    for (const page of pages) { await page.click('#ready'); await wait(150); }
    await pages[0].click('#start');
    await pages[0].click('#start-go');
    await until(async () => /배팅/.test(await pages[0].textContent('#phase')), '배팅 시작');
    await until(async () => (await table(pages[0])).length === 3, '카드 나눔');

    let turnIndex = -1;
    for (let i = 0; i < pages.length; i += 1) if (await pages[i].isEnabled('#fold')) turnIndex = i;
    check('차례인 사람이 있다', turnIndex >= 0);
    const folder = pages[turnIndex];
    const others = pages.filter((_, i) => i !== turnIndex);

    const before = await table(folder);
    check('폴드 전에는 세 사람의 카드가 보인다(내 것은 뒷면)', before.length === 3 && before.filter((c) => c.hidden).length === 1, JSON.stringify(before));

    await folder.click('#fold');
    await until(async () => /폴드했습니다/.test(await folder.textContent('#message')), '폴드');
    await wait(300);
    const after = await table(folder);
    check('폴드한 사람도 남은 판의 카드를 계속 본다', after.length === 3, JSON.stringify(after));
    check('폴드한 사람에게 남의 카드는 앞면, 내 카드는 뒷면이다', after.filter((c) => c.hidden).length === 1 && after.filter((c) => !c.hidden).length === 2, JSON.stringify(after));
    check('폴드한 자리는 폴드로 표시된다', after.filter((c) => c.folded).length === 1);
    const watcher = await table(others[0]);
    check('폴드하지 않은 사람 화면은 그대로다', watcher.length === 3, JSON.stringify(watcher));

    const late = await open(browser, '사아');
    await wait(500);
    check('판 도중에 들어온 사람에게는 테이블이 보이지 않는다', (await table(late)).length === 0 && /관전/.test(await late.textContent('#message')));
  } catch (err) {
    check(`예외 없음: ${err.message}`, false);
  } finally {
    await browser.close();
    await server.stop();
  }
  console.log(`\n결과: ${pass}개 통과, ${fail}개 실패`);
  process.exit(fail ? 1 : 0);
})();
