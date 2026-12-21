'use strict';
// Logicool / Razer / SteelSeries 独自方式のバッテリー読み取り (node-hid 使用)
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const VID = { LOGI: 0x046d, RAZER: 0x1532, STEEL: 0x1038 };

// ---- HID 接続ラッパー（送信して、条件に合う返信を待つ） ----
class Conn {
  constructor(HID, path) {
    this.dev = new HID.HID(path);
    this.waiter = null;
    this.dev.on('data', (d) => { if (this.waiter) this.waiter(d); });
    this.dev.on('error', () => {});
  }
  ask(bytes, match, timeout) {
    return new Promise((resolve) => {
      let done = false;
      const finish = (v) => { if (done) return; done = true; clearTimeout(t); this.waiter = null; resolve(v); };
      const t = setTimeout(() => finish(null), timeout);
      this.waiter = (d) => { try { if (match(d)) finish(d); } catch (e) { /* ignore */ } };
      try { this.dev.write(bytes); } catch (e) { finish(null); }
    });
  }
  close() { try { this.dev.removeAllListeners(); this.dev.close(); } catch (e) { /* ignore */ } }
}

// ======================= Logicool (HID++ 2.0) =======================
const SW = 0x0A;
async function hidppCall(conn, idx, featIdx, fn, params, timeout) {
  const buf = new Array(20).fill(0);
  buf[0] = 0x11; buf[1] = idx; buf[2] = featIdx; buf[3] = ((fn & 0xf) << 4) | SW;
  (params || []).forEach((p, i) => { buf[4 + i] = p; });
  return conn.ask(buf, (d) => d.length >= 7 && d[0] === 0x11 && d[1] === idx &&
    ((d[2] === featIdx && d[3] === buf[3]) || (d[2] === 0xff && d[3] === featIdx && d[4] === buf[3])),
    timeout || 600);
}
const isOk = (r) => r && r[2] !== 0xff;
async function featureIndex(conn, idx, id) {
  const r = await hidppCall(conn, idx, 0, 0, [id >> 8, id & 0xff]);
  return isOk(r) ? r[4] : 0;
}
async function readName(conn, idx) {
  const f = await featureIndex(conn, idx, 0x0005);
  if (!f) return null;
  const c = await hidppCall(conn, idx, f, 0, []);
  if (!isOk(c)) return null;
  const len = c[4];
  let name = '';
  for (let i = 0; i < 8 && name.length < len; i++) {
    const r = await hidppCall(conn, idx, f, 1, [name.length]);
    if (!isOk(r)) break;
    let added = 0;
    for (let k = 4; k < 20 && r[k] !== 0 && name.length < len; k++) { name += String.fromCharCode(r[k]); added++; }
    if (!added) break;
  }
  return name || null;
}
const VOLT_TABLE = [[4186, 100], [4067, 90], [3989, 80], [3922, 70], [3859, 60], [3811, 50],
  [3778, 40], [3751, 30], [3717, 20], [3671, 10], [3646, 5], [3579, 2], [3500, 0]];
function voltToPercent(mv) { for (const [v, p] of VOLT_TABLE) if (mv >= v) return p; return 0; }

async function readLogiBattery(conn, idx, probe) {
  // 0x1004 Unified Battery
  let f = (isOk(probe) ? probe[4] : 0);
  if (f) {
    const r = await hidppCall(conn, idx, f, 1, []);
    if (isOk(r)) {
      let pct = r[4]; const lv = r[5], st = r[6];
      if (pct === 0 && lv) pct = (lv & 8) ? 100 : (lv & 4) ? 50 : (lv & 2) ? 20 : 5;
      return { battery: pct, charging: st >= 1 && st <= 3 };
    }
  }
  // 0x1000 Battery Level Status
  f = await featureIndex(conn, idx, 0x1000);
  if (f) {
    const r = await hidppCall(conn, idx, f, 0, []);
    if (isOk(r)) return { battery: r[4], charging: r[6] === 1 || r[6] === 2 || r[6] === 4 };
  }
  // 0x1001 Battery Voltage（電圧から概算）
  f = await featureIndex(conn, idx, 0x1001);
  if (f) {
    const r = await hidppCall(conn, idx, f, 0, []);
    if (isOk(r)) return { battery: voltToPercent((r[4] << 8) | r[5]), charging: !!(r[6] & 0x80) };
  }
  return null;
}

