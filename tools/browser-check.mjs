#!/usr/bin/env node
/*!
 * 真实浏览器独立复验（Playwright + Chromium）。
 * 自启 tools/serve.cjs，驱动真实键盘/鼠标与 DOM，验证：
 *   锁键状态灯三态 DOM 投影、真实键盘组合、聊天框挂起角色停下、
 *   窗口 blur/focus 丢抬键对账无幽灵组合、剧本按钮、79 采样、页内 7000/200 压测、
 *   时间轴绘制、旧逻辑对照、控制台无错误，并截图到 evidence/。
 *
 * Playwright 装在 /tmp/pw-test（交付物本身零依赖）；也可用环境变量 PLAYWRIGHT_PATH 指定。
 */
import { createRequire } from 'node:module';
import { spawn } from 'node:child_process';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(__dirname, '..');
const EVIDENCE = path.join(ROOT, 'evidence');
fs.mkdirSync(EVIDENCE, { recursive: true });
const PORT = Number(process.env.ARENA_PORT || 8123);
const URL = process.env.ARENA_URL || `http://127.0.0.1:${PORT}/`;

function loadPlaywright() {
  const candidates = [
    process.env.PLAYWRIGHT_PATH,
    '/tmp/pw-test/node_modules/playwright',
    path.join(ROOT, 'node_modules/playwright')
  ].filter(Boolean);
  const require = createRequire(import.meta.url);
  let lastErr;
  for (const p of candidates) {
    try { return require(p); } catch (e) { lastErr = e; }
  }
  try { return require('playwright'); } catch (e) { lastErr = e; }
  throw new Error('无法加载 playwright（可在 /tmp/pw-test 安装或设置 PLAYWRIGHT_PATH）: ' + lastErr.message);
}

const pw = loadPlaywright();
const { chromium } = pw;

const results = [];
function check(name, pass, detail = '') {
  results.push({ name, pass: !!pass, detail: String(detail).slice(0, 500) });
  console.log(`  ${pass ? 'PASS' : 'FAIL'}  ${name}${detail ? `  —— ${String(detail).slice(0, 160)}` : ''}`);
}

