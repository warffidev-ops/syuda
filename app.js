{
'use strict';
/* ---------- utils ---------- */
const $ = s => document.querySelector(s);
const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const ls = {
  get(k, d) { try { const v = localStorage.getItem('tainik.' + k); return v == null ? d : JSON.parse(v); } catch { return d; } },
  set(k, v) { try { localStorage.setItem('tainik.' + k, JSON.stringify(v)); } catch {} }
};
const rid = n => Array.from(crypto.getRandomValues(new Uint8Array(n)), b => b.toString(16).padStart(2, '0')).join('');
const distM = (a1, o1, a2, o2) => {
  const r = x => x * Math.PI / 180, dA = r(a2 - a1), dO = r(o2 - o1);
  const h = Math.sin(dA / 2) ** 2 + Math.cos(r(a1)) * Math.cos(r(a2)) * Math.sin(dO / 2) ** 2;
  return 2 * 6371000 * Math.asin(Math.sqrt(h));
};
const fmtDist = m => m == null ? '—' : m < 1000 ? Math.round(m) + ' м' : (m / 1000).toFixed(m < 10000 ? 1 : 0).replace('.', ',') + ' км';
const fmtDate = s => new Date(s).toLocaleString('ru-RU', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });
const ago = s => {
  const m = (Date.now() - new Date(s)) / 60000;
  if (m < 1) return 'только что'; if (m < 60) return Math.round(m) + ' мин назад';
  if (m < 1440) return Math.round(m / 60) + ' ч назад'; if (m < 43200) return Math.round(m / 1440) + ' дн назад';
  return new Date(s).toLocaleDateString('ru-RU', { day: 'numeric', month: 'short', year: 'numeric' });
};
const untilTxt = s => {
  const m = (new Date(s) - Date.now()) / 60000;
  if (m < 60) return Math.max(1, Math.ceil(m)) + ' мин'; if (m < 1440) return Math.ceil(m / 60) + ' ч';
  return Math.ceil(m / 1440) + ' дн';
};
let toastT;
const toast = t => { const e = $('#toast'); e.textContent = t; e.classList.add('on'); clearTimeout(toastT); toastT = setTimeout(() => e.classList.remove('on'), 2600); };

/* ---------- kinds ---------- */
const KINDS = {
  note:    { n: 'Записка',  c: '#2b59ff', g: '<path d="M6 3h9l4 4v14H6z"/><path d="M15 3v4h4M9 12h7M9 16h5"/>', tip: 'Текст, который прочтёт тот, кто придёт сюда' },
  gift:    { n: 'Подарок',  c: '#ff4d2e', g: '<path d="M4 10h16v4H4zM6 14h12v7H6zM12 10v11"/><path d="M12 10c-2-4-6-4-6-1s6 1 6 1zm0 0c2-4 6-4 6-1s-6 1-6 1z"/>', tip: 'Промокод, сертификат или настоящий подарок, спрятанный рядом. Можно ограничить число получателей' },
  egg:     { n: 'Пасхалка', c: '#d99a00', g: '<path d="M12 3c-4 0-7 7-7 11a7 7 0 0 0 14 0c0-4-3-11-7-11z"/><path d="M5.5 13l3-2 3.5 2 3.5-2 3 2"/>', tip: 'Секрет или шутка про это место' },
  photo:   { n: 'Фото',     c: '#15131a', g: '<path d="M4 8h4l2-3h4l2 3h4v11H4z"/><circle cx="12" cy="13" r="3.5"/>', tip: 'Снимок, который откроется только на месте' },
  riddle:  { n: 'Загадка',  c: '#0a9396', g: '<circle cx="12" cy="12" r="9"/><path d="M9.5 9.5a2.5 2.5 0 1 1 3.5 2.3c-.7.4-1 .9-1 1.7M12 17h.01"/>', tip: 'Открывается правильным ответом' },
  capsule: { n: 'Капсула',  c: '#b0561e', g: '<path d="M7 3h10M7 21h10M8 3c0 5 8 6 8 9s-8 4-8 9M16 3c0 5-8 6-8 9s8 4 8 9"/>', tip: 'Капсула времени: откроется не раньше выбранной даты' }
};
const glyph = (k, stroke = '#fff') => `<svg viewBox="0 0 24 24" fill="none" stroke="${stroke}" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${KINDS[k].g}</svg>`;
const pinSvg = k => `<svg viewBox="0 0 44 52"><path d="M22 51s19-17 19-30A19 19 0 0 0 3 21c0 13 19 30 19 30z" fill="${KINDS[k].c}" stroke="#fff" stroke-width="3"/><g transform="translate(11 9.5) scale(.92)" fill="none" stroke="#fff" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">${KINDS[k].g}</g></svg>`;

/* ---------- identity ---------- */
let token = ls.get('token'); if (!token) { token = rid(24); ls.set('token', token); }
let myName = ls.get('name', '');
const mine = new Set(ls.get('mine', []));
const opened = new Set(ls.get('opened', []));
const signed = new Set(ls.get('signed', []));
const saveSets = () => { ls.set('mine', [...mine]); ls.set('opened', [...opened]); ls.set('signed', [...signed]); };

/* ---------- stores ---------- */
const cfgOverride = ls.get('cfg', null);
const CFG = cfgOverride && cfgOverride.url ? cfgOverride : (window.TAINIK_CONFIG || {});
const LIVE = !!(CFG.url && CFG.key);

const BASE = CFG.url && CFG.url.replace(/\/+$/, '');

/* ---------- auth: вход по коду из письма (Supabase Auth, без SDK) ---------- */
const auth = (() => {
  let s = ls.get('session', null), refreshing = null;
  const save = v => { s = v; ls.set('session', v); };
  const post = async (path, body, bearer) => {
    const h = { apikey: CFG.key, 'Content-Type': 'application/json' };
    if (bearer) h.Authorization = 'Bearer ' + bearer;
    const r = await fetch(BASE + '/auth/v1/' + path, { method: 'POST', headers: h, body: JSON.stringify(body || {}) });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) { const e = new Error(authMsg(j, r.status)); e.status = r.status; throw e; }
    return j;
  };
  const keep = j => save({ at: j.access_token, rt: j.refresh_token, exp: Math.floor(Date.now() / 1000) + (j.expires_in || 3600),
    id: j.user?.id ?? s?.id, email: j.user?.email ?? s?.email });
  return {
    get user() { return s ? { id: s.id, email: s.email } : null; },
    sendCode: email => post('otp', { email, create_user: true }),
    async verify(email, code) {
      try { keep(await post('verify', { type: 'email', email, token: code })); }
      catch (e) { try { keep(await post('verify', { type: 'signup', email, token: code })); } catch { throw e; } }
    },
    async token() {
      if (!s) return null;
      if (s.exp - 60 > Date.now() / 1000) return s.at;
      refreshing ??= post('token?grant_type=refresh_token', { refresh_token: s.rt }).then(keep)
        .catch(e => { if (e.status >= 400 && e.status < 500) { save(null); onLogout(); } throw e; })
        .finally(() => { refreshing = null; });
      await refreshing; return s?.at ?? null;
    },
    async logout() { const t = s?.at; save(null); if (t) post('logout', {}, t).catch(() => {}); }
  };
})();
function authMsg(j, st) {
  const m = j.msg || j.error_description || j.message || j.error || '';
  if (st === 429 || /rate limit|security purposes/i.test(m)) return 'Слишком часто. Подожди минуту и попробуй снова';
  if (/expired|invalid/i.test(m) && /token|otp/i.test(m)) return 'Код неверный или устарел';
  if (/invalid.*email|email.*invalid/i.test(m)) return 'Проверь адрес почты';
  if (/signups not allowed/i.test(m)) return 'Регистрация новых пользователей закрыта';
  if (/sending|smtp|mail/i.test(m)) return 'Почта не отправилась. Проверь настройки SMTP в Supabase';
  return m || ('Ошибка ' + st);
}
let profileName = ls.get('profileName', '');

