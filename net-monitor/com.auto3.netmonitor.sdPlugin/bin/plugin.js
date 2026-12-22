// 回線モニター / 作成者: Auto3
const { connect, isIPv4 } = require('node:net');
const { execFile } = require('node:child_process');

const PRESETS = { cloudflare: '1.1.1.1', google: '8.8.8.8' };
const SIZE = 30; // 履歴の件数(2秒間隔で約1分。ロス率の計算範囲)

const arg = (k) => process.argv[process.argv.indexOf(k) + 1];
const ws = new WebSocket(`ws://127.0.0.1:${arg('-port')}`);
const keys = new Map(); // context -> { type, target, hist }
let prev = null, rates = [], busy = false;

const send = (o) => ws.readyState === 1 && ws.send(JSON.stringify(o));

// "IP:ポート" はTCP接続時間を測る。IPだけならping
function tcpProbe(host, port) {
  return new Promise((resolve) => {
    const start = performance.now();
    const s = connect({ host, port });
    const done = (ms) => { s.destroy(); resolve(ms); };
    s.setTimeout(1500, () => done(null));
    s.once('connect', () => done(performance.now() - start));
    s.once('error', () => done(null));
  });
}

function validTarget(v) {
  const [ip, port, extra] = v.split(':');
  return isIPv4(ip) && extra === undefined && (port === undefined || (/^\d+$/.test(port) && +port > 0 && +port < 65536));
}

// 応答がなければ null
function probe(target) {
  const [ip, port] = target.split(':');
  if (port) return tcpProbe(ip, +port);
  const win = process.platform === 'win32';
  const args = win ? ['-n', '1', '-w', '1500', ip] : ['-n', '-c', '1', '-W', '1500', ip];
  return new Promise((resolve) => {
    execFile(win ? 'ping' : '/sbin/ping', args, { windowsHide: true, timeout: 3000 }, (err, out) => resolve(err ? null : parsePing(out)));
  });
}

// Windows(言語を問わず "=5ms TTL=57")と Mac("time=5.1 ms")の応答行
function parsePing(out) {
  const m = out.match(/[=<]\s*(\d+)\s*ms\s+TTL/i) || out.match(/time=([\d.]+)\s*ms/);
  return m ? +m[1] : null;
}

function targetOf(s = {}) {
  if (s.target === 'custom') return validTarget(s.ip || '') ? s.ip : null;
  return s.target === 'google' || s.target === 1 ? PRESETS.google : PRESETS.cloudflare;
}

// OSから累積の受信・送信バイト数を読む
function counters() {
  const win = process.platform === 'win32';
  return new Promise((resolve) => {
    execFile(win ? 'netstat' : '/usr/sbin/netstat', win ? ['-e'] : ['-ibn'], { windowsHide: true }, (err, out) => {
      if (err) return resolve(null);
      if (win) {
        const m = out.match(/(\d+)[ \t]+(\d+)[ \t]*\r?$/m);
        return resolve(m ? { rx: +m[1], tx: +m[2] } : null);
      }
      let rx = 0, tx = 0;
      for (const line of out.split('\n')) {
        const f = line.trim().split(/\s+/);
        if (!/^en\d/.test(f[0]) || !line.includes('<Link#')) continue;
        rx += +f[f.length - 5]; tx += +f[f.length - 2];
      }
      resolve({ rx, tx });
    });
  });
}

function stats(hist) {
  const ok = hist.filter((v) => v !== null);
  const avg = ok.length ? ok.reduce((a, b) => a + b, 0) / ok.length : 0;
  const jitter = ok.length > 1 ? ok.slice(1).reduce((a, v, i) => a + Math.abs(v - ok[i]), 0) / (ok.length - 1) : 0;
  const loss = hist.length ? (1 - ok.length / hist.length) * 100 : 0;
  return { avg, jitter, loss };
}

const text = (y, size, color, body) =>
  `<text x="72" y="${y}" font-family="Arial, sans-serif" font-size="${size}" font-weight="bold" text-anchor="middle" fill="${color}">${body}</text>`;

