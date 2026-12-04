const $ = id => document.getElementById(id);
const rad = Math.PI / 180;
const OVERPASS = 'https://overpass-api.de/api/interpreter';
const ROUTER = 'https://routing.openstreetmap.de/routed-foot/route/v1/foot/';

// ---------- geometry ----------
const hav = (a, b) => {
  const dLat = (b[0] - a[0]) * rad, dLng = (b[1] - a[1]) * rad;
  const x = Math.sin(dLat / 2) ** 2 + Math.cos(a[0] * rad) * Math.cos(b[0] * rad) * Math.sin(dLng / 2) ** 2;
  return 12742000 * Math.asin(Math.sqrt(x));
};
function segDist(p, a, b) {
  const k = Math.cos(p[0] * rad) * 111320, m = 110540;
  const ax = (a[1] - p[1]) * k, ay = (a[0] - p[0]) * m, bx = (b[1] - p[1]) * k, by = (b[0] - p[0]) * m;
  const dx = bx - ax, dy = by - ay, l = dx * dx + dy * dy;
  let t = l ? (-ax * dx - ay * dy) / l : 0;
  t = Math.max(0, Math.min(1, t));
  return Math.hypot(ax + t * dx, ay + t * dy);
}
const distToLine = (p, line) => {
  let m = 1e9;
  for (let i = 0; i < line.length - 1; i++) m = Math.min(m, segDist(p, line[i], line[i + 1]));
  return m;
};
function densify(line, step) {
  const out = [line[0]];
  for (let i = 1; i < line.length; i++) {
    const a = line[i - 1], b = line[i], n = Math.max(1, Math.round(hav(a, b) / step));
    for (let j = 1; j <= n; j++) out.push([a[0] + (b[0] - a[0]) * j / n, a[1] + (b[1] - a[1]) * j / n]);
  }
  return out;
}

// ---------- map ----------
const watchMode = location.hash === '#watch';
if (watchMode) document.body.classList.add('watch');
const map = L.map('map').setView([42.3876, -72.53], 15);
L.tileLayer('https://server.arcgisonline.com/ArcGIS/rest/services/World_Street_Map/MapServer/tile/{z}/{y}/{x}', { maxZoom: 19, attribution: 'Tiles © Esri; routing and safety data © OpenStreetMap contributors' }).addTo(map);
const layer = L.layerGroup().addTo(map);
const pin = c => L.divIcon({ className: '', iconSize: [20, 20], iconAnchor: [10, 10],
  html: `<div style="background:${c};width:20px;height:20px;border-radius:50%;border:3px solid #fff;box-shadow:0 0 5px #0007"></div>` });
const ch = new BroadcastChannel('safewalk');

let A, B, mA, mB, routes = [], chosen, fastest, safest, trip = null, cur = null, userM = null;
let HAZ = [], lastData = null;
let simTimer, watchId, chk, lastFix = 0, planTimer;
const setStatus = t => $('status').textContent = t;
let actx, alarmTimer;
function unlockAudio() {
  try { actx = actx || new (window.AudioContext || window.webkitAudioContext)(); actx.resume(); } catch (e) {}
}
function beep() {
  if (!actx) return;
  const o = actx.createOscillator(), g = actx.createGain(), t = actx.currentTime;
  o.type = 'square'; o.connect(g); g.connect(actx.destination);
  g.gain.setValueAtTime(.25, t);
  o.frequency.setValueAtTime(880, t); o.frequency.setValueAtTime(660, t + .25);
  o.start(t); o.stop(t + .5);
}
function startAlarm() {
  stopAlarm(); beep(); alarmTimer = setInterval(beep, 800);
  if (navigator.vibrate) navigator.vibrate([400, 200, 400]);
}
function stopAlarm() { clearInterval(alarmTimer); alarmTimer = null; }

function setPoint(which, ll) {
  const p = [ll.lat, ll.lng], isA = which === 'A';
  if (isA) A = p; else B = p;
  let m = isA ? mA : mB;
  if (m) m.setLatLng(ll);
  else {
    m = L.marker(ll, { draggable: true, icon: pin(isA ? '#2563eb' : '#c62828') }).addTo(map);
    m.on('dragend', () => { const q = m.getLatLng(); if (isA) A = [q.lat, q.lng]; else B = [q.lat, q.lng]; plan(); });
    if (isA) mA = m; else mB = m;
  }
  if (!B) setStatus('Now pick a destination.');
  plan();
}

