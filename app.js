'use strict';
/* RT Driver Log - phone app. Works offline after the first open. */

// >>> Paste your Apps Script Web app URL between the quotes (ends in /exec) <<<
const API_URL = 'https://script.google.com/macros/s/AKfycbwoEUsdqYZzHhm_5_cguwUVL-gEs5FbXAbB5M89FZen7hGpNx7-jhuGeUvyWfk5hd_S/exec';

const $ = id => document.getElementById(id);
const store = {
  get(k, d) { try { const v = localStorage.getItem(k); return v ? JSON.parse(v) : d; } catch (e) { return d; } },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) {} }
};
const queue = () => store.get('rt_queue', []);
const setQueue = q => store.set('rt_queue', q);
const getOpen = () => store.get('rt_open', {});
const setOpen = o => store.set('rt_open', o);

let cfg = store.get('rt_cfg', null);
let sel = {};
let padMode = 'driver';
let syncing = false;
let doneTimer = null;
let adminPin = '', adminRows = [];

/* ---------- small helpers ---------- */
function show(id) {
  document.querySelectorAll('main > section').forEach(s => s.classList.add('hidden'));
  $(id).classList.remove('hidden');
  window.scrollTo(0, 0);
}
function busy(on, msg) { $('busy').textContent = msg || ''; $('busy').classList.toggle('hidden', !on); }
const pad2 = n => ('0' + n).slice(-2);
const fmtTime = ts => { const d = new Date(ts); return pad2(d.getHours()) + ':' + pad2(d.getMinutes()); };
const fmtDate = ts => new Date(ts).toLocaleDateString('en-ZA', { weekday: 'short', day: 'numeric', month: 'short' });
const sameDay = (a, b) => new Date(a).toDateString() === new Date(b).toDateString();
const newId = p => p + '-' + (crypto.randomUUID ? crypto.randomUUID().replace(/-/g, '').slice(0, 12)
  : Date.now().toString(36) + Math.random().toString(36).slice(2, 8));
const otherLabel = o => 'Other: ' + o.trim().replace(/\s+/g, ' ').slice(0, 40);

async function api(body, ms) {
  if (!/^https:\/\//.test(API_URL)) throw new Error('not-configured');
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), ms || 10000);
  try {
    const r = await fetch(API_URL, { method: 'POST', body: JSON.stringify(body), signal: ctl.signal });
    const j = await r.json();
    if (j.error) { const e = new Error(j.error); e.server = true; throw e; }
    return j;
  } finally { clearTimeout(t); }
}

async function sha(s) {
  try {
    const b = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s));
    return Array.from(new Uint8Array(b)).map(x => x.toString(16).padStart(2, '0')).join('');
  } catch (e) { return null; }
}

function getLoc(ms) {
  return new Promise(res => {
    if (!navigator.geolocation) return res(null);
    let done = false;
    const fin = v => { if (!done) { done = true; clearTimeout(t); res(v); } };
    const t = setTimeout(() => fin(null), ms);
    navigator.geolocation.getCurrentPosition(
      p => fin({ lat: p.coords.latitude, lng: p.coords.longitude, acc: Math.round(p.coords.accuracy) }),
      () => fin(null),
      { enableHighAccuracy: true, timeout: ms - 500, maximumAge: 60000 });
  });
}

/* ---------- banners ---------- */
function renderBanners() {
  $('b-offline').classList.toggle('hidden', navigator.onLine);
  const n = queue().length;
  $('b-pending').textContent = n + (n === 1 ? ' tap' : ' taps') + ' saved on this phone, waiting to sync.';
  $('b-pending').classList.toggle('hidden', n === 0);
  const box = $('b-notices'); box.textContent = '';
  store.get('rt_notices', []).forEach((m, i) => {
    const d = document.createElement('div'); d.className = 'banner b-err';
    d.textContent = m + ' ';
    const x = document.createElement('button'); x.className = 'link'; x.style.padding = '0'; x.textContent = 'OK';
    x.onclick = () => { const a = store.get('rt_notices', []); a.splice(i, 1); store.set('rt_notices', a); renderBanners(); };
    d.appendChild(x); box.appendChild(d);
  });
}
function clockCheck(serverTime) {
  if (!serverTime) return;
  const diff = Math.round((Date.now() - serverTime) / 60000);
  const b = $('b-clock');
  if (Math.abs(diff) >= 5) {
    b.textContent = 'This phone\'s clock is ' + Math.abs(diff) + ' min ' + (diff > 0 ? 'fast' : 'slow') + '. Set the time to automatic in phone settings.';
    b.classList.remove('hidden');
  } else b.classList.add('hidden');
}

