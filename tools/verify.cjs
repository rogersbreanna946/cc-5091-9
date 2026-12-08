#!/usr/bin/env node
/*!
 * 按键粘滞操控试验场 —— 独立复验 CLI
 *
 *   node tools/verify.cjs             全量复验：21 项行为检查 + 三次采样 + 7000/200 压测 + 139 次临界暂停探针
 *   node tools/verify.cjs --samples  仅重新生成 samples/terminal-sample-{1,2,3}.log
 *
 * 产物：
 *   samples/terminal-sample-1.log .. 3.log   三次终端采样，每份恰好 79 个「交件时刻」
 *   samples/verification-report.json          全部指标（P95、停顿、未交付数、来源链）
 *   samples/reverification-certificate.txt   中文复验证书
 *
 * 退出码：0 全绿；1 存在失败。
 */
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { execSync } = require('node:child_process');
const C = require(path.join(__dirname, '..', 'src', 'core.js'));

const ROOT = path.join(__dirname, '..');
const SAMPLES_DIR = path.join(ROOT, 'samples');
fs.mkdirSync(SAMPLES_DIR, { recursive: true });

const onlySamples = process.argv.includes('--samples');
const LINE = '='.repeat(78);

function detectAffinity() {
  try {
    const out = execSync(`taskset -cp ${process.pid}`, { encoding: 'utf8' }).trim();
    const m = out.match(/:\s*(.+)$/);
    return m ? m[1].trim() : null;
  } catch (_) {
    return null;
  }
}

function writeSampleFiles() {
  const runs = C.runThreeSamples(20261208);
  const files = [];
  runs.forEach(({ result }, idx) => {
    const n = idx + 1;
    const file = path.join(SAMPLES_DIR, `terminal-sample-${n}.log`);
    const header = [
      LINE,
      `按键粘滞操控试验场 · 终端采样 #${n} / ${C.LIMITS.sampleCount}`,
      `采样序号: ${n}      确定性种子: ${result.seed}      生成时间(UTC): ${new Date().toISOString()}`,
      '采集方式: node tools/verify.cjs -> StickyArenaCore.runSample（独立输入器只在真正按下沿发指令）',
      '计数约定: 每份采样恰有 79 条带 M 编号的 HANDOVER 事件行（M001..M079）',
      LINE,
      ''
    ].join('\n');
    const body = result.lines.join('\n');
    const footer = [
      '',
      LINE,
      `采样 #${n} 结束：HANDOVER_MOMENTS=${result.handoverMoments}  EVENT_LINES=${result.lines.length}`,
      LINE,
      ''
    ].join('\n');
    fs.writeFileSync(file, header + body + footer, 'utf8');

    const text = fs.readFileSync(file, 'utf8');
    const momentLines = text.split('\n').filter((l) => l.includes('交件时刻'));
    files.push({
      index: n,
      file: path.relative(ROOT, file),
      seed: result.seed,
      steps: result.steps,
      handoverMoments: result.handoverMoments,
      momentTokenLines: momentLines.length,
      totalLines: text.split('\n').length,
      bytes: Buffer.byteLength(text, 'utf8'),
      countOk: momentLines.length === C.LIMITS.sampleHandoverMoments &&
        result.handoverMoments === C.LIMITS.sampleHandoverMoments
    });
  });
  return files;
}

function runBehaviorChecks() {
  const report = C.runVerificationChecks();
  return report;
}

function runStress() {
  const r = C.runStress({
    presses: C.LIMITS.stressPresses,
    switches: C.LIMITS.stressSwitches,
    seed: 20261208
  });
  return {
    presses: r.presses,
    switches: r.switches,
    switchPositions: r.switchPositions,
    latencyMs: {
      n: r.latency.n, p50: round(r.latency.p50), p95: round(r.latency.p95),
      p99: round(r.latency.p99), max: round(r.latency.max), mean: round(r.latency.mean)
    },
    p95LimitMs: C.LIMITS.feedbackP95MaxMs,
    p95Pass: r.p95BelowLimit,
    confirmedValid: r.confirmedValid,
    delivered: r.delivered,
    gatedPresses: r.gatedPresses,
    confirmedButUndelivered: r.confirmedButUndelivered,
    comboCount: r.comboCount,
    sourcelessComboCount: r.sourcelessComboCount,
    sourcelessCombos: r.sourcelessCombos,
    lostUpRecovered: r.lostUpRecovered,
    ledgerRecords: r.ledgerRecords,
    pass: r.p95BelowLimit && r.confirmedButUndelivered === 0 && r.sourcelessComboCount === 0 &&
      r.presses === C.LIMITS.stressPresses && r.switches === C.LIMITS.stressSwitches &&
      r.lostUpRecovered === C.LIMITS.stressSwitches
  };
}

function runProbe() {
  const p = C.runCriticalPauseProbe({ cycles: C.LIMITS.criticalPauseCycles, seed: 77139 });
  return {
    cycles: p.cycles,
    maxPauseMs: p.maxPauseMs,
    p95CycleMs: p.p95CycleMs,
    limitMs: C.LIMITS.criticalPauseMaxMs,
    pass: p.pass && p.cycles === C.LIMITS.criticalPauseCycles
  };
}

function round(n) { return Math.round(n * 10000) / 10000; }