const remote = (() => {
  const base = BASE;
  const hdr = async (extra = {}) => {
    const h = { apikey: CFG.key, ...extra };
    const t = await auth.token().catch(() => null);
    if (t) h.Authorization = 'Bearer ' + t;
    else if (/^eyJ/.test(CFG.key)) h.Authorization = 'Bearer ' + CFG.key;
    return h;
  };
  const call = async (path, opt = {}) => {
    const r = await fetch(base + path, { ...opt, headers: await hdr({ 'Content-Type': 'application/json', ...(opt.headers || {}) }) });
    const t = await r.text();
    if (!r.ok) {
      let m = t, code; try { const j = JSON.parse(t); m = j.message || t; code = j.code; } catch {}
      const e = new Error(m || ('HTTP ' + r.status)); e.needLogin = code === '28000' || r.status === 401; throw e;
    }
    return t ? JSON.parse(t) : null;
  };
  const rpc = (fn, body) => call('/rest/v1/rpc/' + fn, { method: 'POST', body: JSON.stringify(body) });
  return {
    async list(b) {
      const q = `select=*&lat=gte.${b.s}&lat=lte.${b.n}&lng=gte.${b.w}&lng=lte.${b.e}&order=created_at.desc&limit=600`;
      return call('/rest/v1/drops?' + q);
    },
    async upload(blob) {
      const name = new Date().toISOString().slice(0, 10) + '/' + rid(12) + '.jpg';
      const r = await fetch(`${base}/storage/v1/object/photos/${name}`, { method: 'POST', body: blob, headers: await hdr({ 'Content-Type': 'image/jpeg' }) });
      if (!r.ok) throw new Error('Фото не загрузилось: ' + (await r.text()));
      return `${base}/storage/v1/object/public/photos/${name}`;
    },
    async create(p, blob) {
      if (blob) p.photo = await this.upload(blob);
      return rpc('create_drop', { p });
    },
    open: (id, o) => rpc('open_drop', { p_id: id, p_lat: o.lat ?? null, p_lng: o.lng ?? null, p_answer: o.answer ?? null }),
    sign: (id, note) => rpc('sign_drop', { p_id: id, p_note: note }),
    remove: (id) => rpc('delete_drop', { p_id: id }),
    async getProfile(id) { return (await call(`/rest/v1/profiles?id=eq.${encodeURIComponent(id)}&select=name`))[0]?.name || null; },
    saveProfile: (id, name) => call('/rest/v1/profiles?on_conflict=id', { method: 'POST', headers: { Prefer: 'resolution=merge-duplicates,return=minimal' }, body: JSON.stringify({ id, name }) }),
    claim: () => rpc('claim_device', { p_token: token }),
    myFinds: () => rpc('my_finds', {}),
    async myDrops(id) { return (await call(`/rest/v1/drops?owner=eq.${encodeURIComponent(id)}&select=id`)).map(x => x.id); },
    report: (id, reason, note) => rpc('report_drop', { p_id: id, p_reason: reason, p_note: note || null }),
    isAdmin: () => rpc('is_admin', {}),
    modQueue: () => rpc('mod_queue', {}),
    modResolve: (id, action) => rpc('mod_resolve', { p_id: id, p_action: action })
  };
})();

const local = (() => {
  const db = () => ls.get('local', { drops: [], sec: {}, finds: {} });
  const put = d => ls.set('local', d);
  const norm = t => (t || '').trim().toLowerCase().replace(/ё/g, 'е') || null;
  const blobToData = b => new Promise(r => { const f = new FileReader(); f.onload = () => r(f.result); f.readAsDataURL(b); });
  return {
    async list(b) { return db().drops.filter(d => d.lat >= b.s && d.lat <= b.n && d.lng >= b.w && d.lng <= b.e); },
    async create(p, blob) {
      const d = db(), id = crypto.randomUUID ? crypto.randomUUID() : rid(16);
      d.drops.unshift({ id, created_at: new Date().toISOString(), lat: p.lat, lng: p.lng, kind: p.kind, title: p.title, author: p.author || 'аноним',
        radius: p.radius, open_at: p.open_at || null, max_finds: p.max_finds || null, finds: 0, question: p.question || null, on_spot: p.on_spot, demo: !!p.demo });
      d.sec[id] = { body: p.body, photo: blob ? await blobToData(blob) : null, answer: norm(p.answer), owner: p.demo ? 'demo' : token };
      d.finds[id] = [];
      put(d); return id;
    },
    async open(id, o) {
      const d = db(), x = d.drops.find(z => z.id === id); if (!x) return { status: 'gone' };
      const s = d.sec[id], isMine = s.owner === token, log = d.finds[id] || (d.finds[id] = []);
      if (!isMine && !log.some(f => f.dev === token)) {
        if (x.open_at && new Date(x.open_at) > Date.now()) return { status: 'time', open_at: x.open_at };
        if (o.lat == null) return { status: 'far' };
        const dist = distM(x.lat, x.lng, o.lat, o.lng);
        if (dist > x.radius) return { status: 'far', dist: Math.round(dist) };
        if (s.answer && norm(o.answer) !== s.answer) return { status: o.answer == null ? 'ask' : 'wrong' };
        if (x.max_finds && x.finds >= x.max_finds) return { status: 'empty' };
        x.finds++; log.unshift({ who: myName || 'аноним', note: null, at: new Date().toISOString(), dev: token });
        put(d);
      }
      return { status: 'ok', mine: isMine, body: s.body, photo: s.photo, log: log.map(({ who, note, at }) => ({ who, note, at })) };
    },
    async sign(id, note) { const d = db(), f = (d.finds[id] || []).find(f => f.dev === token); if (f) { f.note = note.slice(0, 300); put(d); } return !!f; },
    async remove(id) { const d = db(); if (d.sec[id]?.owner !== token) return false; d.drops = d.drops.filter(x => x.id !== id); delete d.sec[id]; delete d.finds[id]; put(d); return true; },
    count: () => db().drops.length
  };
})();
const store = LIVE ? remote : local;
const authorName = () => LIVE ? (profileName || 'аноним') : (myName || 'аноним');