/* ---------- start up ---------- */
async function boot() {
  renderBanners();
  try {
    const c = await api({ action: 'config' }, 8000);
    cfg = { drivers: c.drivers, vehicles: c.vehicles };
    store.set('rt_cfg', cfg);
    clockCheck(c.serverTime);
  } catch (e) { /* offline: use the saved list */ }
  if (!cfg || !cfg.drivers || !cfg.drivers.length) return show('s-setup');
  goHome();
  trySync();
}

function goHome() {
  clearTimeout(doneTimer);
  sel = {};
  const g = $('drivers'); g.textContent = '';
  cfg.drivers.forEach(name => {
    const b = document.createElement('button'); b.className = 'choice'; b.textContent = name;
    b.onclick = () => pickDriver(name); g.appendChild(b);
  });
  renderBanners();
  show('s-home');
}

/* ---------- PIN pad ---------- */
function buildPad() {
  const p = $('pad');
  ['1', '2', '3', '4', '5', '6', '7', '8', '9', 'Clear', '0', 'Del'].forEach(k => {
    const b = document.createElement('button'); b.textContent = k;
    if (k.length > 1) b.className = 'k';
    b.onclick = () => padKey(k); p.appendChild(b);
  });
}
function resetPin() { sel.pin = ''; drawDots(); }
function drawDots() { $('dots').querySelectorAll('span').forEach((s, i) => s.classList.toggle('f', i < (sel.pin || '').length)); }
function padKey(k) {
  $('pin-err').textContent = '';
  if (k === 'Clear') sel.pin = '';
  else if (k === 'Del') sel.pin = (sel.pin || '').slice(0, -1);
  else if ((sel.pin || '').length < 4) sel.pin = (sel.pin || '') + k;
  drawDots();
  if (sel.pin.length === 4) setTimeout(padMode === 'admin' ? adminLogin : driverLogin, 120);
}
function pickDriver(name) {
  padMode = 'driver';
  sel = { name: name, pin: '' };
  const isOther = name.toLowerCase() === 'other';
  $('pin-title').textContent = isOther ? 'Other driver: name and PIN' : name + ', enter your PIN';
  $('other-name').value = '';
  $('other-name').classList.toggle('hidden', !isOther);
  $('pin-err').textContent = '';
  resetPin();
  show('s-pin');
}

async function driverLogin() {
  const name = sel.name;
  const isOther = name.toLowerCase() === 'other';
  const other = isOther ? $('other-name').value.trim() : '';
  if (isOther && other.length < 2) { $('pin-err').textContent = 'Type your name first.'; return resetPin(); }
  sel.other = other;
  sel.driver = isOther ? otherLabel(other) : name;
  const hashKey = await sha(name + '|' + sel.pin);
  busy(true, 'Checking PIN…');
  try {
    const r = await api({ action: 'login', name: name, pin: sel.pin, otherName: other }, 8000);
    sel.verified = true;
    const h = store.get('rt_pins', {}); h[name] = hashKey; store.set('rt_pins', h);
    clockCheck(r.serverTime);
    // Trust the sheet, unless this phone still has unsynced taps for this driver
    if (!queue().some(e => e.driver === sel.driver)) {
      const o = getOpen();
      if (r.open) o[sel.driver] = { vehicle: r.open.vehicle, ts: r.open.ts }; else delete o[sel.driver];
      setOpen(o);
    }
  } catch (e) {
    if (e.server) { busy(false); $('pin-err').textContent = e.message; return resetPin(); }
    const saved = store.get('rt_pins', {})[name];
    if (saved && hashKey && saved !== hashKey) { busy(false); $('pin-err').textContent = 'Wrong PIN.'; return resetPin(); }
    sel.verified = !!saved;
  }
  busy(false);
  tripScreen();
}

