'use strict';
/* RT Driver Log - phone app. Works offline after the first open. */

// Each business has its own Google Sheet back end. Its ID comes in the link (?b=...).
// Links without ?b= belong to RT Products & Projects (the original set-up).
const DEFAULT_B = 'AKfycbwoEUsdqYZzHhm_5_cguwUVL-gEs5FbXAbB5M89FZen7hGpNx7-jhuGeUvyWfk5hd_S';
const params = new URLSearchParams(location.search);
const urlB = (params.get('b') || '').replace(/[^A-Za-z0-9_-]/g, '');
try { if (urlB) localStorage.setItem('rt_b', JSON.stringify(urlB)); } catch (e) {}
// A link with a driver code but no ?b= is an original RT link. Only a bare open (no code) falls back to the last business used.
const B = urlB || (params.get('k') ? DEFAULT_B : (() => { try { return JSON.parse(localStorage.getItem('rt_b')) || DEFAULT_B; } catch (e) { return DEFAULT_B; } })());
const API_URL = 'https://script.google.com/macros/s/' + B + '/exec';
const NS = B === DEFAULT_B ? '' : B.slice(0, 12) + ':';   // keeps each business's data on the phone separate

const $ = id => document.getElementById(id);
const store = {
  get(k, d) { try { const v = localStorage.getItem(NS + k); return v ? JSON.parse(v) : d; } catch (e) { return d; } },
  set(k, v) { try { localStorage.setItem(NS + k, JSON.stringify(v)); } catch (e) {} }
};
const queue = () => store.get('rt_queue', []);
const setQueue = q => store.set('rt_queue', q);
const getOpen = () => store.get('rt_open', {});
const setOpen = o => store.set('rt_open', o);

// The driver's secret code comes from his personal link (?k=...). Remember it for this phone.
const urlKey = params.get('k');
const urlV = params.get('v');
const urlF = params.get('f');
if (urlKey) { store.set('rt_key', urlKey); store.set('rt_mode', 'link'); }
if (urlV) { store.set('rt_vkey', urlV); store.set('rt_mode', 'phone'); }
if (urlF) { store.set('rt_fkey', urlF); store.set('rt_mode', 'fleet'); }
// One shared link (?f=...) for every driver: name + PIN, then pick the vehicle
const FKEY = urlF || (!urlKey && !urlV && store.get('rt_mode', '') === 'fleet' ? store.get('rt_fkey', '') : '');
// A vehicle phone (?v=...) stays in one vehicle; drivers pick their name and enter a PIN on it
const VKEY = FKEY ? '' : (urlV || (!urlKey && store.get('rt_mode', '') === 'phone' ? store.get('rt_vkey', '') : ''));
const SHARED = VKEY || FKEY;            // a phone where drivers sign in by name + PIN
const KEY = SHARED ? '' : (urlKey || store.get('rt_key', ''));
let PH = SHARED ? store.get('rt_phone_' + SHARED, null) : null;   // { vehicle ('' when shared), drivers, vehicles }
let me = store.get('rt_me_' + KEY, null);   // { driver, vehicles }
let sel = {};
let pin = '';
let padMode = 'admin';
const curKey = () => SHARED ? 'p:' + sel.name : KEY;        // whose trip this is, on this phone
const curDriver = () => SHARED ? sel.name : me.driver;
let syncing = false;
let doneTimer = null;
let adminPin = '', adminRows = [], adminDrivers = [], adminOpened = false, adminPinMode = false, adminFleetLink = '';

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
function setBiz(name) {
  if (name === undefined) return;
  store.set('rt_biz', name || '');
  $('biz').textContent = (name ? name + ' · ' : '') + 'Driver Log';
}
setBiz(store.get('rt_biz', B === DEFAULT_B ? 'RT' : ''));
function noLink(title, msg) {
  $('nolink-title').textContent = title;
  $('nolink-msg').textContent = msg;
  show('s-nolink');
}
async function boot() {
  renderBanners();
  if (params.has('admin') && !adminOpened) { adminOpened = true; return startAdmin(); }
  if (SHARED) return bootPhone();
  if (!KEY) return noLink('Open your personal link', 'This app only works from the personal link your boss sent you on WhatsApp. Open that link, then add it to your home screen.');
  busy(true, 'Loading…');
  try {
    const r = await api({ action: 'me', key: KEY }, 8000);
    me = { driver: r.driver, vehicles: r.vehicles };
    setBiz(r.biz);
    store.set('rt_me_' + KEY, me);
    clockCheck(r.serverTime);
    // Trust the sheet, unless this phone still has unsynced taps
    if (!queue().some(e => e.key === KEY)) {
      const o = getOpen();
      if (r.open) o[KEY] = { vehicle: r.open.vehicle, ts: r.open.ts }; else delete o[KEY];
      setOpen(o);
    }
  } catch (e) {
    if (e.server) {
      busy(false);
      store.set('rt_me_' + KEY, null); me = null;
      return noLink('Link not active', e.message);
    }
    // offline: use what this phone remembers
  }
  busy(false);
  if (!me) return noLink('No signal', 'Open the app once with data or Wi-Fi to set it up on this phone.');
  goHome();
  trySync();
}