// ---------- data ----------
async function loadData(s, w, n, e) {
  const b = `(${s},${w},${n},${e})`;
  const q = `[out:json][timeout:25];(node["highway"="street_lamp"]${b};node["emergency"="phone"]${b};` +
    `node["amenity"~"^(restaurant|cafe|bar|pub|fast_food|pharmacy|bank|library)$"]${b};` +
    `node["shop"~"^(convenience|supermarket)$"]${b};way["highway"]["lit"="yes"]${b};);out geom;`;
  const r = await fetch(OVERPASS, { method: 'POST', body: 'data=' + encodeURIComponent(q) });
  if (!r.ok) throw new Error('overpass');
  const j = await r.json(), d = { lamps: [], phones: [], biz: [] };
  for (const el of j.elements) {
    if (el.type === 'way') {
      if (el.geometry) densify(el.geometry.map(g => [g.lat, g.lon]), 20).forEach(p => d.lamps.push(p));
    } else {
      const p = [el.lat, el.lon], t = el.tags || {};
      if (t.highway === 'street_lamp') d.lamps.push(p);
      else if (t.emergency === 'phone') d.phones.push(p);
      else d.biz.push(p);
    }
  }
  return d;
}

async function route(pts) {
  const c = pts.map(p => p[1] + ',' + p[0]).join(';');
  const r = await fetch(`${ROUTER}${c}?overview=full&geometries=geojson&alternatives=true`);
  const j = await r.json();
  if (!j.routes) throw new Error('route');
  return j.routes.map(x => ({ line: x.geometry.coordinates.map(g => [g[1], g[0]]), dist: x.distance }));
}

function scoreRoute(line, d) {
  const pts = densify(line, 25);
  let total = 0, dark = 0;
  for (const p of pts) {
    const lamps = d.lamps.filter(q => hav(p, q) < 35).length;
    const biz = d.biz.some(q => hav(p, q) < 60);
    const phone = d.phones.some(q => hav(p, q) < 120);
    total += Math.min(lamps, 3) / 3 * 45 + (biz ? 30 : 0) + (phone ? 25 : 0);
    if (!lamps && !biz && !phone) dark++;
  }
  const hz = HAZ.filter(h => distToLine(h.p, line) < 40).length;
  return {
    score: Math.max(0, Math.round(total / pts.length) - 15 * hz),
    hazards: hz,
    dark: dark * 25,
    phones: d.phones.filter(q => pts.some(p => hav(p, q) < 120)).length
  };
}

// ---------- planning ----------
function plan() { clearTimeout(planTimer); planTimer = setTimeout(doPlan, 300); }

async function doPlan() {
  if (!A || !B) return;
  setStatus('Finding routes…');
  const pad = .003;
  const s = Math.min(A[0], B[0]) - pad, n = Math.max(A[0], B[0]) + pad;
  const w = Math.min(A[1], B[1]) - pad, e = Math.max(A[1], B[1]) + pad;
  try {
    const [base, data] = await Promise.all([route([A, B]), loadData(s, w, n, e).catch(() => null)]);
    let all = [...base];
    if (data) {
      const direct = hav(A, B);
      const cand = [...data.phones, ...data.biz].map(p => ({ p, d: hav(A, p) + hav(p, B) }))
        .filter(x => x.d < direct * 1.5 + 150).sort((a, b) => a.d - b.d);
      const picked = [];
      for (const x of cand) {
        if (picked.length >= 3) break;
        if (picked.every(q => hav(q.p, x.p) > 120)) picked.push(x);
      }
      const extra = await Promise.all(picked.map(x => route([A, x.p, B]).catch(() => [])));
      extra.flat().forEach(r => all.push(r));
    }
    const seen = new Set();
    routes = all.filter(r => { const k = Math.round(r.dist / 15); if (seen.has(k)) return false; seen.add(k); return true; });
    lastData = data;
    routes.forEach(r => Object.assign(r, data ? scoreRoute(r.line, data) : { score: null, dark: null, phones: null }));
    fastest = routes.reduce((a, b) => b.dist < a.dist ? b : a);
    safest = data ? routes.reduce((a, b) => (b.score > a.score || (b.score === a.score && b.dist < a.dist)) ? b : a) : fastest;
    chosen = safest;
    render();
    map.fitBounds(L.latLngBounds(routes.flatMap(r => r.line)), { padding: [40, 40] });
    setStatus(data ? (safest === fastest ? 'The fastest route is also the best scored.' : 'Safer route found.')
                   : 'Safety data unavailable right now, so routes are unscored.');
  } catch (err) {
    setStatus('Could not get routes. Check your internet connection and try again.');
  }
}