/* ---------- trip ---------- */
function tripScreen() {
  $('trip-err').textContent = '';
  $('hello').textContent = 'Hi ' + (sel.other || sel.name);
  $('unverified').classList.toggle('hidden', !!sel.verified);
  const o = getOpen()[sel.driver];
  $('open-box').classList.toggle('hidden', !o);
  $('new-box').classList.toggle('hidden', !!o);
  if (o) {
    $('open-msg').textContent = 'Still driving? You tapped IN on the ' + o.vehicle + ' at ' + fmtTime(o.ts) +
      (sameDay(o.ts, Date.now()) ? '' : ' on ' + fmtDate(o.ts)) + '. Tap OUT when you stop.';
    $('earlier').value = '';
  } else {
    sel.vehicle = null;
    $('btn-in').disabled = true;
    const g = $('vehicles'); g.textContent = '';
    cfg.vehicles.forEach(v => {
      const b = document.createElement('button'); b.className = 'choice'; b.textContent = v;
      b.onclick = () => { sel.vehicle = v; g.querySelectorAll('button').forEach(x => x.classList.toggle('on', x === b)); $('btn-in').disabled = false; };
      g.appendChild(b);
    });
  }
  show('s-trip');
}

async function tap(type, manualHHmm) {
  const o = getOpen()[sel.driver];
  let ts = Date.now();
  if (manualHHmm) {
    if (!o) return;
    const [h, m] = manualHHmm.split(':').map(Number);
    const d = new Date(o.ts); d.setHours(h, m, 0, 0); ts = d.getTime();
    if (ts <= o.ts) { $('trip-err').textContent = 'Stop time must be after ' + fmtTime(o.ts) + '.'; return; }
    if (ts > Date.now()) { $('trip-err').textContent = 'Stop time can\'t be in the future.'; return; }
  }
  busy(true, manualHHmm ? 'Saving…' : 'Saving… getting location');
  const loc = manualHHmm ? null : await getLoc(12000);
  const ev = {
    id: newId(type === 'IN' ? 'T' : 'O'), type: type, name: sel.name, otherName: sel.other || '', pin: sel.pin,
    driver: sel.driver, vehicle: type === 'IN' ? sel.vehicle : (o ? o.vehicle : ''), ts: ts, manual: !!manualHHmm, loc: loc
  };
  const q = queue(); q.push(ev); setQueue(q);
  const open = getOpen();
  if (type === 'IN') open[sel.driver] = { vehicle: ev.vehicle, ts: ts }; else delete open[sel.driver];
  setOpen(open);

  busy(true, 'Syncing…');
  const res = await trySync();
  busy(false);

  const r = res[ev.id];
  const ok = !r || r.status !== 'rejected';
  $('done-icon').textContent = ok ? (type === 'IN' ? '🚗' : '✅') : '⚠️';
  $('done-msg').textContent = ok
    ? (type === 'IN' ? 'IN at ' + fmtTime(ts) : 'OUT at ' + fmtTime(ts))
    : 'Not saved';
  $('done-sub').textContent = ok
    ? (ev.vehicle ? ev.vehicle + ' · ' : '') + (sel.other || sel.name) + (manualHHmm ? '' : (loc ? ' · location saved' : ' · location not available'))
    : r.message;
  const s = $('done-sync');
  if (!ok) { s.className = 'banner b-err'; s.textContent = 'Check your PIN and try again, or tell Taurean.'; }
  else if (r && (r.status === 'ok' || r.status === 'duplicate')) { s.className = 'banner b-ok'; s.textContent = 'Synced to the office sheet.'; }
  else { s.className = 'banner b-off'; s.textContent = 'Saved on this phone. It will sync when you have data or Wi-Fi.'; }
  show('s-done');
  doneTimer = setTimeout(goHome, 7000);
}