async function bootPhone() {
  busy(true, 'Loading…');
  try {
    const r = await api(VKEY ? { action: 'phone', vkey: VKEY } : { action: 'fleet', fcode: FKEY }, 8000);
    PH = { vehicle: r.vehicle || '', drivers: r.drivers, vehicles: r.vehicles || [] };
    store.set('rt_phone_' + SHARED, PH);
    setBiz(r.biz);
    clockCheck(r.serverTime);
    if (!queue().length) {   // trust the sheet for who is driving this vehicle, unless taps are waiting
      const o = getOpen();
      if (VKEY) {
        Object.keys(o).forEach(k => { if (k.indexOf('p:') === 0 && o[k].vehicle === r.vehicle) delete o[k]; });
        if (r.open) o['p:' + r.open.driver] = { vehicle: r.vehicle, ts: r.open.ts };
      } else {
        Object.keys(o).forEach(k => { if (k.indexOf('p:') === 0) delete o[k]; });
        (r.open || []).forEach(t => { o['p:' + t.driver] = { vehicle: t.vehicle, ts: t.ts }; });
      }
      setOpen(o);
    }
  } catch (e) {
    if (e.server) { busy(false); store.set('rt_phone_' + SHARED, null); PH = null; return noLink('Link not active', e.message); }
  }
  busy(false);
  if (!PH) return noLink('No signal', 'Open the app once with data or Wi-Fi to set it up on this phone.');
  phoneScreen();
  trySync();
}
function phoneScreen() {
  sel = {}; pin = '';
  $('ph-in').textContent = PH.vehicle ? 'This phone is in' : '';
  $('ph-vehicle').textContent = PH.vehicle || 'Trip log';
  const o = getOpen();
  const openKeys = Object.keys(o).filter(k => k.indexOf('p:') === 0 && (!PH.vehicle || o[k].vehicle === PH.vehicle));
  const drivingNames = openKeys.map(k => k.slice(2));
  const driving = PH.vehicle ? (drivingNames[0] || '') : '';
  $('ph-open').textContent = openKeys.map(k => k.slice(2) + ' is driving' + (PH.vehicle ? '' : ' the ' + o[k].vehicle) + ' since ' + fmtTime(o[k].ts) +
    (sameDay(o[k].ts, Date.now()) ? '' : ' on ' + fmtDate(o[k].ts)) + '.').join(' ') + (openKeys.length ? ' Tap your name to end your trip.' : '');
  $('ph-open').classList.toggle('hidden', !openKeys.length);
  const g = $('ph-drivers'); g.textContent = '';
  if (!PH.drivers.length) g.appendChild(el('p', 'muted', 'No drivers set up yet. Ask your boss to add drivers with a PIN.'));
  PH.drivers.forEach(n => {
    const b = el('button', 'choice' + (drivingNames.indexOf(n) >= 0 ? ' on' : ''), n);
    b.onclick = () => { sel = { name: n }; padMode = 'driver'; $('pin-title').textContent = n + ', enter your PIN'; $('pin-err').textContent = ''; resetPin(); show('s-pin'); };
    g.appendChild(b);
  });
  renderBanners();
  show('s-phone');
}
async function phoneLogin() {
  sel.pin = pin;
  const hashKey = await sha(sel.name + '|' + pin);
  busy(true, 'Checking PIN…');
  try {
    const r = await api(Object.assign({ action: 'pinCheck', name: sel.name, pin: pin }, VKEY ? { vkey: VKEY } : { fcode: FKEY }), 8000);
    sel.verified = true;
    const h = store.get('rt_pins', {}); h[sel.name] = hashKey; store.set('rt_pins', h);
    clockCheck(r.serverTime);
    if (!queue().some(e => e.okey === 'p:' + sel.name)) {
      const o = getOpen();
      if (r.open) o['p:' + sel.name] = { vehicle: r.open.vehicle, ts: r.open.ts }; else delete o['p:' + sel.name];
      setOpen(o);
    }
  } catch (e) {
    if (e.server) { busy(false); $('pin-err').textContent = e.message; return resetPin(); }
    const saved = store.get('rt_pins', {})[sel.name];
    if (saved && hashKey && saved !== hashKey) { busy(false); $('pin-err').textContent = 'Wrong PIN.'; return resetPin(); }
    sel.verified = !!saved;
  }
  busy(false);
  tripScreen();
}
async function sha(t) {
  try {
    const b = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(t));
    return Array.from(new Uint8Array(b)).map(x => x.toString(16).padStart(2, '0')).join('');
  } catch (e) { return null; }
}