function draw(context, body) {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="144" height="144"><rect width="144" height="144" fill="#111827"/>${body}</svg>`;
  send({ event: 'setImage', context, payload: { image: 'data:image/svg+xml,' + encodeURIComponent(svg) } });
}

function drawPing(context, k) {
  const last = k.hist.at(-1);
  const { avg, jitter, loss } = stats(k.hist);
  const [label, color] =
    !k.ip ? ['IP未設定', '#9ca3af'] :
    last === undefined ? ['測定中', '#9ca3af'] :
    last === null ? ['不通', '#ef4444'] :
    loss > 5 || avg > 150 ? ['不安定', '#f97316'] :
    loss > 0 || avg > 60 || jitter > 30 ? ['注意', '#facc15'] : ['良好', '#22c55e'];
  draw(context,
    `<rect width="144" height="144" fill="${color}"/>` +
    text(42, label.length > 3 ? 30 : 36, '#000', label) +
    text(90, 44, '#000', last == null ? '--' : `${Math.round(last)}<tspan font-size="22">ms</tspan>`) +
    text(131, 28, '#000', k.hist.length ? `${k.ip?.includes(':') ? '失敗' : 'ロス'}${Math.round(loss)}%` : '--'));
}

const mbps = (v) => v === undefined ? '--' : v < 10 ? v.toFixed(1) : Math.round(v).toString();

function drawLoad(context) {
  const now = rates.at(-1);
  draw(context,
    text(58, 46, '#38bdf8', `↓${mbps(now?.down)}`) +
    text(108, 46, '#c084fc', `↑${mbps(now?.up)}`) +
    text(136, 20, '#d1d5db', 'Mbps'));
}

async function pingKey(context, k) {
  if (k.busy || !k.ip) return;
  k.busy = true;
  const ip = k.ip;
  const ms = await probe(ip);
  k.busy = false;
  if (keys.get(context) !== k || k.ip !== ip) return;
  k.hist = [...k.hist, ms].slice(-SIZE);
  drawPing(context, k);
}

async function sampleLoad() {
  if (busy || ![...keys.values()].some((k) => k.type === 'load')) { if (!busy) prev = null; return; }
  busy = true;
  const c = await counters();
  const t = performance.now();
  if (c && prev) {
    const sec = (t - prev.t) / 1000;
    const rx = c.rx - prev.rx, tx = c.tx - prev.tx;
    // カウンターが一周した回は捨てる
    if (rx >= 0 && tx >= 0) rates = [...rates, { down: rx * 8 / 1e6 / sec, up: tx * 8 / 1e6 / sec }].slice(-SIZE);
  }
  prev = c && { ...c, t };
  busy = false;
  for (const [context, k] of keys) if (k.type === 'load') drawLoad(context);
}

ws.addEventListener('open', () => send({ event: arg('-registerEvent'), uuid: arg('-pluginUUID') }));
ws.addEventListener('close', () => process.exit(0));
ws.addEventListener('message', ({ data }) => {
  const { event, action, context, payload } = JSON.parse(data);
  if (event === 'willAppear') {
    const type = action.endsWith('.ping') ? 'ping' : 'load';
    const k = { type, ip: targetOf(payload.settings), hist: [] };
    keys.set(context, k);
    type === 'ping' ? drawPing(context, k) : drawLoad(context);
  } else if (event === 'willDisappear') {
    keys.delete(context);
  } else if (event === 'didReceiveSettings') {
    const k = keys.get(context);
    if (k?.type !== 'ping') return;
    k.ip = targetOf(payload.settings);
    k.hist = [];
    drawPing(context, k);
  } else if (event === 'keyDown') {
    const k = keys.get(context);
    if (!k) return;
    if (k.type === 'ping') {
      k.hist = [];
      drawPing(context, k);
    } else {
      rates = [];
      drawLoad(context);
    }
  }
});

setInterval(() => {
  for (const [context, k] of keys) if (k.type === 'ping') pingKey(context, k);
  sampleLoad();
}, 2000);