/* ---------- sync ---------- */
async function trySync() {
  renderBanners();
  const sent = queue();
  if (syncing || !sent.length) return {};
  syncing = true;
  const res = {};
  try {
    const r = await api({ action: 'sync', events: sent }, 25000);
    clockCheck(r.serverTime);
    (r.results || []).forEach(x => { res[x.id] = x; });
    const keep = [], notes = store.get('rt_notices', []);
    queue().forEach(ev => {
      const x = res[ev.id];
      if (!x || x.status === 'retry') return keep.push(ev);
      if (x.status === 'rejected') {
        notes.push('Not saved: ' + (ev.otherName || ev.name) + ' ' + ev.type + ' at ' + fmtTime(ev.ts) + ' ' + fmtDate(ev.ts) + '. ' + x.message);
        if (ev.type === 'IN') {
          const o = getOpen();
          if (o[ev.driver] && o[ev.driver].ts === ev.ts) { delete o[ev.driver]; setOpen(o); }
        }
      }
    });
    setQueue(keep);
    store.set('rt_notices', notes.slice(-10));
  } catch (e) { /* offline or server busy: keep everything for next time */ }
  syncing = false;
  renderBanners();
  return res;
}

/* ---------- admin ---------- */
function startAdmin() {
  padMode = 'admin';
  sel = { pin: '' };
  $('pin-title').textContent = 'Admin PIN';
  $('other-name').classList.add('hidden');
  $('pin-err').textContent = '';
  resetPin();
  show('s-pin');
}
function thisMonth() { const d = new Date(); return d.getFullYear() + '-' + pad2(d.getMonth() + 1); }

async function adminLogin() {
  const pin = sel.pin;
  busy(true, 'Loading…');
  try {
    const m = thisMonth();
    const r = await api({ action: 'adminMonth', pin: pin, month: m }, 20000);
    adminPin = pin; adminRows = r.rows || [];
    $('month').value = m;
    busy(false);
    renderAdmin();
    show('s-admin');
  } catch (e) {
    busy(false);
    $('pin-err').textContent = e.server ? e.message : 'Admin needs data or Wi-Fi.';
    resetPin();
  }
}
async function loadMonth() {
  busy(true, 'Loading…');
  try {
    const r = await api({ action: 'adminMonth', pin: adminPin, month: $('month').value }, 20000);
    adminRows = r.rows || [];
    renderAdmin();
  } catch (e) { alertBanner(e.server ? e.message : 'No connection.'); }
  busy(false);
}
function alertBanner(m) { const n = store.get('rt_notices', []); n.push(m); store.set('rt_notices', n); renderBanners(); }

const mins = s => { const m = /^(\d+):(\d{2})$/.exec(s || ''); return m ? (+m[1]) * 60 + (+m[2]) : 0; };
const hm = n => Math.floor(n / 60) + ':' + pad2(n % 60);
const isFlag = r => r.timeOut === 'STILL OPEN' || /CHECK|offline|Forgot/i.test(r.notes);

function filtered() { const f = $('f-driver').value; return adminRows.filter(r => !f || r.driver === f); }

function renderAdmin() {
  const fd = $('f-driver'), cur = fd.value;
  fd.textContent = '';
  const all = document.createElement('option'); all.value = ''; all.textContent = 'All drivers'; fd.appendChild(all);
  [...new Set(adminRows.map(r => r.driver))].sort().forEach(d => {
    const o = document.createElement('option'); o.value = d; o.textContent = d; fd.appendChild(o);
  });
  fd.value = [...fd.options].some(o => o.value === cur) ? cur : '';

  const rows = filtered();
  const by = {};
  rows.forEach(r => { by[r.driver] = by[r.driver] || { trips: 0, min: 0, flags: 0 }; by[r.driver].trips++; by[r.driver].min += mins(r.duration); if (isFlag(r)) by[r.driver].flags++; });
  const sum = $('sum'); sum.textContent = '';
  Object.keys(by).sort().forEach(d => {
    const x = document.createElement('div');
    const b = document.createElement('b'); b.textContent = d; x.appendChild(b);
    x.appendChild(document.createTextNode(by[d].trips + ' trips · ' + hm(by[d].min) + ' driving' + (by[d].flags ? ' · ' + by[d].flags + ' to check' : '')));
    sum.appendChild(x);
  });
  if (!rows.length) { const x = document.createElement('div'); x.textContent = 'No trips for this month.'; sum.appendChild(x); }

  const tb = $('tbody'); tb.textContent = '';
  rows.forEach(r => {
    const tr = document.createElement('tr'); if (isFlag(r)) tr.className = 'flag';
    [r.day + ' ' + r.date.slice(8), r.driver, r.vehicle, r.timeIn, r.timeOut, r.duration, r.notes].forEach(v => {
      const td = document.createElement('td'); td.textContent = v; tr.appendChild(td);
    });
    tb.appendChild(tr);
  });
}