function goHome() {
  clearTimeout(doneTimer);
  if (SHARED) { if (!PH) return bootPhone(); return phoneScreen(); }
  if (!me) { if (!KEY) return noLink('Driver Log', 'Drivers: open your personal link. Owner: use Admin below.'); return boot(); }
  tripScreen();
}

/* ---------- admin PIN pad ---------- */
function buildPad() {
  const p = $('pad');
  ['1', '2', '3', '4', '5', '6', '7', '8', '9', 'Clear', '0', 'Del'].forEach(k => {
    const b = document.createElement('button'); b.textContent = k;
    if (k.length > 1) b.className = 'k';
    b.onclick = () => padKey(k); p.appendChild(b);
  });
}
function resetPin() { pin = ''; drawDots(); }
function drawDots() { $('dots').querySelectorAll('span').forEach((s, i) => s.classList.toggle('f', i < pin.length)); }
function padKey(k) {
  $('pin-err').textContent = '';
  if (k === 'Clear') pin = '';
  else if (k === 'Del') pin = pin.slice(0, -1);
  else if (pin.length < 4) pin += k;
  drawDots();
  if (pin.length === 4) setTimeout(padMode === 'driver' ? phoneLogin : adminLogin, 120);
}

/* ---------- trip ---------- */
function tripScreen() {
  $('trip-err').textContent = '';
  $('hello').textContent = 'Hi ' + curDriver();
  renderBanners();
  const o = getOpen()[curKey()];
  $('unverified').classList.toggle('hidden', !SHARED || !!sel.verified);
  $('btn-other-out').classList.toggle('hidden', !!SHARED);
  $('open-box').classList.toggle('hidden', !o);
  $('new-box').classList.toggle('hidden', !!o);
  if (o) {
    $('open-msg').textContent = 'Still driving? You tapped IN on the ' + o.vehicle + ' at ' + fmtTime(o.ts) +
      (sameDay(o.ts, Date.now()) ? '' : ' on ' + fmtDate(o.ts)) + '. Tap OUT when you stop.';
    $('earlier').value = '';
  } else if (VKEY && PH.vehicle) {
    // vehicle phone: the vehicle is fixed
    sel.vehicle = PH.vehicle;
    $('btn-in').disabled = false;
    const g = $('vehicles'); g.textContent = '';
    g.appendChild(el('div', 'choice on', PH.vehicle));
    const all = getOpen();
    const other = Object.keys(all).find(k => k.indexOf('p:') === 0 && k !== curKey() && all[k].vehicle === PH.vehicle);
    if (other) g.appendChild(el('p', 'warn', other.slice(2) + ' never tapped OUT of this vehicle. If you tap IN, his trip is closed and flagged for your boss.'));
  } else {
    sel.vehicle = null;
    $('btn-in').disabled = true;
    const g = $('vehicles'); g.textContent = '';
    const vlist = SHARED ? PH.vehicles : me.vehicles;
    if (!vlist.length) g.appendChild(el('p', 'muted', 'No vehicles set up yet. Ask your boss to add them.'));
    vlist.forEach(v => {
      const b = document.createElement('button'); b.className = 'choice'; b.textContent = v;
      b.onclick = () => { sel.vehicle = v; g.querySelectorAll('button').forEach(x => x.classList.toggle('on', x === b)); $('btn-in').disabled = false; };
      g.appendChild(b);
    });
  }
  show('s-trip');
}

