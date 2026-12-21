// Bluetooth Battery - Stream Deck プラグイン本体
const WebSocket = require('ws');
const { execFile } = require('child_process');
const path = require('path');
const vendors = require('./vendors');

const POLL_MS = 60 * 1000;
process.on('uncaughtException', () => {});
process.on('unhandledRejection', () => {}); // 60秒ごとに更新

// Stream Deck から渡される起動引数を読む
const args = process.argv.slice(2);
const arg = (name) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : undefined; };
const port = arg('-port');
const pluginUUID = arg('-pluginUUID');
const registerEvent = arg('-registerEvent');

const contexts = new Map(); // context -> settings
let devices = [];           // [{name, battery}]
let loaded = false;
let polling = null;

const ws = new WebSocket('ws://127.0.0.1:' + port);
const send = (obj) => { if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(obj)); };

// ---- バッテリー取得 ----
function fetchDevices() {
  return new Promise((resolve) => {
    const script = path.join(__dirname, 'get-battery.ps1');
    execFile('powershell.exe',
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', script],
      { encoding: 'utf8', timeout: 30000, windowsHide: true },
      (err, stdout) => {
        if (err) return resolve(null);
        try { resolve(JSON.parse(stdout.replace(/^\uFEFF/, '').trim() || '[]')); }
        catch (e) { resolve(null); }
      });
  });
}

const known = new Map(); // 名前 -> 最後に取得できた値（スリープ中の機器用）
let lastScan = { errors: [], all: [] };
let psList = [], vList = [];
const prevBat = new Map(), chargeUntil = new Map();

function rebuild() {
  const merged = [];
  const seen = new Set();
  for (const d of [...vList, ...psList]) { // 専用方式を優先（充電状態が正確に取れる）
    const k = d.name.toLowerCase();
    if (seen.has(k)) continue;
    seen.add(k); merged.push(d);
    known.set(k, Object.assign({}, d, { ts: Date.now() }));
  }
  for (const [k, d] of known) {
    if (!seen.has(k) && Date.now() - d.ts < 12 * 3600 * 1000) merged.push(Object.assign({}, d, { stale: true }));
  }
  devices = merged; loaded = true;
  renderAll();
}

let psBusy = false, vBusy = false;
// Windows標準のBluetooth情報（30秒ごと）。充電状態は取れないので、残量が増えたら充電中とみなす
async function pollPS() {
  if (psBusy) return; psBusy = true;
  try {
    const ps = await fetchDevices();
    if (ps) {
      const now = Date.now();
      psList = ps.map((d) => {
        const k = d.name.toLowerCase(), p = prevBat.get(k);
        if (p !== undefined) {
          if (d.battery > p) chargeUntil.set(k, now + 10 * 60 * 1000);
          else if (d.battery < p) chargeUntil.delete(k);
        }
        prevBat.set(k, d.battery);
        return Object.assign({}, d, { charging: (chargeUntil.get(k) || 0) > now });
      });
    }
  } catch (e) { /* ignore */ }
  psBusy = false; rebuild();
}
// Logicool / Razer / SteelSeries（5秒ごと。充電状態をすぐ反映）
async function pollVendors() {
  if (vBusy) return; vBusy = true;
  try { const v = await vendors.scanVendors(); lastScan = v; vList = v.list; } catch (e) { /* ignore */ }
  vBusy = false; rebuild();
}
function poll() { return Promise.all([pollPS(), pollVendors()]); }

function diagText() {
  const lines = ['Bluetooth Battery 診断情報', '取得できた機器:'];
  devices.forEach((d) => lines.push(`  ${d.name}: ${d.battery}%${d.charging ? ' 充電中' : ''}${d.stale ? ' (最終値)' : ''} [${d.source || 'windows'}]`));
  if (!devices.length) lines.push('  なし');
  lines.push('見つかったLogicool/Razer/SteelSeriesのHID:');
  const h = vendors.describeHid(lastScan.all || []);
  (h.length ? h : ['  なし']).forEach((x) => lines.push('  ' + x));
  if (lastScan.errors && lastScan.errors.length) { lines.push('エラー:'); lastScan.errors.forEach((e) => lines.push('  ' + e)); }
  return lines.join('\n');
}