/* ---------- login ---------- */
const needsLogin = () => LIVE && !auth.user;
const OTP_LEN = 8; // длина кода в письме (Supabase → Authentication → Email OTP Length)
let login = null; // { step, email, then, err, busy, cooldown }
function requireLogin(then) {
  if (!needsLogin()) return then(), true;
  login = { step: 'email', email: ls.get('lastEmail', ''), then }; renderLogin(); return false;
}
function renderLogin() {
  const L_ = login; current = null;
  let h = `<h2 id="sheetTitle">${L_.step === 'name' ? 'Как тебя называть?' : 'Вход'}</h2>`;
  if (L_.step === 'email') h += `<p class="hint" style="font-size:15px">Без паролей: пришлём на почту код из цифр. Аккаунт нужен, чтобы прятать и открывать тайники — смотреть карту можно и так.</p>
    <label for="lEmail">Почта</label>
    <input type="email" id="lEmail" autocomplete="email" inputmode="email" autocapitalize="off" spellcheck="false" placeholder="you@mail.ru" value="${esc(L_.email || '')}">
    ${L_.err ? `<div class="err">${esc(L_.err)}</div>` : ''}
    <div class="row"><button class="btn red" id="lGo">${L_.busy ? 'Отправляю…' : 'Получить код'}</button></div>`;
  if (L_.step === 'code') h += `<p class="hint" style="font-size:15px">Код отправлен на <b>${esc(L_.email)}</b>. Если письма нет — загляни в «Спам».</p>
    <label for="lCode">Код из письма</label>
    <input type="text" id="lCode" inputmode="numeric" autocomplete="one-time-code" maxlength="10" placeholder="12345678" style="font-size:24px;letter-spacing:.2em;font-weight:800">
    ${L_.err ? `<div class="err">${esc(L_.err)}</div>` : ''}
    <div class="row"><button class="btn red" id="lGo">${L_.busy ? 'Проверяю…' : 'Войти'}</button></div>
    <div class="row"><button class="btn ghost" id="lBack">Другая почта</button><button class="btn ghost" id="lAgain" ${L_.cooldown ? 'disabled' : ''}>${L_.cooldown ? `Ещё раз через ${L_.cooldown} с` : 'Отправить ещё раз'}</button></div>`;
  if (L_.step === 'name') h += `<p class="hint" style="font-size:15px">Ник видят все: им подписаны твои тайники и находки.</p>
    <label for="lNick">Ник</label>
    <input type="text" id="lNick" maxlength="40" autocomplete="nickname" placeholder="Например, Лис" value="${esc(L_.nick ?? myName ?? '')}">
    ${L_.err ? `<div class="err">${esc(L_.err)}</div>` : ''}
    <div class="row"><button class="btn red" id="lGo">${L_.busy ? 'Сохраняю…' : 'Готово'}</button></div>`;
  openSheet(h);
  const inp = $('#lEmail') || $('#lCode') || $('#lNick');
  inp.addEventListener('keydown', e => { if (e.key === 'Enter') $('#lGo').click(); });
  if ($('#lCode')) $('#lCode').addEventListener('input', e => { const v = e.target.value.replace(/\D/g, ''); e.target.value = v; if (v.length === OTP_LEN && !login.busy) $('#lGo').click(); });
  $('#lGo').disabled = !!L_.busy;
  $('#lGo').onclick = loginStep;
  $('#lBack')?.addEventListener('click', () => { login.step = 'email'; login.err = null; renderLogin(); });
  $('#lAgain')?.addEventListener('click', () => { login.step = 'email'; loginStep(); });
  setTimeout(() => inp.focus(), 250);
}
let cdT;
function startCooldown() {
  clearInterval(cdT); login.cooldown = 60;
  cdT = setInterval(() => {
    if (!login) return clearInterval(cdT);
    login.cooldown--; if (login.cooldown <= 0) { login.cooldown = 0; clearInterval(cdT); }
    const b = $('#lAgain'); if (b) { b.disabled = !!login.cooldown; b.textContent = login.cooldown ? `Ещё раз через ${login.cooldown} с` : 'Отправить ещё раз'; }
  }, 1000);
}
async function loginStep() {
  const L_ = login; if (!L_ || L_.busy) return;
  L_.err = null;
  try {
    if (L_.step === 'email') {
      const email = ($('#lEmail')?.value ?? L_.email).trim().toLowerCase();
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) { L_.err = 'Проверь адрес почты'; return renderLogin(); }
      L_.email = email; ls.set('lastEmail', email); L_.busy = true; renderLogin();
      await auth.sendCode(email);
      L_.busy = false; L_.step = 'code'; startCooldown(); renderLogin();
    } else if (L_.step === 'code') {
      const code = $('#lCode').value.trim();
      if (code.length < 6) { L_.err = 'Введи код из письма'; return renderLogin(); }
      L_.busy = true; renderLogin();
      await auth.verify(L_.email, code);
      profileName = (await remote.getProfile(auth.user.id)) || '';
      ls.set('profileName', profileName);
      L_.busy = false;
      if (!profileName) { L_.step = 'name'; return renderLogin(); }
      await afterLogin();
    } else if (L_.step === 'name') {
      const nick = $('#lNick').value.trim(); L_.nick = nick;
      if (!nick) { L_.err = 'Придумай ник'; return renderLogin(); }
      L_.busy = true; renderLogin();
      await remote.saveProfile(auth.user.id, nick);
      profileName = nick; ls.set('profileName', nick); L_.busy = false;
      await afterLogin();
    }
  } catch (e) { L_.busy = false; L_.err = e.message; renderLogin(); }
}
async function afterLogin() {
  const then = login?.then; login = null; clearInterval(cdT);
  closeSheet(); toast('Ты вошёл как ' + profileName);
  try { await remote.claim(); } catch (e) { console.warn(e); }
  await syncMine();
  load();
  if (then) then();
}
let isAdmin = ls.get('isAdmin', false);
const reported = new Set(ls.get('reported', []));
async function syncMine() {
  if (!LIVE || !auth.user) return;
  remote.isAdmin().then(v => { isAdmin = v === true; ls.set('isAdmin', isAdmin); }).catch(() => {});
  try {
    const [f, m] = await Promise.all([remote.myFinds(), remote.myDrops(auth.user.id)]);
    opened.clear(); f.forEach(x => opened.add(typeof x === 'string' ? x : x.my_finds));
    mine.clear(); m.forEach(id => mine.add(id));
    saveSets(); draw();
  } catch (e) { console.warn(e); }
}
function onLogout() {
  profileName = ''; ls.set('profileName', '');
  mine.clear(); opened.clear(); signed.clear(); reported.clear(); saveSets();
  isAdmin = false; ls.set('isAdmin', false); ls.set('reported', []);
}

/* ---------- map ---------- */
const view = ls.get('view', { c: [55.751, 37.618], z: 4 });
const map = L.map('map', { zoomControl: false, attributionControl: true, worldCopyJump: true }).setView(view.c, view.z);
L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
  maxZoom: 19,
  attribution: '© <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>'
}).addTo(map);
map.attributionControl.setPrefix(false);

let me = null, meMarker = null, meCircle = null, followed = false;
let drops = [];
const layer = L.layerGroup().addTo(map);
let ring = null;

const dropDist = d => me ? distM(me.lat, me.lng, d.lat, d.lng) : null;
const inReach = d => me && dropDist(d) <= d.radius + Math.min(me.acc || 0, 30);