function render() {
  layer.clearLayers();
  $('cards').innerHTML = '';
  routes.forEach(r => {
    const sel = r === chosen;
    const color = r === safest ? '#1f8a5b' : r === fastest ? '#2563eb' : '#8b93a7';
    const poly = L.polyline(r.line, { color, weight: sel ? 8 : 4, opacity: sel ? .95 : .55 }).addTo(layer);
    poly.on('click', () => { chosen = r; render(); });
    if (sel) poly.bringToFront();
  });
  routes.forEach(r => {
    const tags = [r === safest && r.score !== null ? '<span class="tag safe">Safest</span>' : '',
                  r === fastest ? '<span class="tag fast">Fastest</span>' : ''].filter(Boolean).join(' & ') || 'Alternative';
    const dist = r.dist > 1000 ? (r.dist / 1000).toFixed(2) + ' km' : Math.round(r.dist) + ' m';
    const mins = Math.max(1, Math.round(r.dist / 1.35 / 60));
    const detail = r.score === null ? '' :
      `<br>Safety <b>${r.score}/100</b> · about ${r.dark} m with no light, business, or phone nearby · ${r.phones} emergency phone${r.phones === 1 ? '' : 's'} within reach${r.hazards ? ' · ' + r.hazards + ' reported hazard' + (r.hazards === 1 ? '' : 's') + ' on route' : ''}`;
    const d = document.createElement('div');
    d.className = 'card' + (r === chosen ? ' sel' : '');
    d.innerHTML = `${tags}: ${mins} min, ${dist}${detail}`;
    d.onclick = () => { chosen = r; render(); };
    $('cards').appendChild(d);
  });
}

// ---------- trip ----------
function startTrip() {
  unlockAudio();
  if (!chosen) { setStatus('Pick a start and destination first.'); return; }
  endTrip(true);
  trip = { line: chosen.line, lastMove: Date.now(), last: null, offSince: null, alerted: false };
  ch.postMessage({ type: 'start', line: trip.line, dest: B });
  $('stop').hidden = false;
  setStatus('Trip in progress.');
  if ($('mode').value === 'sim') {
    const pts = densify(trip.line, 4), sc = $('scen').value;
    let i = 0;
    simTimer = setInterval(() => {
      let p = pts[Math.min(i, pts.length - 1)];
      if (!(sc === 'stall' && i >= pts.length * .5)) i++;
      if (sc === 'detour' && i > pts.length * .4) p = [p[0] + .0008, p[1]];
      onFix(p);
    }, 600);
  } else {
    watchId = navigator.geolocation.watchPosition(pos => {
      if (pos.coords.accuracy > 100) { setStatus('GPS signal is weak. Holding your last position.'); return; }
      onFix([pos.coords.latitude, pos.coords.longitude]);
    }, err => setStatus('GPS error: ' + err.message), { enableHighAccuracy: true, maximumAge: 2000 });
  }
  chk = setInterval(check, 1000);
}

function onFix(p) {
  cur = p; lastFix = Date.now();
  if (userM) userM.setLatLng(p); else userM = L.marker(p, { icon: pin('#f59e0b'), zIndexOffset: 1000 }).addTo(map);
  ch.postMessage({ type: 'pos', p });
  if (!trip.last || hav(p, trip.last) >= 3) { trip.last = p; trip.lastMove = Date.now(); }
  if (hav(p, B) < 30) endTrip(false, 'Arrived safely.');
}