// ---- 表示 ----
function pickDevice(settings) {
  const want = (settings.deviceName || '').trim();
  if (!want) return devices[0];
  return devices.find((d) => d.name === want) ||
         devices.find((d) => d.name.toLowerCase().includes(want.toLowerCase()));
}

function esc(s) { return String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c])); }

function makeSvg(dev, settings) {
  const low = Number(settings.lowThreshold) || 20;
  let color = '#9aa0a6', pct = '--', fillW = 0, name = settings.deviceName || '', op = 1, bolt = '', tag = '';
  if (dev) {
    pct = dev.battery + '%';
    fillW = Math.max(2, Math.round(84 * Math.min(100, dev.battery) / 100));
    color = dev.battery <= low ? '#ef4444' : dev.battery <= 50 ? '#facc15' : '#22c55e';
    name = dev.name;
    if (dev.stale) { op = 0.45; tag = `<text x='138' y='16' text-anchor='end' ${"font-family='Segoe UI, Meiryo, Arial, sans-serif'"} font-size='14' fill='#9aa0a6'>最終値</text>`; }
    if (dev.charging) bolt = "<path d='M78 29 L63 51 L73 51 L67 64 L84 40 L74 40 Z' fill='#111418' stroke='#fff' stroke-width='1.5'/>";
  } else if (!loaded) { pct = '...'; }
  if (name.length > 11) name = name.slice(0, 11);
  const font = "font-family='Segoe UI, Meiryo, Arial, sans-serif'";
  return `<svg xmlns='http://www.w3.org/2000/svg' width='144' height='144' viewBox='0 0 144 144'>
<rect width='144' height='144' fill='#111418'/>
<g opacity='${op}' transform='translate(0,10)'>
<rect x='16' y='24' width='104' height='44' rx='8' fill='none' stroke='${color}' stroke-width='5'/>
<rect x='122' y='38' width='8' height='16' rx='3' fill='${color}'/>
<rect x='26' y='34' width='${fillW}' height='24' rx='3' fill='${color}'/>${bolt}
<text x='72' y='108' text-anchor='middle' ${font} font-size='48' font-weight='bold' fill='${color}'>${esc(pct)}</text>
</g>${tag}
</svg>`;
}

const lastImg = new Map();
function render(context) {
  const settings = contexts.get(context) || {};
  const svg = makeSvg(pickDevice(settings), settings);
  const image = 'data:image/svg+xml;charset=utf8,' + encodeURIComponent(svg);
  if (lastImg.get(context) === image) return; // 変化がなければ送らない
  lastImg.set(context, image);
  send({ event: 'setImage', context, payload: { image, target: 0 } });
}
function renderAll() { for (const c of contexts.keys()) render(c); }

// ---- Stream Deck とのやり取り ----
ws.on('open', () => send({ event: registerEvent, uuid: pluginUUID }));

ws.on('message', async (data) => {
  let m; try { m = JSON.parse(data.toString()); } catch (e) { return; }
  switch (m.event) {
    case 'willAppear':
      contexts.set(m.context, (m.payload && m.payload.settings) || {});
      render(m.context);
      poll();
      break;
    case 'willDisappear':
      contexts.delete(m.context); lastImg.delete(m.context);
      break;
    case 'didReceiveSettings':
      contexts.set(m.context, (m.payload && m.payload.settings) || {});
      render(m.context);
      break;
    case 'keyDown':
      poll(); // キーを押すと即時更新
      break;
    case 'sendToPlugin':
      if (m.payload && m.payload.event === 'getDiag') {
        await poll();
        send({ event: 'sendToPropertyInspector', action: m.action, context: m.context, payload: { diag: diagText() } });
      } else if (m.payload && m.payload.event === 'getDevices') {
        if (m.payload.refresh || !loaded) await poll();
        send({ event: 'sendToPropertyInspector', action: m.action, context: m.context,
               payload: { devices: devices.map((d) => d.name) } });
      }
      break;
  }
});

ws.on('close', () => process.exit(0));
setInterval(pollVendors, 2000);
setInterval(pollPS, 10000);