function draw() {
  layer.clearLayers();
  const z = map.getZoom();
  const groups = new Map();
  for (const d of drops) {
    const p = map.project([d.lat, d.lng], z);
    const key = z >= 15 ? d.id : Math.floor(p.x / 56) + ':' + Math.floor(p.y / 56);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(d);
  }
  for (const g of groups.values()) {
    if (g.length === 1) {
      const d = g[0];
      const cls = 'pin' + (inReach(d) && !opened.has(d.id) ? ' near' : '') + (opened.has(d.id) ? ' opened' : '');
      L.marker([d.lat, d.lng], {
        icon: L.divIcon({ className: '', html: `<div class="${cls}">${pinSvg(d.kind)}</div>`, iconSize: [44, 52], iconAnchor: [22, 51] }),
        keyboard: true, title: d.title
      }).on('click', () => showDrop(d.id)).addTo(layer);
    } else {
      const lat = g.reduce((s, d) => s + d.lat, 0) / g.length, lng = g.reduce((s, d) => s + d.lng, 0) / g.length;
      L.marker([lat, lng], { icon: L.divIcon({ className: '', html: `<div class="cluster">${g.length}</div>`, iconSize: [46, 46], iconAnchor: [23, 23] }) })
        .on('click', () => map.fitBounds(L.latLngBounds(g.map(d => [d.lat, d.lng])).pad(.3), { maxZoom: 17 })).addTo(layer);
    }
  }
  const n = drops.length;
  $('#count').textContent = (n ? n + ' ' + plural(n, 'тайник', 'тайника', 'тайников') + ' на экране' : 'тут пока пусто') + (LIVE ? '' : ' · локально');
}
const plural = (n, a, b, c) => { const m = n % 10, h = n % 100; return m === 1 && h !== 11 ? a : m >= 2 && m <= 4 && (h < 12 || h > 14) ? b : c; };

let loadT;
async function load() {
  const b = map.getBounds().pad(.4);
  const bb = { s: Math.max(-90, b.getSouth()), n: Math.min(90, b.getNorth()), w: Math.max(-180, b.getWest()), e: Math.min(180, b.getEast()) };
  try { drops = await store.list(bb); draw(); }
  catch (e) { $('#count').textContent = 'нет связи с базой'; console.error(e); }
}
map.on('moveend', () => {
  ls.set('view', { c: [map.getCenter().lat, map.getCenter().lng], z: map.getZoom() });
  clearTimeout(loadT); loadT = setTimeout(load, 300);
});
map.on('zoomend', draw);
setInterval(() => { if (!document.hidden) load(); }, 60000);

/* ---------- GPS ---------- */
const gpsState = t => { $('#gpsState').textContent = t; };
function onPos(p) {
  const first = !me;
  me = { lat: p.coords.latitude, lng: p.coords.longitude, acc: p.coords.accuracy };
  gpsState(me.acc > 100 ? `GPS неточный: ±${Math.round(me.acc)} м` : '');
  if (!meMarker) {
    meCircle = L.circle([me.lat, me.lng], { radius: me.acc, color: '#2b59ff', weight: 1, fillOpacity: .08, interactive: false }).addTo(map);
    meMarker = L.marker([me.lat, me.lng], { icon: L.divIcon({ className: '', html: '<div class="me"></div>', iconSize: [22, 22], iconAnchor: [11, 11] }), interactive: false, zIndexOffset: 1000 }).addTo(map);
  } else { meMarker.setLatLng([me.lat, me.lng]); meCircle.setLatLng([me.lat, me.lng]).setRadius(me.acc); }
  if (first && !followed) { followed = true; map.setView([me.lat, me.lng], 17); seedDemo(); }
  draw();
  if (current) refreshDropDistance();
}
function onPosErr(e) {
  gpsState(e.code === 1 ? 'Нет доступа к геопозиции — разреши в настройках' : 'Ищу GPS…');
}
function startGps() {
  if (!('geolocation' in navigator)) { gpsState('Браузер не даёт геопозицию'); return; }
  gpsState('Ищу GPS…');
  navigator.geolocation.watchPosition(onPos, onPosErr, { enableHighAccuracy: true, maximumAge: 5000, timeout: 20000 });
}
$('#btnLocate').onclick = () => { if (me) map.setView([me.lat, me.lng], Math.max(map.getZoom(), 17)); else { startGps(); toast('Жду сигнал GPS'); } };

async function seedDemo() {
  if (LIVE || ls.get('seeded') || local.count()) return;
  ls.set('seeded', true);
  const off = (m, deg) => { const r = deg * Math.PI / 180; return [me.lat + m * Math.cos(r) / 111320, me.lng + m * Math.sin(r) / (111320 * Math.cos(me.lat * Math.PI / 180))]; };
  const demo = [
    { kind: 'note', title: 'Записка рядом с тобой', body: 'Привет! Это демо-тайник. Так выглядит записка, которую можно прочесть, только придя на место.', radius: 100, m: 25, a: 40 },
    { kind: 'riddle', title: 'Загадка за углом', question: 'Зимой и летом одним цветом?', answer: 'ёлка', body: 'Верно! Разгаданные загадки остаются открытыми у тебя навсегда.', radius: 100, m: 140, a: 200 },
    { kind: 'gift', title: 'Подарок для первого', body: 'Промокод: ДЕМО-2026. Подарок с лимитом «1» достаётся только первому нашедшему.', radius: 50, max_finds: 1, m: 320, a: 300 }
  ];
  for (const d of demo) { const [lat, lng] = off(d.m, d.a); await local.create({ ...d, lat, lng, author: 'Сюда! (демо)', on_spot: true, demo: true }); }
  load();
}

/* ---------- sheet ---------- */
let current = null;
const sheet = $('#sheet'), body = $('#sheetBody');
function openSheet(html) {
  body.innerHTML = html; body.scrollTop = 0;
  sheet.classList.add('on'); $('#scrim').classList.add('on');
}
function closeSheet() {
  sheet.classList.remove('on'); $('#scrim').classList.remove('on'); current = null;
  if (ring) { map.removeLayer(ring); ring = null; }
}
$('#sheetClose').onclick = closeSheet; $('#scrim').onclick = closeSheet;
addEventListener('keydown', e => { if (e.key === 'Escape') { if (document.body.classList.contains('picking')) endPick(); else closeSheet(); } });
// swipe down to close
{
  let y0 = null;
  sheet.addEventListener('touchstart', e => { y0 = body.scrollTop <= 0 ? e.touches[0].clientY : null; }, { passive: true });
  sheet.addEventListener('touchmove', e => { if (y0 != null && e.touches[0].clientY - y0 > 90) { y0 = null; closeSheet(); } }, { passive: true });
}