function check() {
  if (!trip || !cur) return;
  const now = Date.now();
  if ($('mode').value === 'live' && now - lastFix > 20000) {
    setStatus('GPS signal lost (maybe you went inside). Alerts are paused.');
    trip.lastMove = now; trip.offSince = null;
    return;
  }
  if (trip.alerted) return;
  const stallMs = Math.max(5, +$('stall').value || 15) * 1000;
  if (now - trip.lastMove > stallMs) return raise('Has not moved for ' + Math.round((now - trip.lastMove) / 1000) + ' seconds.');
  if (distToLine(cur, trip.line) > 50) {
    trip.offSince = trip.offSince || now;
    if (now - trip.offSince > 8000) return raise('Is more than 50 m off the planned route.');
  } else trip.offSince = null;
}

function showBanner(reason, withSms) {
  $('areason').textContent = reason;
  ['sms', 'wa', 'copy'].forEach(i => $(i).hidden = !withSms);
  if (!withSms) $('amsg').textContent = '';
  $('aok').hidden = !withSms;
  $('alert').hidden = false;
}

function raise(reason) {
  trip.alerted = true;
  const lower = reason.charAt(0).toLowerCase() + reason.slice(1);
  const phone = $('phone').value.trim();
  $('sms').textContent = phone ? 'Text ' + phone : 'Text a contact (type a number first to prefill it)';
  const body = `SafeWalk alert: she ${lower} Last location: https://maps.google.com/?q=${cur[0]},${cur[1]}`;
  $('sms').href = `sms:${phone}?body=${encodeURIComponent(body)}`;
  const waUrl = `https://web.whatsapp.com/send?phone=${phone.replace(/\D/g, '')}&text=${encodeURIComponent(body)}`;
  $('wa').href = waUrl;
  window.lastBody = body;
  showBanner('Alert: you ' + reason.replace(/^Has/, 'have').replace(/^Is/, 'are'), true);
  startAlarm();
  $('amsg').textContent = 'Message: ' + body;
  const w = window.open(waUrl, '_blank');
  if (!w) $('amsg').textContent += ' (Pop-up blocked: click WhatsApp below, or allow pop-ups for this page.)';
  ch.postMessage({ type: 'alert', reason: 'Alert: she ' + lower, p: cur });
}

function endTrip(silent, msg) {
  clearInterval(simTimer); clearInterval(chk); stopAlarm();
  if (watchId != null) { navigator.geolocation.clearWatch(watchId); watchId = null; }
  if (!trip) return;
  trip = null;
  $('alert').hidden = true;
  $('stop').hidden = true;
  if (!silent) { setStatus(msg || 'Trip ended.'); ch.postMessage({ type: 'end', msg: msg || 'Trip ended.' }); }
}

// ---------- hazards ----------
let hazMode = false;
const hazLayer = L.layerGroup().addTo(map);
const hazIcon = L.divIcon({ className: '', iconSize: [22, 22], iconAnchor: [11, 11],
  html: '<div style="background:#ea580c;color:#fff;width:22px;height:22px;border-radius:4px;transform:rotate(45deg);display:flex;align-items:center;justify-content:center;border:2px solid #fff;box-shadow:0 0 5px #0007"><b style="transform:rotate(-45deg)">!</b></div>' });
