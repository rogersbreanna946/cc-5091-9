/*!
 * 按键粘滞 · 操控试验场 —— 共享核心（无依赖，UMD）
 *
 * 一条严格的事件链：
 *   真实按下边缘 -> IndependentInputDevice（独立输入器，只在真正按下时产生按压指令，
 *   过滤 repeat 与重复按下） -> StickyEngine（锁定 / 临时挂起 / 解除 三态机）
 *   -> 交件记录（handover，逐事件账本） -> GameModel（游戏内生效动作）
 *   -> 锁键状态灯 / 时间轴 / 终端（同一本账本驱动，逐事件对齐）
 *
 * 浏览器与 Node 复验脚本共用本文件，保证“画面所见”与“复验所测”是同一套状态机。
 */
(function (root, factory) {
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = factory();
  } else {
    root.StickyArenaCore = factory();
  }
})(typeof self !== 'undefined' ? self : globalThis, function () {
  'use strict';

  /* ------------------------------------------------------------------ */
  /* 常量与状态契约                                                      */
  /* ------------------------------------------------------------------ */

  const STATE = Object.freeze({
    RELEASED: 'released', // 解除
    LOCKED: 'locked',     // 锁定
    SUSPENDED: 'suspended' // 临时挂起
  });

  const STATE_LABEL = Object.freeze({
    released: '解除',
    locked: '锁定',
    suspended: '临时挂起'
  });

  // 锁键状态灯的三种视觉投影：灯态与引擎状态一一对应，灯没有独立的状态来源。
  const LAMP_VIEW = Object.freeze({
    released: { mode: 'off', color: '#5b6472', glow: 'none', text: '灯灭 · 解除' },
    locked: { mode: 'solid', color: '#29e0ff', glow: '0 0 18px rgba(41,224,255,.85), 0 0 46px rgba(41,224,255,.35)', text: '灯常亮 · 锁定' },
    suspended: { mode: 'blink', color: '#ffb020', glow: '0 0 16px rgba(255,176,32,.8), 0 0 40px rgba(255,176,32,.3)', text: '灯闪烁 · 临时挂起' }
  });

  const SUSPEND_REASON = Object.freeze({
    CHAT: 'chat',               // 聊天框接管键盘
    WINDOW_BLUR: 'window-blur', // 系统窗口失焦
    MANUAL: 'manual'            // 手动挂起
  });

  const AUX_KEY = 'Shift';
  const AUX_CODES = new Set(['ShiftLeft', 'ShiftRight']);

  const DIR_BY_CODE = Object.freeze({
    KeyW: 'up', ArrowUp: 'up',
    KeyS: 'down', ArrowDown: 'down',
    KeyA: 'left', ArrowLeft: 'left',
    KeyD: 'right', ArrowRight: 'right'
  });
  const DIR_VECTOR = Object.freeze({
    up: { x: 0, y: -1 }, down: { x: 0, y: 1 },
    left: { x: -1, y: 0 }, right: { x: 1, y: 0 }
  });
  const DIR_LABEL = Object.freeze({ up: '上', down: '下', left: '左', right: '右' });

  const ACTION_BY_CODE = Object.freeze({ KeyJ: 'attack', KeyK: 'skill' });
  const ACTION_LABEL = Object.freeze({
    attack: '普攻', heavy: '组合重击（Shift+J）',
    skill: '技能', comboSkill: '组合技能（Shift+K）',
    dashRun: '组合冲刺（Shift+移动）', walk: '普通移动'
  });

  // 三态 -> 游戏内生效动作 的一一对应契约。复验与界面都引用同一张表。
  const STATE_CONTRACT = Object.freeze({
    released: {
      state: STATE.RELEASED, label: STATE_LABEL.released, lamp: LAMP_VIEW.released.mode,
      comboAllowed: false,
      effective: ['WASD/方向键：普通步行', 'J：普攻', 'K：技能'],
      gameEffect: '角色按普通速度行动，绝不产生组合动作'
    },
    locked: {
      state: STATE.LOCKED, label: STATE_LABEL.locked, lamp: LAMP_VIEW.locked.mode,
      comboAllowed: true,
      effective: ['Shift 已锁定：辅助键源持续占用', '移动键：组合冲刺（Shift+方向）', 'J：组合重击（Shift+J）', 'K：组合技能（Shift+K）'],
      gameEffect: '每个普通按键都与锁定的辅助键组成组合动作，状态灯常亮'
    },
    suspended: {
      state: STATE.SUSPENDED, label: STATE_LABEL.suspended, lamp: LAMP_VIEW.suspended.mode,
      comboAllowed: false,
      effective: ['输入通道挂起：不向游戏交付任何按键指令', '角色立即停下，速度清零', '按键归聊天框 / 系统窗口，不进入游戏'],
      gameEffect: '角色静止，灯按挂起模式闪烁；不存在任何生效动作'
    }
  });

  const LIMITS = Object.freeze({
    stressPresses: 7000,
    stressSwitches: 200,
    feedbackP95MaxMs: 36,
    sampleHandoverMoments: 79,
    sampleCount: 3,
    criticalPauseCycles: 139,
    criticalPauseMaxMs: 683
  });

  /* ------------------------------------------------------------------ */
  /* 工具                                                                */
  /* ------------------------------------------------------------------ */

  function nowMs() {
    if (globalThis.performance && typeof globalThis.performance.now === 'function') {
      return globalThis.performance.now();
    }
    return Date.now();
  }

  function mulberry32(seed) {
    let a = seed >>> 0;
    return function () {
      a |= 0; a = (a + 0x6D2B79F5) | 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  function pct(sortedAsc, p) {
    if (sortedAsc.length === 0) return 0;
    const idx = Math.min(sortedAsc.length - 1, Math.max(0, Math.ceil(p * sortedAsc.length) - 1));
    return sortedAsc[idx];
  }

  function percentileStats(values) {
    const s = [...values].sort((a, b) => a - b);
    const sum = s.reduce((a, b) => a + b, 0);
    return {
      n: s.length,
      p50: pct(s, 0.50),
      p95: pct(s, 0.95),
      p99: pct(s, 0.99),
      max: s[s.length - 1] || 0,
      mean: s.length ? sum / s.length : 0
    };
  }

  function pad(n, w) { return String(n).padStart(w, '0'); }

  /** 把 DOM KeyboardEvent.code 归一化为核心按键名。 */
  function normalizeCode(code) {
    if (AUX_CODES.has(code)) return AUX_KEY;
    if (DIR_BY_CODE[code]) return code;
    if (ACTION_BY_CODE[code]) return code;
    return code || 'Unknown';
  }

  /* ------------------------------------------------------------------ */
  /* 逐事件账本：终端、时间轴、复验断言的唯一事实来源                      */
  /* ------------------------------------------------------------------ */

  class Ledger {
    constructor() {
      this.records = [];
      this.seq = 0;
      this.t0 = nowMs();
      this.subscribers = new Set();
    }

    subscribe(fn) {
      this.subscribers.add(fn);
      return () => this.subscribers.delete(fn);
    }

    append(record) {
      const rec = Object.assign({ seq: ++this.seq, ts: nowMs() - this.t0 }, record);
      this.records.push(rec);
      for (const fn of this.subscribers) {
        try { fn(rec); } catch (err) { /* 订阅者异常不得污染事件链 */ }
      }
      return rec;
    }

    byKind(kind) { return this.records.filter((r) => r.kind === kind); }

    handovers() { return this.records.filter((r) => r.kind === 'handover'); }

    /** 生成终端风格文本行（与页面终端面板同一格式化器）。 */
    toTerminalLines() {
      return this.records.map(formatRecordLine).filter(Boolean);
    }
  }

  const KIND_TAG = Object.freeze({
    input: '输入',
    'input-duplicate': '重复',
    'input-drop': '丢键',
    'input-orphan-release': '孤儿抬键',
    state: '状态',
    gate: '通道',
    blocked: '拦截',
    ignored: '忽略',
    handover: '交件',
    'motion-stop': '停动',
    reconcile: '对账',
    note: '注记',
    fx: '特效'
  });

  function formatRecordLine(r) {
    const t = `${r.ts.toFixed(3)}ms`.padStart(11);
    const head = `#${pad(r.seq, 5)} ${t} ${KIND_TAG[r.kind] || r.kind}`;
    switch (r.kind) {
      case 'input':
        return `${head} ${r.edge === 'press' ? '按下' : '抬起'} ${r.key}` +
          (r.source && r.source !== 'physical' ? ` [${r.source}]` : '') +
          (r.reconciled ? '（失焦对账补记抬键）' : '') +
          (r.lostUp ? '（原始抬键丢失）' : '');
      case 'input-duplicate':
        return `${head} 重复按压 ${r.key}（repeat/未抬键，输入器不发新指令）`;
      case 'input-drop':
        return `${head} 丢弃 ${r.edge || 'release'} ${r.key}（窗口未聚焦，事件未达输入器）`;
      case 'input-orphan-release':
        return `${head} 孤儿抬键 ${r.key}（无对应按下，忽略）`;
      case 'state':
        return `${head} 状态 ${STATE_LABEL[r.from] || r.from} -> ${STATE_LABEL[r.to] || r.to}` +
          (r.reason ? `（${r.reason}）` : '');
      case 'gate':
        return `${head} 输入通道${r.open ? '开启' : '关闭'}${r.reason ? `（${r.reason}）` : ''}`;
      case 'blocked':
        return `${head} 拦截 ${r.edge === 'press' ? '按下' : '抬起'} ${r.key}：挂起中不向游戏交付`;
      case 'ignored':
        return `${head} 忽略 ${r.key}：${r.reason || '当前状态不接受'}`;
      case 'handover':
        return `${head} 交件时刻 ${r.momentId} -> ${r.label}${r.combo ? ' 【组合】' : ''}` +
          `（来源键: ${(r.sourceKeys || [r.key]).join('+')}，状态=${STATE_LABEL[r.state] || r.state}）`;
      case 'motion-stop':
        return `${head} ${r.label || '移动停止'}`;
      case 'reconcile':
        return `${head} 失焦对账：回收 ${(r.recovered || []).join(',') || '无'}；` +
          `粘滞锁=${r.latchCleared ? '已清除（灯与引擎同步回解除）' : '保留'}`;
      case 'note':
        return `${head} ${r.text}`;
      default:
        return head;
    }
  }

  /* ------------------------------------------------------------------ */
  /* 独立输入器：只在“真正按下”的沿上发指令                              */
  /* ------------------------------------------------------------------ */

  class IndependentInputDevice {
    /**
     * @param {Ledger} ledger
     * @param {(edge:object)=>void} onEdge  所有真实边沿（按下/抬起）交给状态机
     */
    constructor(ledger, onEdge) {
      this.ledger = ledger;
      this.onEdge = onEdge || (() => {});
      this.down = new Map(); // key -> { since, source }
      this.commandCount = 0; // 仅在真正按下沿递增的指令计数
    }

    /**
     * 真正的按下沿。已处于按下状态（含 keydown.repeat）一律视为重复，
     * 不产生新指令 —— “独立输入器只在真正按下时发指令”。
     */
    press(key, meta = {}) {
      if (this.down.has(key)) {
        this.ledger.append({ kind: 'input-duplicate', edge: 'press', key, source: meta.source || 'physical' });
        return null;
      }
      const rec = this.ledger.append({
        kind: 'input', edge: 'press', key,
        source: meta.source || 'physical',
        stateAtPress: meta.stateAtPress || null
      });
      this.down.set(key, { since: rec.ts, source: meta.source || 'physical', seq: rec.seq });
      this.commandCount += 1;
      const edge = { type: 'press', key, seq: rec.seq, ts: rec.ts, source: rec.source };
      this.onEdge(edge);
      return rec;
    }

    release(key, meta = {}) {
      const held = this.down.get(key);
      if (!held) {
        this.ledger.append({ kind: 'input-orphan-release', key, source: meta.source || 'physical' });
        return null;
      }
      const rec = this.ledger.append({
        kind: 'input', edge: 'release', key,
        source: meta.source || held.source,
        reconciled: !!meta.reconciled,
        lostUp: !!meta.lostUp
      });
      this.down.delete(key);
      this.onEdge({ type: 'release', key, seq: rec.seq, ts: rec.ts, source: rec.source });
      return rec;
    }

    /**
     * 失焦对账：窗口失焦后页面收不到部分抬键，输入器以“当前仍按下的键”为准
     * 补记抬起，彻底消除物理按键残留。返回被回收的键。
     */
    sweep(reason) {
      const recovered = [];
      for (const key of [...this.down.keys()]) {
        this.release(key, { source: 'reconcile', reconciled: true, lostUp: reason === SUSPEND_REASON.WINDOW_BLUR });
        recovered.push(key);
      }
      return recovered;
    }

    isDown(key) { return this.down.has(key); }
    downKeys() { return [...this.down.keys()]; }

    /** 模拟“窗口未聚焦期间一次抬键事件被系统层丢弃”。 */
    dropLostRelease(key) {
      return this.ledger.append({ kind: 'input-drop', edge: 'release', key, reason: 'window-unfocused' });
    }
  }

  /* ------------------------------------------------------------------ */
  /* 游戏内角色模型（纯数据 + 步进，浏览器 Canvas 与 Node 复验共用）      */
  /* ------------------------------------------------------------------ */

  const GAME_W = 960;
  const GAME_H = 520;

  function createGameModel(opts = {}) {
    const model = {
      width: opts.width || GAME_W,
      height: opts.height || GAME_H,
      x: opts.x != null ? opts.x : GAME_W / 2,
      y: opts.y != null ? opts.y : GAME_H / 2 + 40,
      facing: 'right',
      dirs: new Map(), // dir -> { combo }
      velocity: { x: 0, y: 0 },
      speedWalk: 150,   // px/s
      speedCombo: 330,  // 组合冲刺 px/s
      fx: [],           // 特效 {id, kind, label, combo, t0}
      actionLog: [],    // 最近生效动作
      moveDistance: 0,
      stopped: true
    };

    model.applyHandover = function (h) {
      switch (h.command) {
        case 'locomotion-start':
          model.dirs.set(h.dir, { combo: !!h.combo });
          model.facing = h.dir;
          model.stopped = false;
          break;
        case 'locomotion-end':
          model.dirs.delete(h.dir);
          break;
        case 'stop-all':
          model.dirs.clear();
          model.velocity.x = 0; model.velocity.y = 0;
          model.stopped = true;
          break;
        case 'action': {
          const fx = { id: `fx${model.actionLog.length + 1}`, kind: h.action, label: h.label, combo: !!h.combo, t0: nowMs() };
          model.fx.push(fx);
          if (model.fx.length > 24) model.fx.shift();
          model.actionLog.push({ ...h, at: nowMs() });
          if (model.actionLog.length > 200) model.actionLog.shift();
          break;
        }
        default:
          // modifier-lock / modifier-unlock 只驱动状态灯与粘滞层，角色模型无需动作。
          break;
      }
    };

    model.tick = function (dtMs) {
      const dt = Math.min(0.05, dtMs / 1000);
      let vx = 0, vy = 0, combo = false;
      for (const [dir, info] of model.dirs) {
        const v = DIR_VECTOR[dir];
        vx += v.x; vy += v.y;
        if (info.combo) combo = true;
      }
      const speed = combo ? model.speedCombo : model.speedWalk;
      const len = Math.hypot(vx, vy) || 1;
      model.velocity.x = model.dirs.size ? (vx / len) * speed : 0;
      model.velocity.y = model.dirs.size ? (vy / len) * speed : 0;
      const dx = model.velocity.x * dt, dy = model.velocity.y * dt;
      model.x = Math.max(36, Math.min(model.width - 36, model.x + dx));
      model.y = Math.max(72, Math.min(model.height - 36, model.y + dy));
      model.moveDistance += Math.hypot(dx, dy);
      model.stopped = model.dirs.size === 0;
      const cutoff = nowMs() - 900;
      model.fx = model.fx.filter((f) => f.t0 > cutoff);
      return model.velocity;
    };

    model.snapshot = function () {
      return {
        x: Math.round(model.x * 10) / 10, y: Math.round(model.y * 10) / 10,
        vx: Math.round(model.velocity.x), vy: Math.round(model.velocity.y),
        dirs: [...model.dirs.keys()], stopped: model.stopped,
        moveDistance: Math.round(model.moveDistance),
        lastAction: model.actionLog[model.actionLog.length - 1] || null
      };
    };

    return model;
  }

  /* ------------------------------------------------------------------ */
  /* 粘滞三态状态机                                                      */
  /* ------------------------------------------------------------------ */

  class StickyEngine {
    /**
     * @param {Ledger} ledger
     * @param {object} opts blurPolicy: 'reconcile-reset'（默认，失焦对账回解除）
     *                     | 'preserve'（保留锁定意图，灯随状态保持）
     */
    constructor(ledger, opts = {}) {
      this.ledger = ledger;
      this.blurPolicy = opts.blurPolicy || 'reconcile-reset';
      this.state = STATE.RELEASED;
      this.latch = false; // 辅助键粘滞占用（与 state===LOCKED 同真同假，单一事实）
      this.gateOpen = true;
      this.suspendReason = null;
      this.preSuspendState = null;
      this.handoverSeq = 0;
      this.deliveryListeners = new Set();
    }

    onHandover(fn) { this.deliveryListeners.add(fn); return () => this.deliveryListeners.delete(fn); }

    get lampView() { return LAMP_VIEW[this.state]; }

    _setState(to, reason) {
      const from = this.state;
      if (from === to) return;
      this.state = to;
      this.ledger.append({ kind: 'state', from, to, reason: reason || null });
    }

    /** 进入临时挂起。reason: chat | window-blur | manual */
    suspend(reason) {
      if (this.state === STATE.SUSPENDED) return;
      this.preSuspendState = this.state;
      this.suspendReason = reason;
      this.gateOpen = false;

      if (reason === SUSPEND_REASON.WINDOW_BLUR && this.blurPolicy === 'reconcile-reset') {
        // 关键修复：失焦即对账，粘滞锁与灯一起回到“解除”，
        // 绝不让灯灭而引擎仍保留组合源（描述中的失同步缺陷）。
        this.latch = false;
      }
      this._setState(STATE.SUSPENDED, reason);
      this.ledger.append({ kind: 'gate', open: false, reason });
      this._stop({ command: 'stop-all', causedBy: null, key: null, label: '挂起：全部移动指令停止' });
    }

    /** 解除挂起、恢复通道。 */
    resume(reason) {
      if (this.state !== STATE.SUSPENDED) return;
      this.ledger.append({ kind: 'gate', open: true, reason });
      let target;
      if (this.suspendReason === SUSPEND_REASON.WINDOW_BLUR) {
        target = this.blurPolicy === 'reconcile-reset'
          ? STATE.RELEASED
          : (this.preSuspendState || STATE.RELEASED);
      } else {
        // 聊天框挂起：保留挂起前的锁定意图（单手玩家锁着辅助键去聊天，回来仍锁着）
        target = this.preSuspendState || STATE.RELEASED;
      }
      this.latch = target === STATE.LOCKED;
      this._setState(target, `resume:${this.suspendReason}`);
      this.suspendReason = null;
      this.preSuspendState = null;
      this.gateOpen = true;
    }

    /** 窗口失焦完整入口（DOM blur / visibilitychange / 脚本演练共用）。 */
    handleWindowBlur(device) {
      const recovered = device ? device.sweep(SUSPEND_REASON.WINDOW_BLUR) : [];
      this.ledger.append({
        kind: 'reconcile', phase: 'blur', recovered,
        latchCleared: this.blurPolicy === 'reconcile-reset'
      });
      this.suspend(SUSPEND_REASON.WINDOW_BLUR);
      return { recovered };
    }

    handleWindowFocus() {
      this.resume(SUSPEND_REASON.WINDOW_BLUR);
    }

    /** 聊天框聚焦/失焦入口。 */
    handleChatFocus() { this.suspend(SUSPEND_REASON.CHAT); }
    handleChatBlur() { this.resume(SUSPEND_REASON.CHAT); }

    toggleAux(edge) {
      if (this.state === STATE.SUSPENDED) {
        this.ledger.append({ kind: 'ignored', key: AUX_KEY, reason: `挂起中（${this.suspendReason}），辅助键不改变三态` });
        return;
      }
      if (this.state === STATE.RELEASED) {
        this.latch = true;
        this._setState(STATE.LOCKED, 'aux-lock-press');
        this._emit({
          command: 'modifier-lock', key: AUX_KEY, combo: false,
          label: '辅助键锁定：此后普通按键均为组合', sourceKeys: [AUX_KEY], causedBy: edge.seq
        });
      } else if (this.state === STATE.LOCKED) {
        this.latch = false;
        this._setState(STATE.RELEASED, 'aux-unlock-press');
        this._emit({
          command: 'modifier-unlock', key: AUX_KEY, combo: false,
          label: '辅助键解除：恢复普通按键', sourceKeys: [AUX_KEY], causedBy: edge.seq
        });
      }
    }

    /** 输入器边沿进入状态机的唯一入口。 */
    handleEdge(edge) {
      const code = edge.key;
      const canonical = normalizeCode(code);

      if (canonical === AUX_KEY) {
        if (edge.type === 'press') this.toggleAux(edge);
        // 辅助键抬起不改变锁定：粘滞锁正是为了“按住一次即可放手”。
        return;
      }

      if (this.state === STATE.SUSPENDED || !this.gateOpen) {
        this.ledger.append({ kind: 'blocked', key: canonical, edge: edge.type, reason: this.suspendReason || 'gate-closed' });
        return;
      }

      if (edge.type === 'release') {
        const dir = DIR_BY_CODE[code];
        if (dir) {
          this._stop({
            command: 'locomotion-end', dir, key: canonical,
            combo: this.latch, label: `${DIR_LABEL[dir]}移动停止`, sourceKeys: [canonical], causedBy: edge.seq
          });
        }
        return;
      }

      // 真正按下沿 + 通道开启 -> 产生且仅产生一条交件。
      const combo = this.state === STATE.LOCKED && this.latch;

      const dir = DIR_BY_CODE[code];
      if (dir) {
        this._emit({
          command: 'locomotion-start', dir, key: canonical,
          combo, label: combo ? ACTION_LABEL.dashRun + `·${DIR_LABEL[dir]}` : `步行·${DIR_LABEL[dir]}`,
          sourceKeys: combo ? [AUX_KEY, canonical] : [canonical], causedBy: edge.seq
        });
        return;
      }

      const action = ACTION_BY_CODE[code];
      if (action) {
        const finalAction = combo ? (action === 'attack' ? 'heavy' : 'comboSkill') : action;
        this._emit({
          command: 'action', action: finalAction, key: canonical,
          combo, label: ACTION_LABEL[finalAction],
          sourceKeys: combo ? [AUX_KEY, canonical] : [canonical], causedBy: edge.seq
        });
        return;
      }

      this.ledger.append({ kind: 'note', text: `未映射按键 ${canonical}：记录但不产生游戏动作` });
    }

    _emit(h) {
      this.handoverSeq += 1;
      // 账本记录类别固定为 handover（交件时刻，仅来自真正按下沿）；语义命令放在 h.command。
      const rec = this.ledger.append(Object.assign({}, h, {
        kind: 'handover',
        momentId: `M${pad(this.handoverSeq, 3)}`,
        state: this.state
      }));
      this._notify(rec);
      return rec;
    }

    /** 抬起/挂起导致的停止输出：进入同一交付总线，但不计为交件时刻。 */
    _stop(h) {
      const rec = this.ledger.append(Object.assign({}, h, { kind: 'motion-stop', state: this.state }));
      this._notify(rec);
      return rec;
    }

    _notify(rec) {
      for (const fn of this.deliveryListeners) {
        try { fn(rec); } catch (_) { /* 订阅者隔离 */ }
      }
    }

    /** 自检/复验用：当前灯投影（纯数据，DOM 灯必须与之相同）。 */
    lampProjection() { return LAMP_VIEW[this.state]; }
  }

  /* ------------------------------------------------------------------ */
  /* 组装：账本 + 输入器 + 引擎 + 游戏模型                                */
  /* ------------------------------------------------------------------ */

  function createArenaComposition(opts = {}) {
    const ledger = new Ledger();
    const game = createGameModel(opts.game || {});
    const engine = new StickyEngine(ledger, opts.engine || {});
    const device = new IndependentInputDevice(ledger, (edge) => engine.handleEdge(edge));
    engine.onHandover((h) => game.applyHandover(h));
    ledger.append({ kind: 'note', text: '试验场核心已装载：独立输入器 → 三态粘滞机 → 交件总线 → 角色/状态灯' });
    return { ledger, device, engine, game };
  }

  /* ------------------------------------------------------------------ */
  /* 对照模型：失同步的旧逻辑（仅用于复现题目描述的缺陷，不参与本场交付）  */
  /* ------------------------------------------------------------------ */

  class LegacyDesyncModel {
    constructor(ledger) {
      this.ledger = ledger || new Ledger();
      this.latch = false;   // 引擎侧粘滞锁（真正影响下一次按键）
      this.lampOn = false;  // 灯的视觉状态（失焦时被旧逻辑单独熄灭）
      this.ghostCombos = [];
    }

    auxPress() {
      this.latch = !this.latch;
      this.lampOn = this.latch;
      this.ledger.append({ kind: 'note', text: `[旧逻辑] 辅助键按下：内部粘滞=${this.latch}，灯=${this.lampOn ? '亮' : '灭'}` });
    }

    /** 旧窗口失焦处理：只把灯熄灭/复位 UI，不清引擎粘滞，且丢失的抬键无人对账。 */
    windowBlurWithLostUp(victimKey) {
      this.ledger.append({ kind: 'input-drop', edge: 'release', key: victimKey, reason: 'legacy: blur 期间抬键丢失' });
      this.lampOn = false; // 旧代码在失焦回调里重置了状态灯显示
      this.ledger.append({ kind: 'note', text: `[旧逻辑] 窗口失焦：灯被熄灭；引擎粘滞保留=${this.latch}，残留按键未对账` });
    }

    windowFocus() {
      this.ledger.append({ kind: 'note', text: `[旧逻辑] 回场：灯显示=${this.lampOn ? '亮' : '灭'}，引擎粘滞=${this.latch}` });
    }

    normalPress(key) {
      const combo = this.latch;
      const rec = this.ledger.append({
        kind: 'handover', momentId: `L${pad(this.ledger.handovers().length + 1, 3)}`,
        label: combo ? `[旧逻辑] ${key} 被当成组合键` : `[旧逻辑] ${key} 普通动作`,
        combo, legacy: true, state: combo ? STATE.LOCKED : STATE.RELEASED
      });
      if (combo) this.ghostCombos.push(rec);
      return rec;
    }
  }

  /* ------------------------------------------------------------------ */
  /* 确定性采样脚本：三次终端采样，每次恰好 79 个交件时刻                  */
  /* ------------------------------------------------------------------ */

  /**
   * 生成 79 个“真实按下步”的确定性脚本。每一步都是映射键的一次真正按下，
   * 通道开启，因此每步恰好产生一条交件；其中穿插 Shift 锁定/解除。
   */
  function buildSampleScript(seed) {
    const rnd = mulberry32(seed);
    const gameKeys = ['KeyW', 'KeyA', 'KeyS', 'KeyD', 'KeyJ', 'KeyK'];
    const steps = [];
    let locked = false;
    for (let i = 0; i < LIMITS.sampleHandoverMoments; i += 1) {
      // 每 6 步安排一次辅助键切换（第 6、12、… 步），其余为游戏键。
      if ((i + 1) % 6 === 0) {
        steps.push({ key: 'ShiftLeft', kind: 'aux' });
        locked = !locked;
      } else {
        steps.push({ key: gameKeys[Math.floor(rnd() * gameKeys.length)], kind: 'game', expectCombo: locked });
      }
    }
    return steps;
  }

  /** 在给定组装上执行采样脚本，返回 79 条交件记录与终端行。 */
  function runSample(comp, seed, sampleIndex) {
    const script = buildSampleScript(seed);
    const handoversBefore = comp.ledger.handovers().length;
    for (const step of script) {
      comp.device.press(step.key, { source: 'script-sample' });
      // 采样脚本中所有按键都是点按：按下后立即抬起（抬起不产生交件）。
      comp.device.release(step.key, { source: 'script-sample' });
    }
    const handovers = comp.ledger.handovers().slice(handoversBefore);
    return {
      sampleIndex, seed,
      steps: script.length,
      handoverMoments: handovers.length,
      handovers,
      lines: comp.ledger.toTerminalLines()
    };
  }

  /** 独立运行三次采样（各自全新账本），返回三份结果。 */
  function runThreeSamples(baseSeed) {
    const out = [];
    for (let i = 1; i <= LIMITS.sampleCount; i += 1) {
      const comp = createArenaComposition();
      const seed = (baseSeed || 20261208) + i * 1009;
      const result = runSample(comp, seed, i);
      out.push({ comp, result });
    }
    return out;
  }

  /* ------------------------------------------------------------------ */
  /* 压力负载：7000 次按键 + 200 次切窗，反馈延迟 P95                    */
  /* ------------------------------------------------------------------ */

  function generateSwitchIndices(presses, switches, rnd) {
    const set = new Set();
    let guard = 0;
    while (set.size < switches && guard < switches * 50) {
      guard += 1;
      // 均匀分布 + 确定性抖动，落在 [8, presses-8]
      const base = Math.floor(((set.size + 0.5) * presses) / switches);
      const jitter = Math.floor((rnd() - 0.5) * 24);
      const idx = Math.max(8, Math.min(presses - 9, base + jitter));
      set.add(idx);
    }
    // 极端情况下补齐
    for (let i = 8; i < presses - 8 && set.size < switches; i += 1) set.add(i);
    return [...set].sort((a, b) => a - b);
  }

  /**
   * 在指定组装上运行压力负载（同步）。
   * 每个切窗点：当前按下的移动键经历“抬键丢失 -> 失焦对账回收 -> 回场”。
   */
  function runStressOn(comp, opts = {}) {
    const presses = opts.presses || LIMITS.stressPresses;
    const switches = opts.switches || LIMITS.stressSwitches;
    const seed = opts.seed || 20261208;
    const rnd = mulberry32(seed);
    const switchAt = new Set(generateSwitchIndices(presses, switches, rnd));
    const movementKeys = ['KeyW', 'KeyA', 'KeyS', 'KeyD'];
    const tapPool = ['KeyW', 'KeyA', 'KeyS', 'KeyD', 'KeyJ', 'KeyK', 'ShiftLeft', 'KeyJ', 'KeyK'];

    const latencies = [];
    let confirmedValid = 0;   // 通道开启时的映射键真正按下（已确认有效）
    let delivered = 0;        // 其中产生交件的数量
    let gatedPresses = 0;      // 挂起期间按下（设计上不交付）
    let switchCycles = 0;
    let lostUpRecovered = 0;
    const comboHandovers = [];
    const undelivered = [];

    const pressSeqToHandover = new Map();
    comp.ledger.subscribe((rec) => {
      if (rec.kind === 'handover' && rec.causedBy != null) {
        pressSeqToHandover.set(rec.causedBy, rec);
      }
      if (rec.kind === 'handover' && rec.combo) comboHandovers.push(rec);
    });

    for (let i = 0; i < presses; i += 1) {
      const isSwitch = switchAt.has(i);
      const key = isSwitch ? movementKeys[Math.floor(rnd() * movementKeys.length)]
        : tapPool[Math.floor(rnd() * tapPool.length)];

      if (isSwitch) {
        // 切窗前先把这个移动键按下并保持（它的抬键将在失焦期间丢失）。
        const t0 = nowMs();
        const pressRec = comp.device.press(key, { source: 'stress', stateAtPress: comp.engine.state });
        latencies.push(nowMs() - t0);
        if (pressRec) {
          confirmedValid += 1;
          if (pressSeqToHandover.has(pressRec.seq)) delivered += 1;
        }
        // —— 系统窗口失焦：系统层丢弃随后的抬键 ——
        comp.device.dropLostRelease(key);
        const blur = comp.engine.handleWindowBlur(comp.device);
        lostUpRecovered += blur.recovered.length;
        switchCycles += 1;
        // —— 回场 ——
        comp.engine.handleWindowFocus();
        // 切窗周期结束， victim 已被对账 sweep 回收；不再补发抬起。
        continue;
      }

      const stateAtPress = comp.engine.state;
      const t0 = nowMs();
      const pressRec = comp.device.press(key, { source: 'stress', stateAtPress });
      latencies.push(nowMs() - t0);

      if (pressRec) {
        const canonical = normalizeCode(key);
        const isMapped = AUX_CODES.has(key) || DIR_BY_CODE[key] || ACTION_BY_CODE[key];
        if (stateAtPress === STATE.SUSPENDED) {
          gatedPresses += 1;
        } else if (isMapped) {
          confirmedValid += 1;
          if (pressSeqToHandover.has(pressRec.seq)) delivered += 1;
          else undelivered.push({ seq: pressRec.seq, key, i });
        }
      }

      // 普通点按：按下后立即抬起（Shift 抬起不影响锁定）。
      if (pressRec) comp.device.release(key, { source: 'stress' });
    }

    const stats = percentileStats(latencies);

    // 不变量扫描：每条组合交件都必须发生在 locked 状态且带辅助键来源。
    const sourcelessCombos = comboHandovers.filter((h) =>
      h.state !== STATE.LOCKED || !Array.isArray(h.sourceKeys) || !h.sourceKeys.includes(AUX_KEY));

    return {
      presses, switches: switchCycles, switchPositions: [...switchAt],
      latency: stats,
      p95BelowLimit: stats.p95 < LIMITS.feedbackP95MaxMs,
      confirmedValid, delivered, gatedPresses,
      confirmedButUndelivered: confirmedValid - delivered,
      undelivered: undelivered.slice(0, 20),
      comboCount: comboHandovers.length,
      sourcelessComboCount: sourcelessCombos.length,
      sourcelessCombos: sourcelessCombos.slice(0, 10),
      lostUpRecovered,
      ledgerRecords: comp.ledger.records.length
    };
  }

  function runStress(opts = {}) {
    const comp = createArenaComposition();
    const result = runStressOn(comp, opts);
    result.comp = comp;
    return result;
  }

  /* ------------------------------------------------------------------ */
  /* 独立复验探针：139 次临界暂停，测量最长停顿                            */
  /* ------------------------------------------------------------------ */

  function runCriticalPauseProbe(opts = {}) {
    const cycles = opts.cycles || LIMITS.criticalPauseCycles;
    const seed = opts.seed || 77139;
    const rnd = mulberry32(seed);
    const comp = createArenaComposition();
    const movementKeys = ['KeyW', 'KeyA', 'KeyS', 'KeyD'];
    const cycleMs = [];
    let maxPause = 0;
    for (let i = 0; i < cycles; i += 1) {
      const key = movementKeys[Math.floor(rnd() * movementKeys.length)];
      // 每轮先构造“锁定 + 按住移动键”的临界现场。
      comp.device.press('ShiftLeft', { source: 'probe' });
      comp.device.release('ShiftLeft', { source: 'probe' });
      comp.device.press(key, { source: 'probe' });
      const t0 = nowMs();
      comp.device.dropLostRelease(key);
      comp.engine.handleWindowBlur(comp.device); // 临界暂停：挂起 + 对账
      comp.engine.handleWindowFocus();            // 回场恢复
      const dt = nowMs() - t0;
      cycleMs.push(dt);
      if (dt > maxPause) maxPause = dt;
    }
    const stats = percentileStats(cycleMs);
    return {
      cycles,
      maxPauseMs: Math.round(maxPause * 1000) / 1000,
      p95CycleMs: Math.round(stats.p95 * 1000) / 1000,
      limitMs: LIMITS.criticalPauseMaxMs,
      pass: maxPause <= LIMITS.criticalPauseMaxMs,
      ledgerRecords: comp.ledger.records.length
    };
  }

  /* ------------------------------------------------------------------ */
  /* 场景脚本（断言用；浏览器演示与 Node 复验共用）                        */
  /* ------------------------------------------------------------------ */

  /** 场景 A：单手玩家锁定辅助键 -> 切到聊天框 -> 角色必须停下。 */
  function runScenarioA() {
    const comp = createArenaComposition();
    const { device, engine, game, ledger } = comp;
    const trace = [];
    const snap = (tag) => trace.push({ tag, state: engine.state, lamp: engine.lampView.mode, game: game.snapshot() });

    // 1) 单手玩家按一次辅助键 -> 锁定，灯常亮。
    device.press('ShiftLeft', { source: 'script' });
    device.release('ShiftLeft', { source: 'script' });
    snap('lock-after-aux');

    // 2) 按住 W 开始组合冲刺，角色位移。
    device.press('KeyW', { source: 'script' });
    for (let i = 0; i < 20; i += 1) game.tick(16.7);
    snap('moving-locked-w');
    const posWhileMoving = { x: game.x, y: game.y, dist: game.moveDistance };

    // 3) 切到聊天框（聊天框聚焦 -> 输入通道挂起；同时对账回收仍按住的游戏键，
    //    因为聊天框接管后这些键的抬起不会再按游戏路径到达输入器）。
    device.sweep(SUSPEND_REASON.CHAT);
    engine.handleChatFocus();
    game.tick(16.7);
    snap('chat-focused');
    const posAtChat = { x: game.x, y: game.y, dist: game.moveDistance, stopped: game.stopped, vx: game.velocity.x, vy: game.velocity.y };

    // 4) 聊天框内继续“按键”：经输入器的游戏键在挂起态一律拦截；
    //    真实页面中这些按键由 <input> 原生消费，根本不进入游戏链。
    device.press('KeyW', { source: 'script-chat' });
    device.press('KeyJ', { source: 'script-chat' });
    for (let i = 0; i < 30; i += 1) game.tick(16.7);
    snap('typing-in-chat');
    const posAfterChatTyping = { x: game.x, y: game.y, dist: game.moveDistance };

    // 5) 离开聊天框 -> 恢复锁定（意图保留），灯回到常亮。
    engine.handleChatBlur();
    snap('chat-blurred-resume');

    const blockedDuringChat = ledger.records.filter((r) => r.kind === 'blocked').length;
    const chatGate = [...ledger.records].reverse().find((r) => r.kind === 'gate' && r.open === false && r.reason === SUSPEND_REASON.CHAT);
    const chatResumeGate = [...ledger.records].reverse().find((r) => r.kind === 'gate' && r.open === true);
    const handoversDuringChat = chatGate
      ? ledger.handovers().filter((h) => h.seq > chatGate.seq && (!chatResumeGate || h.seq < chatResumeGate.seq)).length
      : -1;
    const checks = [
      { name: 'A1 按辅助键后进入锁定态', pass: engine.state === STATE.LOCKED || trace[0].state === STATE.LOCKED },
      { name: 'A2 锁定时状态灯为常亮投影', pass: LAMP_VIEW[trace[0].state].mode === 'solid' },
      { name: 'A3 锁定后按住W角色确实移动', pass: posWhileMoving.dist > 50 },
      { name: 'A4 聊天框聚焦后进入临时挂起', pass: trace[2].state === STATE.SUSPENDED },
      { name: 'A5 挂起瞬间角色速度归零且判定停止', pass: posAtChat.stopped === true && posAtChat.vx === 0 && posAtChat.vy === 0 },
      { name: 'A6 聊天期间角色位置不再变化', pass: Math.abs(posAfterChatTyping.dist - posAtChat.dist) < 1e-6 && posAfterChatTyping.x === posAtChat.x },
      { name: 'A7 聊天期间游戏键被拦截（≥2）且零交件', pass: blockedDuringChat >= 2 && handoversDuringChat === 0 },
      { name: 'A8 离开聊天框恢复锁定且灯常亮', pass: trace[4].state === STATE.LOCKED && LAMP_VIEW[trace[4].state].mode === 'solid' }
    ];
    return { id: 'A', name: '锁定后切聊天框，角色停下', checks, trace, comp };
  }

  /**
   * 场景 B：系统窗口失焦丢失一次抬键 -> 回场灯已灭 ->
   * 修复后的状态机必须灯/引擎一致，下一次普通键不得变成组合键。
   * 同时返回旧逻辑对照，证明缺陷可被检出。
   */
  function runScenarioB() {
    const comp = createArenaComposition();
    const { device, engine, game, ledger } = comp;
    const trace = [];
    const snap = (tag) => trace.push({ tag, state: engine.state, lamp: engine.lampView.mode, down: device.downKeys(), game: game.snapshot() });

    // 1) 锁定辅助键。
    device.press('ShiftLeft', { source: 'script' });
    device.release('ShiftLeft', { source: 'script' });
    snap('locked');

    // 2) 按住 W：锁定下的组合冲刺。
    device.press('KeyW', { source: 'script' });
    for (let i = 0; i < 10; i += 1) game.tick(16.7);
    snap('w-held-combo-run');
    const comboWhileLocked = ledger.handovers().filter((h) => h.combo).length;

    // 3) 系统窗口失焦：W 的抬键在系统层丢失（输入器收不到 release）。
    device.dropLostRelease('KeyW');
    const blur = engine.handleWindowBlur(device); // 对账补记 + 挂起 + 锁清除
    snap('blur-reconciled', { recovered: blur.recovered });

    // 4) 回场。
    engine.handleWindowFocus();
    snap('refocused');

    // 5) 回场后按普通 J：必须是普攻，绝不是组合重击。
    device.press('KeyJ', { source: 'script' });
    device.release('KeyJ', { source: 'script' });
    snap('plain-j-after-return');
    const lastHandover = ledger.handovers().filter((h) => h.command === 'action').pop();

    const staleDown = device.downKeys();
    // 明确统计“回场之后”的组合交件：以 resume 到 released 的状态记录 seq 为界。
    const refocusStateRec = [...ledger.records].reverse().find((r) => r.kind === 'state' && r.to === STATE.RELEASED && r.reason && r.reason.startsWith('resume'));
    const combosAfterRefocus = ledger.handovers().filter((h) => h.combo && refocusStateRec && h.seq > refocusStateRec.seq);

    const checks = [
      { name: 'B1 失焦对账回收了残留的 W 按下', pass: blur.recovered.includes('KeyW') && staleDown.length === 0 },
      { name: 'B2 失焦期间进入临时挂起', pass: trace[2].state === STATE.SUSPENDED },
      { name: 'B3 回场后状态为解除、灯投影为灭（灯与引擎一致）', pass: trace[3].state === STATE.RELEASED && trace[3].lamp === 'off' },
      { name: 'B4 回场后普通 J 交付为普攻（无 combo 标记）', pass: !!lastHandover && lastHandover.action === 'attack' && lastHandover.combo === false },
      { name: 'B5 换场后不存在无按键来源的组合动作', pass: combosAfterRefocus.length === 0 },
      { name: 'B6 锁定期间确实产生过组合动作（场景有区分度）', pass: comboWhileLocked >= 1 },
      { name: 'B7 角色在对账后移动方向全部清空', pass: game.snapshot().dirs.length === 0 && game.snapshot().stopped === true }
    ];

    // —— 旧逻辑负对照：同一事件序列在失同步模型下必然产生幽灵组合 ——
    const legacy = new LegacyDesyncModel();
    legacy.auxPress();                       // 锁定，灯亮
    legacy.normalPress('KeyW');              // 锁定下的组合（正常）
    legacy.windowBlurWithLostUp('KeyW');      // 失焦丢抬键：灯灭、锁保留
    legacy.windowFocus();
    const ghost = legacy.normalPress('KeyJ'); // 回场后普通 J 被当成组合
    const legacyControl = {
      ghostComboProduced: ghost.combo === true,
      lampAndEngineDesync: legacy.lampOn === false && legacy.latch === true,
      checks: [
        { name: 'C1 旧逻辑复现出“灯灭但仍出组合”的失同步', pass: ghost.combo === true && legacy.lampOn === false && legacy.latch === true },
        { name: 'C2 对照模型确实记录了无当前来源的幽灵组合', pass: legacy.ghostCombos.length >= 1 }
      ]
    };

    return { id: 'B', name: '失焦丢抬键：回场无幽灵组合', checks, legacyControl, trace, comp };
  }

  /** 三态契约逐项核验。 */
  function runContractChecks() {
    const results = [];
    // released
    {
      const comp = createArenaComposition();
      comp.device.press('KeyJ', { source: 'check' });
      const h = comp.ledger.handovers().pop();
      results.push({ name: '契约-解除：J -> 普攻且 combo=false、灯灭', pass: h && h.command === 'action' && h.action === 'attack' && h.combo === false && comp.engine.lampView.mode === 'off' });
    }
    // locked
    {
      const comp = createArenaComposition();
      comp.device.press('ShiftLeft', { source: 'check' });
      comp.device.release('ShiftLeft', { source: 'check' });
      comp.device.press('KeyJ', { source: 'check' });
      const h = comp.ledger.handovers().filter((x) => x.command === 'action').pop();
      results.push({ name: '契约-锁定：Shift 锁定后 J -> 组合重击、combo=true、灯常亮', pass: h && h.action === 'heavy' && h.combo === true && comp.engine.state === STATE.LOCKED && comp.engine.lampView.mode === 'solid' });
    }
    // suspended via chat
    {
      const comp = createArenaComposition();
      comp.engine.handleChatFocus();
      comp.device.press('KeyK', { source: 'check' });
      const handovers = comp.ledger.handovers().filter((h) => h.kind === 'action');
      results.push({ name: '契约-临时挂起：K 被拦截、零游戏交件、灯闪烁', pass: handovers.length === 0 && comp.engine.state === STATE.SUSPENDED && comp.engine.lampView.mode === 'blink' });
    }
    // 三态互斥且完备
    const modes = Object.values(STATE).map((s) => LAMP_VIEW[s].mode);
    results.push({ name: '契约：三态与三种灯态一一对应且互不混淆', pass: new Set(modes).size === 3 && Object.keys(STATE_CONTRACT).length === 3 });
    return results;
  }

  /** 浏览器自检与 Node 复验共用的总检查。 */
  function runVerificationChecks() {
    const contract = runContractChecks();
    const a = runScenarioA();
    const b = runScenarioB();
    const checks = [...contract, ...a.checks, ...b.checks, ...b.legacyControl.checks];
    return {
      checks,
      allPass: checks.every((c) => c.pass),
      scenarioA: { id: a.id, name: a.name, checks: a.checks },
      scenarioB: { id: b.id, name: b.name, checks: b.checks, legacyControl: b.legacyControl.checks },
      contract: STATE_CONTRACT
    };
  }

  return {
    // constants
    STATE, STATE_LABEL, LAMP_VIEW, SUSPEND_REASON, STATE_CONTRACT, LIMITS,
    AUX_KEY, DIR_BY_CODE, ACTION_BY_CODE, normalizeCode,
    // utils
    mulberry32, percentileStats, formatRecordLine, pad, nowMs,
    // core classes
    Ledger, IndependentInputDevice, StickyEngine, LegacyDesyncModel,
    createGameModel, createArenaComposition,
    // scenarios / samples / load
    runContractChecks, runScenarioA, runScenarioB, runVerificationChecks,
    buildSampleScript, runSample, runThreeSamples,
    generateSwitchIndices, runStressOn, runStress, runCriticalPauseProbe
  };
});