/* ---------- drop card ---------- */
function showDrop(id) {
  const d = drops.find(x => x.id === id); if (!d) return;
  current = { d, answer: null, result: null };
  if (ring) map.removeLayer(ring);
  ring = L.circle([d.lat, d.lng], { radius: d.radius, color: KINDS[d.kind].c, weight: 2, dashArray: '6 6', fillOpacity: .08, interactive: false }).addTo(map);
  renderDrop();
  if ((opened.has(d.id) || mine.has(d.id)) && !needsLogin()) tryOpen(true);
}
function renderDrop() {
  const { d, result } = current, k = KINDS[d.kind];
  const dist = dropDist(d), isMine = mine.has(d.id);
  const left = d.max_finds ? Math.max(0, d.max_finds - d.finds) : null;
  let h = `<span class="kindtag" style="background:${k.c}">${glyph(d.kind)}${k.n}</span>
    <h2 id="sheetTitle">${esc(d.title)}</h2>
    <div class="meta"><span>от ${esc(d.author)}</span><span>${ago(d.created_at)}</span><span>нашли: ${d.finds}</span>${d.on_spot ? '' : '<span>поставлен с карты</span>'}${d.demo ? '<span>демо</span>' : ''}</div>
    ${d.hidden ? '<div class="err">Скрыт с карты из-за жалоб. Его видишь только ты, пока модератор не проверит.</div>' : ''}`;
  if (result && result.status === 'ok') {
    h += `<div class="box"><div class="secret">${esc(result.body || '')}</div>${result.photo ? `<img class="secret-img" src="${esc(result.photo)}" alt="Фото из тайника">` : ''}</div>`;
    if (!result.mine) {
      if (!(LIVE ? result.signed : signed.has(d.id))) h += `<label for="gNote">Оставь отметку в журнале <small>видят все, кто нашёл</small></label>
        <textarea id="gNote" maxlength="300" placeholder="Нашёл! Спасибо"></textarea>
        <div class="row"><button class="btn" id="gSend">Записать</button></div>`;
    }
    h += `<h3>Журнал находок</h3>` + (result.log?.length
      ? `<ul class="log">${result.log.map(l => `<li><b>${esc(l.who)}</b><span>${ago(l.at)}</span>${l.note ? `<p>${esc(l.note)}</p>` : ''}</li>`).join('')}</ul>`
      : `<div class="empty">Пока никто не нашёл</div>`);
  } else {
    const timeLocked = d.open_at && new Date(d.open_at) > Date.now() && !isMine;
    const pct = dist == null ? 0 : Math.max(4, Math.min(100, d.radius / Math.max(dist, 1) * 100));
    h += `<div class="box"><div class="locked">${lockSvg}<div>`;
    if (timeLocked) h += `<div class="dist">через ${untilTxt(d.open_at)}</div><div class="hint">Капсула откроется ${fmtDate(d.open_at)}</div>`;
    else if (dist == null) h += `<div class="dist">?</div><div class="hint">Включи геопозицию, чтобы понять, далеко ли тайник</div>`;
    else if (inReach(d)) h += `<div class="dist">Ты на месте</div><div class="hint">Тайник в радиусе ${d.radius} м — открывай</div>`;
    else h += `<div class="dist">${fmtDist(dist)}</div><div class="hint">Подойди ближе ${d.radius} м, чтобы открыть</div>`;
    h += `</div></div>${!timeLocked && dist != null ? `<div class="bar"><i style="width:${pct}%"></i></div>` : ''}</div>`;
    if (left != null) h += `<p class="hint">${left ? `Осталось ${left} из ${d.max_finds}` : 'Подарок уже забрали'}</p>`;
    if (d.question) h += `<label for="ans">Загадка: ${esc(d.question)}</label><input type="text" id="ans" autocomplete="off" placeholder="Твой ответ" value="${esc(current.answer || '')}">`;
    if (result && result.status !== 'ok') h += `<div class="err">${statusText(result)}</div>`;
    const can = isMine || (!timeLocked && inReach(d));
    h += `<div class="row"><button class="btn red" id="openBtn" ${can ? '' : 'disabled'}>${can ? (needsLogin() ? 'Войти и открыть' : 'Открыть тайник') : 'Пока закрыто'}</button></div>`;
    if (needsLogin() && !can) h += `<p class="hint">Чтобы открывать тайники, нужно <button type="button" id="loginLink" style="font-weight:800;text-decoration:underline;padding:0;min-height:0">войти</button>.</p>`;
  }
  h += `<div class="row"><a class="btn ghost" href="https://maps.apple.com/?daddr=${d.lat},${d.lng}&dirflg=w" target="_blank" rel="noopener">Маршрут</a>`;
  if (isMine) h += `<button class="btn ghost" id="delBtn">Удалить</button>`;
  h += `</div>`;
  if (LIVE && !isMine) h += reported.has(d.id)
    ? `<p class="hint" style="text-align:center">Ты пожаловался на этот тайник</p>`
    : `<div class="row"><button class="btn ghost" id="repBtn" style="min-height:44px;font-size:14px;background:none;color:var(--mute);text-decoration:underline">Пожаловаться</button></div>`;
  openSheet(h);
  $('#repBtn')?.addEventListener('click', () => { const dd = current.d; requireLogin(() => renderReport(dd)); });
  $('#openBtn')?.addEventListener('click', () => {
    current.answer = $('#ans')?.value ?? null;
    const id = current.d.id, ans = current.answer;
    requireLogin(() => { showDrop(id); if (current) { current.answer = ans; tryOpen(false); } });
  });
  $('#ans')?.addEventListener('keydown', e => { if (e.key === 'Enter') $('#openBtn').click(); });
  $('#gSend')?.addEventListener('click', sendNote);
  $('#loginLink')?.addEventListener('click', () => { const id = current.d.id; requireLogin(() => showDrop(id)); });
  $('#delBtn')?.addEventListener('click', delDrop);
}
/* ---------- жалобы ---------- */
const REASONS = { spam: 'Спам или реклама', abuse: 'Оскорбления или травля', danger: 'Опасное или незаконное', personal: 'Чужие личные данные', other: 'Другое' };
function renderReport(d, reason, err) {
  current = null;
  openSheet(`<h2 id="sheetTitle">Жалоба</h2>
    <p class="hint" style="font-size:15px">На тайник «${esc(d.title)}» от ${esc(d.author)}. После нескольких жалоб тайник скрывается с карты до проверки.</p>
    <label>Что не так</label>
    <div class="reasons">${Object.entries(REASONS).map(([k, n]) => `<button type="button" data-r="${k}" aria-pressed="${reason === k}">${n}</button>`).join('')}</div>
    <label for="rNote">Подробнее <small>необязательно</small></label>
    <textarea id="rNote" maxlength="300" style="min-height:80px" placeholder="Что именно не так"></textarea>
    ${err ? `<div class="err">${esc(err)}</div>` : ''}
    <div class="row"><button class="btn ghost" id="rCancel">Назад</button><button class="btn red" id="rSend" ${reason ? '' : 'disabled'}>Отправить</button></div>`);
  const note = $('#rNote'); note.value = renderReport.note || '';
  note.oninput = () => { renderReport.note = note.value; };
  body.querySelector('.reasons').onclick = e => { const r = e.target.closest('button')?.dataset.r; if (r) renderReport(d, r); };
  $('#rCancel').onclick = () => { renderReport.note = ''; showDrop(d.id); };
  $('#rSend').onclick = async () => {
    const b = $('#rSend'); b.disabled = true; b.textContent = 'Отправляю…';
    try {
      const r = await remote.report(d.id, reason, note.value.trim());
      renderReport.note = '';
      if (r.status === 'own') return renderReport(d, reason, 'Это твой тайник — его можно просто удалить');
      reported.add(d.id); ls.set('reported', [...reported]);
      if (r.status === 'ok' && r.hidden) { drops = drops.filter(x => x.id !== d.id); draw(); closeSheet(); return toast('Спасибо! Тайник скрыт до проверки'); }
      if (r.status === 'gone') { closeSheet(); load(); return toast('Этого тайника уже нет'); }
      toast(r.status === 'already' ? 'Ты уже жаловался на этот тайник' : 'Спасибо! Жалоба отправлена');
      showDrop(d.id);
    } catch (e) {
      if (e.needLogin) { await auth.logout(); onLogout(); return requireLogin(() => renderReport(d, reason)); }
      renderReport(d, reason, 'Не отправилось: ' + e.message);
    }
  };
}
async function renderMod() {
  current = null;
  openSheet(`<h2 id="sheetTitle">Модерация</h2><div class="empty">Загружаю жалобы…</div>`);
  let q;
  try { q = await remote.modQueue(); }
  catch (e) { return openSheet(`<h2 id="sheetTitle">Модерация</h2><div class="err">${esc(e.message)}</div>`); }
  const card = x => `<div class="box mod" data-id="${esc(x.id)}">
    <span class="kindtag" style="background:${KINDS[x.kind]?.c || '#15131a'}">${KINDS[x.kind] ? glyph(x.kind) : ''}${esc(KINDS[x.kind]?.n || x.kind)}</span>
    <h3 style="margin:8px 0 4px;overflow-wrap:anywhere">${esc(x.title)}</h3>
    <div class="meta"><span>от ${esc(x.author)}</span><span>${ago(x.created_at)}</span><span><b style="color:${x.hidden ? '#c2210a' : 'inherit'}">${x.hidden ? 'скрыт' : 'на карте'}</b></span><span>жалоб: ${x.reports}</span></div>
    ${x.question ? `<p class="hint">Загадка: ${esc(x.question)}</p>` : ''}
    <div class="secret" style="margin-top:10px;font-size:15px;background:#f7f1e6;border-radius:12px;padding:10px">${esc(x.body || '—')}</div>
    ${x.photo ? `<img class="secret-img" src="${esc(x.photo)}" alt="Фото из тайника">` : ''}
    <ul class="log" style="margin-top:8px">${(x.items || []).map(r => `<li><b>${esc(REASONS[r.reason] || r.reason)}</b><span>${ago(r.at)}</span>${r.note ? `<p>${esc(r.note)}</p>` : ''}</li>`).join('')}</ul>
    <div class="row"><button class="btn ghost" data-a="map">На карте</button><button class="btn ghost" data-a="keep">Оставить</button><button class="btn" data-a="delete" style="background:#c2210a">Удалить</button></div>
  </div>`;
  openSheet(`<h2 id="sheetTitle">Модерация</h2>
    <p class="hint" style="font-size:15px">«Оставить» — вернуть тайник на карту и сбросить жалобы. «Удалить» — удалить навсегда.</p>
    ${q.length ? q.map(card).join('') : '<div class="empty">Жалоб нет</div>'}`);
  body.querySelectorAll('.mod').forEach(el => el.onclick = async e => {
    const b = e.target.closest('button[data-a]'); if (!b) return;
    const x = q.find(z => z.id === el.dataset.id), a = b.dataset.a;
    if (a === 'map') { closeSheet(); return map.setView([x.lat, x.lng], 17); }
    if (a === 'delete' && b.dataset.sure !== '1') { b.dataset.sure = '1'; b.textContent = 'Точно?'; return; }
    b.disabled = true;
    try { await remote.modResolve(x.id, a); toast(a === 'delete' ? 'Тайник удалён' : 'Тайник оставлен'); load(); renderMod(); }
    catch (er) { toast('Ошибка: ' + er.message); b.disabled = false; }
  });
}
const lockSvg = '<svg viewBox="0 0 44 44" fill="none" stroke="#15131a" stroke-width="3" stroke-linecap="round"><rect x="8" y="19" width="28" height="20" rx="5" fill="#ffd23f"/><path d="M14 19v-5a8 8 0 0 1 16 0v5"/><path d="M22 27v5"/></svg>';
const statusText = r => ({
  far: r.dist ? `Сервер говорит: до тайника ${fmtDist(r.dist)}. Подойди ближе.` : 'Нужна геопозиция, чтобы открыть.',
  time: `Ещё рано: капсула откроется ${r.open_at ? fmtDate(r.open_at) : 'позже'}.`,
  ask: 'Сначала ответь на загадку.', wrong: 'Неверно. Подумай ещё.',
  empty: 'Опоздал: подарок уже разобрали.', gone: 'Этот тайник удалён.'
}[r.status] || 'Не получилось открыть.');

