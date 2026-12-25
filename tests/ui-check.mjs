// Browser check of the whole flow in local test mode (?local), plus the PNG icons.
// Usage: node tests/ui-check.mjs <path-to-playwright-module> <screenshots-dir>
// Serves this folder on a random port, drives a phone-sized Chromium, then exits.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const [pwPath, shotsDir] = process.argv.slice(2);
const { chromium } = await import(pathToFileURL(pwPath).href);
fs.mkdirSync(shotsDir, { recursive: true });

const types = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png' };
const server = http.createServer((req, res) => {
  const p = path.join(root, decodeURIComponent(new URL(req.url, 'http://x').pathname));
  const file = fs.existsSync(p) && fs.statSync(p).isDirectory() ? path.join(p, 'index.html') : p;
  if (!file.startsWith(root) || !fs.existsSync(file)) { res.writeHead(404); res.end(); return; }
  res.writeHead(200, { 'content-type': types[path.extname(file)] || 'application/octet-stream' });
  fs.createReadStream(file).pipe(res);
});
await new Promise(r => server.listen(0, r));
const base = `http://localhost:${server.address().port}/`;

const browser = await chromium.launch();
const errors = [];
const results = [];
const check = (label, ok, extra = '') => { results.push(`${ok ? 'PASS' : 'FAIL'}  ${label}${extra ? ' – ' + extra : ''}`); };

