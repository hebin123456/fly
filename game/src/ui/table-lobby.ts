/**
 * 通用桌子大厅（全部 9 个游戏共用）：
 *   进入游戏 → 10 张桌子 → 选一张坐下（第一个坐下的人自动成为房主）→ 房主加电脑 / 改规则 / 设密码 / 开始游戏。
 * 通过 /api/tables* 与 SSE 同步；服务端只负责桌子与座位，auth 游戏（飞行棋/五子棋/黑白棋）
 * 的走法由服务端权威判定，其余游戏的走法通过 publish / intent 由房主客户端中继。
 */

export interface SeatDef {
  key: string;
  label: string;
  color?: string;
}

export interface RuleOption {
  icon?: string;
  value: string;
  label: string;
  desc?: string;
}

export interface RuleDef {
  key: string;
  label: string;
  desc?: string;
  type: 'radio' | 'multi' | 'toggle';
  options?: RuleOption[];
}

export interface TableRoomSeat {
  kind: 'human' | 'ai';
  name?: string;
  isHost?: boolean;
  mine?: boolean;
  difficulty?: string;
  connected?: boolean;
  auto?: boolean;
  autoReason?: string | null;
}

export interface TableController {
  id: string;
  name: string;
  seat: string | null;
  connected: boolean;
}

export interface TablePendingUndo {
  seat: string;
  name?: string;
  at?: number;
}

export interface TableRoom {
  game: string;
  table: number;
  version: number;
  publishSeq?: number;
  gzipPublish?: boolean;
  isHost: boolean;
  isController?: boolean;
  controllerSeat?: string | null;
  mySeat: string | null;
  seats: Record<string, TableRoomSeat | null>;
  controllers?: TableController[];
  rules: Record<string, unknown>;
  started: boolean;
  releaseAt?: number;
  startedAt: number;
  pendingUndo?: TablePendingUndo | null;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  state: any;
  online: number;
  hasPassword: boolean;
  hostName: string;
  turnLimitMs?: number;
  offlineTakeoverMs?: number;
  turnDeadline?: number;
}

export interface TableEvent {
  type: string;
  [key: string]: unknown;
}

export interface TableSummary {
  game: string;
  table: number;
  seats: Record<string, TableRoomSeat | null>;
  occupied: number;
  capacity: number;
  humans: number;
  ai: number;
  started: boolean;
  releaseAt?: number;
  hasPassword: boolean;
  online: number;
  hostName: string;
  hostSeat: string | null;
}

export interface LobbyOpts {
  root: HTMLElement;
  game: string;
  title: string;
  subtitle: string;
  accent?: string;
  seats: SeatDef[];
  minPlayers: number;
  rules?: RuleDef[];
  rulesNote?: string;
  rulesHtml?: string;
  onRoom?: (room: TableRoom, events: TableEvent[], ctrl: TableLobby) => void;
  onLeave?: () => void;
}

const DIFFS: { value: string; label: string }[] = [
  { value: 'easy', label: '低级' },
  { value: 'medium', label: '中级' },
  { value: 'hard', label: '高级' },
];
export const DIFF_NAME: Record<string, string> = { easy: '低级', medium: '中级', hard: '高级' };

function apiUrl(p: string): string {
  return new URL('/' + p.replace(/^\/+/, ''), location.origin).toString();
}