function refreshDropDistance() {
  if (!current || current.result?.status === 'ok' || !sheet.classList.contains('on')) return;
  if (document.activeElement && /INPUT|TEXTAREA/.test(document.activeElement.tagName)) return;
  current.answer = $('#ans')?.value ?? current.answer;
  renderDrop();
}

async function tryOpen(silent) {
  const { d } = current, b = $('#openBtn');
  if (b) { b.disabled = true; b.textContent = 'Открываю…'; }
  try {
    const r = await store.open(d.id, { lat: me?.lat, lng: me?.lng, answer: d.question ? current.answer : null });
    if (current?.d !== d) return;
    if (silent && r.status !== 'ok') { current.result = null; return renderDrop(); }
    current.result = r;
    if (r.status === 'ok') {
      if (!opened.has(d.id) && !r.mine) { opened.add(d.id); saveSets(); toast('Тайник открыт!'); d.finds++; }
      draw();
    }
    renderDrop();
  } catch (e) {
    if (e.needLogin) { await auth.logout(); onLogout(); const id = d.id; return requireLogin(() => showDrop(id)); }
    toast('Ошибка: ' + e.message); if (current?.d === d) renderDrop();
  }
}
async function sendNote() {
  const t = $('#gNote').value.trim(); if (!t) return;
  $('#gSend').disabled = true;
  try { await store.sign(current.d.id, t); signed.add(current.d.id); saveSets(); toast('Записано в журнал'); await tryOpen(true); }
  catch (e) { toast('Ошибка: ' + e.message); $('#gSend').disabled = false; }
}
async function delDrop() {
  const b = $('#delBtn');
  if (b.dataset.sure !== '1') { b.dataset.sure = '1'; b.textContent = 'Точно удалить?'; b.style.background = '#ff4d2e'; b.style.color = '#fff'; return; }
  try { await store.remove(current.d.id); mine.delete(current.d.id); saveSets(); closeSheet(); toast('Тайник удалён'); load(); }
  catch (e) { toast('Ошибка: ' + e.message); }
}