const idxCache = new Map(), nameCache = new Map();
let logiScans = 0;
async function scanLogitech(HID, all, errors) {
  const out = [];
  const full = (logiScans++ % 12 === 0); // 12回に1回は全部の番号を調べ直す
  const paths = [...new Set(all.filter((d) => d.vendorId === VID.LOGI && d.usagePage === 0xff00 && d.usage === 2).map((d) => d.path))];
  for (const path of paths) {
    const info = all.find((d) => d.path === path);
    let conn;
    try { conn = new Conn(HID, path); } catch (e) { errors.push('Logitech open: ' + e.message); continue; }
    try {
      const found = [];
      for (const idx of ((!full && idxCache.get(path)) || [0xff, 1, 2, 3, 4, 5, 6])) {
        const probe = await hidppCall(conn, idx, 0, 0, [0x10, 0x04], 350);
        if (!probe) continue; // この番号に機器なし（または寝ている）
        const bat = await readLogiBattery(conn, idx, probe);
        if (!bat) continue;
        found.push(idx);
        const nk = path + '#' + idx;
        if (!nameCache.has(nk)) nameCache.set(nk, (await readName(conn, idx)) || ((info.product || 'Logicool') + (idx === 0xff ? '' : ' #' + idx)));
        const name = nameCache.get(nk);
        out.push({ name, battery: bat.battery, charging: bat.charging, source: 'logitech' });
      }
      idxCache.set(path, found.length ? found : [0xff, 1, 2, 3, 4, 5, 6]);
    } catch (e) { errors.push('Logitech: ' + e.message); }
    conn.close();
  }
  return out;
}

// ============================ Razer ============================
const RAZER_TIDS = [0x1f, 0x3f, 0xff, 0x9f, 0x08];
function razerReport(tid, cls, id, size) {
  const b = Buffer.alloc(91); // b[0]=レポートID、b[k+1]=構造体のk番目
  b[2] = tid; b[6] = size; b[7] = cls; b[8] = id;
  let crc = 0; for (let i = 2; i < 88; i++) crc ^= b[i + 1];
  b[89] = crc;
  return b;
}
async function razerQuery(dev, tid, cls, id, size) {
  for (let t = 0; t < 3; t++) {
    dev.sendFeatureReport(Array.from(razerReport(tid, cls, id, size)));
    await sleep(60);
    const r = dev.getFeatureReport(0, 91);
    const s = r.length >= 91 ? r.slice(1) : r;
    if (s[0] === 1) { await sleep(60); continue; } // busy → 再試行
    return s;
  }
  return null;
}
const tidCache = new Map();
async function scanRazer(HID, all, errors) {
  const out = [];
  const byPid = new Map();
  all.filter((d) => d.vendorId === VID.RAZER).forEach((d) => {
    if (!byPid.has(d.productId)) byPid.set(d.productId, []);
    byPid.get(d.productId).push(d);
  });
  for (const [, list] of byPid) {
    list.sort((a, b) => (a.interface || 0) - (b.interface || 0));
    let found = false;
    for (const info of list) {
      if (found) break;
      let dev;
      try { dev = new HID.HID(info.path); } catch (e) { continue; }
      try {
        const c = tidCache.get(info.productId);
        for (const tid of (c ? [c, ...RAZER_TIDS.filter((x) => x !== c)] : RAZER_TIDS)) {
          const s = await razerQuery(dev, tid, 0x07, 0x80, 2);
          if (!s) continue;
          if (s[0] === 5) break; // この窓口は非対応
          if (s[0] === 2 && s[6] === 0x07 && s[7] === 0x80) {
            tidCache.set(info.productId, tid);
            const raw = s[9];
            if (raw > 0) {
              let charging = false;
              try { const c = await razerQuery(dev, tid, 0x07, 0x84, 2); charging = !!(c && c[0] === 2 && c[9] === 1); } catch (e) { /* ignore */ }
              out.push({ name: info.product || 'Razer', battery: Math.round(raw * 100 / 255), charging, source: 'razer' });
            }
            found = true; break;
          }
        }
      } catch (e) { /* 機能レポート非対応の窓口は無視 */ }
      try { dev.close(); } catch (e) { /* ignore */ }
    }
  }
  return out;
}