function loadXLSX() {
  return new Promise((res, rej) => {
    if (window.XLSX) return res();
    const s = document.createElement('script');
    s.src = 'https://cdn.jsdelivr.net/npm/xlsx@0.18.5/dist/xlsx.full.min.js';
    s.onload = res; s.onerror = () => rej(new Error('Could not load the Excel tool. Check your connection.'));
    document.head.appendChild(s);
  });
}
async function downloadXlsx() {
  const rows = filtered();
  if (!rows.length) return alertBanner('Nothing to download for this month.');
  busy(true, 'Building Excel…');
  try {
    await loadXLSX();
    const data = rows.map(r => ({
      Date: r.date, Day: r.day, Driver: r.driver, Vehicle: r.vehicle, 'Time In': r.timeIn, 'Time Out': r.timeOut,
      'Duration (h:mm)': r.duration, 'In Location': r.inLoc, 'Out Location': r.outLoc, Notes: r.notes
    }));
    const ws = XLSX.utils.json_to_sheet(data);
    ws['!cols'] = [12, 6, 18, 14, 8, 12, 10, 40, 40, 60].map(w => ({ wch: w }));
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, 'Trips');
    const by = {};
    rows.forEach(r => { by[r.driver] = by[r.driver] || { Trips: 0, m: 0, Check: 0 }; by[r.driver].Trips++; by[r.driver].m += mins(r.duration); if (isFlag(r)) by[r.driver].Check++; });
    XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(Object.keys(by).sort().map(d => ({
      Driver: d, Trips: by[d].Trips, 'Total driving (h:mm)': hm(by[d].m), 'Trips to check': by[d].Check
    }))), 'Summary');
    const f = $('f-driver').value;
    XLSX.writeFile(wb, 'RT Driver Log ' + $('month').value + (f ? ' ' + f.replace(/[^A-Za-z0-9 ]/g, '') : '') + '.xlsx');
  } catch (e) { alertBanner(e.message); }
  busy(false);
}

/* ---------- wire up ---------- */
buildPad();
$('btn-in').onclick = () => { if (sel.vehicle) tap('IN'); };
$('btn-out').onclick = () => tap('OUT');
$('btn-earlier').onclick = () => { const v = $('earlier').value; if (!v) { $('trip-err').textContent = 'Pick the time you stopped.'; return; } tap('OUT', v); };
$('btn-other-out').onclick = () => {
  if (!confirmBox()) return;
  // Trip was started on another phone: send an OUT; the sheet matches it to the open trip
  const o = getOpen(); o[sel.driver] = { vehicle: '', ts: 0 }; setOpen(o); tap('OUT');
};
function confirmBox() { return window.confirm('Tap OUT for the trip you started on another phone?'); }
$('btn-load').onclick = loadMonth;
$('f-driver').onchange = renderAdmin;
$('btn-xlsx').onclick = downloadXlsx;
window.addEventListener('online', () => { renderBanners(); trySync(); });
window.addEventListener('offline', renderBanners);
document.addEventListener('visibilitychange', () => { if (!document.hidden) trySync(); });
setInterval(trySync, 60000);
setInterval(() => { $('clock').textContent = fmtTime(Date.now()); }, 1000);
$('clock').textContent = fmtTime(Date.now());
if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
boot();