/* ---------- create ---------- */
let draft = null, photoBlob = null;
$('#btnDrop').onclick = () => requireLogin(() => {
  draft = { kind: 'note', where: me ? 'here' : 'map', radius: 50, lat: null, lng: null };
  photoBlob = null; renderForm();
});
function renderForm(err) {
  const k = draft.kind;
  let h = `<h2 id="sheetTitle">Новый тайник</h2>
  <label>Что оставляешь</label>
  <div class="kinds">${Object.entries(KINDS).map(([id, x]) => `<button type="button" data-k="${id}" aria-pressed="${id === k}">${glyph(id, id === k ? '#fffaf0' : x.c)}${x.n}</button>`).join('')}</div>
  <p class="hint">${KINDS[k].tip}</p>
  <label for="fTitle">Название <small>видно всем на карте</small></label>
  <input type="text" id="fTitle" maxlength="80" placeholder="${k === 'gift' ? 'Подарок у старого дуба' : 'Посмотри под скамейкой'}" value="${esc(draft.title || '')}">
  ${k === 'riddle' ? `<label for="fQ">Загадка <small>видна всем</small></label><input type="text" id="fQ" maxlength="200" value="${esc(draft.question || '')}" placeholder="Что можно увидеть с закрытыми глазами?">
  <label for="fA">Ответ</label><input type="text" id="fA" maxlength="80" autocomplete="off" value="${esc(draft.answer || '')}" placeholder="сон">` : ''}
  <label for="fBody">${k === 'photo' ? 'Подпись' : 'Что внутри'} <small>откроется только на месте</small></label>
  <textarea id="fBody" maxlength="2000" placeholder="${k === 'gift' ? 'Промокод, ссылка или где именно спрятан подарок' : 'Напиши что-нибудь тому, кто дойдёт сюда'}">${esc(draft.body || '')}</textarea>
  <label>Фото ${k === 'photo' ? '' : '<small>необязательно</small>'}</label>
  <label class="filebtn" for="fPhoto"><input type="file" id="fPhoto" accept="image/*">${photoBlob ? 'Заменить фото' : 'Сделать или выбрать фото'}</label>
  ${photoBlob ? `<img class="photo-prev" src="${URL.createObjectURL(photoBlob)}" alt="Превью">` : ''}
  ${k === 'capsule' ? `<label for="fOpen">Откроется не раньше</label><input type="datetime-local" id="fOpen" value="${esc(draft.open || '')}">` : ''}
  ${k === 'gift' ? `<label>Сколько человек могут забрать</label><div class="seg" id="fMax">${[[1, 'Один'], [3, 'Трое'], [10, 'Десять'], [0, 'Все']].map(([v, n]) => `<button type="button" data-v="${v}" aria-pressed="${(draft.max ?? 1) === v}">${n}</button>`).join('')}</div>` : ''}
  <label>Радиус открытия</label>
  <div class="seg" id="fRad">${[[30, '30 м'], [50, '50 м'], [150, '150 м'], [500, '500 м']].map(([v, n]) => `<button type="button" data-v="${v}" aria-pressed="${draft.radius === v}">${n}</button>`).join('')}</div>
  <label>Где</label>
  <div class="seg" id="fWhere"><button type="button" data-v="here" aria-pressed="${draft.where === 'here'}">Где я стою</button><button type="button" data-v="map" aria-pressed="${draft.where === 'map'}">${draft.where === 'map' && draft.lat != null ? 'Выбрано на карте' : 'Выбрать на карте'}</button></div>
  <p class="hint">${draft.where === 'here' ? (me ? `Твоя точка, точность ±${Math.round(me.acc)} м` : 'Жду GPS…') : draft.lat != null ? `${draft.lat.toFixed(5)}, ${draft.lng.toFixed(5)} · такие тайники помечаются «поставлен с карты»` : 'Нажми, чтобы указать точку'}</p>
  ${LIVE ? `<p class="hint">Подпись: <b>${esc(authorName())}</b> · ник меняется в профиле</p>` : `<label for="fName">Подпись автора</label>
  <input type="text" id="fName" maxlength="40" placeholder="аноним" value="${esc(myName)}">`}
  ${err ? `<div class="err">${esc(err)}</div>` : ''}
  <div class="row"><button class="btn red" id="fSave">Спрятать тайник</button></div>
  ${LIVE ? '' : '<div class="mode">Локальный режим: тайник увидишь только ты на этом телефоне. Подключи общую базу в настройках, чтобы тайники видели все.</div>'}`;
  openSheet(h);
  body.querySelectorAll('.kinds button').forEach(b => b.onclick = () => { keep(); draft.kind = b.dataset.k; renderForm(); });
  $('#fRad').onclick = e => { const v = e.target.closest('button')?.dataset.v; if (v) { keep(); draft.radius = +v; renderForm(); } };
  $('#fMax')?.addEventListener('click', e => { const v = e.target.closest('button')?.dataset.v; if (v != null) { keep(); draft.max = +v; renderForm(); } });
  $('#fWhere').onclick = e => {
    const v = e.target.closest('button')?.dataset.v; if (!v) return; keep();
    if (v === 'map') return startPick();
    draft.where = 'here'; renderForm();
  };
  $('#fPhoto').onchange = async e => {
    const f = e.target.files[0]; if (!f) return; keep();
    try { photoBlob = await shrink(f); } catch { toast('Не удалось прочитать фото'); }
    renderForm();
  };
  $('#fSave').onclick = save;
}
function keep() {
  draft.title = $('#fTitle')?.value ?? draft.title; draft.body = $('#fBody')?.value ?? draft.body;
  draft.question = $('#fQ')?.value ?? draft.question; draft.answer = $('#fA')?.value ?? draft.answer;
  draft.open = $('#fOpen')?.value ?? draft.open;
  const n = $('#fName')?.value; if (n != null) { myName = n.trim(); ls.set('name', myName); }
}
function shrink(file) {
  return new Promise((res, rej) => {
    const img = new Image(), url = URL.createObjectURL(file);
    img.onload = () => {
      const s = Math.min(1, 1400 / Math.max(img.naturalWidth, img.naturalHeight));
      const c = document.createElement('canvas'); c.width = Math.round(img.naturalWidth * s); c.height = Math.round(img.naturalHeight * s);
      c.getContext('2d').drawImage(img, 0, 0, c.width, c.height); URL.revokeObjectURL(url);
      c.toBlob(b => b ? res(b) : rej(), 'image/jpeg', .82);
    };
    img.onerror = rej; img.src = url;
  });
}
async function save() {
  keep();
  const k = draft.kind;
  if (!draft.title?.trim()) return renderForm('Дай тайнику название');
  if (k === 'riddle' && (!draft.question?.trim() || !draft.answer?.trim())) return renderForm('Нужны загадка и ответ');
  if (k === 'photo' && !photoBlob) return renderForm('Добавь фото');
  if (k !== 'photo' && !draft.body?.trim() && !photoBlob) return renderForm('Положи что-нибудь внутрь');
  if (k === 'capsule' && (!draft.open || new Date(draft.open) <= Date.now())) return renderForm('Выбери дату в будущем');
  let lat, lng;
  if (draft.where === 'here') { if (!me) return renderForm('Нет GPS. Подожди сигнал или выбери точку на карте'); ({ lat, lng } = me); }
  else { if (draft.lat == null) return renderForm('Выбери точку на карте'); ({ lat, lng } = draft); }
  const b = $('#fSave'); b.disabled = true; b.textContent = photoBlob ? 'Загружаю фото…' : 'Прячу…';
  try {
    const id = await store.create({
      lat, lng, kind: k, title: draft.title.trim(), body: (draft.body || '').trim(), author: authorName(),
      radius: draft.radius, on_spot: draft.where === 'here',
      question: k === 'riddle' ? draft.question.trim() : null, answer: k === 'riddle' ? draft.answer.trim() : null,
      open_at: k === 'capsule' ? new Date(draft.open).toISOString() : null,
      max_finds: k === 'gift' ? (draft.max ?? 1) || null : null
    }, photoBlob);
    mine.add(id); saveSets(); draft = null; photoBlob = null;
    closeSheet(); toast('Тайник спрятан!'); map.setView([lat, lng], Math.max(map.getZoom(), 17));
    await load(); showDrop(id);
  } catch (e) {
    if (e.needLogin) { await auth.logout(); onLogout(); return requireLogin(() => renderForm()); }
    renderForm('Не сохранилось: ' + e.message);
  }
}