function esc(s: unknown): string {
  return String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export class TableLobby {
  opts: LobbyOpts;
  room: TableRoom | null = null;
  token: string | null = null;
  tableId: number | null = null;
  msg = '';
  msgKind: '' | 'err' | 'ok' = '';
  private es: EventSource | null = null;
  private syncTimer: number | null = null;
  private syncRequest: AbortController | null = null;
  private fastSyncUntil = 0;
  private homeTimer: number | null = null;
  private refreshing = false;
  private tables: TableSummary[] = [];
  private aiDiff: Record<string, string> = {};
  private publishSeq = 0;
  private joining = false;
  private startingToken: string | null = null;
  private pendingPass: { tableId: number; watch: boolean; autoWatch: boolean; error: string } | null = null;
  private passDraft = '';
  private qrCache: { url: string; html: string } | null = null;
  // —— 手机手柄 ——
  controllerMode = false;
  private padOpen = false;
  private padEl: HTMLElement | null = null;
  private pair: { code: string; url: string; expiresAt: number; table: number; seat: string } | null = null;
  private pairBusy = false;
  private pairErr = '';
  private pairQrCache: { url: string; html: string } | null = null;
  private pairTimer: number | null = null;
  private padMsg = '';
  private wakeLock: { release?: () => Promise<void> } | null = null;
  private releaseTicker: number | null = null;
  private fabEl: HTMLElement | null = null;

  constructor(opts: LobbyOpts) {
    this.opts = opts;
    // 进入浏览器后退缓存的旧页面也会占用同源 SSE 连接，导致切换几款游戏后请求排队。
    window.addEventListener('pagehide', () => this.closeEs());
    window.addEventListener('online', () => this.scheduleSync(0));
    document.addEventListener('visibilitychange', () => {
      if (!document.hidden) this.scheduleSync(0);
    });
    window.addEventListener('pageshow', (ev) => {
      if (ev.persisted && this.token) location.reload();
    });
    this.opts.root.classList.add('tbl');
    if (opts.accent) this.opts.root.style.setProperty('--tbl-accent', opts.accent);
    this.opts.root.addEventListener('click', (ev) => void this.onClick(ev));
    this.opts.root.addEventListener('input', (ev) => {
      const t = ev.target as HTMLElement | null;
      if (t?.id === 'tbl-name') this.saveName((t as HTMLInputElement).value);
      if (t?.id === 'tbl-pass-input') this.passDraft = (t as HTMLInputElement).value;
    });
    this.opts.root.addEventListener('change', (ev) => {
      const t = ev.target as HTMLElement | null;
      if (t instanceof HTMLSelectElement && t.dataset.aiDiff) {
        this.aiDiff[t.dataset.aiDiff] = t.value;
      }
    });
    this.opts.root.addEventListener('submit', (ev) => {
      const f = ev.target as HTMLFormElement | null;
      if (f?.id === 'tbl-pass-form') {
        ev.preventDefault();
        void this.submitPass();
      } else if (f?.dataset.tblPassSave) {
        ev.preventDefault();
        const inp = this.opts.root.querySelector('#tbl-pass-input') as HTMLInputElement | null;
        const pwd = inp?.value.trim() ?? '';
        if (!pwd) {
          this.setMsg('请输入密码；要取消密码请点「清除密码」', 'err');
          return;
        }
        this.passDraft = '';
        void this.action('set-password', { password: pwd });
      }
    });
  }

  // ------------------------------------------------------------ 昵称 / 会话存储
  playerName(): string {
    try {
      return localStorage.getItem('tbl_name') || '';
    } catch {
      return '';
    }
  }
  saveName(v: string): void {
    try {
      localStorage.setItem('tbl_name', v.trim().slice(0, 12));
    } catch {
      /* ignore */
    }
  }
  private sessionKey(): string {
    return `tbl_session_${this.opts.game}`;
  }
  private saveSession(): void {
    if (this.tableId == null || !this.token) return;
    try {
      sessionStorage.setItem(this.sessionKey(), JSON.stringify({ table: this.tableId, token: this.token }));
    } catch {
      /* ignore */
    }
  }
  private readSession(): { table: number; token: string } | null {
    try {
      const raw = sessionStorage.getItem(this.sessionKey());
      if (!raw) return null;
      const j = JSON.parse(raw) as { table?: number; token?: string };
      if (typeof j.table === 'number' && j.token) return { table: j.table, token: j.token };
    } catch {
      /* ignore */
    }
    return null;
  }
  private clearSession(): void {
    try {
      sessionStorage.removeItem(this.sessionKey());
    } catch {
      /* ignore */
    }
  }

  // ------------------------------------------------------------ 消息
  setMsg(text: string, kind: '' | 'err' | 'ok' = ''): void {
    this.msg = text;
    this.msgKind = kind;
    this.paintMsg();
  }
  private paintMsg(): void {
    const el = this.opts.root.querySelector('#tbl-msg');
    if (!el) return;
    el.textContent = this.msg;
    el.className = `tbl-msg${this.msgKind ? ' ' + this.msgKind : ''}${this.msg ? '' : ' hidden'}`;
  }

  // ------------------------------------------------------------ 初始化 / 自动续座
  async init({ joinInvite = true } = {}): Promise<void> {
    const q = new URLSearchParams(location.search);
    const qt = Number(q.get('table'));
    // ① 手机扫码配对：?control=CODE&table=N → 直接成为该座位的手柄
    const ctrlCode = (q.get('control') || '').trim();
    if (ctrlCode) {
      this.controllerMode = true;
      this.renderPadGate('正在连接手机手柄…', '正在绑定到电脑上的座位，请稍候。');
      const ok = await this.claimControl(ctrlCode, Number.isInteger(qt) ? qt : 0);
      if (ok) return;
      return;
    }
    // ② 刷新 / 恢复原会话（普通玩家或手机手柄）
    const saved = this.readSession();
    if (saved && (!(Number.isInteger(qt) && qt >= 1 && qt <= 10) || saved.table === qt)) {
      const room = await this.tryResume(saved.table, saved.token);
      if (room) return;
    }
    // 邀请链接直接请求入座，不让桌子列表占用同一条慢速连接。
    const invited = joinInvite && Number.isInteger(qt) && qt >= 1 && qt <= 10;
    this.renderHome(invited);
    if (invited) await this.sit(qt, false, true);
  }

  private async tryResume(table: number, token: string): Promise<TableRoom | null> {
    try {
      const r = await fetch(apiUrl(`api/tables/${this.opts.game}/${table}/state?token=${encodeURIComponent(token)}`));
      if (r.status === 401) this.clearSession();
      if (!r.ok) return null;
      const j = (await r.json()) as { room?: TableRoom };
      if (!j.room) return null;
      this.attach(table, token, j.room);
      return j.room;
    } catch {
      return null;
    }
  }

  // ------------------------------------------------------------ 手机手柄：配对与控制器会话
  /** 局域网桌子也必须连接同一服务器，不能把私有配对码带到另一个站点。 */
  private publicOrigin(serverOrigin?: string): string {
    return serverOrigin || location.origin;
  }

  private async claimControl(code: string, tableId: number): Promise<boolean> {
    if (!tableId) {
      this.renderPadGate('二维码不完整', '缺少桌号，请在电脑上重新生成手柄二维码后再扫一次。', true);
      return false;
    }
    try {
      const r = await fetch(apiUrl(`api/tables/${this.opts.game}/${tableId}/control/claim`), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ code, name: this.playerName() || '手机手柄' }),
      });
      const j = (await r.json().catch(() => ({}))) as {
        token?: string;
        table?: number;
        room?: TableRoom;
        error?: string;
      };
      if (!r.ok || !j.token || !j.room) {
        this.renderPadGate('连接手柄失败', j.error || '请在电脑上重新生成手柄二维码后再试。', true);
        return false;
      }
      this.controllerMode = true;
      try {
        const u = new URL(location.href);
        u.searchParams.delete('control');
        u.searchParams.delete('table');
        history.replaceState(null, '', u.toString());
      } catch {
        /* ignore */
      }
      this.attach(j.table ?? tableId, j.token, j.room);
      return true;
    } catch {
      this.renderPadGate('无法连接服务器', '请检查手机网络后再扫一次，或在电脑上刷新二维码。', true);
      return false;
    }
  }

  private renderPadGate(title: string, sub: string, retry = false): void {
    this.stopHomeTimer();
    this.closeEs();
    document.body.classList.add('tbl-pad-body');
    this.opts.root.innerHTML = `
      <div class="tbl-pad-gate">
        <div class="tbl-pad-gate-icon">📱</div>
        <h2>${esc(title)}</h2>
        <p class="tbl-pad-gate-sub">${esc(sub)}</p>
        <div class="tbl-pad-gate-acts">
          ${retry ? '<button type="button" class="tbl-btn primary" id="tbl-pad-retry">重新加载</button>' : ''}
          <a class="tbl-btn ghost" href="/">返回游戏大厅</a>
        </div>
      </div>`;
    this.opts.root.querySelector('#tbl-pad-retry')?.addEventListener('click', () => location.reload());
    this.updatePadBadge();
  }

  private renderPadWaiting(room: TableRoom): void {
    const seatTxt = room.mySeat ? this.seatLabel(room.mySeat) : '你的座位';
    this.opts.root.innerHTML = `
      <div class="tbl-pad-gate tbl-pad-wait">
        <div class="tbl-pad-gate-icon">📱</div>
        <h2>手机手柄已连接</h2>
        <p class="tbl-pad-gate-sub">第 ${room.table} 桌 · 正在控制 <b>${esc(seatTxt)}</b> 的座位</p>
        <p class="tbl-pad-gate-tip">电脑上点「开始游戏」后，这里会自动进入棋盘/手柄界面；手机不额外占用座位。</p>
        <div class="tbl-pad-gate-acts">
          <button type="button" class="tbl-btn ghost" id="tbl-pad-off">断开手柄</button>
        </div>
      </div>`;
    this.opts.root.querySelector('#tbl-pad-off')?.addEventListener('click', () => void this.leave());
    this.updatePadBadge();
  }

  private renderPadDisconnected(title: string, sub: string): void {
    this.stopHomeTimer();
    this.closeEs();
    document.body.classList.remove('tbl-pad-body');
    this.opts.root.innerHTML = `
      <div class="tbl-pad-gate">
        <div class="tbl-pad-gate-icon">📴</div>
        <h2>${esc(title)}</h2>
        <p class="tbl-pad-gate-sub">${esc(sub)}</p>
        <div class="tbl-pad-gate-acts">
          <a class="tbl-btn primary" href="/">返回游戏大厅</a>
        </div>
      </div>`;
    this.updatePadBadge();
  }

  private mineControllers(): TableController[] {
    const room = this.room;
    if (!room) return [];
    const seat = room.mySeat;
    return (room.controllers ?? []).filter((c) => c.seat === seat);
  }

  /** 固定在右下角的浮标：手柄显示“控制中”，电脑端显示“手机手柄”入口 */
  private updatePadBadge(): void {
    if (this.releaseTicker !== null) {
      clearInterval(this.releaseTicker);
      this.releaseTicker = null;
    }
    const room = this.room;
    if (room?.releaseAt) {
      const deadline = room.releaseAt;
      const el = this.fabEl ?? document.createElement('div');
      el.className = 'tbl-pad-fab tbl tbl-finish';
      el.id = 'tbl-pad-fab';
      el.onclick = null;
      if (!this.fabEl) document.body.appendChild(el);
      this.fabEl = el;
      const tick = () => {
        const seconds = Math.max(0, Math.ceil((deadline - Date.now()) / 1000));
        el.textContent = `本局已结束 · ${seconds} 秒后释放桌子`;
      };
      tick();
      this.releaseTicker = window.setInterval(tick, 1000);
      return;
    }
    const wantController = this.controllerMode && !!room?.started;
    const wantPc = !this.controllerMode && !!room?.started && !!room.mySeat;
    if (!wantController && !wantPc) {
      this.fabEl?.remove();
      this.fabEl = null;
      return;
    }
    if (!this.fabEl) {
      const el = document.createElement('div');
      el.className = 'tbl-pad-fab tbl';
      el.id = 'tbl-pad-fab';
      document.body.appendChild(el);
      this.fabEl = el;
    }
    const el = this.fabEl;
    el.classList.remove('tbl-finish');
    if (wantController) {
      const seatTxt = room?.mySeat ? this.seatLabel(room.mySeat) : '';
      el.innerHTML = `<span class="tbl-pad-fab-dot"></span><span>手柄控制中${seatTxt ? ` · ${esc(seatTxt)}` : ''}</span><button type="button" class="tbl-pad-fab-btn" id="tbl-pad-fab-off">断开</button>`;
      el.querySelector('#tbl-pad-fab-off')?.addEventListener('click', (ev) => {
        ev.stopPropagation();
        if (confirm('确定断开这台手机手柄吗？电脑上的对局不受影响。')) void this.leave();
      });
    } else {
      const n = this.mineControllers().length;
      el.innerHTML = `<span class="tbl-pad-fab-dot${n ? ' on' : ''}"></span><span>📱 手机手柄${n ? ` · ${n}` : ''}</span>`;
      el.onclick = () => this.openPadModal();
    }
  }

  private async enterWakeLock(): Promise<void> {
    try {
      const nav = navigator as unknown as { wakeLock?: { request: (t: string) => Promise<{ release?: () => Promise<void> }> } };
      if (nav.wakeLock && document.visibilityState === 'visible') {
        this.wakeLock = await nav.wakeLock.request('screen');
      }
    } catch {
      /* 忽略：部分浏览器不支持或电量策略拒绝 */
    }
  }
  private releaseWakeLock(): void {
    try {
      void this.wakeLock?.release?.();
    } catch {
      /* ignore */
    }
    this.wakeLock = null;
  }

  private openPadModal(): void {
    if (this.controllerMode || !this.room?.mySeat) return;
    this.padOpen = true;
    this.padMsg = '';
    if (!this.padEl) {
      const el = document.createElement('div');
      el.className = 'tbl-pad-modal tbl';
      el.id = 'tbl-pad-modal';
      document.body.appendChild(el);
      el.addEventListener('click', (ev) => {
        if (ev.target === el) this.closePadModal();
      });
      this.padEl = el;
    }
    this.renderPadModal();
    if (!this.pair || this.pair.table !== this.room.table || this.pair.seat !== this.room.mySeat || this.pair.expiresAt <= Date.now()) {
      if (!this.pairBusy) void this.requestPair();
    }
    if (this.pairTimer == null) {
      this.pairTimer = window.setInterval(() => {
        if (!this.padOpen) return;
        const c = this.padEl?.querySelector('#tbl-pad-count');
        if (this.pair && this.pair.expiresAt > Date.now()) {
          if (c) c.textContent = `二维码 ${Math.max(1, Math.ceil((this.pair.expiresAt - Date.now()) / 1000))} 秒内有效`;
        } else if (this.pair) {
          this.pair = null;
          this.pairQrCache = null;
          this.renderPadModal();
        }
      }, 1000);
    }
  }

  private closePadModal(): void {
    this.padOpen = false;
    if (this.pairTimer != null) {
      clearInterval(this.pairTimer);
      this.pairTimer = null;
    }
    this.padEl?.remove();
    this.padEl = null;
    this.padMsg = '';
  }

  private async requestPair(): Promise<void> {
    if (!this.token || this.tableId == null || this.controllerMode) return;
    this.pairBusy = true;
    this.pairErr = '';
    this.pairQrCache = null;
    this.renderPadModal();
    try {
      const r = await fetch(apiUrl(`api/tables/${this.opts.game}/${this.tableId}/control/pair`), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ token: this.token }),
      });
      const j = (await r.json().catch(() => ({}))) as {
        code?: string;
        path?: string;
        origin?: string;
        expiresAt?: number;
        table?: number;
        seat?: string;
        error?: string;
      };
      if (!r.ok || !j.code || !j.path) {
        this.pairErr = j.error || '生成手柄二维码失败';
        this.pair = null;
      } else {
        const origin = this.publicOrigin(j.origin || '');
        this.pair = {
          code: j.code,
          url: origin + j.path,
          expiresAt: j.expiresAt || Date.now() + 120000,
          table: j.table ?? this.tableId,
          seat: j.seat ?? this.room?.mySeat ?? '',
        };
      }
    } catch {
      this.pairErr = '网络错误，请重试';
      this.pair = null;
    }
    this.pairBusy = false;
    if (this.padOpen) this.renderPadModal();
  }

  // 首屏选桌不需要二维码。模块加载过程中可能已经换桌或关闭弹窗，只更新原来的节点。
  private async renderQR(target: HTMLElement | null, url: string, pair = false): Promise<void> {
    if (!target) return;
    const cached = pair ? this.pairQrCache : this.qrCache;
    if (cached?.url === url) {
      target.innerHTML = cached.html;
      return;
    }
    try {
      const { default: qrcode } = await import('qrcode-generator');
      if (!target.isConnected) return;
      const qr = qrcode(0, 'M');
      qr.addData(url);
      qr.make();
      const html = qr.createSvgTag({ cellSize: 4, margin: 0, scalable: true });
      if (pair) this.pairQrCache = { url, html };
      else this.qrCache = { url, html };
      target.innerHTML = html;
    } catch {
      target.textContent = '二维码加载失败，请使用链接';
    }
  }

  private renderPadModal(): void {
    const el = this.padEl;
    const room = this.room;
    if (!el || !room) return;
    const seatTxt = room.mySeat ? this.seatLabel(room.mySeat) : '';
    const ctrls = this.mineControllers();
    let qrBlock = '';
    if (this.pairBusy && !this.pair) {
      qrBlock = `<div class="tbl-pad-qrempty">正在生成二维码…</div>`;
    } else if (this.pairErr) {
      qrBlock = `<div class="tbl-pad-qrerr">${esc(this.pairErr)}<button type="button" class="tbl-btn small" data-pad-refresh="1">重试</button></div>`;
    } else if (this.pair && this.pair.expiresAt > Date.now()) {
      qrBlock = '<div class="tbl-pad-qr">正在生成二维码…</div>';
    } else if (this.pair) {
      qrBlock = `<div class="tbl-pad-qrerr">二维码已过期<button type="button" class="tbl-btn small" data-pad-refresh="1">重新生成</button></div>`;
    } else {
      qrBlock = `<div class="tbl-pad-qrempty"><button type="button" class="tbl-btn primary" data-pad-refresh="1">生成配对二维码</button></div>`;
    }
    const ctrlRows = ctrls.length
      ? ctrls
          .map(
            (c) => `<li class="tbl-pad-item">
              <span class="tbl-pad-item-name"><b>${esc(c.name)}</b><small>${c.connected ? '在线' : '已离线（刷新手机页面可重连）'}</small></span>
              <button type="button" class="tbl-btn small ghost" data-pad-kick="${esc(c.id)}">断开</button>
            </li>`,
          )
          .join('')
      : `<li class="tbl-pad-none">还没有手机连接。${room.started ? '对局中也可以随时扫码连接。' : ''}</li>`;
    const pairInfo =
      this.pair && this.pair.expiresAt > Date.now()
        ? `<div class="tbl-pad-code">配对码 <b>${esc(this.pair.code)}</b></div>
           <div class="tbl-pad-count" id="tbl-pad-count">二维码 ${Math.max(1, Math.ceil((this.pair.expiresAt - Date.now()) / 1000))} 秒内有效</div>
           <div class="tbl-pad-url">${esc(this.pair.url)}</div>
           <button type="button" class="tbl-btn small ghost" data-pad-refresh="1">刷新二维码</button>`
        : '';
    el.innerHTML = `
      <div class="tbl-pad-card" role="dialog" aria-modal="true" aria-label="手机手柄">
        <button type="button" class="tbl-pad-close" data-pad-close="1" aria-label="关闭">×</button>
        <h3>📱 手机手柄 <small>控制你在第 ${room.table} 桌 · ${esc(seatTxt)} 的座位</small></h3>
        <div class="tbl-pad-split">
          <div class="tbl-pad-qrwrap">${qrBlock}</div>
          <div class="tbl-pad-info">
            ${pairInfo}
            <p class="tbl-note">用手机相机扫左侧二维码（或手机浏览器打开链接），手机会自动绑定到你的座位，<b>不额外占座</b>：</p>
            <ul class="tbl-pad-tips">
              <li>八种游戏都可在手机上落子 / 走棋 / 布阵，和大屏实时同步</li>
              <li>飞行棋可用手机<b>摇一摇</b>掷骰子（需在手机页面点一下「开启摇一摇」，iOS 需 HTTPS）</li>
              <li>手机没电或离开，电脑端不受影响；电脑端也可以随时断开下面的手柄</li>
            </ul>
          </div>
        </div>
        <div class="tbl-pad-list">
          <h4>已连接的手柄 <small>${ctrls.length} 台</small></h4>
          <ul>${ctrlRows}</ul>
        </div>
        ${this.padMsg ? `<div class="tbl-msg ok">${esc(this.padMsg)}</div>` : ''}
        <p class="tbl-note">另一种方式：让朋友或自己的手机扫「邀请朋友」二维码，直接入座成为玩家（会占用一个座位，手机显示完整棋盘）。</p>
      </div>`;
    if (this.pair) void this.renderQR(el.querySelector('.tbl-pad-qr'), this.pair.url, true);
    el.querySelector('[data-pad-close]')?.addEventListener('click', () => this.closePadModal());
    el.querySelectorAll('[data-pad-refresh]').forEach((b) =>
      b.addEventListener('click', () => {
        if (!this.pairBusy) void this.requestPair();
      }),
    );
    el.querySelectorAll('[data-pad-kick]').forEach((b) =>
      b.addEventListener('click', () => {
        const id = (b as HTMLElement).dataset.padKick ?? '';
        if (id) void this.action('control-kick', { id });
      }),
    );
  }

  // ------------------------------------------------------------ 桌子列表
  private stopHomeTimer(): void {
    if (this.homeTimer != null) {
      clearInterval(this.homeTimer);
      this.homeTimer = null;
    }
  }

  async refreshTables(): Promise<void> {
    if (this.room || this.refreshing || this.joining) return;
    this.refreshing = true;
    try {
      const boot = window as Window & { __firstTables?: Promise<Response | null> };
      const early = boot.__firstTables;
      delete boot.__firstTables;
      const url = apiUrl(`api/tables?game=${encodeURIComponent(this.opts.game)}`);
      const first = await early;
      const r = first?.ok && first.url === url ? first : await fetch(url, { signal: AbortSignal.timeout?.(10000) });
      const j = (await r.json()) as { tables?: TableSummary[] };
      if (!this.room && Array.isArray(j.tables)) {
        this.tables = j.tables;
        if (!this.joining) this.paintGrid();
      }
    } catch {
      const grid = this.opts.root.querySelector('#tbl-grid');
      if (grid) grid.innerHTML = '<div class="tbl-empty">暂时读取不到桌子列表（服务器未启动或网络异常）</div>';
    } finally {
      this.refreshing = false;
    }
  }

  private seatLabel(key: string): string {
    return this.opts.seats.find((s) => s.key === key)?.label ?? key;
  }
  private seatColor(key: string): string {
    return this.opts.seats.find((s) => s.key === key)?.color ?? '#94a3b8';
  }

  private seatChip(key: string, seat: TableRoomSeat | null): string {
    const label = this.seatLabel(key);
    if (!seat) return `<span class="tbl-chip empty"><i style="background:${this.seatColor(key)}"></i>${esc(label)} · 空</span>`;
    if (seat.kind === 'ai') {
      return `<span class="tbl-chip ai"><i style="background:${this.seatColor(key)}"></i>电脑 · ${esc(DIFF_NAME[seat.difficulty ?? 'medium'] ?? '中')}</span>`;
    }
    return `<span class="tbl-chip human"><i style="background:${this.seatColor(key)}"></i>${esc(seat.name || '玩家')}${seat.isHost ? ' 👑' : ''}</span>`;
  }

  private seatDef(key: string): SeatDef {
    return this.opts.seats.find((s) => s.key === key) ?? { key, label: key, color: '#94a3b8' };
  }

  private paintGrid(): void {
    const grid = this.opts.root.querySelector('#tbl-grid');
    if (!grid) return;
    grid.innerHTML = this.tables
      .map((t) => {
        const keys = Object.keys(t.seats ?? {});
        const cap = keys.length || t.capacity || this.opts.seats.length;
        const statusCls = t.releaseAt ? 'empty' : t.started ? 'playing' : t.occupied > 0 ? 'waiting' : 'empty';
        const statusText = t.releaseAt ? '已结束' : t.started ? '对局中' : t.occupied > 0 ? '等待中' : '空桌';
        const canSit = !t.started && t.occupied < cap;
        const chips = keys.map((k) => this.seatChip(k, t.seats[k] ?? null)).join('');
        const btn = t.releaseAt
          ? `<span class="tbl-card-meta">${Math.max(0, Math.ceil((t.releaseAt - Date.now()) / 1000))} 秒后空桌</span>`
          : canSit
          ? `<button type="button" class="tbl-btn primary" data-tbl-sit="${t.table}">坐下</button>`
          : `<button type="button" class="tbl-btn" data-tbl-watch="${t.table}">观战</button>`;
        const watchBtn = canSit && t.occupied > 0 ? `<button type="button" class="tbl-btn ghost" data-tbl-watch="${t.table}">观战</button>` : '';
        return `<article class="tbl-card ${statusCls}" data-table="${t.table}">
          <div class="tbl-card-head">
            <b class="tbl-card-no">第 ${t.table} 桌</b>
            <span class="tbl-status ${statusCls}">${statusText}</span>
            ${t.hasPassword ? '<span class="tbl-lock" title="需要密码">🔒</span>' : ''}
          </div>
          <div class="tbl-card-seats">${chips}</div>
          <div class="tbl-card-foot">
            <span class="tbl-card-meta">${t.occupied}/${t.capacity} 人${t.hostName ? ` · 房主 ${esc(t.hostName)}` : ''}</span>
            <span class="tbl-card-acts">${watchBtn}${btn}</span>
          </div>
        </article>`;
      })
      .join('');
  }

  // ------------------------------------------------------------ 渲染：主页（10 张桌子）
  renderHome(deferList = false): void {
    document.body.classList.remove('tbl-released');
    this.stopHomeTimer();
    this.closeEs();
    this.closePadModal();
    this.releaseWakeLock();
    this.controllerMode = false;
    document.body.classList.remove('tbl-pad-body');
    this.room = null;
    this.tableId = null;
    this.token = null;
    this.qrCache = null;
    this.pair = null;
    this.pairQrCache = null;
    this.updatePadBadge();
    const { title, subtitle, rulesHtml, accent } = this.opts;
    const passBox = this.pendingPass
      ? `<div class="tbl-passbox">
          <div class="tbl-passbox-title">第 ${this.pendingPass.tableId} 桌需要密码</div>
          <form id="tbl-pass-form" class="tbl-pass-form">
            <input id="tbl-pass-input" type="password" maxlength="20" placeholder="请输入桌子密码" autocomplete="off" />
            <button class="tbl-btn primary" type="submit">进入</button>
            <button class="tbl-btn ghost" type="button" id="tbl-pass-cancel">取消</button>
          </form>
          ${this.pendingPass.error ? `<div class="tbl-pass-err">${esc(this.pendingPass.error)}</div>` : ''}
        </div>`
      : '';
    this.opts.root.innerHTML = `
      <div class="tbl-home">
        <header class="tbl-head">
          <a class="tbl-back" href="/">← 游戏大厅</a>
          <div class="tbl-brand" style="${accent ? `color:${accent}` : ''}">${esc(title)}</div>
        </header>
        <section class="tbl-hero">
          <h1>${esc(title)} <small>10 张桌子</small></h1>
          <p>${esc(subtitle)}</p>
          <p class="tbl-hero-tip">选一张桌子<b>坐下</b>——第一个坐下的人自动成为<b>房主</b>，可以添加电脑、改规则、设密码并开始游戏；朋友打开邀请链接或来到同一张桌子就能一起玩。</p>
        </section>
        <div class="tbl-namebar">
          <label>你的昵称
            <input id="tbl-name" maxlength="12" placeholder="玩家" value="${esc(this.playerName())}" autocomplete="nickname" />
          </label>
          <span class="tbl-namehint">先改好昵称，再选桌子坐下</span>
        </div>
        <div id="tbl-msg" class="tbl-msg${this.msgKind ? ' ' + this.msgKind : ''}${this.msg ? '' : ' hidden'}">${esc(this.msg)}</div>
        ${passBox}
        <div class="tbl-headrow">
          <h2>全部桌子</h2>
          <button type="button" class="tbl-btn ghost small" id="tbl-refresh">刷新</button>
        </div>
        <div id="tbl-grid" class="tbl-grid"><div class="tbl-empty">正在读取桌子…</div></div>
        ${rulesHtml ? `<section class="tbl-rules">${rulesHtml}</section>` : ''}
      </div>`;
    if (!deferList) void this.refreshTables();
    this.homeTimer = window.setInterval(() => {
      if (!this.room && document.visibilityState === 'visible') void this.refreshTables();
    }, 4000);
    if (this.pendingPass) (this.opts.root.querySelector('#tbl-pass-input') as HTMLInputElement | null)?.focus();
  }

  // ------------------------------------------------------------ 坐下 / 观战 / 恢复
  async sit(tableId: number, watch: boolean, autoWatch = false): Promise<void> {
    if (this.joining || this.room) return;
    this.joining = true;
    const button = this.opts.root.querySelector<HTMLButtonElement>(
      this.pendingPass?.tableId === tableId ? '#tbl-pass-form [type=submit]' : `[data-tbl-${watch ? 'watch' : 'sit'}="${tableId}"]`,
    );
    const label = button?.textContent;
    if (button) {
      button.disabled = true;
      button.setAttribute('aria-busy', 'true');
      button.textContent = '进入中…';
    }
    this.setMsg(button ? '' : `正在进入第 ${tableId} 桌…`);
    const password = this.pendingPass?.tableId === tableId ? this.passDraft.trim() : '';
    try {
      for (;;) {
        const r = await fetch(apiUrl(`api/tables/${this.opts.game}/${tableId}/sit`), {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ name: this.playerName(), mode: watch ? 'watch' : 'sit', password, autoWatch: autoWatch || undefined }),
        });
        const j = (await r.json().catch(() => ({}))) as {
          token?: string; room?: TableRoom; error?: string; needPassword?: boolean; full?: boolean; started?: boolean;
        };
        if (autoWatch && !watch && (j.full || j.started)) {
          watch = true;
          continue;
        }
        this.passDraft = '';
        if (j.needPassword) {
          this.setMsg('');
          this.pendingPass = { tableId, watch, autoWatch, error: password ? j.error || '密码错误' : '' };
          this.renderHome();
          return;
        }
        this.pendingPass = null;
        if (!r.ok || !j.token || !j.room) {
          this.setMsg(j.error || (r.status >= 500 ? `服务器暂时不可用（${r.status}），请稍后重试` : '进入桌子失败'), 'err');
          this.renderHome();
          return;
        }
        this.attach(tableId, j.token, j.room);
        return;
      }
    } catch {
      this.setMsg('无法连接服务器，请检查网络后重试', 'err');
    } finally {
      this.joining = false;
      if (button?.isConnected) {
        button.disabled = false;
        button.removeAttribute('aria-busy');
        button.textContent = label ?? '';
      }
      if (!this.room) {
        if (this.tables.length) this.paintGrid();
        else void this.refreshTables();
      }
    }
  }

  private attach(tableId: number, token: string, room: TableRoom): void {
    this.stopHomeTimer();
    this.closeEs();
    const url = new URL(location.href);
    if (url.searchParams.has('table')) {
      url.searchParams.delete('table');
      history.replaceState(null, '', url);
    }
    this.tableId = tableId;
    this.token = token;
    this.publishSeq = room.publishSeq ?? 0;
    this.room = room;
    this.controllerMode = !!room.isController;
    this.msg = '';
    this.msgKind = '';
    document.body.classList.toggle('tbl-pad-body', this.controllerMode);
    this.saveSession();
    this.renderTable();
    this.connectEs();
    this.updatePadBadge();
    if (this.controllerMode) void this.enterWakeLock();
    else this.releaseWakeLock();
    this.opts.onRoom?.(room, [], this);
  }

  private async submitPass(): Promise<void> {
    if (!this.pendingPass) return;
    const { tableId, watch, autoWatch } = this.pendingPass;
    const input = this.opts.root.querySelector<HTMLInputElement>('#tbl-pass-input');
    this.passDraft = input?.value ?? this.passDraft;
    await this.sit(tableId, watch, autoWatch);
  }

  // ------------------------------------------------------------ SSE
  // SSE 有时保持 OPEN，却被代理缓存，既没有消息也没有 error。用版本号核对，
  // 不重发走法，不重建页面。正常推送及时到达时，延后这次检查。
  private scheduleSync(delay?: number): void {
    if (!this.es || !this.room) return;
    if (this.syncTimer != null) clearTimeout(this.syncTimer);
    const idle = this.room.started ? 3000 : 5000;
    this.syncTimer = window.setTimeout(() => {
      this.syncTimer = null;
      void this.syncRoom();
    }, delay ?? (Date.now() < this.fastSyncUntil ? 700 : idle));
  }

  private async syncRoom(): Promise<void> {
    const room = this.room;
    if (!this.es || !room || !this.token || this.syncRequest) return;
    const request = new AbortController();
    this.syncRequest = request;
    const timer = window.setTimeout(() => request.abort(), 4500);
    try {
      const url = apiUrl(`api/tables/${this.opts.game}/${this.tableId}/state?token=${encodeURIComponent(this.token)}&after=${room.version}`);
      const r = await fetch(url, { cache: 'no-store', signal: request.signal });
      if (this.syncRequest !== request || r.status === 204) return;
      if (r.status === 401) {
        this.handleClosed('会话已失效，请重新入座');
        return;
      }
      if (!r.ok) return;
      const data = await r.json() as { room?: TableRoom; events?: TableEvent[] };
      if (this.syncRequest !== request || !this.room || !data.room || data.room.version <= this.room.version) return;
      this.fastSyncUntil = Date.now() + 3500;
      this.applyRoom(data.room, data.events ?? []);
    } catch (err) {
      if (this.syncRequest === request && !request.signal.aborted && !(err instanceof TypeError)) console.error('[table] 同步失败', err);
    } finally {
      clearTimeout(timer);
      if (this.syncRequest === request) {
        this.syncRequest = null;
        if (this.syncTimer == null) this.scheduleSync();
      }
    }
  }

  private closeEs(): void {
    if (this.syncTimer != null) clearTimeout(this.syncTimer);
    this.syncTimer = null;
    this.syncRequest?.abort();
    this.syncRequest = null;
    this.fastSyncUntil = 0;
    this.es?.close();
    this.es = null;
  }
  private connectEs(): void {
    if (this.tableId == null || !this.token) return;
    // SSE 重连时保留正在进行的状态查询，避免弱网下反复取消。
    this.es?.close();
    const es = new EventSource(apiUrl(`api/tables/${this.opts.game}/${this.tableId}/events?token=${encodeURIComponent(this.token)}&after=${this.room?.version ?? -1}`));
    this.es = es;
    if (this.syncTimer == null) this.scheduleSync(1000);
    let snapshot = true;
    es.onmessage = (ev) => {
      if (es !== this.es) return;
      try {
        const data = JSON.parse(ev.data) as { events?: TableEvent[]; room?: TableRoom | null };
        const events = data.events ?? [];
        if (events.some((e) => e.type === 'room-closed')) {
          this.handleClosed(String(events.find((e) => e.type === 'room-closed')?.reason ?? ''));
          return;
        }
        if (data.room && this.room && data.room.version >= this.room.version) {
          this.fastSyncUntil = 0;
          this.applyRoom(data.room, events, snapshot);
          // 本人的走法可能已经通过 HTTP 确认，仍要核对下一手电脑应答。
          if (events.some(e => (e.type === 'move' && !e.ai) || e.type === 'roll' || e.type === 'intent' || e.type === 'start')) {
            this.scheduleSync(700);
          } else this.scheduleSync();
        }
        snapshot = false;
      } catch (err) {
        console.error('[table] 消息解析失败', err);
      }
    };
    es.onopen = () => {
      snapshot = true;
      if (this.msgKind === 'err') this.setMsg('');
    };
    es.onerror = () => {
      if (es !== this.es) return;
      this.setMsg('连接中断，正在自动重连…', 'err');
      this.fastSyncUntil = Date.now() + 3500;
      this.scheduleSync(50);
      // 主动带最新版本重建连接。旧回调不能接管新桌，已离桌时不再重连。
      es.close();
      window.setTimeout(() => {
        if (this.es === es && this.token) this.connectEs();
      }, 1800);
    };
  }

  private applyRoom(room: TableRoom, events: TableEvent[], snapshot = false): void {
    // HTTP 与 SSE 谁先到谁更新。连接建立时的同版本空快照仍可能带有新的在线信息。
    const previous = this.room?.version ?? -1;
    if (room.version < previous || (room.version === previous && !snapshot)) return;
    // 补取过程中也可能收到 SSE，丢掉已经处理过的操作，避免重复交换或走子。
    if (room.version === previous) events = [];
    else events = events.filter(e => typeof e.relaySeq !== 'number' || e.relaySeq > previous);
    // 中继房主已经在本地走棋；自己的发布回声不能重复绘制或重置电脑的思考计时。
    const echo = room.isHost && this.room?.startedAt === room.startedAt && events.length === 1 && events[0].type === 'state';
    const prevSeat = this.room?.mySeat ?? null;
    this.room = room;
    for (const ev of events || []) {
      if (ev.type === 'control' && ev.action === 'join' && !this.controllerMode) {
        if (this.pair && (ev.seat === room.mySeat || ev.seat === prevSeat || !ev.seat)) {
          this.pair = null;
          this.pairQrCache = null;
        }
      }
    }
    this.renderTable();
    this.updatePadBadge();
    if (this.padOpen) {
      if (!room.mySeat || room.mySeat !== prevSeat) this.closePadModal();
      else this.renderPadModal();
    }
    if (this.controllerMode && room.started) void this.enterWakeLock();
    if (!echo) this.opts.onRoom?.(room, events, this);
  }

  private handleClosed(reason: string): void {
    const keepReplay = this.room?.releaseAt && !this.controllerMode
      && ['army', 'siguo', 'sanguo', 'gomoku', 'reversi'].includes(this.opts.game);
    this.closeEs();
    this.closePadModal();
    this.clearSession();
    const wasController = this.controllerMode;
    this.room = null;
    this.tableId = null;
    this.token = null;
    this.qrCache = null;
    this.pair = null;
    this.pairQrCache = null;
    this.releaseWakeLock();
    this.updatePadBadge();
    // 复盘读的是本地记录。解绑服务器会话后保留终局界面，不打断正在查看的棋谱。
    if (keepReplay) {
      document.body.classList.add('tbl-released');
      const sub = document.getElementById('sub-text');
      if (sub) sub.textContent = '桌子已释放，仍可在本页复盘。';
      const back = document.createElement('button');
      back.className = 'tbl-pad-fab tbl';
      back.type = 'button';
      back.textContent = '桌子已释放 · 返回选桌';
      back.onclick = () => void this.leave();
      document.body.appendChild(back);
      this.fabEl = back;
      return;
    }
    this.msg = reason || '桌子已关闭';
    this.msgKind = 'err';
    this.opts.onLeave?.();
    if (wasController) {
      this.renderPadDisconnected('手柄已断开', reason || '电脑上的座位已经离开或桌子已关闭。');
      return;
    }
    this.renderHome();
  }

  // ------------------------------------------------------------ 动作
  async action(name: string, payload: Record<string, unknown> = {}, request = new AbortController()): Promise<TableRoom | null> {
    if (!this.token || this.tableId == null) return null;
    const token = this.token;
    const starting = name === 'start';
    if (name !== 'publish') {
      // 请求本身上行较慢时，第一次查询可能早于落子。连续核对几次后退回空闲频率。
      this.fastSyncUntil = Date.now() + 3500;
      this.scheduleSync();
    }
    if (starting) {
      if (this.startingToken === token) return null;
      this.startingToken = token;
      const button = this.opts.root.querySelector<HTMLButtonElement>('#tbl-start');
      if (button) {
        button.disabled = true;
        button.setAttribute('aria-busy', 'true');
        button.textContent = '开局中…';
      }
    }
    const startedAt = this.room?.startedAt;
    const publishSeq = name === 'publish' ? ++this.publishSeq : undefined;
    const ackOnly = name === 'publish' || name === 'intent';
    let timedOut = false;
    const timeout = window.setTimeout(() => { timedOut = true; request.abort(); }, 8000);
    try {
      // 同步截取本手快照，再异步压缩；若上传完成顺序交换，服务器以 publishSeq 为准。
      const json = JSON.stringify({ token, action: name, startedAt, publishSeq, ackOnly: ackOnly || undefined, ...payload });
      const headers: Record<string, string> = { 'Content-Type': 'application/json' };
      let body: BodyInit = json;
      if (name === 'publish' && this.room?.gzipPublish && json.length >= 2048 && typeof CompressionStream !== 'undefined') {
        try {
          const stream = new Blob([json]).stream().pipeThrough(new CompressionStream('gzip'));
          body = await new Response(stream).blob();
          headers['Content-Encoding'] = 'gzip';
        } catch { /* 浏览器不支持压缩时使用原始 JSON。 */ }
        if (this.token !== token || this.room?.startedAt !== startedAt) return null;
      }
      const r = await fetch(apiUrl(`api/tables/${this.opts.game}/${this.tableId}/action`), {
        method: 'POST', headers, body, signal: request.signal,
      });
      const j = await r.json().catch(() => ({})) as { ok?: boolean; room?: TableRoom; events?: TableEvent[]; error?: string };
      if (request.signal.aborted) throw request.signal.reason;
      if (this.token !== token || !this.room) return null;
      if (r.ok && ackOnly && j.ok) return this.room;
      if (!r.ok || !j.room) {
        this.setMsg(j.error || (r.status >= 500 ? `服务器暂时不可用（${r.status}），请稍后重试` : '操作失败'), 'err');
        return null;
      }
      if (j.room.version < this.room.version) return this.room;
      this.setMsg('');
      if (j.room.version === this.room.version) return this.room;
      // 仅使用带完整事件的回执或开局前的桌况。私有 intent 和旧版服务端的对局仍按 SSE 顺序处理。
      if (!j.room.started || Array.isArray(j.events)) this.applyRoom(j.room, j.events ?? []);
      if (name === 'move' || name === 'roll') this.scheduleSync(700);
      return j.room;
    } catch {
      // 推送或查询先确认了落子，取消仍在等待的请求，释放浏览器连接。
      if (request.signal.aborted && !timedOut) return null;
      if (this.token === token) {
        this.scheduleSync(0);
        this.setMsg('网络异常，正在核对棋局…', 'err');
      }
      return null;
    } finally {
      clearTimeout(timeout);
      if (starting && this.startingToken === token) {
        this.startingToken = null;
        if (this.token === token && !this.room?.started) this.renderTable();
      }
    }
  }

  async leave(): Promise<void> {
    const token = this.token;
    const tableId = this.tableId;
    const game = this.opts.game;
    const wasController = this.controllerMode;
    this.closePadModal();
    this.closeEs();
    this.clearSession();
    this.room = null;
    this.token = null;
    this.tableId = null;
    this.qrCache = null;
    this.pair = null;
    this.pairQrCache = null;
    this.msg = '';
    this.msgKind = '';
    this.releaseWakeLock();
    if (token && tableId != null) {
      try {
        await fetch(apiUrl(`api/tables/${game}/${tableId}/action`), {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ token, action: 'leave' }),
        });
      } catch {
        /* ignore */
      }
    }
    this.controllerMode = false;
    document.body.classList.remove('tbl-pad-body');
    this.updatePadBadge();
    this.opts.onLeave?.();
    if (wasController) {
      this.renderPadDisconnected('已断开手机手柄', '电脑上的对局不受影响；想重新连接请在电脑上重新打开手柄二维码。');
      return;
    }
    this.renderHome();
  }

  inviteLink(): string {
    if (this.tableId == null) return '';
    const u = new URL(location.pathname || '/', this.publicOrigin());
    u.searchParams.set('table', String(this.tableId));
    return u.toString();
  }

  async copyInvite(): Promise<void> {
    const link = this.inviteLink();
    try {
      await navigator.clipboard.writeText(link);
      this.setMsg('邀请链接已复制，发给朋友打开就能坐同一桌', 'ok');
    } catch {
      const inp = this.opts.root.querySelector('#tbl-link') as HTMLInputElement | null;
      inp?.select();
      try {
        document.execCommand('copy');
        this.setMsg('邀请链接已复制', 'ok');
      } catch {
        this.setMsg('请手动复制上面的邀请链接', 'err');
      }
    }
  }

  // ------------------------------------------------------------ 渲染：桌内面板
  private ruleValue(def: RuleDef): unknown {
    const v = this.room?.rules?.[def.key];
    if (def.type === 'multi') return Array.isArray(v) ? v : [];
    if (def.type === 'toggle') return !!v;
    return v ?? def.options?.[0]?.value;
  }

  private rulesHtml(): string {
    const defs = this.opts.rules ?? [];
    if (!defs.length) return '';
    const room = this.room!;
    const locked = !room.isHost || room.started;
    const rows = defs
      .map((def) => {
        const cur = this.ruleValue(def);
        if (def.type === 'toggle') {
          return `<div class="tbl-rule-row" data-rule-group="${esc(def.key)}">
            <div class="tbl-rule-name"><b>${esc(def.label)}</b>${def.desc ? `<small>${esc(def.desc)}</small>` : ''}</div>
            <button type="button" class="tbl-toggle${cur ? ' on' : ''}" data-rule-key="${esc(def.key)}" data-rule-type="toggle" ${locked ? 'disabled' : ''} aria-pressed="${!!cur}">
              <span class="tbl-toggle-dot"></span>${cur ? '已开启' : '已关闭'}
            </button>
          </div>`;
        }
        const opts = def.options ?? [];
        const btns = opts
          .map((o) => {
            const on = def.type === 'multi' ? (cur as string[]).includes(o.value) : String(cur) === String(o.value);
            return `<button type="button" class="tbl-opt${on ? ' on' : ''}" data-rule-key="${esc(def.key)}" data-rule-type="${def.type}" data-rule-val="${esc(o.value)}" ${locked ? 'disabled' : ''} aria-pressed="${on}">
              ${o.icon ? `<img class="tbl-opt-icon" src="${esc(o.icon)}" alt="" />` : ''}
              <b>${esc(o.label)}</b>${o.desc ? `<small>${esc(o.desc)}</small>` : ''}
            </button>`;
          })
          .join('');
        return `<div class="tbl-rule-row" data-rule-group="${esc(def.key)}">
          <div class="tbl-rule-name"><b>${esc(def.label)}</b>${def.desc ? `<small>${esc(def.desc)}</small>` : ''}</div>
          <div class="tbl-rule-opts">${btns}</div>
        </div>`;
      })
      .join('');
    return `<section class="tbl-box">
      <h3>规则设置 <small>${locked ? '只有房主可以在开局前修改' : '修改后自动同步给同桌所有人'}</small></h3>
      <div class="tbl-rules-box">${rows}</div>
      ${this.opts.rulesNote ? `<p class="tbl-note">${esc(this.opts.rulesNote)}</p>` : ''}
    </section>`;
  }

  private seatsHtml(): string {
    const room = this.room!;
    const locked = room.started;
    const rows = Object.keys(room.seats ?? {})
      .map((key) => this.seatDef(key))
      .map((sd) => {
        const seat = room.seats[sd.key] ?? null;
        let who = '<span class="tbl-seat-empty">空位</span>';
        let acts = '';
        if (!seat) {
          if (!locked) {
            if (!room.mySeat) {
              acts += `<button type="button" class="tbl-btn small" data-seat-sit="${sd.key}">坐这里</button>`;
            } else if (room.isHost) {
              acts += `<button type="button" class="tbl-btn small ghost" data-seat-sit="${sd.key}">换到这里</button>`;
            }
            if (room.isHost) {
              const diff = this.aiDiff[sd.key] ?? 'medium';
              acts += `<span class="tbl-addai">
                <select data-ai-diff="${sd.key}" aria-label="电脑难度">${DIFFS.map(
                  (d) => `<option value="${d.value}" ${d.value === diff ? 'selected' : ''}>${d.label}</option>`,
                ).join('')}</select>
                <button type="button" class="tbl-btn small" data-seat-addai="${sd.key}">添加电脑</button>
              </span>`;
            }
          }
        } else if (seat.kind === 'ai') {
          who = `<b>电脑</b> <span class="tbl-tag ai">${esc(DIFF_NAME[seat.difficulty ?? 'medium'] ?? '中级')}</span>`;
          if (!locked && room.isHost) acts += `<button type="button" class="tbl-btn small ghost" data-seat-rmai="${sd.key}">移除</button>`;
        } else {
          const padCount = (room.controllers ?? []).filter((c) => c.seat === sd.key).length;
          who = `<b>${esc(seat.name || '玩家')}</b>${seat.mine ? ' <span class="tbl-tag mine">你</span>' : ''}${seat.isHost ? ' <span class="tbl-tag host">房主</span>' : ''}${padCount ? ` <span class="tbl-tag pad">📱 手柄${padCount > 1 ? ' ×' + padCount : ''}</span>` : ''}`;
          if (!locked && seat.mine) acts += `<button type="button" class="tbl-btn small ghost" data-seat-stand="1">起身</button>`;
        }
        return `<div class="tbl-seat${seat ? ' filled' : ''}${seat?.mine ? ' mine' : ''}">
          <span class="tbl-seat-dot" style="background:${sd.color ?? '#94a3b8'}"></span>
          <div class="tbl-seat-main"><b>${esc(sd.label)}</b><small>${who}</small></div>
          <div class="tbl-seat-acts">${acts}</div>
        </div>`;
      })
      .join('');
    return rows;
  }

  private renderTable(): void {
    const room = this.room;
    if (!room) return;
    if (this.controllerMode) {
      if (room.started) {
        // 页面即将切到棋盘，这里只放一个占位，避免闪出大厅
        this.opts.root.innerHTML = `<div class="tbl-pad-hold">第 ${room.table} 桌 · 对局进行中…</div>`;
      } else {
        this.renderPadWaiting(room);
      }
      return;
    }
    if (room.started) {
      if (this.opts.root.firstElementChild?.classList.contains('tbl-started')) return;
      // 对局中：页面通常会把大厅藏起来；这里只留一个简洁状态，避免误显示大厅
      this.opts.root.innerHTML = `<div class="tbl-started">第 ${room.table} 桌 · 对局进行中…</div>`;
      return;
    }
    const { title, accent } = this.opts;
    const activeKeys = Object.keys(room.seats ?? {});
    const cap = activeKeys.length;
    const occupied = activeKeys.filter((k) => room.seats[k]).length;
    const required = this.opts.game === 'checkers' ? cap : this.opts.minPlayers;
    const need = Math.max(0, required - occupied);
    const canStart = room.isHost && need === 0;
    const starting = this.startingToken === this.token;
    const role = `${room.isHost ? '👑 房主' : '玩家'}${room.mySeat ? ` · 坐在 ${esc(this.seatLabel(room.mySeat))}` : ' · 观战中'} · 在线 ${room.online}`;
    const link = this.inviteLink();
    const passLine = room.hasPassword
      ? `桌子密码：已设置 🔒 ${room.isHost ? '<button type="button" class="tbl-btn small ghost" id="tbl-clear-pass">清除密码</button>' : ''}`
      : '桌子密码：未设置（任何人可打开链接坐下）';
    const passEdit = room.isHost
      ? `<form id="tbl-save-pass-form" class="tbl-pass-form" data-tbl-pass-save="1">
          <input id="tbl-pass-input" maxlength="20" type="password" placeholder="设置 / 修改桌子密码" autocomplete="off" value="${esc(this.passDraft)}" />
          <button type="submit" class="tbl-btn small">保存密码</button>
        </form>`
      : '';
    const startBox = room.isHost
      ? `<button type="button" class="tbl-btn primary big" id="tbl-start" ${starting ? 'disabled aria-busy="true"' : canStart ? '' : 'disabled'}>${starting ? '开局中…' : '开始游戏'}</button>
         <span class="tbl-start-tip">${canStart ? '座位已就绪，点「开始游戏」开局；也可以继续等朋友或调整电脑。' : need > 0 ? `还差 ${need} 个座位（${cap} 座），可以点空位的「添加电脑」，或把邀请链接发给朋友。` : ''}</span>`
      : `<p class="tbl-wait">${room.mySeat ? '等待房主开始游戏…' : '你正在观战，等待房主开始游戏；也可以起身换一张桌子。'}</p>`;

    this.opts.root.innerHTML = `
      <div class="tbl-panel">
        <header class="tbl-head">
          <a class="tbl-back" href="/">← 游戏大厅</a>
          <div class="tbl-brand" style="${accent ? `color:${accent}` : ''}">${esc(title)}</div>
        </header>
        <div class="tbl-panel-grid">
          <div class="tbl-main-col">
            <section class="tbl-box tbl-room-head">
              <div class="tbl-room-title">
                <h2>第 ${room.table} 桌 <small>${room.started ? '对局中' : '等待中'}</small></h2>
                <div class="tbl-room-acts">
                  ${room.mySeat ? `<button type="button" class="tbl-btn small" data-tbl-open-pad="1">📱 手机手柄</button>` : ''}
                  <button type="button" class="tbl-btn small" id="tbl-copy">复制邀请链接</button>
                  <button type="button" class="tbl-btn ghost small" id="tbl-leave">离开桌子</button>
                </div>
              </div>
              <div class="tbl-role">${role}</div>
              <div class="tbl-link-row">
                <input id="tbl-link" readonly aria-label="邀请链接" value="${esc(link)}" />
              </div>
              <div id="tbl-msg" class="tbl-msg${this.msgKind ? ' ' + this.msgKind : ''}${this.msg ? '' : ' hidden'}">${esc(this.msg)}</div>
            </section>
            <section class="tbl-box">
              <h3>座位 <small>${cap} 个座位；第一个坐下的人自动成为房主（👑），空位可以添加电脑</small></h3>
              <div class="tbl-seats">${this.seatsHtml()}</div>
              <p class="tbl-note">对局中每步限时 1 分钟，超时未操作会由电脑自动代走一步；玩家掉线 1 分钟后由电脑接管其座位，重新连上（刷新页面/恢复原标签页）即自动交还控制权。</p>
            </section>
            ${this.rulesHtml()}
            <section class="tbl-box tbl-startbox">${startBox}</section>
            ${this.opts.rulesHtml ? `<section class="tbl-box tbl-rules">${this.opts.rulesHtml}</section>` : ''}
          </div>
          <aside class="tbl-side-col">
            <section class="tbl-box tbl-invite">
              <h3>邀请朋友</h3>
              <div class="tbl-qr" id="tbl-qr">正在生成二维码…</div>
              <p class="tbl-note">朋友用手机扫一扫，或打开邀请链接，就会进入第 ${room.table} 桌；有密码时需输入密码。</p>
            </section>
            <section class="tbl-box tbl-pad-entry">
              <h3>📱 手机手柄</h3>
              <p class="tbl-note">手机扫码绑定到你的座位当遥控器（不占座）：手机上落子/走棋，飞行棋摇一摇掷骰。大屏保持主画面。</p>
              ${room.mySeat ? '<button type="button" class="tbl-btn small" data-tbl-open-pad="1">生成手柄二维码</button>' : '<p class="tbl-note">坐下后才能配对手机手柄。</p>'}
            </section>
            <section class="tbl-box">
              <h3>桌子密码</h3>
              <p class="tbl-note">${passLine}</p>
              ${passEdit}
            </section>
          </aside>
        </div>
      </div>`;
    // 桌内按钮先显示，二维码留到首帧之后；换桌或已开局时不再计算。
    const qr = this.opts.root.querySelector<HTMLElement>('#tbl-qr');
    const render = () => { if (qr?.isConnected) void this.renderQR(qr, link); };
    if (document.hidden) window.setTimeout(render, 0);
    else requestAnimationFrame(() => window.setTimeout(render, 0));
  }

  // ------------------------------------------------------------ 点击分发
  private async onClick(ev: MouseEvent): Promise<void> {
    const target = ev.target as HTMLElement | null;
    if (!target) return;
    const el = target.closest<HTMLElement>('[data-tbl-sit],[data-tbl-watch],#tbl-refresh,#tbl-leave,#tbl-copy,#tbl-start,[data-seat-sit],[data-seat-stand],[data-seat-addai],[data-seat-rmai],[data-rule-key],#tbl-clear-pass,#tbl-pass-cancel,[data-tbl-open-pad]');
    if (!el) return;
    if (el.dataset.tblOpenPad) {
      this.openPadModal();
      return;
    }
    if (el.dataset.tblSit) {
      await this.sit(Number(el.dataset.tblSit), false);
      return;
    }
    if (el.dataset.tblWatch) {
      await this.sit(Number(el.dataset.tblWatch), true);
      return;
    }
    if (el.id === 'tbl-refresh') return void this.refreshTables();
    if (el.id === 'tbl-leave') {
      if (this.room?.started && this.room.isHost && !confirm('对局还在进行，离开会关闭这张桌子，确定离开吗？')) return;
      await this.leave();
      return;
    }
    if (el.id === 'tbl-copy') return void this.copyInvite();
    if (el.id === 'tbl-pass-cancel') {
      this.pendingPass = null;
      this.passDraft = '';
      this.renderHome();
      return;
    }
    if (el.id === 'tbl-start') {
      await this.action('start');
      return;
    }
    if (el.id === 'tbl-clear-pass') return void (await this.action('set-password', { password: '' }));
    if (el.dataset.seatSit) {
      await this.sitSeat(el.dataset.seatSit);
      return;
    }
    if (el.dataset.seatStand) {
      await this.action('stand');
      return;
    }
    if (el.dataset.seatAddai) {
      const seat = el.dataset.seatAddai;
      await this.action('set-ai', { seat, difficulty: this.aiDiff[seat] ?? 'medium' });
      return;
    }
    if (el.dataset.seatRmai) {
      await this.action('set-ai', { seat: el.dataset.seatRmai, difficulty: null });
      return;
    }
    if (el.dataset.ruleKey && this.room) {
      const def = (this.opts.rules ?? []).find((r) => r.key === el.dataset.ruleKey);
      if (!def) return;
      const cur = this.ruleValue(def);
      let next: unknown;
      if (def.type === 'radio') next = el.dataset.ruleVal;
      else if (def.type === 'toggle') next = !cur;
      else {
        const arr = Array.isArray(cur) ? [...(cur as string[])] : [];
        const v = el.dataset.ruleVal ?? '';
        const i = arr.indexOf(v);
        if (i >= 0) arr.splice(i, 1);
        else arr.push(v);
        next = arr;
      }
      await this.action('set-rules', { rules: { [def.key]: next } });
    }
  }

  /** 在桌内点「坐这里 / 换到这里」：没入座时用 sit-seat；观战成员用 sit-seat；已是玩家换座也走 sit-seat */
  private async sitSeat(seat: string): Promise<void> {
    if (!this.room) return;
    await this.action('sit-seat', { seat });
  }
}

export function mountTableLobby(opts: LobbyOpts): TableLobby {
  const lobby = new TableLobby(opts);
  return lobby;
}

// 静态游戏通过同一个带哈希的入口加载公共棋盘工具。
export { mountBoardDepth, boardPoint } from './board-depth';