// ========================= SteelSeries（試験的） =========================
async function trySizes(conn, head, sizes, match, timeout) {
  for (const n of sizes) {
    const buf = new Array(n).fill(0);
    head.forEach((b, i) => { buf[i] = b; });
    const r = await conn.ask(buf, match, timeout);
    if (r) return r;
  }
  return null;
}
async function scanSteel(HID, all, errors) {
  const out = [];
  const targets = [
    { pid: 0x12ad, name: 'SteelSeries Arctis 7', head: [0x06, 0x18], sizes: [31, 32, 64],
      match: (d) => d.length >= 3 && d[0] === 0x06 && d[1] === 0x18,
      parse: (d) => ({ battery: Math.min(100, d[2]), charging: false }) },
    { pid: 0x1830, name: 'SteelSeries Rival 3 Wireless', head: [0x00, 0xaa, 0x01], sizes: [65, 33, 32],
      match: (d) => d.length >= 3 && d[0] <= 100,
      parse: (d) => ({ battery: d[0], charging: d[2] === 1 }) },
  ];
  for (const t of targets) {
    const paths = [...new Set(all.filter((d) => d.vendorId === VID.STEEL && d.productId === t.pid).map((d) => d.path))];
    for (const path of paths) {
      let conn;
      try { conn = new Conn(HID, path); } catch (e) { continue; }
      try {
        const r = await trySizes(conn, t.head, t.sizes, t.match, 500);
        if (r) { const v = t.parse(r); if (v.battery > 0) { out.push({ name: t.name, battery: v.battery, charging: v.charging, source: 'steelseries' }); conn.close(); break; } }
      } catch (e) { errors.push('SteelSeries: ' + e.message); }
      conn.close();
    }
  }
  return out;
}

// ============================ まとめ ============================
let HIDLib = null, loadError = '';
function loadHID() {
  if (HIDLib || loadError) return HIDLib;
  try { HIDLib = require('node-hid'); } catch (e) { loadError = String(e && e.message || e); }
  return HIDLib;
}

async function scanVendors(HIDOverride) {
  const errors = [];
  const HID = HIDOverride || loadHID();
  if (!HID) return { list: [], errors: ['node-hid を読み込めません: ' + loadError], all: [] };
  let all = [];
  try { all = HID.devices(); } catch (e) { return { list: [], errors: ['HID列挙に失敗: ' + e.message], all: [] }; }
  const list = [];
  for (const fn of [scanLogitech, scanRazer, scanSteel]) {
    try { list.push(...await fn(HID, all, errors)); } catch (e) { errors.push(fn.name + ': ' + e.message); }
  }
  return { list, errors, all };
}

function describeHid(all) {
  const hex = (n) => ('0000' + (n >>> 0).toString(16)).slice(-4);
  return all.filter((d) => [VID.LOGI, VID.RAZER, VID.STEEL].includes(d.vendorId))
    .map((d) => `${hex(d.vendorId)}:${hex(d.productId)} usage=${hex(d.usagePage)}/${hex(d.usage)} if=${d.interface} ${d.product || ''}`);
}

module.exports = { scanVendors, describeHid, razerReport, voltToPercent };