/* pick on map */
let pickMarker = null;
function startPick() {
  sheet.classList.remove('on'); $('#scrim').classList.remove('on');
  document.body.classList.add('picking'); $('#pickBar').classList.add('on'); $('#pickTip').classList.add('on');
  if (draft.lat != null) map.setView([draft.lat, draft.lng]);
  pickMarker = L.marker(map.getCenter(), { icon: L.divIcon({ className: '', html: `<div class="pick">${pinSvg(draft.kind)}</div>`, iconSize: [44, 52], iconAnchor: [22, 51] }), interactive: false, zIndexOffset: 2000 }).addTo(map);
  map.on('move', movePick);
}
const movePick = () => pickMarker?.setLatLng(map.getCenter());
function endPick(ok) {
  map.off('move', movePick);
  if (pickMarker) { map.removeLayer(pickMarker); pickMarker = null; }
  document.body.classList.remove('picking'); $('#pickBar').classList.remove('on'); $('#pickTip').classList.remove('on');
  if (ok) { const c = map.getCenter(); draft.lat = c.lat; draft.lng = c.lng; draft.where = 'map'; }
  if (draft) renderForm();
}
$('#pickOk').onclick = () => endPick(true);
$('#pickCancel').onclick = () => endPick(false);

/* ---------- list ---------- */
let listTab = 'near';
$('#btnList').onclick = () => renderList();
function renderList() {
  current = null;
  let items = drops.map(d => ({ d, dist: dropDist(d) }));
  if (listTab === 'mine') items = items.filter(x => mine.has(x.d.id));
  if (listTab === 'found') items = items.filter(x => opened.has(x.d.id));
  items.sort((a, b) => (a.dist ?? 1e12) - (b.dist ?? 1e12));
  const tabs = [['near', 'Рядом'], ['mine', 'Мои'], ['found', 'Найденные']];
  openSheet(`<div class="tabs">${tabs.map(([v, n]) => `<button type="button" data-v="${v}" aria-pressed="${listTab === v}">${n}</button>`).join('')}</div>
    <h2 id="sheetTitle" style="font-size:20px">${{ near: 'Тайники на карте', mine: 'Мои тайники', found: 'Я нашёл' }[listTab]}</h2>
    <p class="hint">Показаны тайники в видимой части карты. Подвинь карту, чтобы увидеть другие.</p>
    ${items.length ? `<ul class="list">${items.map(({ d, dist }) => `<li><button type="button" data-id="${esc(d.id)}">
      <span class="ic" style="background:${KINDS[d.kind].c}">${glyph(d.kind)}</span>
      <span class="t">${esc(d.title)}<small>${KINDS[d.kind].n} · ${esc(d.author)} · ${ago(d.created_at)}</small></span>
      <span class="d">${opened.has(d.id) ? 'открыт' : fmtDist(dist)}</span></button></li>`).join('')}</ul>`
      : `<div class="empty">${listTab === 'near' ? 'Здесь пока нет тайников. Оставь первый!' : 'Пока пусто'}</div>`}`);
  body.querySelector('.tabs').onclick = e => { const v = e.target.closest('button')?.dataset.v; if (v) { listTab = v; renderList(); } };
  body.querySelectorAll('.list button').forEach(b => b.onclick = () => {
    const d = drops.find(x => x.id === b.dataset.id);
    map.setView([d.lat, d.lng], Math.max(map.getZoom(), 17)); showDrop(d.id);
  });
}

/* ---------- settings ---------- */
$('#btnSettings').onclick = renderSettings;
function renderSettings() {
  current = null;
  const standalone = matchMedia('(display-mode: standalone)').matches || navigator.standalone;
  const u = LIVE && auth.user;
  let h = `<h2 id="sheetTitle">Профиль</h2>`;
  if (LIVE && !u) h += `<p class="hint" style="font-size:15px">Войди по почте, чтобы прятать и открывать тайники. Пароль не нужен — придёт код.</p>
    <div class="row"><button class="btn red" id="sLogin">Войти по почте</button></div>`;
  else h += `${u ? `<p class="hint" style="font-size:15px">Вошёл как <b>${esc(u.email)}</b></p>` : ''}
    <label for="sName">Твой ник <small>подписывает тайники и находки</small></label>
    <input type="text" id="sName" maxlength="40" placeholder="аноним" value="${esc(LIVE ? profileName : myName)}">
    ${LIVE ? `<div class="row"><button class="btn ghost" id="sSaveName">Сохранить ник</button></div>` : ''}
    <div class="meta" style="margin-top:12px"><span>Спрятал: ${mine.size}</span><span>Нашёл: ${opened.size}</span></div>
    ${u && isAdmin ? `<div class="row"><button class="btn" id="sMod">Модерация жалоб</button></div>` : ''}`;
  h += `<div class="mode ${LIVE ? 'live' : ''}">${LIVE ? 'Общая база подключена: тайники видят все пользователи.' : 'Локальный режим: тайники хранятся только на этом устройстве.'}</div>
  ${standalone ? '' : `<h3>Поставить на iPhone</h3><p class="hint" style="font-size:15px">Открой в Safari → кнопка «Поделиться» → «На экран Домой». Приложение откроется во весь экран, как обычное.</p>`}
  ${u ? `<div class="row"><button class="btn ghost" id="sLogout">Выйти из аккаунта</button></div>` : ''}
  <details style="margin-top:18px"><summary style="font-weight:800;cursor:pointer;min-height:44px;display:flex;align-items:center">Подключение к базе (для разработчика)</summary>
    <label for="sUrl">Supabase URL</label><input type="text" id="sUrl" autocomplete="off" value="${esc(cfgOverride?.url || '')}" placeholder="https://xxxx.supabase.co">
    <label for="sKey">Anon / publishable key</label><input type="text" id="sKey" autocomplete="off" value="${esc(cfgOverride?.key || '')}" placeholder="${esc(window.TAINIK_CONFIG?.url ? 'берётся из config.js' : 'sb_publishable_…')}">
    <div class="row"><button class="btn ghost" id="sSaveCfg">Сохранить и перезапустить</button></div>
    <p class="hint">Пустые поля — использовать config.js.</p>
  </details>`;
  openSheet(h);
  $('#sLogin')?.addEventListener('click', () => requireLogin(renderSettings));
  if (!LIVE) $('#sName').oninput = e => { myName = e.target.value.trim(); ls.set('name', myName); };
  $('#sSaveName')?.addEventListener('click', async e => {
    const nick = $('#sName').value.trim(); if (!nick) return toast('Ник не может быть пустым');
    e.target.disabled = true;
    try { await remote.saveProfile(auth.user.id, nick); profileName = nick; ls.set('profileName', nick); toast('Ник сохранён. Новые тайники будут подписаны им'); }
    catch (er) { toast('Ошибка: ' + er.message); }
    e.target.disabled = false;
  });
  $('#sMod')?.addEventListener('click', renderMod);
  $('#sLogout')?.addEventListener('click', async () => { await auth.logout(); onLogout(); draw(); renderSettings(); toast('Ты вышел'); });
  $('#sSaveCfg').onclick = () => {
    const url = $('#sUrl').value.trim(), key = $('#sKey').value.trim();
    ls.set('cfg', url && key ? { url, key } : null); location.reload();
  };
}

/* ---------- boot ---------- */
load();
startGps();
if (LIVE && auth.user) syncMine();
if ('serviceWorker' in navigator && location.protocol === 'https:') navigator.serviceWorker.register('sw.js').catch(() => {});
}