async function tap(type, manualHHmm) {
  const o = getOpen()[curKey()];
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
    id: newId(type === 'IN' ? 'T' : 'O'), type: type, driver: curDriver(), okey: curKey(),
    vehicle: type === 'IN' ? sel.vehicle : (o ? o.vehicle : ''), ts: ts, manual: !!manualHHmm, loc: loc
  };
  if (SHARED) { if (VKEY) ev.vkey = VKEY; else ev.fcode = FKEY; ev.name = sel.name; ev.pin = sel.pin; } else ev.key = KEY;
  const q = queue(); q.push(ev); setQueue(q);
  const open = getOpen();
  if (type === 'IN') {
    // on a vehicle phone, a new IN also ends whoever was still "driving" this vehicle
    if (SHARED) Object.keys(open).forEach(k => { if (k.indexOf('p:') === 0 && open[k].vehicle === ev.vehicle) delete open[k]; });
    open[curKey()] = { vehicle: ev.vehicle, ts: ts };
  } else delete open[curKey()];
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
    ? (ev.vehicle ? ev.vehicle + ' · ' : '') + curDriver() + (manualHHmm ? '' : (loc ? ' · location saved' : ' · location not available'))
    : r.message;
  const s = $('done-sync');
  if (!ok) { s.className = 'banner b-err'; s.textContent = 'Tell your boss.'; }
  else if (r && (r.status === 'ok' || r.status === 'duplicate')) { s.className = 'banner b-ok'; s.textContent = 'Synced to the office sheet.'; }
  else { s.className = 'banner b-off'; s.textContent = 'Saved on this phone. It will sync when you have data or Wi-Fi.'; }
  show('s-done');
  doneTimer = setTimeout(goHome, SHARED ? 5000 : 7000);
  if (SHARED) { sel.pin = ''; pin = ''; }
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
        notes.push('Not saved: ' + ev.driver + ' ' + ev.type + ' at ' + fmtTime(ev.ts) + ' ' + fmtDate(ev.ts) + '. ' + x.message);
        if (ev.type === 'IN') {
          const o = getOpen();
          const k = ev.okey || ev.key;
          if (o[k] && o[k].ts === ev.ts) { delete o[k]; setOpen(o); }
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
  clearTimeout(doneTimer);
  padMode = 'admin';
  $('pin-title').textContent = 'Admin PIN';
  $('pin-err').textContent = '';
  resetPin();
  show('s-pin');
}
function thisMonth() { const d = new Date(); return d.getFullYear() + '-' + pad2(d.getMonth() + 1); }