function startServer() {
  return new Promise((resolve, reject) => {
    const srv = spawn(process.execPath, [path.join(ROOT, 'tools', 'serve.cjs'), String(PORT)], {
      cwd: ROOT, stdio: ['ignore', 'pipe', 'pipe']
    });
    let settled = false;
    srv.stderr.on('data', (d) => { process.stderr.write(`[serve] ${d}`); });
    const timer = setTimeout(() => { if (!settled) reject(new Error('server start timeout')); }, 8000);
    const poll = async () => {
      try {
        const res = await fetch(URL);
        if (res.ok) { settled = true; clearTimeout(timer); resolve(srv); return; }
      } catch (_) { /* 还没起来 */ }
      setTimeout(poll, 150);
    };
    srv.on('exit', (code) => { if (!settled) reject(new Error('server exited ' + code)); });
    poll();
  });
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function waitBusyFalse(page, timeout = 20000) {
  await page.waitForFunction(() => window.Arena && window.Arena.busy === false, null, { timeout });
}

async function main() {
  const server = await startServer();
  const browser = await chromium.launch({
    headless: true,
    args: ['--no-sandbox', '--disable-dev-shm-usage', '--disable-gpu', '--force-color-profile=srgb']
  });
  const context = await browser.newContext({ viewport: { width: 1440, height: 1040 }, deviceScaleFactor: 1 });
  const page = await context.newPage();

  const consoleErrors = [];
  const pageErrors = [];
  page.on('console', (msg) => { if (msg.type() === 'error') consoleErrors.push(msg.text()); });
  page.on('pageerror', (err) => pageErrors.push(err.message));

  try {
    await page.goto(URL, { waitUntil: 'networkidle', timeout: 20000 });
    await page.waitForSelector('#lock-lamp', { timeout: 8000 });

    // T0 初始渲染 + 打开即自检
    const initial = await page.evaluate(() => ({
      lampState: document.getElementById('lock-lamp').dataset.state,
      lampText: document.getElementById('lamp-state-text').textContent,
      contractRows: document.querySelectorAll('#contract-table tbody tr').length,
      hasApi: !!window.Arena && !!window.Arena.comp
    }));
    check('T0a 锁键状态灯存在且初始为解除', initial.lampState === 'released' && /解除/.test(initial.lampText), JSON.stringify(initial));
    check('T0b 三态契约表渲染 3 行', initial.contractRows === 3, `rows=${initial.contractRows}`);
    check('T0c window.Arena 复验 API 暴露', initial.hasApi);
    await page.waitForFunction(() => /21\/21/.test(document.getElementById('selftest-summary').textContent), null, { timeout: 8000 });
    const selfSummary = await page.textContent('#selftest-summary');
    check('T0d 页面打开即运行 21 项检查且全过', /21\/21.*全绿/.test(selfSummary), selfSummary);
    await page.screenshot({ path: path.join(EVIDENCE, '01-initial.png'), fullPage: false });

    // T1 真实键盘：Shift 锁定 -> J 组合重击 -> Shift 解除
    await page.click('#stage');
    await page.keyboard.press('Shift');
    await sleep(120);
    const locked = await page.evaluate(() => ({
      state: window.Arena.getState().state,
      lampDom: document.getElementById('lock-lamp').dataset.state,
      badge: document.getElementById('state-label').textContent
    }));
    check('T1a 真实 Shift 按下后三态=锁定且灯 DOM 同步', locked.state === 'locked' && locked.lampDom === 'locked' && locked.badge === '锁定', JSON.stringify(locked));
    await page.screenshot({ path: path.join(EVIDENCE, '02-locked-lamp.png') });

    await page.keyboard.press('j');
    await sleep(150);
    const heavy = await page.evaluate(() => {
      const hs = window.Arena.comp.ledger.handovers().filter((h) => h.command === 'action');
      const last = hs[hs.length - 1];
      return last ? { action: last.action, combo: last.combo, label: last.label, hud: document.getElementById('hud-action').textContent } : null;
    });
    check('T1b 锁定下真实 J 交付组合重击', heavy && heavy.action === 'heavy' && heavy.combo === true && /重击/.test(heavy.hud), JSON.stringify(heavy));

    await page.keyboard.press('Shift');
    await sleep(120);
    const released = await page.evaluate(() => window.Arena.getState().state);
    check('T1c 再次真实 Shift 回到解除', released === 'released', released);

    // T2 场景 A：真实键盘按住 W -> 点聊天框 -> 角色停 -> 聊天输入
    await page.keyboard.press('Shift');
    await sleep(100);
    await page.keyboard.down('w');
    await sleep(650);
    const moving = await page.evaluate(() => window.Arena.comp.game.snapshot());
    check('T2a 锁定下按住 W 角色发生位移', moving.moveDistance > 60 && !moving.stopped, `dist=${moving.moveDistance}`);

    await page.click('#chat-input');
    await sleep(250);
    const chatFocus = await page.evaluate(() => ({
      state: window.Arena.getState().state,
      lamp: document.getElementById('lock-lamp').dataset.state,
      snap: window.Arena.comp.game.snapshot(),
      active: document.activeElement.id
    }));
    check('T2b 聊天框聚焦 -> 临时挂起、灯琥珀、输入框持焦', chatFocus.state === 'suspended' && chatFocus.lamp === 'suspended' && chatFocus.active === 'chat-input', JSON.stringify(chatFocus));
    check('T2c 挂起瞬间角色速度归零且停止', chatFocus.snap.stopped === true && chatFocus.snap.vx === 0 && chatFocus.snap.vy === 0, JSON.stringify(chatFocus.snap));

    const posAtChat = { x: chatFocus.snap.x, y: chatFocus.snap.y, d: chatFocus.snap.moveDistance };
    await sleep(450);
    const frozen = await page.evaluate(() => window.Arena.comp.game.snapshot());
    check('T2d 聊天期间角色位置冻结', frozen.x === posAtChat.x && frozen.y === posAtChat.y && frozen.moveDistance === posAtChat.d,
      `before=${JSON.stringify(posAtChat)} after=${JSON.stringify({ x: frozen.x, y: frozen.y, d: frozen.moveDistance })}`);

    await page.keyboard.type('hello sticky keys', { delay: 12 });
    await sleep(300);
    const typed = await page.inputValue('#chat-input');
    const frozen2 = await page.evaluate(() => window.Arena.comp.game.snapshot());
    check('T2e 聊天文本真实进入输入框且角色仍不动', typed.includes('hello sticky') && frozen2.moveDistance === posAtChat.d, `value="${typed}" dist=${frozen2.moveDistance}`);
    await page.screenshot({ path: path.join(EVIDENCE, '03-chat-suspended.png') });

    // 离开聊天 -> 恢复锁定意图
    await page.click('#stage');
    await sleep(250);
    const resumed = await page.evaluate(() => window.Arena.getState().state);
    check('T2f 离开聊天框恢复挂起前的锁定', resumed === 'locked', resumed);
    await page.keyboard.press('Shift'); // 解除，便于后续
    await sleep(100);

    // T3 场景 B：真实键盘 W 按住 + 合成窗口 blur/focus（丢抬键对账）
    await page.keyboard.up('w').catch(() => {}); // 复位 T2 残留的夹具按键态（旧账本随即 reset 丢弃）
    await page.keyboard.up('Shift').catch(() => {});
    await page.evaluate(() => window.Arena.reset());
    await page.click('#stage');
    await page.keyboard.press('Shift');
    await sleep(100);
    await page.keyboard.down('w');
    await sleep(450);
    await page.evaluate(() => window.dispatchEvent(new Event('blur')));
    await sleep(150);
    const blurred = await page.evaluate(() => {
      const ledger = window.Arena.comp.ledger;
      const wStart = ledger.handovers().find((h) => h.command === 'locomotion-start' && h.key === 'KeyW');
      const rec = [...ledger.records].reverse().find((r) => r.kind === 'reconcile');
      return {
        state: window.Arena.getState().state,
        down: window.Arena.comp.device.downKeys(),
        wCombo: !!(wStart && wStart.combo === true && Array.isArray(wStart.sourceKeys) && wStart.sourceKeys.includes('Shift')),
        recovered: rec ? rec.recovered : null
      };
    });
    check('T3a 窗口失焦 -> 临时挂起、W 组合冲刺在链、残留键被对账回收',
      blurred.state === 'suspended' && blurred.down.length === 0 &&
      blurred.wCombo === true && Array.isArray(blurred.recovered) && blurred.recovered.includes('KeyW'),
      JSON.stringify(blurred));
    await page.evaluate(() => window.dispatchEvent(new Event('focus')));
    await sleep(150);
    const refocused = await page.evaluate(() => ({
      state: window.Arena.getState().state,
      lampDom: document.getElementById('lock-lamp').dataset.state,
      lampMode: window.Arena.comp.engine.lampView.mode,
      lampText: document.getElementById('lamp-state-text').textContent
    }));
    check('T3b 回场 -> 解除且灯灭（DOM 态 / 灯投影模式 / 文案三者一致）',
      refocused.state === 'released' && refocused.lampDom === 'released' &&
      refocused.lampMode === 'off' && /灯灭/.test(refocused.lampText),
      JSON.stringify(refocused));
    await page.keyboard.press('j');
    await sleep(150);
    const ghostScan = await page.evaluate(() => {
      const C = window.StickyArenaCore;
      const ledger = window.Arena.comp.ledger;
      const lastAction = ledger.handovers().filter((h) => h.command === 'action').pop();
      const resume = [...ledger.records].reverse().find((r) => r.kind === 'state' && r.to === C.STATE.RELEASED && r.reason && r.reason.startsWith('resume'));
      const combosAfter = ledger.handovers().filter((h) => h.combo && resume && h.seq > resume.seq);
      return { lastAction, combosAfterRefocus: combosAfter.length };
    });
    check('T3c 回场后真实 J 为普攻且回场后零组合', ghostScan.lastAction && ghostScan.lastAction.action === 'attack' && ghostScan.lastAction.combo === false && ghostScan.combosAfterRefocus === 0,
      JSON.stringify({ last: ghostScan.lastAction && { action: ghostScan.lastAction.action, combo: ghostScan.lastAction.combo }, after: ghostScan.combosAfterRefocus }));
    await page.screenshot({ path: path.join(EVIDENCE, '04-blur-reconcile.png') });

    // T4 剧本按钮 A / B 自动播放
    await page.click('#btn-scenario-a');
    await waitBusyFalse(page);
    await sleep(300);
    const playA = await page.evaluate(() => ({ allPass: window.Arena.lastChecks && window.Arena.lastChecks.allPass, summary: document.getElementById('selftest-summary').textContent }));
    check('T4a 场景A按钮播放后共享复验全绿', playA.allPass === true && /21\/21/.test(playA.summary), JSON.stringify(playA));

    await page.click('#btn-scenario-b');
    await waitBusyFalse(page, 25000);
    await sleep(300);
    const playB = await page.evaluate(() => {
      const rep = window.Arena.lastChecks;
      const b = rep && rep.scenarioB;
      return { allPass: rep && rep.allPass, bAll: b && b.checks.every((c) => c.pass), legacy: rep && rep.scenarioB.legacyControl.every((c) => c.pass) };
    });
    check('T4b 场景B按钮播放后 B1–B7 与旧逻辑对照全过', playB.allPass && playB.bAll && playB.legacy, JSON.stringify(playB));
    await page.screenshot({ path: path.join(EVIDENCE, '05-scenario-b-timeline.png') });

    // T5 本页 79 采样
    await page.click('#btn-sample');
    await waitBusyFalse(page);
    await page.waitForFunction(() => {
      const n = document.querySelectorAll('#terminal .term-line.kind-handover').length;
      return n === 79;
    }, null, { timeout: 10000 });
    const sample = await page.evaluate(() => ({
      moments: window.Arena.lastSample.handoverMoments,
      terminalHandovers: document.querySelectorAll('#terminal .term-line.kind-handover').length,
      momentIds: [...document.querySelectorAll('#terminal .term-line.kind-handover[data-moment]')].map((e) => e.dataset.moment).slice(0, 3).concat('…')
    }));
    check('T5 采样按钮产出恰好 79 个交件时刻并渲染到终端', sample.moments === 79 && sample.terminalHandovers === 79, JSON.stringify(sample));
    await page.screenshot({ path: path.join(EVIDENCE, '06-sample-79.png') });

    // T6 页内 7000/200 压测（真实页面订阅链 + DOM 灯/时间轴/终端）
    const stress = await page.evaluate(async () => {
      const r = await window.Arena.runStressInPage();
      return { p95: Number(r.latency.p95.toFixed(4)), p50: Number(r.latency.p50.toFixed(4)), max: Number(r.latency.max.toFixed(4)), p95Pass: r.p95BelowLimit,
        presses: r.presses, switches: r.switches, undelivered: r.confirmedButUndelivered,
        sourceless: r.sourcelessComboCount, recovered: r.lostUpRecovered, records: r.ledgerRecords };
    });
    check('T6a 页内压测 7000 键 / 200 切窗', stress.presses === 7000 && stress.switches === 200, JSON.stringify({ presses: stress.presses, switches: stress.switches }));
    check('T6b 页内状态反馈 P95 < 36ms', stress.p95Pass && stress.p95 < 36, `P95=${stress.p95} P50=${stress.p50} max=${stress.max}`);
    check('T6c 已确认未交付=0 且无来源组合=0 且丢键全回收', stress.undelivered === 0 && stress.sourceless === 0 && stress.recovered === 200,
      JSON.stringify({ undelivered: stress.undelivered, sourceless: stress.sourceless, recovered: stress.recovered }));
    await sleep(800); // 等终端批量渲染与时间轴绘制
    await page.screenshot({ path: path.join(EVIDENCE, '07-stress.png') });

    // T7 时间轴确有绘制且对齐状态完整
    const tl = await page.evaluate(() => {
      const c = document.getElementById('timeline');
      const ctx = c.getContext('2d');
      const probe = ctx.getImageData(Math.min(c.width - 2, 400), 140, 1, 1).data;
      const status = document.getElementById('alignment-status').textContent;
      return { cssW: c.style.width, attrW: c.width, dataUrlLen: c.toDataURL('image/png').length, probe: [...probe], status };
    });
    check('T7a 时间轴 Canvas 已绘制（宽幅 / 非空）', Number.parseFloat(tl.cssW) > 800 && tl.dataUrlLen > 5000, `cssW=${tl.cssW} dataUrl=${tl.dataUrlLen}`);
    check('T7b 对齐状态显示来源链完整', /来源链 \d+\/\d+ ✓/.test(tl.status) && !/⚠/.test(tl.status), tl.status);
    await page.screenshot({ path: path.join(EVIDENCE, '08-timeline-alignment.png') });

    // T8 旧逻辑对照面板
    await page.click('#btn-legacy');
    await waitBusyFalse(page);
    await sleep(400);
    const legacy = await page.evaluate(() => ({
      hidden: document.getElementById('legacy-readout').hidden,
      text: document.getElementById('legacy-readout').textContent
    }));
    check('T8 旧逻辑对照复现灯灭+幽灵组合并展示结论', !legacy.hidden && /幽灵组合/.test(legacy.text) && /失同步成立：是/.test(legacy.text), legacy.text.slice(0, 220));
    await page.screenshot({ path: path.join(EVIDENCE, '09-legacy-control.png') });

    // T9 控制台无错误
    await sleep(300);
    check('T9 浏览器控制台 / 页面无未捕获错误', consoleErrors.length === 0 && pageErrors.length === 0,
      JSON.stringify({ consoleErrors: consoleErrors.slice(0, 5), pageErrors: pageErrors.slice(0, 5) }));

  } catch (err) {
    check('FATAL 浏览器复验执行异常', false, err.stack || err.message);
    try { await page.screenshot({ path: path.join(EVIDENCE, '99-fatal.png'), fullPage: true }); } catch (_) {}
  } finally {
    const report = {
      generatedAt: new Date().toISOString(),
      url: URL,
      total: results.length,
      passed: results.filter((r) => r.pass).length,
      allPass: results.every((r) => r.pass),
      results,
      consoleErrors,
      pageErrors
    };
    fs.writeFileSync(path.join(EVIDENCE, 'browser-check-report.json'), JSON.stringify(report, null, 2), 'utf8');
    console.log(`\n浏览器复验: ${report.passed}/${report.total} 通过 -> evidence/browser-check-report.json`);
    await browser.close();
    server.kill();
    process.exit(report.allPass ? 0 : 1);
  }
}

main().catch((e) => { console.error(e); process.exit(2); });
