/*!
 * 按键粘滞操控试验场 —— 页面适配层
 * 所有行为逻辑都在 src/core.js（Node 复验共用）；本文件只负责 DOM 接线与绘制。
 */
(function () {
  'use strict';
  const C = window.StickyArenaCore;
  if (!C) { document.body.innerHTML = '<p style="padding:24px">核心 src/core.js 未加载。</p>'; return; }

  const $ = (id) => document.getElementById(id);
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  /* ---------------------------------------------------------------- */
  /* 控制器：持有当前组装，reset 时整体替换并重接 UI 订阅                */
  /* ---------------------------------------------------------------- */
  const Arena = {
    comp: C.createArenaComposition(),
    busy: false,
    windowBlurred: false,
    lastChecks: null,
    lastStress: null,
    lastSample: null
  };
  window.Arena = Arena;

  const refs = {
    lamp: $('lock-lamp'), lampStateText: $('lamp-state-text'), lampActionText: $('lamp-action-text'),
    stateBadge: $('state-badge'), stateLabel: $('state-label'),
    stage: $('stage'), gameCanvas: $('game-canvas'),
    hudPos: $('hud-pos'), hudVel: $('hud-vel'), hudState: $('hud-state'), hudAction: $('hud-action'),
    timelineScroll: $('timeline-scroll'), timeline: $('timeline'), alignment: $('alignment-status'),
    terminal: $('terminal'),
    chatInput: $('chat-input'), chatSend: $('chat-send'), chatLog: $('chat-log'), gateReadout: $('chat-gate-readout'), gateStateText: $('gate-state-text'),
    narration: $('narration'),
    contractBody: document.querySelector('#contract-table tbody'),
    summary: $('selftest-summary'), checkList: $('check-list'), stressReport: $('stress-report'), legacyReadout: $('legacy-readout'),
    btnA: $('btn-scenario-a'), btnB: $('btn-scenario-b'), btnLegacy: $('btn-legacy'),
    btnSample: $('btn-sample'), btnStress: $('btn-stress'), btnSelfTest: $('btn-selftest'),
    btnSelfTestTop: $('btn-selftest-top'), btnReset: $('btn-reset'),
    btnClearTerm: $('terminal-clear'), btnExport: $('terminal-export'),
    btnLiveBlur: $('btn-live-blur'), btnLiveFocus: $('btn-live-focus'),
    pads: document.querySelectorAll('.pad[data-key]')
  };

  /* ---------------------------------------------------------------- */
  /* 锁键状态灯：唯一投影来源 = engine.state                            */
  /* ---------------------------------------------------------------- */
  let lastLampState = null;
  function renderLamp() {
    const state = Arena.comp.engine.state;
    if (state === lastLampState) return;
    lastLampState = state;
    const view = C.LAMP_VIEW[state];
    refs.lamp.dataset.state = state;
    refs.lamp.setAttribute('aria-label', `锁键状态灯：${C.STATE_LABEL[state]}，${view.text.split(' · ')[1] || ''}`);
    refs.lampStateText.textContent = view.text;
    refs.lampActionText.textContent = C.STATE_CONTRACT[state].gameEffect;
    refs.stateBadge.dataset.state = state;
    refs.stateLabel.textContent = C.STATE_LABEL[state];
    refs.gateReadout.classList.toggle('is-suspended', state === C.STATE.SUSPENDED);
    refs.gateReadout.classList.toggle('is-open', state !== C.STATE.SUSPENDED);
    refs.gateStateText.textContent = state === C.STATE.SUSPENDED
      ? `挂起（${Arena.comp.engine.suspendReason || '—'}）：游戏不收按键，角色停下`
      : '开启（游戏）';
  }

  /* ---------------------------------------------------------------- */
  /* 三态契约表                                                        */
  /* ---------------------------------------------------------------- */
  function renderContractTable() {
    const order = ['released', 'locked', 'suspended'];
    refs.contractBody.innerHTML = order.map((s) => {
      const c = C.STATE_CONTRACT[s];
      const mode = C.LAMP_VIEW[s].mode;
      return `<tr>
        <td class="ct-state s-${s}">${c.label}</td>
        <td class="ct-lamp"><span class="ct-dot ${mode}"></span>${mode === 'off' ? '灭' : mode === 'solid' ? '常亮' : '闪烁'}</td>
        <td>${c.effective.map((t) => `· ${t}`).join('<br>')}<br><span style="color:var(--text-faint)">生效：${c.gameEffect}</span></td>
      </tr>`;
    }).join('');
  }

  /* ---------------------------------------------------------------- */
  /* 游戏画布渲染（角色 + 特效 + 场景）                                 */
  /* ---------------------------------------------------------------- */
  const gctx = refs.gameCanvas.getContext('2d');
  const trail = [];
  let lastTrailPos = null;

  function roundRect(ctx, x, y, w, h, r) {
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.arcTo(x + w, y, x + w, y + h, r);
    ctx.arcTo(x + w, y + h, x, y + h, r);
    ctx.arcTo(x, y + h, x, y, r);
    ctx.arcTo(x, y, x + w, y, r);
    ctx.closePath();
  }

  function drawGame(t) {
    const g = Arena.comp.game;
    const W = refs.gameCanvas.width, H = refs.gameCanvas.height;
    gctx.clearRect(0, 0, W, H);

    // 背景与网格
    const bg = gctx.createLinearGradient(0, 0, 0, H);
    bg.addColorStop(0, '#0a1322'); bg.addColorStop(1, '#080d18');
    gctx.fillStyle = bg; gctx.fillRect(0, 0, W, H);
    gctx.strokeStyle = 'rgba(46, 66, 102, .35)'; gctx.lineWidth = 1;
    for (let x = 0; x <= W; x += 48) { gctx.beginPath(); gctx.moveTo(x, 0); gctx.lineTo(x, H); gctx.stroke(); }
    for (let y = 0; y <= H; y += 48) { gctx.beginPath(); gctx.moveTo(0, y); gctx.lineTo(W, y); gctx.stroke(); }

    // 场景装饰：三个训练靶
    const targets = [{ x: 150, y: 120 }, { x: 810, y: 110 }, { x: 760, y: 420 }];
    for (const tp of targets) {
      gctx.strokeStyle = 'rgba(147, 164, 195, .5)'; gctx.lineWidth = 3;
      gctx.beginPath(); gctx.arc(tp.x, tp.y, 26, 0, Math.PI * 2); gctx.stroke();
      gctx.beginPath(); gctx.arc(tp.x, tp.y, 14, 0, Math.PI * 2); gctx.stroke();
      gctx.fillStyle = 'rgba(147,164,195,.35)'; gctx.beginPath(); gctx.arc(tp.x, tp.y, 5, 0, Math.PI * 2); gctx.fill();
    }

    const state = Arena.comp.engine.state;
    const locked = state === C.STATE.LOCKED;
    const suspended = state === C.STATE.SUSPENDED;

    // 移动拖尾
    if (!g.stopped) {
      trail.push({ x: g.x, y: g.y, t });
      if (trail.length > 26) trail.shift();
    } else if (trail.length) {
      trail.length = 0;
    }
    for (let i = 0; i < trail.length; i += 1) {
      const p = trail[i]; const a = (i / trail.length) * (locked ? .35 : .18);
      gctx.fillStyle = locked ? `rgba(41,224,255,${a})` : `rgba(126,231,135,${a})`;
      gctx.beginPath(); gctx.arc(p.x, p.y + 6, 12 * (i / trail.length) + 3, 0, Math.PI * 2); gctx.fill();
    }
    lastTrailPos = { x: g.x, y: g.y };

    // 特效（攻击弧 / 技能环）
    for (const fx of g.fx) {
      const age = (C.nowMs() - fx.t0) / 1000;
      const life = fx.kind === 'attack' || fx.kind === 'heavy' ? .42 : .6;
      const k = Math.min(1, age / life);
      const color = fx.combo ? '#ff7b72' : (fx.kind === 'skill' || fx.kind === 'comboSkill' ? '#c792ea' : '#7ee787');
      gctx.save();
      gctx.globalAlpha = 1 - k;
      gctx.strokeStyle = color; gctx.fillStyle = color; gctx.lineWidth = fx.combo ? 6 : 3;
      if (fx.kind === 'attack' || fx.kind === 'heavy') {
        const dirVec = { up: [0, -1], down: [0, 1], left: [-1, 0], right: [1, 0] }[g.facing] || [1, 0];
        const ang = Math.atan2(dirVec[1], dirVec[0]);
        const r = 34 + k * (fx.combo ? 90 : 52);
        gctx.beginPath();
        gctx.arc(g.x, g.y, r, ang - .7, ang + .7);
        gctx.stroke();
        if (fx.combo) { gctx.lineWidth = 2; gctx.beginPath(); gctx.arc(g.x, g.y, r * .7, ang - .5, ang + .5); gctx.stroke(); }
      } else {
        const r = 18 + k * (fx.combo ? 120 : 80);
        gctx.beginPath(); gctx.arc(g.x, g.y, r, 0, Math.PI * 2); gctx.stroke();
        gctx.globalAlpha = (1 - k) * .25;
        gctx.beginPath(); gctx.arc(g.x, g.y, r * .6, 0, Math.PI * 2); gctx.fill();
      }
      gctx.restore();
    }

    // 角色阴影
    gctx.fillStyle = 'rgba(0,0,0,.4)';
    gctx.beginPath(); gctx.ellipse(g.x, g.y + 30, 26, 8, 0, 0, Math.PI * 2); gctx.fill();

    // 角色本体
    const bodyColor = suspended ? '#8a7a55' : locked ? '#123a4d' : '#1d3358';
    const edgeColor = suspended ? C.LAMP_VIEW.suspended.color : locked ? C.LAMP_VIEW.locked.color : '#5d7aae';
    if (locked) {
      gctx.save();
      gctx.shadowColor = 'rgba(41,224,255,.8)'; gctx.shadowBlur = 22;
      roundRect(gctx, g.x - 20, g.y - 26, 40, 52, 12);
      gctx.fillStyle = bodyColor; gctx.fill();
      gctx.lineWidth = 2.5; gctx.strokeStyle = edgeColor; gctx.stroke();
      gctx.restore();
    } else {
      roundRect(gctx, g.x - 20, g.y - 26, 40, 52, 12);
      gctx.fillStyle = bodyColor; gctx.fill();
      gctx.lineWidth = 2.5; gctx.strokeStyle = edgeColor; gctx.stroke();
    }
    // 头部 / 面罩
    gctx.fillStyle = suspended ? '#6f6244' : '#24406b';
    gctx.beginPath(); gctx.arc(g.x, g.y - 14, 13, 0, Math.PI * 2); gctx.fill();
    gctx.strokeStyle = edgeColor; gctx.lineWidth = 1.6; gctx.stroke();
    // 朝向眼
    const fv = { up: [0, -1], down: [0, 1], left: [-1, 0], right: [1, 0] }[g.facing] || [1, 0];
    gctx.fillStyle = suspended ? '#ffb020' : locked ? '#bff6ff' : '#cfe0ff';
    gctx.beginPath(); gctx.arc(g.x + fv[0] * 5, g.y - 14 + fv[1] * 4, 3.2, 0, Math.PI * 2); gctx.fill();
    // 辅助键锁定徽章
    if (locked) {
      gctx.fillStyle = C.LAMP_VIEW.locked.color;
      gctx.font = 'bold 12px var(--mono), monospace';
      gctx.textAlign = 'center';
      gctx.fillText('SHIFT 锁', g.x, g.y - 34);
    }
    if (suspended) {
      gctx.strokeStyle = 'rgba(255,176,32,.9)'; gctx.lineWidth = 3;
      gctx.beginPath(); gctx.arc(g.x, g.y, 40 + Math.sin(t / 200) * 3, 0, Math.PI * 2); gctx.stroke();
      gctx.fillStyle = 'rgba(255,176,32,.92)';
      gctx.font = 'bold 13px sans-serif'; gctx.textAlign = 'center';
      gctx.fillText('已挂起 · 停止', g.x, g.y + 52);
    }

    // 挂起遮罩
    if (suspended) {
      gctx.fillStyle = 'rgba(7, 11, 20, .28)';
      gctx.fillRect(0, 0, W, H);
    }
  }

  let hudCache = {};
  function updateHud() {
    const g = Arena.comp.game; const s = g.snapshot();
    const set = (key, el, val) => { if (hudCache[key] !== val) { hudCache[key] = val; el.textContent = val; } };
    set('pos', refs.hudPos, `${s.x}, ${s.y}`);
    set('vel', refs.hudVel, `${Math.round(Math.hypot(s.vx, s.vy))} px/s`);
    set('state', refs.hudState, s.stopped ? '静止' : (g.dirs && [...g.dirs.values()].some((d) => d.combo) ? '组合冲刺' : '步行'));
    set('action', refs.hudAction, s.lastAction ? s.lastAction.label : '—');
  }

  function frame(t) {
    const dt = t - (frame._last || t);
    frame._last = t;
    Arena.comp.game.tick(dt);
    drawGame(t);
    updateHud();
    renderLamp();
    requestAnimationFrame(frame);
  }

  /* ---------------------------------------------------------------- */
  /* 逐事件对齐时间轴（Canvas 四泳道，横轴 = 账本 seq）                  */
  /* ---------------------------------------------------------------- */
  const timeline = {
    ctx: refs.timeline.getContext('2d'),
    scheduled: false, follow: true,
    laneY: [52, 104, 156, 208],
    laneNames: ['物理输入', '粘滞占用', '状态灯', '生效交件']
  };

  function ensureLaneLabels() {
    let box = $('timeline-lane-labels');
    if (!box) {
      box = document.createElement('div');
      box.id = 'timeline-lane-labels';
      box.className = 'timeline-lane-labels';
      refs.timelineScroll.appendChild(box);
      box.innerHTML = timeline.laneNames.map((n, i) =>
        `<span style="top:${timeline.laneY[i] - 9}px">${n}</span>`).join('');
    }
    return box;
  }

  function scheduleTimelineDraw() {
    if (timeline.scheduled) return;
    timeline.scheduled = true;
    requestAnimationFrame(() => { timeline.scheduled = false; drawTimeline(); });
  }

  function drawTimeline() {
    ensureLaneLabels();
    const ledger = Arena.comp.ledger;
    const records = ledger.records;
    const seqMax = ledger.seq || 1;
    const H = 268;
    const dpr = window.devicePixelRatio || 1;
    const viewW = refs.timelineScroll.clientWidth - 4;
    const pps = seqMax <= 420 ? 26 : Math.max(1.1, Math.min(12, 2600 / seqMax));
    const originX = 72;
    const W = Math.max(viewW, Math.ceil(originX + seqMax * pps + 24));
    const canvas = refs.timeline;
    canvas.style.width = `${W}px`;
    canvas.width = Math.round(W * dpr);
    canvas.height = Math.round(H * dpr);
    const ctx = timeline.ctx;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, W, H);
    ctx.fillStyle = '#080d18'; ctx.fillRect(0, 0, W, H);

    const x = (seq) => originX + (seq - 1) * pps + (pps >= 8 ? pps / 2 : 1);
    const y = (lane) => timeline.laneY[lane];

    // 横轴网格 + 序号
    const tickStep = pps >= 20 ? 5 : pps >= 8 ? 10 : pps >= 3 ? 50 : 200;
    ctx.font = '10px monospace'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    for (let seq = 0; seq <= seqMax; seq += tickStep) {
      const xx = seq === 0 ? originX - 4 : x(seq);
      ctx.strokeStyle = 'rgba(46,66,102,.28)'; ctx.lineWidth = 1;
      ctx.beginPath(); ctx.moveTo(xx, 26); ctx.lineTo(xx, H - 12); ctx.stroke();
      if (seq > 0 && pps >= 3) { ctx.fillStyle = '#5f7196'; ctx.fillText(`#${seq}`, xx, 12); }
    }
    ctx.strokeStyle = 'rgba(46,66,102,.6)';
    ctx.beginPath(); ctx.moveTo(originX - 6, 26); ctx.lineTo(W - 8, 26); ctx.stroke();

    // 状态段（灯泳道与粘滞泳道共用）
    const stateRecs = records.filter((r) => r.kind === 'state');
    const segs = [];
    let cur = C.STATE.RELEASED, start = 1;
    for (const r of stateRecs) { segs.push({ state: cur, from: start, to: r.seq }); cur = r.to; start = r.seq; }
    segs.push({ state: cur, from: start, to: seqMax });

    // 泳道底色分隔
    for (let i = 0; i < 4; i += 1) {
      ctx.fillStyle = i % 2 ? 'rgba(255,255,255,.015)' : 'rgba(255,255,255,.03)';
      ctx.fillRect(originX - 6, y(i) - 22, W - originX + 14, 44);
    }

    // 泳道 1：粘滞占用
    for (const s of segs) {
      const x0 = x(s.from) - (pps >= 8 ? pps / 2 : 0);
      const x1 = x(s.to) + (pps >= 8 ? pps / 2 : pps);
      const w = Math.max(1.5, x1 - x0);
      if (s.state === C.STATE.LOCKED) {
        ctx.fillStyle = 'rgba(41,224,255,.28)';
        roundRect(ctx, x0, y(1) - 15, w, 30, 5); ctx.fill();
        ctx.strokeStyle = 'rgba(41,224,255,.7)'; ctx.lineWidth = 1; ctx.stroke();
      } else if (s.state === C.STATE.SUSPENDED) {
        ctx.save();
        ctx.beginPath(); roundRect(ctx, x0, y(1) - 15, w, 30, 5); ctx.clip();
        ctx.fillStyle = 'rgba(255,176,32,.16)'; ctx.fillRect(x0, y(1) - 15, w, 30);
        ctx.strokeStyle = 'rgba(255,176,32,.55)'; ctx.lineWidth = 2;
        for (let hx = x0 - 30; hx < x1 + 30; hx += 9) { ctx.beginPath(); ctx.moveTo(hx, y(1) + 15); ctx.lineTo(hx + 30, y(1) - 15); ctx.stroke(); }
        ctx.restore();
      }
    }

    // 泳道 2：状态灯投影（与顶栏灯同一投影表）
    for (const s of segs) {
      const view = C.LAMP_VIEW[s.state];
      const x0 = x(s.from) - (pps >= 8 ? pps / 2 : 0);
      const x1 = x(s.to) + (pps >= 8 ? pps / 2 : pps);
      const w = Math.max(1.5, x1 - x0);
      ctx.fillStyle = view.color;
      ctx.globalAlpha = s.state === C.STATE.RELEASED ? .45 : .9;
      roundRect(ctx, x0, y(2) - 8, w, 16, 8); ctx.fill();
      ctx.globalAlpha = 1;
    }

    // 泳道 0：物理输入边沿
    for (const r of records) {
      const xx = x(r.seq);
      if (r.kind === 'input') {
        if (r.edge === 'press') {
          const isAux = r.key === C.AUX_KEY;
          const isMove = !!C.DIR_BY_CODE[r.key];
          ctx.fillStyle = r.source === 'reconcile' ? '#ffd98a' : isAux ? C.LAMP_VIEW.locked.color : isMove ? '#7ee787' : '#c792ea';
          ctx.beginPath();
          ctx.moveTo(xx, y(0) - 13); ctx.lineTo(xx - 6, y(0) + 1); ctx.lineTo(xx + 6, y(0) + 1);
          ctx.closePath(); ctx.fill();
        } else {
          ctx.strokeStyle = r.reconciled ? '#ffd98a' : '#8fa0bd';
          ctx.lineWidth = r.reconciled ? 2.4 : 1.6;
          ctx.beginPath(); ctx.moveTo(xx, y(0) + 1); ctx.lineTo(xx, y(0) + 12); ctx.stroke();
        }
      } else if (r.kind === 'input-drop') {
        ctx.strokeStyle = '#ff7b72'; ctx.lineWidth = 2;
        ctx.beginPath(); ctx.arc(xx, y(0) - 4, 6, 0, Math.PI * 2); ctx.stroke();
        ctx.beginPath(); ctx.moveTo(xx - 4, y(0) - 8); ctx.lineTo(xx + 4, y(0)); ctx.moveTo(xx + 4, y(0) - 8); ctx.lineTo(xx - 4, y(0)); ctx.stroke();
      } else if (r.kind === 'input-duplicate' && pps >= 6) {
        ctx.fillStyle = 'rgba(143,160,189,.5)';
        ctx.beginPath(); ctx.arc(xx, y(0) + 6, 2, 0, Math.PI * 2); ctx.fill();
      }
    }

    // 泳道 3：生效交件 / 停动
    for (const r of records) {
      const xx = x(r.seq);
      if (r.kind === 'handover') {
        if (r.command === 'modifier-lock' || r.command === 'modifier-unlock') {
          ctx.fillStyle = C.LAMP_VIEW.locked.color;
          ctx.fillRect(xx - 5, y(3) - 5, 10, 10);
          if (pps >= 14) { ctx.fillStyle = '#9feeff'; ctx.font = '10px sans-serif'; ctx.textAlign = 'left'; ctx.fillText(r.command === 'modifier-lock' ? '锁' : '解', xx + 7, y(3)); }
        } else if (r.combo) {
          ctx.fillStyle = '#ff7b72';
          ctx.save(); ctx.translate(xx, y(3) - 2); ctx.rotate(Math.PI / 4);
          ctx.fillRect(-5, -5, 10, 10); ctx.restore();
          if (pps >= 15) { ctx.fillStyle = '#ffb4ae'; ctx.font = '10px sans-serif'; ctx.textAlign = 'left'; ctx.fillText(r.label.slice(0, 8), xx + 8, y(3) - 2); }
        } else {
          ctx.fillStyle = '#7ee787';
          ctx.beginPath(); ctx.arc(xx, y(3) - 2, pps >= 8 ? 5 : 2.4, 0, Math.PI * 2); ctx.fill();
          if (pps >= 15) { ctx.fillStyle = '#b9f7c4'; ctx.font = '10px sans-serif'; ctx.textAlign = 'left'; ctx.fillText(r.label.slice(0, 8), xx + 8, y(3) - 2); }
        }
      } else if (r.kind === 'motion-stop' && pps >= 5) {
        ctx.strokeStyle = 'rgba(126,140,171,.8)'; ctx.lineWidth = 1.4;
        ctx.beginPath(); ctx.moveTo(xx, y(3) + 8); ctx.lineTo(xx, y(3) + 15); ctx.stroke();
      }
    }

    // 最新事件游标
    const endX = x(seqMax);
    ctx.strokeStyle = 'rgba(230,238,252,.4)'; ctx.lineWidth = 1;
    ctx.setLineDash([4, 4]);
    ctx.beginPath(); ctx.moveTo(endX, 26); ctx.lineTo(endX, H - 12); ctx.stroke();
    ctx.setLineDash([]);

    if (timeline.follow) {
      refs.timelineScroll.scrollLeft = refs.timelineScroll.scrollWidth;
    }
  }

  refs.timelineScroll.addEventListener('scroll', () => {
    const el = refs.timelineScroll;
    timeline.follow = el.scrollLeft + el.clientWidth >= el.scrollWidth - 48;
  });
  if (window.ResizeObserver) new ResizeObserver(scheduleTimelineDraw).observe(refs.timelineScroll);
  window.addEventListener('resize', scheduleTimelineDraw);

  /* ---------------------------------------------------------------- */
  /* 终端视图：rAF 批量追加，DOM 节点封顶                                */
  /* ---------------------------------------------------------------- */
  const terminalView = { pending: [], scheduled: false, nearBottom: true };
  refs.terminal.addEventListener('scroll', () => {
    terminalView.nearBottom = refs.terminal.scrollHeight - refs.terminal.scrollTop - refs.terminal.clientHeight < 60;
  });

  function termClass(rec) {
    let cls = `term-line kind-${rec.kind}`;
    if (rec.kind === 'handover' && rec.combo) cls += ' is-combo';
    return cls;
  }

  function terminalPush(rec) {
    terminalView.pending.push(rec);
    if (terminalView.scheduled) return;
    terminalView.scheduled = true;
    requestAnimationFrame(terminalFlush);
  }

  function terminalFlush() {
    terminalView.scheduled = false;
    const batch = terminalView.pending.splice(0, 220);
    if (batch.length === 0) return;
    const frag = document.createDocumentFragment();
    for (const rec of batch) {
      const div = document.createElement('div');
      div.className = termClass(rec);
      if (rec.momentId) div.dataset.moment = rec.momentId;
      div.textContent = C.formatRecordLine(rec);
      frag.appendChild(div);
    }
    refs.terminal.appendChild(frag);
    while (refs.terminal.children.length > 700) refs.terminal.removeChild(refs.terminal.firstChild);
    if (terminalView.nearBottom) refs.terminal.scrollTop = refs.terminal.scrollHeight;
    if (terminalView.pending.length) { terminalView.scheduled = true; requestAnimationFrame(terminalFlush); }
  }

  function terminalRenderHistory() {
    refs.terminal.innerHTML = '';
    for (const rec of Arena.comp.ledger.records) terminalPush(rec);
  }

  /* ---------------------------------------------------------------- */
  /* 对齐状态                                                          */
  /* ---------------------------------------------------------------- */
  let alignScheduled = false;
  function updateAlignmentStatus() {
    if (alignScheduled) return;
    alignScheduled = true;
    requestAnimationFrame(() => {
      alignScheduled = false;
      const ledger = Arena.comp.ledger;
      const handovers = ledger.handovers();
      const pressSeqs = new Set(ledger.records.filter((r) => r.kind === 'input' && r.edge === 'press').map((r) => r.seq));
      const linked = handovers.filter((h) => h.causedBy != null && pressSeqs.has(h.causedBy)).length;
      const ok = linked === handovers.length;
      refs.alignment.textContent = `对齐校验：账本 ${ledger.records.length} 条 · 交件 ${handovers.length} · 来源链 ${linked}/${handovers.length}${ok ? ' ✓ 逐事件对齐' : ' ⚠ 断链'}`;
      refs.alignment.style.color = ok ? 'var(--green)' : 'var(--red)';
    });
  }

  /* ---------------------------------------------------------------- */
  /* 账本订阅接线（reset 后对新账本重接）                               */
  /* ---------------------------------------------------------------- */
  function wireLedger(ledger) {
    ledger.subscribe((rec) => {
      terminalPush(rec);
      scheduleTimelineDraw();
      updateAlignmentStatus();
    });
  }

  /* ---------------------------------------------------------------- */
  /* 对外操作                                                          */
  /* ---------------------------------------------------------------- */
  Arena.pressKey = function (code, source) {
    return Arena.comp.device.press(code, { source: source || 'physical' });
  };
  Arena.releaseKey = function (code, source) {
    return Arena.comp.device.release(code, { source: source || 'physical' });
  };

  Arena.focusChat = function () {
    Arena.comp.device.sweep(C.SUSPEND_REASON.CHAT);
    Arena.comp.engine.handleChatFocus();
  };
  Arena.blurChat = function () { Arena.comp.engine.handleChatBlur(); };

  Arena.windowBlur = function () {
    if (Arena.windowBlurred) return { skipped: true };
    Arena.windowBlurred = true;
    const r = Arena.comp.engine.handleWindowBlur(Arena.comp.device);
    setNarration('系统窗口失焦：输入器对仍按下的键做失焦对账，通道进入「临时挂起」，状态灯转琥珀闪烁。', 'warn');
    return r;
  };
  Arena.windowFocus = function () {
    Arena.windowBlurred = false;
    Arena.comp.engine.handleWindowFocus();
    setNarration('窗口回场：对账后的状态与灯完全一致；默认策略下粘滞锁随失焦清除，灯灭、回到「解除」。', 'ok');
  };

  Arena.reset = function () {
    Arena.comp = C.createArenaComposition();
    Arena.windowBlurred = false;
    trail.length = 0;
    lastLampState = null;
    timeline.follow = true;
    terminalView.pending.length = 0;
    terminalView.scheduled = false;
    refs.chatInput.value = '';
    wireLedger(Arena.comp.ledger);
    terminalRenderHistory();
    refs.legacyReadout.hidden = true;
    refs.stressReport.textContent = '压测未运行。点击「压测」或在终端执行 node tools/verify.cjs。';
    setNarration('全场已重置：状态解除、锁键状态灯熄灭、角色回到场地中央。可继续亲手操作。', '');
    scheduleTimelineDraw();
    updateAlignmentStatus();
    return Arena.comp;
  };

  function setNarration(text, tone) {
    refs.narration.textContent = text;
    refs.narration.className = 'narration' + (tone ? ` ${tone}` : '');
  }

  function setBusy(btn, busy) {
    Arena.busy = busy;
    document.querySelectorAll('.btn-scenario, #btn-selftest, #btn-selftest-top').forEach((b) => {
      b.disabled = busy;
      b.classList.toggle('btn-busy', busy && b === btn);
    });
  }

  /* ---------------------------------------------------------------- */
  /* 真实键盘接线（捕获阶段；聊天框等表单目标原生消费）                    */
  /* ---------------------------------------------------------------- */
  function isFormTarget(t) {
    return t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable);
  }
  function isGameCode(code) {
    return C.normalizeCode(code) === C.AUX_KEY || !!C.DIR_BY_CODE[code] || !!C.ACTION_BY_CODE[code];
  }

  window.addEventListener('keydown', (e) => {
    if (isFormTarget(e.target)) return;
    if (e.code === 'Escape') {
      if (Arena.comp.engine.state === C.STATE.LOCKED) {
        Arena.pressKey('ShiftLeft', 'ui');
        Arena.releaseKey('ShiftLeft', 'ui');
        setNarration('Esc：主动解除辅助键锁定，状态灯熄灭。', 'ok');
      }
      return;
    }
    if (!isGameCode(e.code)) return;
    e.preventDefault();
    refs.stage.classList.add('stage-focused');
    if (e.repeat) return; // 重复按下不是新的真正按下沿，输入器不发新指令
    Arena.pressKey(e.code, 'physical');
  }, true);

  window.addEventListener('keyup', (e) => {
    if (isFormTarget(e.target)) return;
    if (!isGameCode(e.code)) return;
    Arena.releaseKey(e.code, 'physical');
  }, true);

  // 系统窗口失焦 / 页面隐藏：与“模拟切窗”同一入口
  window.addEventListener('blur', () => Arena.windowBlur());
  window.addEventListener('focus', () => Arena.windowFocus());
  document.addEventListener('visibilitychange', () => { if (document.hidden) Arena.windowBlur(); });

  // 点击场地后聚焦，便于键盘操作
  refs.stage.addEventListener('pointerdown', () => refs.stage.focus());

  // 屏幕按键：指针按下/抬起走同一输入器
  refs.pads.forEach((pad) => {
    const code = pad.dataset.key;
    const down = (e) => { e.preventDefault(); pad.classList.add('is-down'); Arena.pressKey(code, 'pointer'); };
    const up = (e) => { e.preventDefault(); pad.classList.remove('is-down'); Arena.releaseKey(code, 'pointer'); };
    pad.addEventListener('pointerdown', down);
    pad.addEventListener('pointerup', up);
    pad.addEventListener('pointercancel', up);
    pad.addEventListener('pointerleave', (e) => { if (pad.classList.contains('is-down')) up(e); });
    pad.addEventListener('click', () => pad.blur());
  });

  // 点击状态灯 = 解除锁定
  $('lamp-bulb').addEventListener('click', () => {
    if (Arena.comp.engine.state === C.STATE.LOCKED) {
      Arena.pressKey('ShiftLeft', 'ui');
      Arena.releaseKey('ShiftLeft', 'ui');
      setNarration('点击锁键状态灯：解除锁定，灯灭，后续按键恢复普通动作。', 'ok');
    } else if (Arena.comp.engine.state === C.STATE.SUSPENDED) {
      setNarration('当前为「临时挂起」：请先回到游戏场或离开聊天框，挂起结束后才能切换锁定。', 'warn');
    }
  });

  /* ---------------------------------------------------------------- */
  /* 聊天框                                                            */
  /* ---------------------------------------------------------------- */
  function sendChat() {
    const text = refs.chatInput.value.trim();
    if (!text) return;
    const mine = document.createElement('div');
    mine.className = 'chat-msg chat-me';
    mine.innerHTML = `<b>我</b>：`;
    mine.appendChild(document.createTextNode(text));
    refs.chatLog.appendChild(mine);
    refs.chatInput.value = '';
    refs.chatLog.scrollTop = refs.chatLog.scrollHeight;
    setTimeout(() => {
      const npc = document.createElement('div');
      npc.className = 'chat-msg chat-npc';
      npc.innerHTML = '<b>队友</b>：聊天框持有焦点时游戏输入挂起，角色不会动。';
      refs.chatLog.appendChild(npc);
      refs.chatLog.scrollTop = refs.chatLog.scrollHeight;
    }, 450);
  }
  refs.chatSend.addEventListener('click', () => { sendChat(); refs.chatSend.blur(); });
  refs.chatInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { e.preventDefault(); sendChat(); }
    if (e.key === 'Escape') refs.chatInput.blur();
  });
  refs.chatInput.addEventListener('focus', () => Arena.focusChat());
  refs.chatInput.addEventListener('blur', () => Arena.blurChat());

  /* ---------------------------------------------------------------- */
  /* 按钮：手动焦点控制                                                 */
  /* ---------------------------------------------------------------- */
  refs.btnLiveBlur.addEventListener('click', (e) => { Arena.windowBlur(); e.currentTarget.blur(); });
  refs.btnLiveFocus.addEventListener('click', (e) => { Arena.windowFocus(); e.currentTarget.blur(); });

  refs.btnClearTerm.addEventListener('click', (e) => { refs.terminal.innerHTML = ''; e.currentTarget.blur(); });
  refs.btnExport.addEventListener('click', () => {
    const data = JSON.stringify(Arena.comp.ledger.records, null, 2);
    const blob = new Blob([data], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `sticky-ledger-${Date.now()}.json`;
    a.click();
    URL.revokeObjectURL(a.href);
    refs.btnExport.blur();
  });

  refs.btnReset.addEventListener('click', (e) => { Arena.reset(); e.currentTarget.blur(); });

  /* ---------------------------------------------------------------- */
  /* 复验面板                                                          */
  /* ---------------------------------------------------------------- */
  function renderSelfTest(report) {
    Arena.lastChecks = report;
    const passN = report.checks.filter((c) => c.pass).length;
    refs.summary.textContent = `${passN}/${report.checks.length} 项检查通过` + (report.allPass ? ' · 独立复验全绿' : ' · 存在失败项');
    refs.summary.className = 'selftest-summary ' + (report.allPass ? 'pass' : 'fail');
    refs.checkList.innerHTML = report.checks.map((c) =>
      `<li class="${c.pass ? 'pass' : 'fail'}"><span class="mark">${c.pass ? '✓' : '✗'}</span><span>${c.name.replace(/[<>&]/g, (m) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;' }[m]))}</span></li>`
    ).join('');
    return report.allPass;
  }
  Arena.runSelfTest = function () { return renderSelfTest(C.runVerificationChecks()); };
  refs.btnSelfTest.addEventListener('click', (e) => { Arena.runSelfTest(); document.querySelector('.verify-card').scrollIntoView({ behavior: 'smooth', block: 'center' }); e.currentTarget.blur(); });
  refs.btnSelfTestTop.addEventListener('click', (e) => { Arena.runSelfTest(); document.querySelector('.verify-card').scrollIntoView({ behavior: 'smooth', block: 'center' }); e.currentTarget.blur(); });

  /* ---------------------------------------------------------------- */
  /* 剧本 A：锁定 -> 聊天框 -> 停下（驱动真实页面组装）                  */
  /* ---------------------------------------------------------------- */
  async function playScenarioA() {
    if (Arena.busy) return;
    Arena.reset();
    setBusy(refs.btnA, true, '场景 A 播放中…');
    try {
      setNarration('场景 A-1：单手玩家按一次辅助键 Shift —— 三态机进入「锁定」，锁键状态灯常亮。');
      Arena.pressKey('ShiftLeft', 'script'); await sleep(260);
      Arena.releaseKey('ShiftLeft', 'script'); await sleep(260);

      setNarration('场景 A-2：按住 W，锁定下的 Shift+W 交付为「组合冲刺」，角色开始位移。');
      Arena.pressKey('KeyW', 'script');
      await sleep(750);

      setNarration('场景 A-3：点击聊天框切到聊天 —— 聊天焦点关闭游戏通道并对账回收 W，状态转「临时挂起」，角色立即停下。');
      refs.chatInput.focus();
      await sleep(350);
      // 聊天期间经输入器的游戏键全部被拦截（真实浏览器中这些键由输入框原生消费）
      Arena.pressKey('KeyW', 'script-chat'); await sleep(60); Arena.releaseKey('KeyW', 'script-chat');
      Arena.pressKey('KeyJ', 'script-chat'); await sleep(60); Arena.releaseKey('KeyJ', 'script-chat');
      refs.chatInput.value = '刚才锁住了 Shift，切到聊天后角色应该停下';
      await sleep(900);

      setNarration('场景 A-4：离开聊天框 —— 恢复挂起前的「锁定」意图，灯重新常亮；全程角色在聊天期间零位移。');
      refs.chatInput.blur();
      await sleep(350);

      const ok = Arena.runSelfTest();
      const snap = Arena.comp.game.snapshot();
      setNarration(`场景 A 演练完成：当前状态=${C.STATE_LABEL[Arena.comp.engine.state]}，角色快照 stopped=${snap.stopped}。共享复验 ${ok ? '21/21 全绿' : '有失败'}（见右下面板）。`, ok ? 'ok' : 'warn');
    } catch (err) {
      setNarration(`场景 A 播放异常：${err.message}`, 'warn');
    } finally {
      setBusy(refs.btnA, false);
    }
  }
  refs.btnA.addEventListener('click', (e) => { playScenarioA(); e.currentTarget.blur(); });

  /* ---------------------------------------------------------------- */
  /* 剧本 B：失焦丢抬键 -> 回场无幽灵组合（本场修复流程）                */
  /* ---------------------------------------------------------------- */
  async function playScenarioB() {
    if (Arena.busy) return;
    Arena.reset();
    setBusy(refs.btnB, true, '场景 B 播放中…');
    try {
      setNarration('场景 B-1：按 Shift 锁定辅助键，灯常亮；随后按住 W，产生 Shift+W 组合冲刺。');
      Arena.pressKey('ShiftLeft', 'script'); await sleep(240);
      Arena.releaseKey('ShiftLeft', 'script'); await sleep(240);
      Arena.pressKey('KeyW', 'script'); await sleep(650);

      setNarration('场景 B-2：系统窗口失焦 —— W 的抬键在系统层丢失（时间轴红色 ✕）。输入器以“仍按下的键”对账补记抬键，引擎进入「临时挂起」并把粘滞锁与灯同步清除。');
      Arena.comp.device.dropLostRelease('KeyW');
      Arena.windowBlurred = false; // 剧本直接走完整失焦入口
      Arena.windowBlur();
      await sleep(900);

      setNarration('场景 B-3：回到试验场 —— 状态为「解除」、灯已灭，灯与引擎是同一事实，不存在失同步。');
      Arena.windowFocus();
      await sleep(350);

      setNarration('场景 B-4：回场后按一次普通 J —— 交付的是「普攻」而非组合重击；换场后零无来源组合动作。');
      Arena.pressKey('KeyJ', 'script'); await sleep(80);
      Arena.releaseKey('KeyJ', 'script'); await sleep(500);

      const report = C.runVerificationChecks();
      renderSelfTest(report);
      const b = report.scenarioB;
      const bPass = b.checks.every((c) => c.pass);
      setNarration(`场景 B 修复流程完成：B1–B7 全部${bPass ? '通过' : '存在失败'}；同脚本旧逻辑对照 C1–C2 可复现幽灵组合（见「对照」按钮与复验面板）。`, bPass ? 'ok' : 'warn');
    } catch (err) {
      setNarration(`场景 B 播放异常：${err.message}`, 'warn');
    } finally {
      setBusy(refs.btnB, false);
    }
  }
  refs.btnB.addEventListener('click', (e) => { playScenarioB(); e.currentTarget.blur(); });

  /* ---------------------------------------------------------------- */
  /* 对照：旧逻辑失同步缺陷（独立模型，记录进同一账本以便对齐观察）        */
  /* ---------------------------------------------------------------- */
  async function playLegacy() {
    if (Arena.busy) return;
    Arena.reset();
    setBusy(refs.btnLegacy, true, '旧逻辑复现中…');
    try {
      setNarration('对照实验（非本场交付状态机）：旧逻辑在失焦时只把灯熄灭，却不清引擎粘滞、不对账丢失的抬键。');
      const legacy = new C.LegacyDesyncModel(Arena.comp.ledger);
      legacy.auxPress(); await sleep(420);
      legacy.normalPress('KeyW'); await sleep(420);
      legacy.windowBlurWithLostUp('KeyW'); await sleep(700);
      legacy.windowFocus(); await sleep(420);
      const ghost = legacy.normalPress('KeyJ'); await sleep(500);
      const desync = legacy.lampOn === false && legacy.latch === true;
      refs.legacyReadout.hidden = false;
      refs.legacyReadout.innerHTML =
        `<b>旧逻辑对照结果</b><br>` +
        `失焦回场后灯投影：${legacy.lampOn ? '亮' : '灭'}；引擎内部粘滞：${legacy.latch ? '仍锁定' : '已清除'}<br>` +
        `回场后普通 KeyJ 被交付为：${ghost.combo ? '<b style="color:#ff7b72">组合动作（幽灵组合）</b>' : '普通动作'}<br>` +
        `失同步成立：${desync ? '<b style="color:#ff7b72">是 —— 题目所述缺陷被成功复现</b>' : '否'}<br>` +
        `本场交付的三态机在场景 B 中通过失焦对账保证：灯态 === 引擎态，换场后无无按键来源的组合动作。`;
      setNarration(`旧缺陷复现：${ghost.combo ? '灯已灭，下一次普通 J 仍被当成组合键（红色菱形）' : '未复现'}。时间轴红色标记即丢失抬键与幽灵组合，可与场景 B 的修复泳道逐事件对比。`, 'warn');
    } catch (err) {
      setNarration(`对照播放异常：${err.message}`, 'warn');
    } finally {
      setBusy(refs.btnLegacy, false);
    }
  }
  refs.btnLegacy.addEventListener('click', (e) => { playLegacy(); e.currentTarget.blur(); });

  /* ---------------------------------------------------------------- */
  /* 本页采样：全新账本上确定性 79 个交件时刻                            */
  /* ---------------------------------------------------------------- */
  async function playSampleDemo() {
    if (Arena.busy) return;
    Arena.reset();
    setBusy(refs.btnSample, true, '采样中…');
    try {
      const seed = 20261208 + 1;
      const result = C.runSample(Arena.comp, seed, 1);
      Arena.lastSample = result;
      await sleep(60);
      setNarration(`终端采样完成（本页）：脚本 ${result.steps} 个真实按下步，产生 ${result.handoverMoments} 个交件时刻（M001–M${String(result.handoverMoments).padStart(3, '0')}），与时间轴逐事件对齐。三次采样的标准产物由 npm run verify 写入 samples/terminal-sample-1..3.log。`, 'ok');
    } finally {
      setBusy(refs.btnSample, false);
    }
    return Arena.lastSample;
  }
  refs.btnSample.addEventListener('click', (e) => { playSampleDemo(); e.currentTarget.blur(); });
  Arena.runSampleDemo = playSampleDemo;

  /* ---------------------------------------------------------------- */
  /* 页内压测：7000 键 + 200 切窗                                        */
  /* ---------------------------------------------------------------- */
  async function runStressInPage() {
    if (Arena.busy) return null;
    Arena.reset();
    setBusy(refs.btnStress, true, '压测运行中…');
    refs.stressReport.textContent = '压测运行中：7000 次按键 + 200 次切窗，逐事件测量状态反馈延迟…';
    await sleep(60);
    try {
      const wall0 = C.nowMs();
      const result = C.runStressOn(Arena.comp, { presses: C.LIMITS.stressPresses, switches: C.LIMITS.stressSwitches, seed: 20261208 });
      const wall = C.nowMs() - wall0;
      Arena.lastStress = result;
      const l = result.latency;
      refs.stressReport.textContent =
        `负载：${result.presses} 次按键 / ${result.switches} 次切窗（每次含丢失抬键+对账回收，回收 ${result.lostUpRecovered} 键）\n` +
        `账本记录：${result.ledgerRecords} 条；同步处理墙钟：${wall.toFixed(1)} ms\n` +
        `状态反馈延迟(ms)：P50=${l.p50.toFixed(4)}  P95=${l.p95.toFixed(4)}  P99=${l.p99.toFixed(4)}  Max=${l.max.toFixed(4)}\n` +
        `阈值 P95 < ${C.LIMITS.feedbackP95MaxMs} ms  =>  ${result.p95BelowLimit ? 'PASS ✓' : 'FAIL ✗'}\n` +
        `有效操作确认 ${result.confirmedValid} / 交付 ${result.delivered} / 已确认未交付 ${result.confirmedButUndelivered}\n` +
        `组合动作 ${result.comboCount} 条；无按键来源组合 ${result.sourcelessComboCount} 条 => ${result.sourcelessComboCount === 0 ? 'PASS ✓' : 'FAIL ✗'}\n` +
        `挂起拦截按键 ${result.gatedPresses}（切窗周期外的挂起路径由场景 A / 契约检查覆盖）`;
      setNarration(`压测完成：P95=${l.p95.toFixed(3)}ms（阈值 36ms），已确认未交付=${result.confirmedButUndelivered}，无来源组合=${result.sourcelessComboCount}。时间轴已切换为全量概览。`, result.p95BelowLimit && result.confirmedButUndelivered === 0 && result.sourcelessComboCount === 0 ? 'ok' : 'warn');
      return result;
    } finally {
      setBusy(refs.btnStress, false);
    }
  }
  refs.btnStress.addEventListener('click', (e) => { runStressInPage(); e.currentTarget.blur(); });
  Arena.runStressInPage = runStressInPage;

  /* ---------------------------------------------------------------- */
  /* 初始化                                                            */
  /* ---------------------------------------------------------------- */
  renderContractTable();
  wireLedger(Arena.comp.ledger);
  terminalRenderHistory();
  renderLamp();
  scheduleTimelineDraw();
  updateAlignmentStatus();
  requestAnimationFrame(frame);
  // 打开页面即跑一遍共享复验，面板直接给出 21 项结论
  setTimeout(() => { try { Arena.runSelfTest(); } catch (err) { refs.summary.textContent = '自检异常：' + err.message; } }, 300);

  // 供外部独立复验读取的快照
  Arena.getState = function () {
    return {
      state: Arena.comp.engine.state,
      stateLabel: C.STATE_LABEL[Arena.comp.engine.state],
      lampMode: C.LAMP_VIEW[Arena.comp.engine.state].mode,
      lampDomState: refs.lamp.dataset.state,
      game: Arena.comp.game.snapshot(),
      ledgerRecords: Arena.comp.ledger.records.length,
      handovers: Arena.comp.ledger.handovers().length,
      checks: Arena.lastChecks
    };
  };
})();