function saveHaz() { try { localStorage.setItem('safewalk_haz', JSON.stringify(HAZ)); } catch (e) {} }
function loadHaz() { try { HAZ = JSON.parse(localStorage.getItem('safewalk_haz') || '[]'); } catch (e) { HAZ = []; } }
function drawHaz() {
  hazLayer.clearLayers();
  HAZ.forEach(h => {
    const m = L.marker(h.p, { icon: hazIcon, zIndexOffset: 500 }).addTo(hazLayer);
    const box = document.createElement('div');
    const t = document.createElement('b'); t.textContent = h.type; box.appendChild(t); box.appendChild(document.createElement('br'));
    const b = document.createElement('button'); b.textContent = 'Remove';
    b.onclick = () => { HAZ = HAZ.filter(x => x.id !== h.id); saveHaz(); drawHaz(); rescore(); };
    box.appendChild(b); m.bindPopup(box);
  });
  $('hzmsg').textContent = hazMode ? 'Click the map where the hazard is.' :
    (HAZ.length ? `${HAZ.length} hazard${HAZ.length === 1 ? '' : 's'} reported. Each one within 40 m of a route takes 15 points off its score.` : 'No hazards reported yet.');
}
function addHaz(ll) {
  HAZ.push({ id: Date.now() + '-' + Math.random(), p: [ll.lat, ll.lng], type: $('hztype').value });
  saveHaz(); drawHaz(); rescore();
}
function rescore() {
  if (!routes.length || !lastData) return;
  routes.forEach(r => Object.assign(r, scoreRoute(r.line, lastData)));
  safest = routes.reduce((a, b) => (b.score > a.score || (b.score === a.score && b.dist < a.dist)) ? b : a);
  chosen = safest;
  render();
}

// ---------- nearby ----------
const CATS = {
  'Emergency phones': ['"emergency"="phone"'],
  'Police': ['"amenity"="police"'],
  'Bathrooms': ['"amenity"="toilets"'],
  'Bus stops': ['"highway"="bus_stop"'],
  'Phone charging': ['"amenity"="device_charging_station"'],
  'Hospitals & clinics': ['"amenity"~"^(hospital|clinic)$"'],
  'Pharmacies': ['"amenity"="pharmacy"'],
  'Convenience stores': ['"shop"="convenience"']
};
const nearLayer = L.layerGroup().addTo(map);
function getMe() {
  return new Promise(res => {
    const fb = () => A ? res({ ll: A, note: 'Using your start pin as your location.' })
      : res({ ll: [map.getCenter().lat, map.getCenter().lng], note: 'Location blocked, so using the center of the map.' });
    if (!navigator.geolocation) return fb();
    navigator.geolocation.getCurrentPosition(p => res({ ll: [p.coords.latitude, p.coords.longitude], note: 'Using your current location.' }), fb, { timeout: 6000 });
  });
}
async function findNearby(name) {
  const box = $('nearby');
  box.textContent = 'Finding your location…';
  const me = await getMe();
  box.textContent = `Searching for ${name.toLowerCase()}…`;
  const [la, lo] = me.ll, R = 1500;
  const parts = CATS[name].map(f => `node[${f}](around:${R},${la},${lo});way[${f}](around:${R},${la},${lo});`).join('');
  try {
    const r = await fetch(OVERPASS, { method: 'POST', body: 'data=' + encodeURIComponent(`[out:json][timeout:20];(${parts});out center 60;`) });
    if (!r.ok) throw new Error('overpass');
    const j = await r.json();
    const items = j.elements.map(el => ({
      p: [el.lat ?? (el.center && el.center.lat), el.lon ?? (el.center && el.center.lon)],
      name: (el.tags && el.tags.name) || name, hours: el.tags && el.tags.opening_hours
    })).filter(x => x.p[0] != null && x.p[1] != null)
      .map(x => ({ ...x, d: hav(me.ll, x.p) })).sort((a, b) => a.d - b.d).slice(0, 8);
    nearLayer.clearLayers();
    L.marker(me.ll, { icon: pin('#0ea5e9') }).bindPopup('You are here').addTo(nearLayer);
    box.innerHTML = '';
    const head = document.createElement('div');
    head.className = 'muted';
    head.textContent = items.length ? `${name} near you. ${me.note}` : `No ${name.toLowerCase()} are mapped within 1.5 km. Map coverage varies, so try another category. ${me.note}`;
    box.appendChild(head);
    items.forEach(it => {
      const m = L.marker(it.p, { icon: pin('#7c3aed') }).bindPopup(it.name).addTo(nearLayer);
      const d = document.createElement('div'); d.className = 'card';
      d.appendChild(document.createTextNode(`${it.name}: ${Math.round(it.d)} m, about ${Math.max(1, Math.round(it.d / 1.35 / 60))} min walk` + (it.hours ? ` · hours: ${it.hours}` : '')));
      d.appendChild(document.createElement('br'));
      const b1 = document.createElement('button'); b1.textContent = 'Show on map';
      b1.onclick = () => { map.setView(it.p, 18); m.openPopup(); };
      const b2 = document.createElement('button'); b2.textContent = 'Walk here';
      b2.onclick = () => {
        if (!A) setPoint('A', L.latLng(me.ll[0], me.ll[1]));
        setPoint('B', L.latLng(it.p[0], it.p[1]));
      };
      d.appendChild(b1); d.appendChild(b2); box.appendChild(d);
    });
    map.fitBounds(L.latLngBounds([me.ll, ...items.map(i => i.p)]), { padding: [60, 60], maxZoom: 17 });
  } catch (e) {
    box.textContent = 'Could not load nearby places. Check your internet connection and try again.';
  }
}