try {
  // ---- icons
  const ip = await browser.newPage();
  for (const [file, size, pad] of [['icon-192.png', 192, 0], ['icon-512.png', 512, 0], ['apple-touch-icon.png', 180, 0], ['icon-maskable.png', 512, 0.12]]) {
    await ip.setViewportSize({ width: size, height: size });
    const svg = fs.readFileSync(path.join(root, 'icon.svg'), 'utf8');
    const inner = Math.round(size * (1 - pad * 2));
    await ip.setContent(`<body style="margin:0;background:#14513a;display:grid;place-items:center;width:${size}px;height:${size}px">
      <img src="data:image/svg+xml;base64,${Buffer.from(svg).toString('base64')}" width="${inner}" height="${inner}"></body>`);
    await ip.screenshot({ path: path.join(root, file), omitBackground: false });
  }
  await ip.close();

  // ---- the app, phone size
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, locale: 'he-IL' });
  const page = await ctx.newPage();
  page.on('pageerror', e => errors.push('pageerror: ' + e.message));
  page.on('console', m => { if (m.type() === 'error') errors.push('console: ' + m.text()); });
  page.on('dialog', d => d.accept());
  const shot = name => page.screenshot({ path: path.join(shotsDir, name + '.png'), fullPage: true });
  const click = async sel => { await page.click(sel); await page.waitForTimeout(120); };
  const text = sel => page.locator(sel).first().innerText();

  await page.goto(base + '?local#/');
  await page.waitForSelector('text=ערב פוקר חדש');
  await shot('01-home');

  // new night, host Idan
  await click('[data-a="go"][data-to="#/new"]');
  await page.fill('#newDate', '2026-12-10');
  const shownDate = await text('.date-show');
  check('date shown day first', shownDate.trim() === 'יום ה׳ 10/12/2026', shownDate);
  await shot('01b-new-night');
  await click('[data-a="createNight"]');
  await page.waitForSelector('text=מי משחק הערב?');
  const seatedChips = await page.locator('.chips .chip.on').count();
  check('regular players pre-selected', seatedChips === 9, `${seatedChips} selected`);
  // Dani, Tal not playing; Amit (guest) plays
  await click('[data-a="toggleSeat"][data-pid="p01"]');
  await click('[data-a="toggleSeat"][data-pid="p05"]');
  await click('[data-a="toggleSeat"][data-pid="p11"]');
  // a brand-new player
  await page.fill('form[data-f="newPlayerSeat"] input[name="name"]', 'שחר');
  await page.press('form[data-f="newPlayerSeat"] input[name="name"]', 'Enter');
  await page.waitForTimeout(150);
  check('new player added and seated', (await page.locator('.chip.on', { hasText: 'שחר' }).count()) === 1);
  await shot('02-players');

  // undo the new player, then redo by adding again
  await click('#undoBtn');
  check('undo removes the new player', (await page.locator('.chip', { hasText: 'שחר' }).count()) === 0);

  await click('.btn.big[data-a="step"][data-step="game"]');
  await page.waitForSelector('.pot');
  // buy-ins: Yossi 2, Moshe 3, Ron 4, Uri 1, Noam 3, Shai 1, Amit 1, Idan 1
  const plus = async (pid, times) => { for (let i = 0; i < times; i++) await click(`[data-a="buyIn"][data-pid="${pid}"][data-d="1"]`); };
  await plus('p02', 1); await plus('p03', 2); await plus('p04', 3); await plus('p07', 2);
  await plus('p04', 1); await click('[data-a="buyIn"][data-pid="p04"][data-d="-1"]'); // +1 then −1
  const pot = await text('.pot b');
  check('pot counts buy-ins', pot === '16', `pot=${pot}`);

  // dealing timer: start, stop, reset
  check('timer starts at 15:00', (await text('#timerText')) === '15:00');
  await click('[data-a="timerStart"]');
  await page.waitForTimeout(1400);
  const running = await text('#timerText');
  check('timer counts down', /^14:5\d$/.test(running) && (await page.locator('.timer.running').count()) === 1, running);
  await shot('03a-timer-running');
  // ringing with the screen locked: a sound plays only while the option is on and the timer runs
  await page.evaluate(() => { const play = HTMLMediaElement.prototype.play; HTMLMediaElement.prototype.play = function () { window.__hum = this; return play.call(this); }; });
  await page.locator('[data-c="ringLocked"]').check();
  await page.waitForTimeout(600);
  const hum = () => page.evaluate(() => window.__hum && !window.__hum.paused && window.__hum.currentTime > 0);
  check('locked-screen option keeps a sound playing', (await hum()) === true);
  await click('[data-a="timerPause"]');
  check('and it stops with the timer', (await hum()) === false);
  const stopped = await text('#timerText');
  await page.waitForTimeout(1200);
  check('stopped timer stays put', (await text('#timerText')) === stopped && (await text('[data-a="timerStart"]')) === 'המשך', stopped);
  await click('[data-a="timerReset"]');
  check('reset back to 15:00', (await text('#timerText')) === '15:00' && (await page.locator('[data-a="timerReset"]').isDisabled()));
  await click('[data-a="timerAdd"][data-m="1"]'); await click('[data-a="timerAdd"][data-m="1"]');
  await click('[data-a="timerAdd"][data-m="-1"]');
  check('plus/minus a minute', (await text('#timerText')) === '16:00', await text('#timerText'));
  await shot('03b-timer-16');
  await click('[data-a="timerAdd"][data-m="-1"]');
  // Amit leaves with 3 (bought 1)
  await click('[data-a="leaveDialog"]:not([data-pid])');
  await click('[data-a="leavePick"][data-pid="p11"]');
  await click('[data-a="leaveVal"][data-d="1"]'); await click('[data-a="leaveVal"][data-d="1"]');
  await shot('03-leave-dialog');
  await click('[data-a="leaveSave"]');
  check('left player shown', (await page.locator('.row.gone', { hasText: 'עמית' }).count()) === 1);
  // late player Beni joins
  await click('[data-a="addSeatDialog"]');
  await click('[data-a="addSeat"][data-pid="p09"]');
  await shot('04-game');

  await click('.btn.big[data-a="step"][data-step="end"]');
  await page.waitForSelector('.cashbox');
  check('cannot continue while cashbox is off', await page.locator('.btn.big[data-a="step"][data-step="ganya"]').isDisabled());
  // finals: Yossi 1, Moshe 0, Ron 0, Uri 3, Noam 0, Shai 5, Idan 4, Beni 1, Amit 3 (already) -> 17 = 17
  const setFinal = async (pid, v) => { await page.fill(`input[data-c="final"][data-pid="${pid}"]`, String(v)); await page.press(`input[data-c="final"][data-pid="${pid}"]`, 'Tab'); await page.waitForTimeout(150); };
  await setFinal('p02', 1); await setFinal('p03', 0); await setFinal('p04', 0); await setFinal('p06', 3);
  await setFinal('p07', 0); await setFinal('p08', 5); await setFinal('p13', 3);
  await click('[data-a="final"][data-pid="p13"][data-d="1"]');   // Idan 4 with the + button
  await setFinal('p09', 1);
  const box = await text('.cashbox');
  check('cashbox balanced', box.includes('מאוזנת'), box.replace(/\s+/g, ' '));
  await shot('05-end');

  await click('.btn.big[data-a="step"][data-step="ganya"]');
  await page.waitForSelector('[data-c="ganyaPay"]');
  // Amit does not pay ganya
  await page.uncheck('[data-c="ganyaPay"][data-pid="p11"]');
  await page.waitForTimeout(150);
  const hostLine = await text('.card .muted');
  check('host gets ganya from 7 players', hostLine.includes('210'), hostLine);
  await shot('06-ganya');

  await click('.btn.big[data-a="step"][data-step="expenses"]');
  await click('.btn.big[data-a="expenseDialog"]');
  await click('[data-a="expLabelPick"][data-v="טבק"]');
  const expRow = name => page.locator('.exp-row').filter({ has: page.locator('.name', { hasText: new RegExp('^' + name + '$') }) });
  const amountFor = name => expRow(name).locator('input');
  await amountFor('אורי').fill('225');
  await expRow('אורי').locator('[data-dir="get"]').click();
  await amountFor('יוסי').fill('75');
  await page.waitForTimeout(100);
  await shot('07-expense-unbalanced');
  await click('[data-a="expFillMe"]');
  check('fill the rest on me', (await text('#expBal')).includes('מאוזן'));
  await click('[data-a="expSave"]');
  // lotto for Dani who did not play
  await click('.btn.big[data-a="expenseDialog"]');
  await click('[data-a="expLabelPick"][data-v="לוטו"]');
  await page.selectOption('select[data-c="expAddPlayer"]', 'p01');
  await page.waitForTimeout(100);
  await amountFor('דני').fill('60');
  await click('[data-a="expFillMe"]');
  await click('[data-a="expSave"]');
  await shot('08-expenses');

  await click('.btn.big[data-a="step"][data-step="summary"]');
  await page.waitForSelector('table.sheet');
  const foot = await text('table.sheet tfoot');
  check('summary check row is all zero', !/[+−]\d/.test(foot), foot.replace(/\s+/g, ' '));
  const msg = await page.locator('textarea[data-c="message"]').inputValue();
  check('message lists debtors and creditors', msg.includes('להעביר אליי בפייבוקס:') && msg.includes('אני מעביר:'), '\n' + msg);
  await shot('09-summary');

  await click('[data-a="closeNight"]');
  await page.waitForSelector('text=מי כבר העביר');
  await shot('10-closed');
  // Moshe paid
  await click('[data-a="settleNight"][data-pid="p03"]');
  check('Moshe marked as paid', (await page.locator('.row', { hasText: 'משה' }).locator('.ok-text').count()) === 1);
  await shot('10b-closed-paid');

  // debts
  await page.goto(base + '?local#/debts');
  await page.waitForSelector('text=חייבים לי');
  await shot('11-debts');
  const ozRow = await page.locator('.row.debt', { hasText: 'משה' }).count();
  check('Moshe no longer in debts', ozRow === 0);
  // Ron pays part (20 of 70)
  await click('[data-a="paymentDialog"][data-pid="p04"]');
  await page.fill('input[data-i="payAmount"]', '20');
  await click('[data-a="paySave"]');
  const ronAmt = await text('.row.debt:has-text("רון") .amt');
  check('partial payment leaves the rest', ronAmt.includes('50'), ronAmt);
  await click('[data-a="reminderDialog"]');
  const rem = await page.locator('textarea[data-i="reminderText"]').inputValue();
  check('reminder lists open debts', rem.includes('רון 50'), '\n' + rem);
  await click('[data-a="closeDialog"]');
  await page.goto(base + '?local#/debts/p04');
  await page.waitForSelector('text=תנועות');
  await shot('12-statement');

  // settings
  await page.goto(base + '?local#/settings');
  await page.waitForSelector('text=שחקנים');
  await shot('13-settings');

  // reload keeps everything (localStorage) and undo history
  await page.goto(base + '?local#/');
  await page.reload();
  await page.waitForSelector('.night-row');
  check('history survives reload', (await page.locator('.night-row').count()) === 1);
  check('undo available after reload', !(await page.locator('#undoBtn').isDisabled()));
  await shot('14-home-after');
} catch (e) {
  errors.push('test crashed: ' + e.message);
} finally {
  await browser.close();
  server.close();
}
console.log(results.join('\n'));
console.log(errors.length ? '\nERRORS:\n' + errors.join('\n') : '\nno page errors');
process.exit(errors.length || results.some(r => r.startsWith('FAIL')) ? 1 : 0);