async function adminLogin() {
  busy(true, 'Loading…');
  try {
    const m = thisMonth();
    const r = await api({ action: 'adminMonth', pin: pin, month: m }, 20000);
    adminPin = pin; adminRows = r.rows || [];
    setBiz(r.biz);
    $('month').value = m;
    busy(false);
    renderAdmin();
    adminTab('trips');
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
/* ---------- admin: drivers ---------- */
function adminTab(t) {
  ['trips', 'drivers', 'vehicles'].forEach(x => {
    $('adm-' + x).classList.toggle('hidden', t !== x);
    $('tab-' + x).classList.toggle('on', t === x);
  });
  if (t === 'drivers') driverAction({ action: 'adminDrivers' });
  if (t === 'vehicles') vehicleAction({ action: 'adminVehicles' });
}
async function vehicleAction(body, msg) {
  $('veh-err').textContent = '';
  busy(true, msg || 'Loading vehicles…');
  try {
    const r = await api(Object.assign({ pin: adminPin }, body), 25000);
    if (r.pinMode !== undefined) adminPinMode = !!r.pinMode;
    renderVehicles(r.vehicles || []);
    if (body.action === 'adminAddVehicle') $('veh-new').value = '';
  } catch (e) { $('veh-err').textContent = e.server ? e.message : 'Needs data or Wi-Fi.'; }
  busy(false);
}
function renderVehicles(list) {
  const box = $('veh-list'); box.textContent = '';
  if (!list.length) box.appendChild(el('p', 'muted', 'No vehicles yet. Add your first one below.'));
  list.forEach(v => {
    const card = el('div', 'drv' + (v.active ? ' on' : ''));
    const name = el('input', 'text'); name.value = v.name; name.maxLength = 30; card.appendChild(name);
    const lab = el('label', 'tog'); const cb = el('input'); cb.type = 'checkbox'; cb.checked = v.active;
    lab.appendChild(cb); lab.appendChild(document.createTextNode(' In use (drivers can pick it)')); card.appendChild(lab);
    const row = el('div', 'btns');
    const save = el('button', 'mid', 'Save');
    save.onclick = () => vehicleAction({ action: 'adminSaveVehicle', row: v.row, name: name.value, active: cb.checked }, 'Saving…');
    row.appendChild(save);
    if (v.link) {
      const wa = el('a', 'mid wa', 'Send phone link');
      wa.href = 'https://wa.me/?text=' + encodeURIComponent('Open this link on the ' + v.name + ' phone only, then tap the menu and choose "Add to Home screen":\n' + v.link);
      wa.target = '_blank'; wa.rel = 'noopener'; row.appendChild(wa);
      const cp = el('button', 'mid light', 'Copy link');
      cp.onclick = () => { (navigator.clipboard ? navigator.clipboard.writeText(v.link) : Promise.reject()).then(() => { cp.textContent = 'Copied ✓'; }, () => { window.prompt('Copy this link:', v.link); }); };
      row.appendChild(cp);
    }
    card.appendChild(row);
    if (v.link) {
      const nl = el('button', 'link', 'New phone link for ' + v.name + ' (old one stops working)');
      nl.onclick = () => { if (window.confirm('Make a new phone link for ' + v.name + '? The old link stops working straight away.')) vehicleAction({ action: 'adminNewPhoneLink', row: v.row }, 'Making new link…'); };
      card.appendChild(nl);
    }
    box.appendChild(card);
  });
}
async function driverAction(body, msg) {
  $('drv-err').textContent = '';
  busy(true, msg || 'Loading drivers…');
  try {
    const r = await api(Object.assign({ pin: adminPin }, body), 25000);
    if (r.pinMode !== undefined) adminPinMode = !!r.pinMode;
    adminFleetLink = r.fleetLink || '';
    adminDrivers = r.drivers || [];
    renderDrivers();
  } catch (e) { $('drv-err').textContent = e.server ? e.message : 'Needs data or Wi-Fi.'; }
  busy(false);
}
function el(tag, cls, text) { const x = document.createElement(tag); if (cls) x.className = cls; if (text != null) x.textContent = text; return x; }
function renderDrivers() {
  const box = $('drv-list'); box.textContent = '';
  $('drv-mode').value = adminPinMode ? 'PIN' : 'LINK';
  $('drv-help').textContent = adminPinMode
    ? 'Type a name and a 4-digit PIN, tick Active and Save. Drivers sign in on the vehicle phones (Vehicles tab has each phone\'s link).'
    : 'Type a name, tick Active and Save, then send the driver his link. Changing the name on a slot gives that slot a new link automatically.';
  if (adminPinMode && adminFleetLink) {
    const fc = el('div', 'drv on');
    fc.appendChild(el('b', '', 'One link for all drivers'));
    fc.appendChild(el('p', 'muted', 'Works on any phone: the driver taps his name, enters his PIN and picks the vehicle. (Phones that always stay in one vehicle can use that vehicle\'s own link from the Vehicles tab instead.)'));
    const row = el('div', 'btns');
    const wa = el('a', 'mid wa', 'Send on WhatsApp');
    wa.href = 'https://wa.me/?text=' + encodeURIComponent('Trip log for drivers. Open this link, tap the menu and choose "Add to Home screen". Sign in with your name and your own PIN:\n' + adminFleetLink);
    wa.target = '_blank'; wa.rel = 'noopener'; row.appendChild(wa);
    const cp = el('button', 'mid light', 'Copy link');
    cp.onclick = () => { (navigator.clipboard ? navigator.clipboard.writeText(adminFleetLink) : Promise.reject()).then(() => { cp.textContent = 'Copied ✓'; }, () => { window.prompt('Copy this link:', adminFleetLink); }); };
    row.appendChild(cp); fc.appendChild(row);
    const nl = el('button', 'link', 'Make a new shared link (old one stops working)');
    nl.onclick = () => { if (window.confirm('Make a new shared link? Phones using the old one must get the new one.')) driverAction({ action: 'adminNewFleetLink' }, 'Making new link…'); };
    fc.appendChild(nl);
    box.appendChild(fc);
  }
  adminDrivers.forEach(d => {
    const card = el('div', 'drv' + (d.active ? ' on' : ''));
    card.appendChild(el('div', 'muted', d.slot));
    const name = el('input', 'text'); name.value = d.name; name.placeholder = 'Driver name'; name.maxLength = 40;
    card.appendChild(name);
    let pinIn = null;
    if (adminPinMode) {
      pinIn = el('input', 'text'); pinIn.value = d.pin || ''; pinIn.placeholder = '4-digit PIN'; pinIn.maxLength = 4;
      pinIn.inputMode = 'numeric'; pinIn.autocomplete = 'off';
      card.appendChild(pinIn);
    }
    const lab = el('label', 'tog'); const cb = el('input'); cb.type = 'checkbox'; cb.checked = d.active;
    lab.appendChild(cb); lab.appendChild(document.createTextNode(adminPinMode ? ' Active (can drive)' : ' Active (link works)')); card.appendChild(lab);
    const row = el('div', 'btns');
    const save = el('button', 'mid', 'Save');
    save.onclick = () => {
      const b = { action: 'adminSaveDriver', row: d.row, name: name.value, active: cb.checked };
      if (pinIn) b.driverPin = pinIn.value.trim();
      driverAction(b, 'Saving…');
    };
    row.appendChild(save);
    if (d.link) {
      const wa = el('a', 'mid wa', 'Send on WhatsApp');
      wa.href = 'https://wa.me/?text=' + encodeURIComponent('Hi ' + d.name + ', this is your personal trip log link. Open it, tap the menu and choose "Add to Home screen". Please don\'t share it - it works like a key.\n' + d.link);
      wa.target = '_blank'; wa.rel = 'noopener'; row.appendChild(wa);
      const cp = el('button', 'mid light', 'Copy link');
      cp.onclick = () => { (navigator.clipboard ? navigator.clipboard.writeText(d.link) : Promise.reject()).then(() => { cp.textContent = 'Copied ✓'; }, () => { window.prompt('Copy this link:', d.link); }); };
      row.appendChild(cp);
    }
    card.appendChild(row);
    if (d.name && !adminPinMode) {
      const nl = el('button', 'link', 'Give ' + d.name + ' a new link (old one stops working)');
      nl.onclick = () => { if (window.confirm('Give ' + d.name + ' a new link? The old link stops working straight away.')) driverAction({ action: 'adminNewLink', row: d.row }, 'Making new link…'); };
      card.appendChild(nl);
    }
    box.appendChild(card);
  });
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
  const o = getOpen(); o[KEY] = { vehicle: '', ts: 0 }; setOpen(o); tap('OUT');
};
function confirmBox() { return window.confirm('Tap OUT for the trip you started on another phone?'); }
$('btn-load').onclick = loadMonth;
$('tab-trips').onclick = () => adminTab('trips');
$('tab-drivers').onclick = () => adminTab('drivers');
$('tab-vehicles').onclick = () => adminTab('vehicles');
$('btn-add-vehicle').onclick = () => vehicleAction({ action: 'adminAddVehicle', name: $('veh-new').value }, 'Adding…');
$('drv-mode').onchange = () => {
  const m = $('drv-mode').value;
  if (!window.confirm(m === 'PIN' ? 'Switch to PIN sign-in on vehicle phones? Personal links stop being shown.' : 'Switch to personal links on drivers\' own phones?')) { renderDrivers(); return; }
  driverAction({ action: 'adminSetMode', mode: m }, 'Switching…');
};
$('btn-add-driver').onclick = () => driverAction({ action: 'adminAddDriver' }, 'Adding…');
$('f-driver').onchange = renderAdmin;
$('btn-xlsx').onclick = downloadXlsx;
window.addEventListener('online', () => { renderBanners(); trySync(); });
window.addEventListener('offline', renderBanners);
document.addEventListener('visibilitychange', () => { if (!document.hidden) trySync(); });
setInterval(trySync, 60000);
setInterval(() => { $('clock').textContent = fmtTime(Date.now()); }, 1000);
$('clock').textContent = fmtTime(Date.now());
if ('serviceWorker' in navigator) {
  // When a new version of the app arrives, reload once so the phone uses it straight away
  const hadController = !!navigator.serviceWorker.controller;
  let reloaded = false;
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (hadController && !reloaded) { reloaded = true; location.reload(); }
  });
  navigator.serviceWorker.register('sw.js').then(r => r.update()).catch(() => {});
}
boot();