function printChecks(report) {
  console.log('\n[1/4] 行为契约与场景检查（共享核心，浏览器与 Node 同一套）');
  for (const c of report.checks) {
    console.log(`  ${c.pass ? 'PASS' : 'FAIL'}  ${c.name}`);
  }
  console.log(`  => ${report.checks.filter((c) => c.pass).length}/${report.checks.length} 通过`);
}

function printSamples(files) {
  console.log('\n[2/4] 三次终端采样（每份 79 个交件时刻）');
  for (const f of files) {
    console.log(`  ${f.file}  交件时刻行=${f.momentTokenLines}/${C.LIMITS.sampleHandoverMoments}  ${f.countOk ? 'OK' : 'COUNT-MISMATCH'}  ${f.bytes}B`);
  }
}

function printStress(s) {
  console.log('\n[3/4] 连续 7000 次按键夹 200 次切窗（状态反馈延迟）');
  console.log(`  按键=${s.presses} 切窗=${s.switches} 丢失抬键对账回收=${s.lostUpRecovered}`);
  console.log(`  反馈延迟 ms: P50=${s.latencyMs.p50} P95=${s.latencyMs.p95} P99=${s.latencyMs.p99} Max=${s.latencyMs.max}`);
  console.log(`  P95 < ${s.p95LimitMs}ms : ${s.p95Pass ? 'PASS' : 'FAIL'}`);
  console.log(`  已确认有效操作=${s.confirmedValid} 交付=${s.delivered} 已确认但未交付=${s.confirmedButUndelivered}`);
  console.log(`  组合动作=${s.comboCount} 无按键来源组合=${s.sourcelessComboCount}`);
  console.log(`  压测结论: ${s.pass ? 'PASS' : 'FAIL'}`);
}

function printProbe(p) {
  console.log('\n[4/4] 独立复验探针：临界暂停');
  console.log(`  临界暂停次数=${p.cycles}（协议常量 ${C.LIMITS.criticalPauseCycles}）`);
  console.log(`  最长停顿=${p.maxPauseMs}ms <= ${p.limitMs}ms : ${p.pass ? 'PASS' : 'FAIL'}`);
}

function main() {
  console.log(LINE);
  console.log('按键粘滞 · 操控试验场 —— 独立复验');
  console.log(`Node ${process.version} | ${os.platform()} ${os.arch()} | 逻辑核 ${os.cpus().length} | 绑核 ${detectAffinity() || '未绑定（可 taskset -c 0-2 复现三核）'}`);
  console.log(LINE);

  const samples = writeSampleFiles();
  printSamples(samples);

  if (onlySamples) {
    const ok = samples.every((f) => f.countOk);
    console.log(ok ? '\n采样产物已生成。' : '\n采样计数异常。');
    process.exit(ok ? 0 : 1);
  }

  const checks = runBehaviorChecks();
  printChecks(checks);

  const stress = runStress();
  printStress(stress);

  const probe = runProbe();
  printProbe(probe);

  const samplesOk = samples.every((f) => f.countOk);
  const overallPass = checks.allPass && stress.pass && probe.pass && samplesOk;

  const certificate =
    `独立复验（按键粘滞）　临界暂停 ${probe.cycles} 次，最长停顿 ${probe.maxPauseMs} ms ≤ ${probe.limitMs} ms，` +
    `已确认但未交付的有效操作为 ${stress.confirmedButUndelivered}。` +
    `三次终端采样各含 ${C.LIMITS.sampleHandoverMoments} 个交件时刻（实测 ${samples.map((f) => f.momentTokenLines).join('/')}）。` +
    `7000 键夹 200 切窗：状态反馈 P95=${stress.latencyMs.p95} ms < ${stress.p95LimitMs} ms；无按键来源组合动作 ${stress.sourcelessComboCount} 条。`;

  const report = {
    deliverable: '按键粘滞操控试验场 · 锁键状态灯',
    generatedAt: new Date().toISOString(),
    node: process.version,
    platform: `${os.platform()} ${os.arch()}`,
    cpuCount: os.cpus().length,
    cpuAffinity: detectAffinity(),
    limits: C.LIMITS,
    behaviorChecks: {
      total: checks.checks.length,
      passed: checks.checks.filter((c) => c.pass).length,
      allPass: checks.allPass,
      items: checks.checks.map((c) => ({ name: c.name, pass: c.pass }))
    },
    stateContract: C.STATE_CONTRACT,
    samples: samples.map((f) => ({ ...f })),
    stress,
    criticalPause: probe,
    certificate,
    overallPass
  };
  fs.writeFileSync(path.join(SAMPLES_DIR, 'verification-report.json'), JSON.stringify(report, null, 2), 'utf8');
  fs.writeFileSync(path.join(SAMPLES_DIR, 'reverification-certificate.txt'), certificate + '\n', 'utf8');

  console.log('\n' + LINE);
  console.log(certificate);
  console.log(LINE);
  console.log(`报告: samples/verification-report.json`);
  console.log(`证书: samples/reverification-certificate.txt`);
  console.log(`总体结论: ${overallPass ? 'ALL PASS —— 交付满足全部复验项' : 'HAS FAILURES —— 见上方 FAIL'}`);
  process.exit(overallPass ? 0 : 1);
}

main();