function initExtras() {
  Object.keys(CATS).forEach(name => {
    const b = document.createElement('button'); b.textContent = name;
    b.onclick = () => findNearby(name);
    $('chips').appendChild(b);
  });
  loadHaz(); drawHaz();
  $('hz').onclick = () => {
    hazMode = !hazMode;
    $('hz').textContent = hazMode ? 'Done reporting' : 'Report a hazard';
    $('hz').classList.toggle('on', hazMode);
    map.getContainer().style.cursor = hazMode ? 'crosshair' : '';
    drawHaz();
  };
}

// ---------- wiring ----------
if (!watchMode) {
  map.on('click', e => {
    if (hazMode) { addHaz(e.latlng); return; }
    if (!A) setPoint('A', e.latlng); else if (!B) setPoint('B', e.latlng);
  });
  $('demo').onclick = () => { setPoint('A', L.latLng(42.3896, -72.5284)); setPoint('B', L.latLng(42.3835, -72.534)); };
  $('loc').onclick = () => navigator.geolocation.getCurrentPosition(
    p => { const ll = L.latLng(p.coords.latitude, p.coords.longitude); map.setView(ll, 16); setPoint('A', ll); },
    () => setStatus('Could not get your location. Click the map instead.'));
  $('reset').onclick = () => {
    endTrip(true);
    [mA, mB, userM].forEach(m => m && map.removeLayer(m));
    A = B = mA = mB = userM = chosen = null; routes = []; cur = null;
    layer.clearLayers(); $('cards').innerHTML = ''; setStatus('Pick a start point.');
  };
  $('start').onclick = startTrip;
  initExtras();
  $('copy').onclick = () => { navigator.clipboard.writeText(window.lastBody || '').then(() => $('copy').textContent = 'Copied!', () => $('copy').textContent = 'Copy failed'); };
  $('stop').onclick = () => endTrip(false, 'Trip ended.');
  $('aok').onclick = () => {
    if (trip) { trip.alerted = false; trip.lastMove = Date.now(); trip.offSince = null; }
    stopAlarm(); $('alert').hidden = true; ch.postMessage({ type: 'ok' });
  };
  $('friend').onclick = () => window.open(location.href.split('#')[0] + '#watch', '_blank');
  ch.onmessage = e => { if (e.data.type === 'hello' && trip) ch.postMessage({ type: 'start', line: trip.line, dest: B }); };
} else {
  let wm;
  ch.onmessage = e => {
    const m = e.data;
    if (m.type === 'start') {
      layer.clearLayers();
      L.polyline(m.line, { color: '#1f8a5b', weight: 6 }).addTo(layer);
      L.marker(m.dest, { icon: pin('#c62828') }).addTo(layer);
      map.fitBounds(L.latLngBounds(m.line), { padding: [40, 40] });
      $('wstat').textContent = 'Trip in progress.';
    } else if (m.type === 'pos') {
      if (wm) wm.setLatLng(m.p); else wm = L.marker(m.p, { icon: pin('#f59e0b') }).addTo(map);
    } else if (m.type === 'alert') {
      showBanner(m.reason, false);
      $('wstat').textContent = m.reason;
    } else if (m.type === 'ok') {
      $('alert').hidden = true; $('wstat').textContent = 'She marked herself OK.';
    } else if (m.type === 'end') {
      $('alert').hidden = true; $('wstat').textContent = m.msg;
    }
  };
  ch.postMessage({ type: 'hello' });
}
