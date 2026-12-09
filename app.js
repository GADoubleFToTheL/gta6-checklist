import {
  nextIndex, itemStatus, urgency, openNow, redItems, itemChapter, missionIndexById,
  defaultState, sanitizeState, safeHttpsUrl, mapTarget, spotLink, spotCategoryLink,
  moneyPlan, goalMatch, encodeShare, decodeShare, FAMILY_SAVINGS_CAP, sideChapter, sideState, sideExpired,
  matchesQuery, similarMissions, deckProgress, currentDeck, deckAnimalKey, animalMatches,
} from './logic.js';
import { icon } from './icons.js';
import { scene, sceneFor, missionArt, SCENE_NAMES } from './art.js';

const STORAGE_KEY = 'gta6-checklist-v1';
const CATEGORIES = ['Vorbereitung', 'Geld', 'Missable', 'Beziehung Lucia', 'Waffe', 'Kleidung', 'Sammelobjekt', 'Fahrzeug'];

let missions = [];
let items = [];
let sideMissions = [];
let chapters = {};
let state = defaultState();
let tab = 'now';
let sub = null; // Unterseite im Reiter „Mehr“
let storyQuery = '';
let sideQuery = '';
const SIDE_FILTER_KEY = 'gta6-side-filter';
let sideFilter = (() => { try { return localStorage.getItem(SIDE_FILTER_KEY) || 'avail'; } catch { return 'avail'; } })();
let itemFilters = { q: '', status: 'offen', chapter: '', category: '' };
let moneyInputs = { cash: '', checking: '', savings: '' };
let showLater = false;
// Fundorte (GTABase-Marker), werden erst beim Öffnen des Reiters geladen
let spots = null;
let spotsLoading = null;
let spotIndex = [];
let spotGroup = 'all';
let spotQuery = '';
let spotCat = null;
let spotCatQuery = '';
let spotCatFilter = 'all';
let spotLimit = 150;
let spotRegion = Number(localStorage.getItem('gta6-spot-region') ?? -1); // -1 = alle Gebiete
let spotSort = 'az'; // 'az' | 'area' | 'type'
let spotType = 'all'; // Art-Filter in der Kategorie (z. B. „Motorrad“, „Revolver“)
const openChapters = new Set();
const revealed = new Set(); // nur für diese Sitzung aufgedeckte Spoiler

/* ---------- Hilfsfunktionen ---------- */

/** Sicherer DOM-Builder: Text immer als Textknoten, nie als HTML. */
function h(tag, attrs = {}, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v === false || v == null) continue;
    if (k === 'class') el.className = v;
    else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const kid of kids.flat(Infinity)) {
    if (kid == null || kid === false) continue;
    el.append(kid.nodeType ? kid : document.createTextNode(String(kid)));
  }
  return el;
}

const chapterLabel = (c) => (c === 0 ? 'Prolog' : `Kapitel ${c}`);
const chapterName = (c) => chapters[c] || '';
/** „Kapitel 2 · Paradise Lost“ – ohne doppeltes „Prolog · Prolog“. */
const chapterLine = (c) => [...new Set([chapterLabel(c), chapterName(c)].filter(Boolean))].join(' · ');
const mName = (m) => m.nameDe || m.name;
const mAlt = (m) => (m.nameDe && m.nameDe !== m.name ? m.name : '');
const norm = (t) => String(t || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]+/g, ' ').trim();
const fmt = (n) => `${n.toLocaleString('de-DE')} $`;
const nextIdx = () => nextIndex(missions, state.lastCompletedMissionId);
/** Story-Fortschritt in Prozent (gespielte Story-Einträge). */
const storyPercent = () => Math.round((Math.min(nextIdx(), missions.length) / missions.length) * 100);
function progressBar(label) {
  const pct = storyPercent();
  return h('div', { class: 'story-progress', role: 'progressbar', 'aria-valuenow': pct, 'aria-valuemin': 0, 'aria-valuemax': 100, 'aria-label': 'Story-Fortschritt' },
    h('div', { class: 'track' }, h('i', { style: `width:${pct}%` })),
    h('span', { class: 'pct' }, `${pct} %`, label && h('span', { class: 'lbl' }, ` ${label}`)));
}
const curMission = () => missions[Math.min(nextIdx(), missions.length - 1)];
const curChapter = () => curMission().chapter;
const status = (it) => itemStatus(it, state, missions);
const spoiler = () => state.settings.spoilerProtection;
const missionById = (id) => missions.find((m) => m.id === id);
const sideDone = (x) => !!(state.doneSide[x.id] || (x.item && state.doneItems[x.item]));
/** Verpasst: Zeitfenster vorbei (`until`) oder verknüpfte Aufgabe verpasst (z. B. Kapitel vorbei). */
const sideMissed = (x) => !sideDone(x) && (sideExpired(x, missions, nextIdx())
  || (!!x.item && (() => { const it = items.find((i) => i.id === x.item); return it ? status(it) === 'verpasst' : false; })()));
const sideById = (id) => sideMissions.find((x) => x.id === id);
/** done | missed | locked | available – siehe sideState in logic.js. */
const sideStatus = (x) => sideState(x, {
  missions, next: nextIdx(),
  isDone: (id) => { const s = sideById(id); return !!s && sideDone(s); },
  isMissed: (id) => { const s = sideById(id); return !!s && sideMissed(s); },
});
const reducedMotion = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;

function art(m, title = '') {
  const a = m.art || { loc: sceneFor(m.chapter ?? 1), motif: 'pin' };
  return missionArt(a, { seed: m.id, title });
}

/* ---------- Vorschaubilder ----------
   Jede Illustration wird einmal als SVG gezeichnet, in ein kleines PNG umgerechnet und im Browser-Cache
   abgelegt. Listen zeigen dann nur noch leichte <img>-Elemente – schnell auch auf älteren Handys. */

const THUMB_STORE = 'gta6-thumbs-v1';
const THUMB_W = 228; const THUMB_H = 128;
const thumbUrl = new Map(); // id -> Object-URL des PNG
const thumbJobs = new Map(); // id -> Promise
const thumbSource = new Map();
let thumbObserver = null;
let thumbChain = Promise.resolve();

const thumbKey = (m) => {
  const a = m.art || {};
  return new Request(`${location.origin}${location.pathname.replace(/[^/]*$/, '')}__thumb/${encodeURIComponent(m.id)}/${a.loc}-${a.motif}-${a.time}.png`);
};

async function renderThumbPng(m) {
  const svg = art(m);
  svg.setAttribute('width', '320');
  svg.setAttribute('height', '180');
  const svgUrl = URL.createObjectURL(new Blob([new XMLSerializer().serializeToString(svg)], { type: 'image/svg+xml' }));
  try {
    const img = new Image();
    img.src = svgUrl;
    await img.decode();
    const c = document.createElement('canvas');
    c.width = THUMB_W; c.height = THUMB_H;
    c.getContext('2d').drawImage(img, 0, 0, THUMB_W, THUMB_H);
    return await new Promise((res, rej) => c.toBlob((b) => (b ? res(b) : rej(new Error('toBlob'))), 'image/png'));
  } finally {
    URL.revokeObjectURL(svgUrl);
  }
}

/** PNG-Vorschau holen: aus dem Cache oder neu erzeugen (nacheinander, damit die Oberfläche flüssig bleibt). */
function getThumb(m) {
  if (thumbUrl.has(m.id)) return Promise.resolve(thumbUrl.get(m.id));
  if (thumbJobs.has(m.id)) return thumbJobs.get(m.id);
  const job = (thumbChain = thumbChain.then(async () => {
    let blob = null;
    const store = 'caches' in window ? await caches.open(THUMB_STORE).catch(() => null) : null;
    const hit = store && await store.match(thumbKey(m)).catch(() => null);
    if (hit) blob = await hit.blob();
    else {
      await new Promise((r) => setTimeout(r, 0));
      blob = await renderThumbPng(m);
      store?.put(thumbKey(m), new Response(blob, { headers: { 'content-type': 'image/png' } })).catch(() => {});
    }
    const url = URL.createObjectURL(blob);
    thumbUrl.set(m.id, url);
    return url;
  }).catch(() => null));
  thumbJobs.set(m.id, job);
  return job;
}

function thumbImg(m) {
  thumbSource.set(m.id, m);
  const url = thumbUrl.get(m.id);
  const img = h('img', { alt: '', decoding: 'async', draggable: 'false', 'data-thumb': m.id, src: url || null });
  if (url) return img;
  const fill = () => getThumb(m).then((u) => { if (u) { img.src = u; img.classList.add('in'); } });
  if (!('IntersectionObserver' in window)) { fill(); return img; }
  thumbObserver ||= new IntersectionObserver((entries) => {
    for (const e of entries) {
      if (!e.isIntersecting) continue;
      thumbObserver.unobserve(e.target);
      const src = thumbSource.get(e.target.dataset.thumb);
      if (src) getThumb(src).then((u) => { if (u) { e.target.src = u; e.target.classList.add('in'); } });
    }
  }, { rootMargin: '300px 0px' });
  thumbObserver.observe(img);
  return img;
}

/** Restliche Vorschaubilder in Leerlaufzeit vorbereiten – zuerst das aktuelle Kapitel. */
function warmThumbs() {
  const c = curChapter();
  const all = [...missions, ...sideMissions];
  const chapterOf = (x) => (x.chapter ?? sideChapter(x, missions) ?? 9);
  const todo = all.filter((x) => !thumbUrl.has(x.id)).sort((a, b) => Math.abs(chapterOf(a) - c) - Math.abs(chapterOf(b) - c));
  const idle = window.requestIdleCallback || ((f) => setTimeout(() => f({ timeRemaining: () => 10 }), 80));
  const step = (deadline) => {
    let n = 0;
    while (todo.length && deadline.timeRemaining() > 4 && n < 3) { getThumb(todo.shift()); n++; }
    if (todo.length) thumbChain.then(() => idle(step));
  };
  idle(step);
}

function loadState() {
  try { return sanitizeState(JSON.parse(localStorage.getItem(STORAGE_KEY)), missions); } catch { return defaultState(); }
}

function save(next) {
  state = next;
  try { localStorage.setItem(STORAGE_KEY, JSON.stringify(state)); } catch { snack('Speichern fehlgeschlagen (Speicher voll oder gesperrt).'); }
  render();
}

/* ---------- Meldungsleiste ---------- */

let snackTimer;
function snack(msg, action) {
  const el = document.getElementById('snack');
  const hide = () => { clearTimeout(snackTimer); el.hidden = true; };
  el.replaceChildren(h('span', {}, msg), action && h('button', { onclick: () => { hide(); action.run(); } }, action.label));
  el.hidden = false;
  el.classList.remove('show'); void el.offsetWidth; el.classList.add('show');
  clearTimeout(snackTimer);
  snackTimer = setTimeout(hide, action ? 7000 : 4000);
}
const undoTo = (prev) => ({ label: 'Rückgängig', run: () => save(prev) });

/* ---------- Zustand ändern ---------- */

function setDone(id, done) {
  const prev = state;
  const doneItems = { ...state.doneItems };
  if (done) doneItems[id] = true; else delete doneItems[id];
  save({ ...state, doneItems });
  if (done && navigator.vibrate && !reducedMotion()) navigator.vibrate(12);
  snack(`${done ? 'Erledigt' : 'Wieder offen'}: ${items.find((x) => x.id === id)?.title || id}`, undoTo(prev));
}

function setMissed(id, missed) {
  const prev = state;
  const missedItems = { ...state.missedItems };
  if (missed) missedItems[id] = true; else delete missedItems[id];
  save({ ...state, missedItems });
  snack(`${missed ? 'Als verpasst markiert' : 'Nicht mehr verpasst'}: ${items.find((x) => x.id === id)?.title || id}`, undoTo(prev));
}

function setProgress(missionId, msg) {
  const prev = state;
  save({ ...state, lastCompletedMissionId: missionId });
  if (msg) snack(msg, undoTo(prev));
}

/** Diese Mission spiele ich gerade: alle davor gelten als gespielt. */
function playingNow(m) {
  const i = missions.indexOf(m);
  setProgress(i > 0 ? missions[i - 1].id : null, `Du spielst jetzt „${mName(m)}“`);
}

function toggleSide(x) {
  const prev = state;
  const done = sideDone(x);
  const doneSide = { ...state.doneSide };
  const doneItems = { ...state.doneItems };
  if (done) { delete doneSide[x.id]; if (x.item) delete doneItems[x.item]; } else { doneSide[x.id] = true; if (x.item) doneItems[x.item] = true; }
  save({ ...state, doneSide, doneItems });
  snack(`${done ? 'Wieder offen' : 'Erledigt'}: ${x.nameDe}`, undoTo(prev));
}

/* ---------- Blatt (Dialog) ---------- */

const dlg = () => document.getElementById('dlg');
function openSheet(...content) {
  const d = dlg();
  d.replaceChildren(
    h('div', { class: 'grab', 'aria-hidden': 'true' }),
    h('button', { class: 'close', 'aria-label': 'Schließen', onclick: closeSheet }, icon('x', 20)),
    ...content.filter(Boolean));
  if (!d.open) { d.showModal(); armBack(); }
  d.scrollTop = 0;
}
const closeSheet = () => { if (dlg().open) dlg().close(); };

/** Ja/Nein-Abfrage. `gate`: Checkbox, die vor „OK“ angehakt sein muss. */
function confirmSheet(title, body, okLabel, gate) {
  return new Promise((resolve) => {
    const d = dlg();
    let result = false;
    const ok = h('button', { class: 'btn btn-primary', disabled: gate ? !gate.checked : false, onclick: () => { result = true; closeSheet(); } }, okLabel);
    if (gate) gate.addEventListener('change', () => { ok.disabled = !gate.checked; });
    d.addEventListener('close', () => resolve(result), { once: true });
    openSheet(h('div', { class: 'sheet-body no-art' }, h('h2', {}, title), body,
      h('div', { class: 'btn-row' }, h('button', { class: 'btn', onclick: closeSheet }, 'Abbrechen'), ok)));
  });
}

/* ---------- Wischen auf Zeilen ---------- */

function addSwipe(el, { right, left }) {
  const LIMIT = 64;
  let x0 = 0; let y0 = 0; let pid = null; let mode = null; let dx = 0;
  const reset = () => { el.style.transform = ''; el.classList.remove('swiping', 'sw-right', 'sw-left'); };
  el.addEventListener('pointerdown', (e) => {
    if (e.pointerType === 'mouse' || e.target.closest('a, .cb, .icon-btn')) return;
    x0 = e.clientX; y0 = e.clientY; pid = e.pointerId; mode = null; dx = 0;
  });
  el.addEventListener('pointermove', (e) => {
    if (e.pointerId !== pid) return;
    const mx = e.clientX - x0; const my = e.clientY - y0;
    if (mode === null) {
      if (Math.abs(mx) > 12 && Math.abs(mx) > Math.abs(my) * 1.5) { mode = 'x'; el.setPointerCapture(pid); el.classList.add('swiping'); }
      else if (Math.abs(my) > 12) { mode = 'y'; pid = null; return; }
    }
    if (mode !== 'x') return;
    dx = Math.max(-110, Math.min(110, mx));
    el.style.transform = `translateX(${dx}px)`;
    el.classList.toggle('sw-right', dx > LIMIT);
    el.classList.toggle('sw-left', dx < -LIMIT);
  });
  const end = (e) => {
    if (e.pointerId !== pid) return;
    pid = null;
    if (mode !== 'x') return;
    reset();
    el.dataset.swiped = '1';
    setTimeout(() => { delete el.dataset.swiped; }, 80);
    if (e.type === 'pointerup') { if (dx > LIMIT) right(); else if (dx < -LIMIT) left(); }
  };
  el.addEventListener('pointerup', end);
  el.addEventListener('pointercancel', end);
}

/* ---------- Bausteine ---------- */

function checkbox(on, label, onToggle, missed = false) {
  return h('button', { class: `cb ${on ? 'on' : ''} ${missed ? 'missed' : ''}`, role: 'checkbox', 'aria-checked': on, 'aria-label': label,
    onclick: (e) => { e.stopPropagation(); onToggle(); } }, h('span', { class: 'box' }, on ? icon('check', 16) : null));
}

function sectionH(text, count) {
  return h('div', { class: 'section-h' }, text, count != null && h('span', { class: 'count' }, count));
}

function deadlineText(it) {
  const lost = missionById(it.lostAt?.mission);
  if (!lost) return 'Kein Zeitlimit bekannt';
  return it.lostAt.when === 'start' ? `Bis vor „${mName(lost)}“` : `Bis Ende „${mName(lost)}“`;
}

/** Zeile für eine Checklisten-Aufgabe. */
function itemRow(it, { context = 'list' } = {}) {
  const st = status(it);
  const done = st === 'erledigt';
  const missed = st === 'verpasst';
  const urg = st === 'offen' ? urgency(it, missions, nextIdx()) : 'normal';
  const target = mapTarget(it, state);
  const subParts = [];
  if (missed) subParts.push('Verpasst');
  else if (context !== 'urgent') subParts.push(deadlineText(it));
  else subParts.push(it.location || it.category);
  const row = h('div', { class: `li ${done ? 'done' : ''} ${missed ? 'missed' : ''} ${!done && !missed && urg === 'rot' && context !== 'urgent' ? 'urgent' : ''} ${!done && !missed && urg === 'orange' ? 'soon' : ''}`,
    role: 'button', tabindex: 0, onclick: () => { if (!row.dataset.swiped) showItem(it); }, onkeydown: (e) => { if (e.key === 'Enter') showItem(it); } },
  checkbox(done, `${it.title} erledigt`, () => { if (!missed) setDone(it.id, !done); }, missed),
  h('div', { class: 'main' },
    h('div', { class: 't' }, it.title),
    h('div', { class: 'sub' }, subParts.join(' · '),
      goalMatch(it, 'any') && h('span', { class: 'meta-ic', title: 'Zählt für Trophäen/100 %' }, h('span', { class: 'sep' }, '·'), icon('trophy', 14)),
      it.confidence === 'umstritten' && h('span', {}, h('span', { class: 'sep' }, '·'), 'unsicher'))),
  h('div', { class: 'trail' },
    target.kind !== 'map' && h('a', { class: 'icon-btn', href: target.url, target: '_blank', rel: 'noopener noreferrer', 'aria-label': 'Auf der Karte zeigen', onclick: (e) => e.stopPropagation() }, icon('map-pin', 19))));
  addSwipe(row, { right: () => { if (!missed) setDone(it.id, !done); }, left: () => showItem(it) });
  return row;
}

/** Zeile für eine Story-Mission. */
function missionRow(m, next, { searched = false } = {}) {
  const i = missions.indexOf(m);
  const done = i < next;
  const current = i === next;
  const subParts = [m.step ? 'Story-Aufgabe' : null, searched ? chapterLabel(m.chapter) : null].filter(Boolean);
  return h('button', { class: `li ${done ? 'done' : ''} ${current ? 'current' : ''}`, onclick: () => showMission(m) },
    h('div', { class: 'thumb' }, thumbImg(m), done && h('span', { class: 'badge' }, icon('check', 12))),
    h('div', { class: 'main' },
      h('div', { class: 't' }, mName(m)),
      mAlt(m) && h('div', { class: 'en' }, mAlt(m)),
      subParts.length > 0 && h('div', { class: 'sub' }, subParts.join(' · '))),
    h('div', { class: 'trail' },
      current && h('span', { class: 'pill now' }, 'Jetzt'),
      m.pointOfNoReturn && h('span', { class: 'pill warn', title: 'Point of no Return: danach gibt es kein Zurück' }, icon('triangle-alert', 12), 'Kein Zurück'),
      icon('chevron-right', 18)));
}

function hiddenRow(text, onReveal, anchor = null) {
  return h('button', { class: 'li-more', 'data-anchor': anchor, onclick: onReveal }, icon('eye', 18), h('span', {}, text), h('span', { style: 'margin-left:auto' }, icon('chevron-down', 16)));
}

/** Aufgedeckte Liste wieder einklappen; danach die Stelle zeigen, an der aufgeklappt wurde. */
function collapseRow(text, anchor, onCollapse) {
  return h('button', { class: 'li-more collapse', onclick: () => { onCollapse(); render(); keepInView(anchor); } },
    icon('eye-off', 18), h('span', {}, text), h('span', { style: 'margin-left:auto' }, icon('chevron-up', 16)));
}

function keepInView(anchor) {
  if (!anchor) return;
  requestAnimationFrame(() => document.querySelector(`[data-anchor="${CSS.escape(anchor)}"]`)?.scrollIntoView({ block: 'nearest' }));
}

/** Kapitelkopf mit Fortschritt und Pfeil zum Auf-/Zuklappen. */
function chapterHead(num, name, muted, doneCount, total, expanded, onToggle, anchor) {
  return h('button', { class: 'chapter-h', 'aria-expanded': String(expanded), 'data-anchor': anchor, onclick: onToggle },
    h('div', {}, h('div', { class: 'num' }, num), h('span', { class: `name ${muted ? 'muted' : ''}` }, name)),
    h('div', { class: 'prog' }, `${doneCount}/${total}`, h('div', { class: 'bar' }, h('i', { style: `width:${(doneCount / total) * 100}%` }))),
    h('span', { class: 'chev', 'aria-hidden': 'true' }, icon('chevron-down', 18)));
}

/* ---------- Reiter: Jetzt ---------- */

function viewNow() {
  const next = nextIdx();
  const page = h('div', { class: 'page' });
  if (next >= missions.length) {
    page.append(h('div', { class: 'lead' }, h('div', { class: 'eyebrow' }, 'Geschafft'), h('h1', { class: 'display' }, 'Story abgeschlossen')),
      h('div', { class: 'card' }, h('div', { class: 'card-body' }, h('p', { class: 'desc' }, 'Alle Story-Missionen sind gespielt. Offene Nebenmissionen findest du unter „Neben“.'),
        h('button', { class: 'btn btn-block', onclick: undoMission }, icon('rotate-ccw', 18), 'Letzte Mission zurücknehmen'))));
    return page;
  }
  const m = missions[next];
  const list = openNow(items, state, missions);
  const reds = list.filter((it) => urgency(it, missions, next) === 'rot');
  const later = list.filter((it) => urgency(it, missions, next) !== 'rot');

  page.append(h('div', { class: 'lead' },
    h('div', { class: 'eyebrow' }, chapterLine(m.chapter)),
    h('h1', { class: 'display' }, mName(m)),
    h('div', { class: 'lead-meta' }, `${m.step ? 'Story-Aufgabe' : 'Mission'} ${m.order} von ${missions.length}`,
      mAlt(m) && h('span', { class: 'en' }, ` · ${mAlt(m)}`)),
    progressBar('der Story geschafft')));

  if (!state.settings.helpSeen) {
    page.append(h('div', { class: 'notice info' }, h('span', { class: 'ic' }, icon('info', 20)),
      h('div', {}, h('div', { class: 'nt' }, 'So funktioniert die Checkliste'),
        h('div', { class: 'nb' }, 'Oben steht die Mission, die im Spiel als Nächstes kommt. Darunter alles, was du vorher erledigen solltest – danach ist es weg. Hast du die Mission gespielt, tippst du auf „Gespielt – weiter“.'),
        h('button', { class: 'link-btn', onclick: () => save({ ...state, settings: { ...state.settings, helpSeen: true } }) }, 'Verstanden'))));
    page.lastChild.style.marginBottom = '12px';
  }

  page.append(h('div', { class: 'card mission-card' },
    art(m, mName(m)),
    h('div', { class: 'card-body' },
      m.desc && h('p', { class: 'desc' }, m.desc),
      h('button', { class: 'btn btn-primary btn-block', onclick: () => completeMission(m, reds) }, icon('check', 18), 'Mission gespielt – weiter'),
      h('button', { class: 'link-btn ahead', onclick: () => showAhead(next) }, icon('fast-forward', 16), 'Im Spiel schon weiter?'))));

  if (m.pointOfNoReturn) {
    page.append(h('div', { class: 'notice danger', role: 'alert' }, h('span', { class: 'ic' }, icon('triangle-alert', 20)),
      h('div', {}, h('div', { class: 'nt' }, 'Danach gibt es kein Zurück'),
        h('div', { class: 'nb' }, 'Erledige vorher alles Wichtige und speichere in einem eigenen Slot.'),
        m.ponrNote && h('details', {}, h('summary', {}, 'Was geht verloren?', icon('chevron-down', 16)), h('p', {}, m.ponrNote)))));
  } else if (missions[next + 1]?.pointOfNoReturn) {
    page.append(h('div', { class: 'notice' }, h('span', { class: 'ic' }, icon('flag', 20)),
      h('div', {}, h('div', { class: 'nt' }, 'Bald kommt ein Point of no Return'),
        h('div', { class: 'nb' }, `Nach dieser Mission folgt „${mName(missions[next + 1])}“. Speichere vorher in einem eigenen Slot.`))));
  }
  if (showMoneyHint(next)) {
    page.append(h('button', { class: 'notice', style: 'width:100%;text-align:left', onclick: () => { tab = 'more'; sub = 'money'; render(); window.scrollTo(0, 0); } },
      h('span', { class: 'ic' }, icon('piggy-bank', 20)),
      h('div', {}, h('div', { class: 'nt' }, 'Geld vor dem Kapitelende retten'),
        h('div', { class: 'nb' }, 'Bargeld und Girokonto verfallen am Ende von Kapitel 1. Der Rechner sagt dir, was du einzahlen oder ausgeben solltest.')),
      h('span', { style: 'margin-left:auto;align-self:center;color:var(--text-3)' }, icon('chevron-right', 18))));
  }

  page.append(sectionH('Vorher erledigen', reds.length ? `${reds.length} offen` : null));
  if (reds.length) page.append(h('div', { class: 'list' }, reds.map((it) => itemRow(it, { context: 'urgent' }))));
  else page.append(h('div', { class: 'card' }, h('div', { class: 'empty' }, icon('circle-check', 26), 'Vor dieser Mission musst du nichts erledigen.')));

  if (later.length) {
    page.append(sectionH(`Später in ${chapterLabel(m.chapter)}`, `${later.length}`));
    const box = h('div', { class: 'list' });
    if (showLater) later.forEach((it) => box.append(itemRow(it)));
    box.append(h('button', { class: `li-more ${showLater ? 'collapse' : ''}`, 'data-anchor': 'later', onclick: () => { showLater = !showLater; render(); if (!showLater) keepInView('later'); } },
      icon(showLater ? 'chevron-up' : 'list-checks', 18), showLater ? 'Weniger anzeigen' : `${later.length} weitere Aufgaben anzeigen`));
    page.append(box);
  }
  const huntCard = huntNowCard();
  if (huntCard) page.append(huntCard);
  if (state.lastCompletedMissionId) {
    page.append(h('div', { style: 'text-align:center;margin-top:18px' },
      h('button', { class: 'link-btn', onclick: undoMission }, icon('rotate-ccw', 16), 'Letzte Mission zurücknehmen')));
  }
  return page;
}

async function completeMission(m, reds = redItems(items, state, missions)) {
  if (missions.indexOf(m) !== nextIdx()) return;
  closeSheet();
  if (reds.length || m.pointOfNoReturn) {
    const gate = m.pointOfNoReturn ? h('input', { type: 'checkbox' }) : null;
    const ok = await confirmSheet(m.pointOfNoReturn ? 'Point of no Return' : 'Noch nicht alles erledigt', [
      reds.length && h('p', {}, `${reds.length === 1 ? 'Diese Aufgabe ist' : `Diese ${reds.length} Aufgaben sind`} danach weg:`),
      reds.length && h('ul', { class: 'lost' }, reds.map((it) => h('li', {}, it.title))),
      m.pointOfNoReturn && h('div', { class: 'note' }, h('b', {}, 'Kein Zurück: '), m.ponrNote || 'Danach geht einiges verloren.'),
      gate && h('label', { class: 'gate' }, gate, h('span', {}, 'Ich habe in einem eigenen Slot gespeichert.')),
    ], reds.length ? 'Trotzdem weiter' : 'Weiter', gate);
    if (!ok) return;
  }
  setProgress(m.id, `„${mName(m)}“ gespielt`);
  window.scrollTo({ top: 0, behavior: reducedMotion() ? 'auto' : 'smooth' });
}

function undoMission() {
  const i = nextIdx() - 1;
  setProgress(i > 0 ? missions[i - 1].id : null, 'Letzte Mission zurückgenommen');
}

/** Die nächsten Missionen ohne Spoiler-Schutz – du wählst, welche du gerade spielst. */
function showAhead(next) {
  const upcoming = missions.slice(next + 1, next + 11);
  openSheet(h('div', { class: 'sheet-body no-art' },
    h('h2', {}, 'Welche spielst du gerade?'),
    h('p', {}, 'Alle Missionen davor gelten dann als gespielt. Was dabei verloren gegangen wäre, wird als verpasst angezeigt – „Rückgängig“ macht es ungeschehen.'),
    h('div', { class: 'list', style: 'margin-top:16px' }, upcoming.map((m) => h('button', { class: 'li', onclick: () => { closeSheet(); playingNow(m); } },
      h('div', { class: 'thumb' }, thumbImg(m)),
      h('div', { class: 'main' }, h('div', { class: 't' }, mName(m)), h('div', { class: 'sub' }, [chapterLabel(m.chapter), m.step ? 'Story-Aufgabe' : null].filter(Boolean).join(' · '))),
      h('div', { class: 'trail' }, icon('play', 16))))),
    h('button', { class: 'link-btn', style: 'margin-top:14px', onclick: () => { closeSheet(); findMission(); } }, icon('search', 16), 'Nicht dabei? Mission suchen')));
}

/** Springt zur Story-Suche – sie findet Story- und Nebenmissionen. */
function findMission() {
  storyQuery = '';
  goTab('story');
  requestAnimationFrame(() => document.getElementById('sq')?.focus());
}

/* ---------- Reiter: Story ---------- */

function viewStory() {
  const next = nextIdx();
  const played = Math.min(next, missions.length);
  const page = h('div', { class: 'page' });
  page.append(h('div', { class: 'lead' }, h('h1', { class: 'page-title' }, 'Story'),
    h('div', { class: 'lead-meta' }, `${played} von ${missions.length} gespielt`),
    progressBar('geschafft')));
  page.append(searchBox('Mission suchen – Name aus dem Spiel', storyQuery, (v) => { storyQuery = v; }, 'sq'));
  if (norm(storyQuery)) {
    page.append(...missionSearch(storyQuery, 'story'));
    return page;
  }
  const cur = curChapter();
  const byChapter = new Map();
  missions.forEach((m) => byChapter.set(m.chapter, [...(byChapter.get(m.chapter) || []), m]));
  for (const [c, list] of byChapter) {
    const doneCount = list.filter((m) => missions.indexOf(m) < next).length;
    const locked = spoiler() && c > cur && !revealed.has(`ch:${c}`);
    const isOpen = openChapters.has(c) || (c === cur && !openChapters.has(`-${c}`));
    const sec = h('section', { class: `chapter ${locked ? 'locked' : ''}` });
    sec.append(chapterHead(c === 0 ? 'Einstieg' : chapterLabel(c), locked ? 'Noch nicht erreicht' : (chapterName(c) || chapterLabel(c)), locked,
      doneCount, list.length, !locked && isOpen, () => { toggleChapter(c, isOpen); keepInView(`head:${c}`); }, `head:${c}`));
    if (locked) {
      sec.append(h('div', { class: 'list' }, hiddenRow(`${list.length} Missionen ausgeblendet (Spoiler) – anzeigen`, () => { revealed.add(`ch:${c}`); openChapters.add(c); openChapters.delete(`-${c}`); render(); }, `ch:${c}`)));
    } else if (isOpen) {
      const box = h('div', { class: 'list' });
      const restKey = `rest:${c}`;
      if (spoiler() && c === cur) {
        const upcoming = list.filter((m) => missions.indexOf(m) > next);
        const restOpen = revealed.has(restKey);
        list.filter((m) => restOpen || missions.indexOf(m) <= next).forEach((m) => box.append(missionRow(m, next)));
        if (upcoming.length && !restOpen) {
          box.append(hiddenRow(`Noch ${upcoming.length} ${upcoming.length === 1 ? 'Mission' : 'Missionen'} in diesem Kapitel – anzeigen`, () => { revealed.add(restKey); render(); }, restKey));
        } else if (upcoming.length) {
          box.append(collapseRow('Kommende Missionen wieder ausblenden', restKey, () => revealed.delete(restKey)));
        }
      } else {
        list.forEach((m) => box.append(missionRow(m, next)));
        if (spoiler() && c > cur) box.append(collapseRow('Kapitel wieder ausblenden', `ch:${c}`, () => revealed.delete(`ch:${c}`)));
      }
      sec.append(box);
    }
    page.append(sec);
  }
  return page;
}

function toggleChapter(c, isOpen) {
  if (isOpen) { openChapters.delete(c); openChapters.add(`-${c}`); } else { openChapters.add(c); openChapters.delete(`-${c}`); }
  render();
}

function showMission(m) {
  const next = nextIdx();
  const i = missions.indexOf(m);
  const lostHere = items.filter((it) => it.lostAt?.mission === m.id);
  const body = h('div', { class: 'sheet-body' },
    h('div', { class: 'eyebrow', style: 'text-shadow:none' }, [chapterLabel(m.chapter), `${m.step ? 'Story-Aufgabe' : 'Mission'} ${m.order}`].join(' · ')),
    h('h2', {}, mName(m)),
    mAlt(m) && h('div', { class: 'en' }, `Englisch: ${mAlt(m)}`),
    m.aka?.length > 0 && h('div', { class: 'en' }, `Auch: ${m.aka.join(' · ')}`),
    m.desc && h('p', {}, m.desc),
    m.pointOfNoReturn && h('div', { class: 'notice danger', style: 'margin-top:16px' }, h('span', { class: 'ic' }, icon('triangle-alert', 20)),
      h('div', {}, h('div', { class: 'nt' }, 'Point of no Return'), h('div', { class: 'nb' }, m.ponrNote || 'Danach geht einiges verloren.'))),
    sectionH('Vorher erledigen', lostHere.length || null),
    lostHere.length ? h('div', { class: 'list sheet-items' }, lostHere.map((it) => itemRow(it))) : h('p', { style: 'margin-top:0' }, 'Bei dieser Mission geht laut Checkliste nichts verloren.'),
    h('div', { class: 'btn-row' },
      i === next && h('button', { class: 'btn btn-primary', onclick: () => completeMission(m) }, icon('check', 18), 'Gespielt – weiter'),
      i !== next && h('button', { class: `btn ${i > next ? 'btn-primary' : ''}`, onclick: () => { closeSheet(); playingNow(m); } }, icon('play', 18), 'Spiele ich gerade'),
      i > next && h('button', { class: 'btn', onclick: () => { closeSheet(); setProgress(m.id, `„${mName(m)}“ als gespielt eingetragen`); } }, icon('check', 18), 'Schon gespielt')));
  openSheet(art(m, mName(m)), body);
}

/* ---------- Reiter: Neben ---------- */

const SIDE_FILTERS = [['avail', 'Verfügbar'], ['open', 'Offen'], ['all', 'Alle'], ['optional', 'Optional'], ['stranger', 'Fremde']];
const KIND_LABEL = { optional: 'Optionale Mission', stranger: 'Fremde & Freaks' };

function setSideFilter(v) {
  sideFilter = v;
  try { localStorage.setItem(SIDE_FILTER_KEY, v); } catch { /* egal */ }
  render();
}

function viewSide() {
  const page = h('div', { class: 'page' });
  const doneCount = sideMissions.filter(sideDone).length;
  const stateOf = new Map(sideMissions.map((x) => [x.id, sideStatus(x).state]));
  const avail = sideMissions.filter((x) => stateOf.get(x.id) === 'available');
  page.append(h('div', { class: 'lead' }, h('h1', { class: 'page-title' }, 'Nebenmissionen'),
    h('div', { class: 'lead-meta' }, `${avail.length} verfügbar · ${doneCount} von ${sideMissions.length} erledigt`)));
  page.append(searchBox('Nebenmission oder Person suchen', sideQuery, (v) => { sideQuery = v; }, 'nq'));
  page.append(h('div', { class: 'seg seg-many', role: 'group', 'aria-label': 'Filter' }, SIDE_FILTERS.map(([v, t]) =>
    h('button', { 'aria-pressed': String(sideFilter === v), onclick: () => setSideFilter(v) }, t))));
  // Die Suche findet immer alle Nebenmissionen (nur die Art-Filter gelten) – sonst „fehlt“ eine gerade gespielte.
  const kindPass = (x) => !['optional', 'stranger'].includes(sideFilter) || x.kind === sideFilter;
  if (norm(sideQuery)) { page.append(...missionSearch(sideQuery, 'side', kindPass)); return page; }
  if (!sideMissions.length) { page.append(emptyCard('Nebenmissionen konnten nicht geladen werden.')); return page; }
  if (sideFilter === 'avail') { page.append(...availableSide(avail, stateOf)); return page; }
  const list = sideMissions.filter((x) => kindPass(x) && (sideFilter !== 'open' || !sideDone(x)));
  if (!list.length) { page.append(emptyCard('Keine Nebenmission gefunden.')); return page; }
  const cur = curChapter();
  const chap = (x) => sideChapter(x, missions) ?? 99;
  const groups = new Map();
  [...list].sort((a, b) => chap(a) - chap(b) || (a.kind === b.kind ? 0 : a.kind === 'optional' ? -1 : 1)).forEach((x) => groups.set(chap(x), [...(groups.get(chap(x)) || []), x]));
  for (const [c, xs] of groups) {
    const locked = spoiler() && c !== 99 && c > cur && !revealed.has(`side:${c}`);
    const d = xs.filter(sideDone).length;
    const key = `s${c}`;
    const isOpen = openChapters.has(key) || (c >= cur && !openChapters.has(`-${key}`));
    const sec = h('section', { class: `chapter ${locked ? 'locked' : ''}` },
      chapterHead(c === 99 ? 'Ohne Kapitel' : c === 0 ? 'Einstieg' : chapterLabel(c), locked ? 'Noch nicht erreicht' : (chapterName(c) || 'Sonstige'), locked,
        d, xs.length, !locked && isOpen, () => { toggleChapter(key, isOpen); keepInView(`head:${key}`); }, `head:${key}`));
    if (locked) {
      sec.append(h('div', { class: 'list' }, hiddenRow(`${xs.length} Nebenmissionen ausgeblendet (Spoiler) – anzeigen`, () => { revealed.add(`side:${c}`); openChapters.add(key); openChapters.delete(`-${key}`); render(); }, `side:${c}`)));
    } else if (isOpen) {
      const box = h('div', { class: 'list' }, xs.map((x) => sideRow(x)));
      if (spoiler() && c !== 99 && c > cur) box.append(collapseRow('Wieder ausblenden', `side:${c}`, () => revealed.delete(`side:${c}`)));
      sec.append(box);
    }
    page.append(sec);
  }
  return page;
}

/**
 * Filter „Verfügbar“: nur was nach Story-Stand und erledigten Nebenmissionen jetzt startbar ist.
 * Zeitkritische zuerst (bald weg), dann der Rest nach Kapitel. Gesperrte bleiben unsichtbar – kein Spoiler.
 */
function availableSide(avail, stateOf) {
  const next = nextIdx();
  const out = [h('p', { class: 'filter-note' }, 'Nur was du nach deinem Story-Stand jetzt im Spiel starten kannst.')];
  if (!avail.length) {
    out.push(h('div', { class: 'card' }, h('div', { class: 'empty' }, icon('circle-check', 26),
      'Gerade ist keine Nebenmission frei. Spiel in der Story weiter – dann kommen neue dazu.')));
  }
  const untilIdx = (x) => (x.until ? missionIndexById(missions, x.until) : Infinity);
  const urgent = avail.filter((x) => x.until || x.missable).sort((a, b) => untilIdx(a) - untilIdx(b));
  const rest = avail.filter((x) => !urgent.includes(x));
  const chap = (x) => sideChapter(x, missions) ?? 99;
  rest.sort((a, b) => chap(a) - chap(b) || (a.kind === b.kind ? 0 : a.kind === 'optional' ? -1 : 1));
  if (urgent.length) out.push(sectionH('Bald weg', urgent.length), h('div', { class: 'list' }, urgent.map((x) => sideRow(x, 'avail'))));
  if (rest.length) out.push(sectionH(urgent.length ? 'Ohne Zeitdruck' : 'Jetzt spielbar', rest.length), h('div', { class: 'list' }, rest.map((x) => sideRow(x, 'avail'))));
  const later = sideMissions.filter((x) => stateOf.get(x.id) === 'locked').length;
  const missed = sideMissions.filter((x) => stateOf.get(x.id) === 'missed').length;
  out.push(h('div', { class: 'avail-foot' },
    h('div', {}, [later && `${later} weitere schaltest du später frei`, missed && `${missed} verpasst`].filter(Boolean).join(' · ') || 'Alle anderen hast du schon erledigt.'),
    h('button', { class: 'link-btn', onclick: () => setSideFilter('all') }, icon('list-checks', 16), 'Alle Nebenmissionen zeigen')));
  if (next === 0) out.splice(1, 0, h('div', { class: 'notice info', style: 'margin-top:12px' }, h('span', { class: 'ic' }, icon('circle-help', 20)),
    h('div', {}, h('div', { class: 'nt' }, 'Wo stehst du in der Story?'),
      h('div', { class: 'nb' }, 'Hake im Reiter „Story“ die Missionen ab, die du schon gespielt hast. Dann zeigt dir diese Liste genau, was gerade frei ist.'))));
  return out;
}

/** Kurztext, warum eine Nebenmission noch gesperrt ist. */
function waitText(w) {
  if (!w) return '';
  if (w.mission) return `Kommt nach „${mName(missionById(w.mission))}“`;
  if (w.chapter != null) return `Kommt in ${chapterLabel(w.chapter)}`;
  if (w.side) return `Erst ${w.side.map((id) => `„${sideById(id)?.nameDe || id}“`).join(' und ')} erledigen`;
  return '';
}

/** mode: '' (Liste) | 'search' (Suchtreffer, mit Kapitel) | 'avail' (Filter „Verfügbar“) */
function sideRow(x, mode = '') {
  const done = sideDone(x);
  const missed = sideMissed(x);
  const c = sideChapter(x, missions);
  const after = missionById(x.after);
  const st = sideStatus(x);
  const locked = st.state === 'locked';
  const until = mode === 'avail' && missionById(x.until);
  const subParts = [
    mode === 'search' && c != null ? chapterLabel(c) : null,
    missed ? 'Verpasst' : null,
    x.kind === 'stranger' || mode === 'avail' ? (x.giver || KIND_LABEL[x.kind]) : (after && !done && !missed ? `nach „${mName(after)}“` : 'Optional'),
    x.who && !done && !missed ? `nur als ${x.who}` : null,
    until ? `bis „${mName(until)}“` : null,
    mode === 'avail' && x.viaCall ? 'kommt per Anruf/SMS' : null,
    locked ? 'noch nicht frei' : null,
  ].filter(Boolean);
  const row = h('div', { class: `li ${done ? 'done' : ''} ${missed ? 'missed' : ''} ${x.missable && !done && !missed ? 'soon' : ''}`, role: 'button', tabindex: 0,
    onclick: () => { if (!row.dataset.swiped) showSide(x); }, onkeydown: (e) => { if (e.key === 'Enter') showSide(x); } },
  h('div', { class: 'thumb' }, thumbImg(x), done && h('span', { class: 'badge' }, icon('check', 12))),
  h('div', { class: 'main' },
    h('div', { class: 't' }, x.nameDe),
    x.name !== x.nameDe && h('div', { class: 'en' }, x.name),
    h('div', { class: 'sub' }, subParts.join(' · '), x.missable && !done && !missed && !until && h('span', {}, h('span', { class: 'sep' }, '·'), 'verpassbar'))),
  checkbox(done, `${x.nameDe} erledigt`, () => toggleSide(x), missed));
  row.lastChild.style.margin = '-10px -10px -10px -6px';
  addSwipe(row, { right: () => toggleSide(x), left: () => showSide(x) });
  return row;
}

function showSide(x) {
  const c = sideChapter(x, missions);
  const after = missionById(x.after);
  const until = missionById(x.until);
  const done = sideDone(x);
  const st = sideStatus(x);
  const link = safeHttpsUrl(x.url);
  const needs = (x.requires || []).map(sideById).filter(Boolean);
  const stateLine = {
    available: [icon('circle-check', 18), 'Jetzt im Spiel verfügbar'],
    locked: [icon('lock', 18), `Noch nicht frei: ${waitText(st.waitFor)}`],
    missed: [icon('triangle-alert', 18), 'Zeitfenster vorbei – im Spiel nicht mehr zu bekommen'],
  }[st.state];
  openSheet(art(x, x.nameDe), h('div', { class: 'sheet-body' },
    h('div', { class: 'eyebrow', style: 'text-shadow:none' }, [KIND_LABEL[x.kind], c != null ? chapterLabel(c) : null].filter(Boolean).join(' · ')),
    h('h2', {}, x.nameDe),
    x.name !== x.nameDe && h('div', { class: 'en' }, `Englisch: ${x.name}`),
    x.aka?.length > 0 && h('div', { class: 'en' }, `Auch: ${x.aka.join(' · ')}`),
    x.description && h('p', {}, x.description),
    stateLine && h('div', { class: `side-state ${st.state}` }, ...stateLine),
    x.start && h('div', { class: 'note' }, h('b', {}, 'So startest du sie: '), x.start),
    h('div', { class: 'kv' },
      x.giver && h('div', {}, icon('users', 18), `Auftraggeber: ${x.giver}`),
      x.who && h('div', {}, icon('users', 18), `Nur als ${x.who} spielbar`),
      after && h('div', {}, icon('flag', 18), `Erscheint nach „${mName(after)}“`),
      needs.length > 0 && h('div', {}, icon('list-checks', 18), `Vorher erledigen: ${needs.map((s) => `„${s.nameDe}“`).join(', ')}`),
      until && h('div', {}, icon('timer', 18), `Nur bis zum Start von „${mName(until)}“`),
      x.missable && !until && h('div', {}, icon('triangle-alert', 18), 'Verpassbar – erledige sie, sobald sie auftaucht.')),
    h('div', { class: 'btn-row' },
      h('button', { class: `btn ${done ? '' : 'btn-primary'}`, onclick: () => { closeSheet(); toggleSide(x); } }, icon(done ? 'rotate-ccw' : 'check', 18), done ? 'Doch nicht erledigt' : 'Erledigt'),
      HUNT_SIDE.has(x.id) && h('button', { class: 'btn', onclick: () => openHunt() }, icon('target', 18), 'Tiere & Jagdsets')),
    link && h('div', { class: 'sources' }, h('a', { href: link, target: '_blank', rel: 'noopener noreferrer' }, 'Komplettlösung auf GTABase'))));
}

/* ---------- Suche über alle Missionen ---------- */

/**
 * Sucht in Story und Nebenmissionen zugleich – auch unter anderen Namen (Spiel, GTABase, englisch)
 * und mit Tippfehlern. Was im anderen Reiter steht, wird mit angezeigt, damit nichts „fehlt“.
 */
function missionSearch(query, primary, sidePasses = () => true) {
  const next = nextIdx();
  const story = missions.filter((m) => matchesQuery(m, query));
  const side = sideMissions.filter((x) => sidePasses(x) && matchesQuery(x, query));
  const storyBlock = story.length ? [sectionH(primary === 'story' ? 'Story' : 'In der Story', story.length), h('div', { class: 'list' }, story.map((m) => missionRow(m, next, { searched: true })))] : [];
  const sideBlock = side.length ? [sectionH(primary === 'side' ? 'Nebenmissionen' : 'Bei den Nebenmissionen', side.length), h('div', { class: 'list' }, side.map((x) => sideRow(x, 'search')))] : [];
  const animalBlock = animalSearchBlock(query);
  if (story.length || side.length) return [...(primary === 'side' ? [...sideBlock, ...storyBlock] : [...storyBlock, ...sideBlock]), ...animalBlock];
  if (animalBlock.length) return animalBlock;
  const near = similarMissions(query, [...missions, ...sideMissions]);
  return [
    ...(near.length ? [sectionH('Meintest du?'), h('div', { class: 'list' }, near.map((x) => (x.kind ? sideRow(x, 'search') : missionRow(x, next, { searched: true }))))] : []),
    notFoundHelp(),
  ];
}

function notFoundHelp() {
  return h('div', { class: 'notice info', style: 'margin-top:16px' }, h('span', { class: 'ic' }, icon('circle-help', 20)),
    h('div', {},
      h('div', { class: 'nt' }, 'Mission nicht gefunden?'),
      h('div', { class: 'nb' }, 'Gib nur ein Wort ein: aus dem Titel, aus dem Text auf der Karte, den Namen der Person (z. B. „Yasmani“) oder den englischen Titel. Die Suche findet Story- und Nebenmissionen.'),
      h('div', { class: 'nb' }, h('button', { class: 'link-btn', onclick: showProgressHelp }, icon('gamepad-2', 16), 'Wo sehe ich im Spiel, was ich geschafft habe?'))));
}

/**
 * Wo das Spiel selbst den Fortschritt zeigt. Menüwege laut deutschen Guides und Let's Plays
 * (GameStar, GIGA, EtalonGame, PowerPyx), Stand Dezember 2026 – siehe README.
 */
function showProgressHelp() {
  const steps = (...xs) => h('ol', { class: 'plan' }, xs.map((t) => h('li', {}, t)));
  const sw = (cls, t) => h('div', {}, h('span', { class: `swatch ${cls}`, 'aria-hidden': 'true' }), t);
  openSheet(h('div', { class: 'sheet-body no-art help' },
    h('h2', {}, 'Fortschritt im Spiel finden'),
    h('p', {}, 'GTA 6 hat keine Liste mit allen erledigten Missionen. Hier siehst du im Spiel, wie weit du bist:'),

    sectionH('Erledigte Story-Missionen'),
    steps('Pausenmenü öffnen (PS5: Options · Xbox: Menü-Taste).', 'Mit L1/R1 (LB/RB) ganz nach rechts zu „Fortschritt“.', '„Story-Zusammenfassung“ öffnen (englisch „Story Recap“).'),
    h('p', {}, 'Dort stehen deine Kapitel und die erledigten Hauptmissionen. Kleine Zwischenschritte fehlen teilweise. Deshalb hat die App mehr Einträge als das Spiel.'),

    sectionH('Was gerade offen ist'),
    steps('Karte öffnen (PS5: Touchpad · Xbox: Ansicht-Taste).', 'Steuerkreuz rechts drücken und das Buch-Symbol wählen.'),
    h('p', {}, 'Oben stehen die Hauptmissionen, unter „Optional“ die Nebenmissionen, die du gerade spielen kannst. Erledigte verschwinden aus dieser Liste.'),
    h('div', { class: 'kv' },
      sw('main', 'Pink mit schwarzem Buchstaben: Hauptmission'),
      sw('opt', 'Schwarz mit pinkem Buchstaben: optionale Mission'),
      sw('task', 'Lila: kleine Nebenaufgabe'),
      h('div', {}, icon('timer', 18), 'Sanduhr: zeitkritisch. Bald erledigen, sonst ist sie weg.')),

    sectionH('Wie weit du insgesamt bist'),
    h('p', {}, 'Unter Fortschritt → „Statistiken“ steht dein Story-Fortschritt in Prozent. Dieselbe Zahl steht bei jedem Spielstand (Pausenmenü → Spiel → Spiel speichern). Die 100-%-Liste erscheint erst nach dem Abspann. Was du vorher erledigt hast, zählt trotzdem mit.'),
    h('p', {}, 'Für Kentons Wracks und Brets Jagdsets gibt es unter „Fortschritt“ eigene Zähler bei den Kontakten.'),

    sectionH('Fremde & Freaks'),
    h('p', {}, 'Welche Fremde-&-Freaks-Missionen du erledigt hast, zeigt das Spiel nirgends. Hake sie hier in der App ab. Die nächste Mission einer Reihe kommt oft erst Tage später per Anruf oder Nachricht (Handy: Steuerkreuz hoch → WhatUp). Ein paar sind geheim und haben keine Markierung, z. B. „Besiege Satan“ oder „Pfoten verboten“.'),

    sectionH('Mission nicht in der App?'),
    h('div', { class: 'kv' },
      h('div', {}, icon('map-pin', 18), 'Auf der Karte steht oft die Aufgabe statt des Titels, z. B. „Lucias Freilassung“ für „Heimkehr“. Den echten Titel zeigt das Spiel beim Start kurz unten rechts in Pink. Die Suche kennt beides.'),
      h('div', {}, icon('smartphone', 18), 'Einträge wie „Rufe Nate an“ oder „Dunk wird sich bei dir melden“ sind keine eigenen Missionen. Sie sagen dir, dass die nächste Mission per Anruf kommt.'),
      h('div', {}, icon('list-checks', 18), 'Jede Autolieferung, jedes Labor und jede Meditation zählt im Spiel einzeln. In der App steht so eine Reihe als ein Eintrag, die einzelnen Orte findest du unter Fundorte.'),
      h('div', {}, icon('dices', 18), 'Begegnungen am Straßenrand sind keine Missionen. Du findest sie unter Fundorte → Aktivitäten → Zufallsereignisse.')),

    sectionH('Nochmal spielen?'),
    h('p', {}, 'Erledigte Missionen lassen sich nicht wiederholen. Speichere vor wichtigen Missionen selbst: Pausenmenü → Spiel → Spiel speichern. Es gibt 15 Plätze, und während einer Mission kannst du nicht speichern.'),

    h('div', { class: 'btn-row' }, h('button', { class: 'btn btn-primary', onclick: () => { closeSheet(); findMission(); } }, icon('search', 18), 'Mission suchen')),
    h('div', { class: 'sources' }, 'Menünamen laut deutschen Guides und Let’s Plays, Stand Dezember 2026. Nach Spiel-Updates kann sich etwas ändern.')));
}

/* ---------- Reiter: Fundorte ---------- */

const GROUP_ICON = {
  secrets: 'sparkles', collectibles: 'gem', 'collectible-cards': 'layers', weapons: 'crosshair', vehicles: 'car',
  activities: 'zap', robberies: 'banknote', properties: 'house', style: 'shirt', 'food-drink': 'utensils', 'local-places': 'landmark',
};
const GROUP_SHORT = {
  secrets: 'Geheimnisse', collectibles: 'Sammeln', 'collectible-cards': 'Karten', weapons: 'Waffen', vehicles: 'Fahrzeuge',
  activities: 'Aktivitäten', robberies: 'Raubzüge', properties: 'Persönlich', style: 'Stil', 'food-drink': 'Essen', 'local-places': 'Orte',
};
/** Eine Farbe je Art – abgeleitet aus der Dämmerungs-Palette, damit es ruhig bleibt. */
const GROUP_COLOR = {
  secrets: '#f69ac9', collectibles: '#f2c46d', 'collectible-cards': '#ff9fb8', weapons: '#ee8a97', vehicles: '#8fc1f2',
  activities: '#82e0d3', robberies: '#a9dc8f', properties: '#c4b2f2', style: '#f0a6dc', 'food-drink': '#f5b48c', 'local-places': '#b8b0ea',
};
/** Eigenes Symbol je Kategorie (sonst das der Art). */
const CAT_ICON = {
  'easter-egg': 'egg', 'unique-weapon': 'crosshair', 'standout-vehicle': 'car', 'wyman-car': 'car-front', treasure: 'gem', shipwreck: 'anchor',
  underwater: 'waves', 'message-bottle': 'scroll-text', 'hidden-package': 'package', meteorite: 'orbit', 'luxury-watch': 'watch',
  magazine: 'book-open', 'style-magazine': 'book-open', comics: 'book-open', 'book-swap': 'book-open', 'cocaine-flamingo': 'bird',
  'scoop-container': 'container', 'ahol-street-art': 'palette', mural: 'palette', 'yellow-loot-box': 'box', playlist: 'music',
  'waink-curiosity': 'camera', 'waink-landmark': 'camera', 'waink-sculpture': 'camera', 'waink-peewee': 'camera', 'waink-noflusher': 'camera',
  'weapon-spawn': 'crosshair', 'ammu-nation': 'store', parachuting: 'cloud',
  'vehicle-spawn': 'key-round', 'vehicle-mod-shop': 'wrench', 'pay-n-spray': 'spray-can', 'gas-station': 'fuel', 'ev-charger': 'plug-zap',
  'bus-stop': 'bus', 'public-transport': 'train-front', airport: 'plane', helipad: 'plane', marina: 'sailboat', ferry: 'ship', 'car-wash': 'droplets',
  'vehicle-rental': 'key-round', 'vehicle-request': 'clipboard-list',
  'stunt-jump': 'rocket', 'under-the-bridge': 'plane', 'base-jump': 'mountain', 'knife-flight': 'plane', race: 'flag', 'race-challenge': 'timer',
  'drone-race': 'radio', fishing: 'fish', hunting: 'target', golf: 'flag-triangle-right', 'mini-golf': 'flag-triangle-right', basketball: 'circle-dot',
  arcade: 'gamepad-2', pool: 'circle-dot', gym: 'dumbbell', meditation: 'flower-2', 'shooting-range': 'target', 'random-event': 'dices',
  'car-meet': 'car', 'gang-compound': 'shield',
  bank: 'landmark', safe: 'vault', 'smash-n-grab': 'gem', 'towable-atm': 'banknote', fence: 'handshake', 'gang-operation': 'briefcase',
  'kitty-litter-lab': 'flask-conical', 'payday-loan': 'hand-coins',
  garage: 'warehouse', safehouse: 'house', strangers: 'users',
  footwear: 'footprints', haircut: 'scissors', tattoo: 'pen-tool', electronics: 'smartphone',
  bar: 'wine', 'cafe-takeout': 'coffee', 'convenience-store': 'shopping-basket', 'food-and-drink': 'sandwich', 'liquor-store': 'wine',
  'street-food': 'utensils', nightclub: 'music',
  atm: 'banknote', 'city-town': 'building-2', 'fire-station': 'flame', hospital: 'cross', landmark: 'landmark', 'police-station': 'siren',
};
/** Bilder (eigene Zeichnungen) für Geheimnisse und als Titelbild je Art. */
const CAT_ART = {
  'easter-egg': { loc: 'vice', motif: 'ufo', time: 'dusk' }, 'unique-weapon': { loc: 'vice', motif: 'gun', time: 'dusk' },
  'standout-vehicle': { loc: 'beach', motif: 'sports', time: 'day' }, 'wyman-car': { loc: 'country', motif: 'convertible', time: 'dusk' },
  treasure: { loc: 'beach', motif: 'chest', time: 'dusk' }, shipwreck: { loc: 'keys', motif: 'wreck', time: 'dusk' },
  underwater: { loc: 'beach', motif: 'reef', time: 'day' }, 'message-bottle': { loc: 'beach', motif: 'msgbottle', time: 'dusk' },
};
const GROUP_ART = {
  collectibles: { loc: 'swamp', motif: 'package', time: 'dusk' }, 'collectible-cards': { loc: 'vice', motif: 'ticket', time: 'dusk' },
  weapons: { loc: 'vice', motif: 'gun', time: 'dusk' }, vehicles: { loc: 'gellhorn', motif: 'muscle', time: 'dusk' },
  activities: { loc: 'country', motif: 'flag', time: 'day' }, robberies: { loc: 'vice', motif: 'safe', time: 'dusk' },
  properties: { loc: 'keys', motif: 'home', time: 'dusk' }, style: { loc: 'vice', motif: 'shopping', time: 'day' },
  'food-drink': { loc: 'beach', motif: 'cocktail', time: 'dusk' }, 'local-places': { loc: 'vice', motif: 'hotel', time: 'dusk' },
};
const catColor = (c) => GROUP_COLOR[c.group] || 'var(--pink)';
const catIcon = (c) => CAT_ICON[c.id] || GROUP_ICON[c.group] || 'map-pin';
const catArtEntity = (c) => ({ id: `spot-${c.id}`, art: CAT_ART[c.id] || GROUP_ART[c.group] || { loc: 'vice', motif: 'pin', time: 'dusk' } });

/** Fortschrittsring (SVG). */
function ring(done, total, size = 34, color = 'var(--pink)', showPct = false) {
  const NS = 'http://www.w3.org/2000/svg';
  const r = size / 2 - 3; const C = 2 * Math.PI * r;
  const pct = total ? done / total : 0;
  const svg = document.createElementNS(NS, 'svg');
  for (const [k, v] of Object.entries({ viewBox: `0 0 ${size} ${size}`, width: size, height: size, class: 'ring', 'aria-hidden': 'true' })) svg.setAttribute(k, v);
  const mk = (tag, attrs) => { const e = document.createElementNS(NS, tag); for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v); svg.append(e); return e; };
  mk('circle', { cx: size / 2, cy: size / 2, r, fill: 'none', stroke: 'rgba(252,240,216,.14)', 'stroke-width': 3.5 });
  if (pct > 0) mk('circle', { cx: size / 2, cy: size / 2, r, fill: 'none', stroke: color, 'stroke-width': 3.5, 'stroke-linecap': 'round',
    'stroke-dasharray': `${C * pct} ${C}`, transform: `rotate(-90 ${size / 2} ${size / 2})` });
  if (pct >= 1) {
    mk('path', { d: `M${size * 0.32} ${size * 0.52} l${size * 0.12} ${size * 0.12} l${size * 0.24} -${size * 0.26}`, fill: 'none', stroke: color, 'stroke-width': 2.6, 'stroke-linecap': 'round', 'stroke-linejoin': 'round' });
  } else if (showPct) {
    const t = mk('text', { x: size / 2, y: size / 2 + size * 0.11, 'text-anchor': 'middle', 'font-size': size * 0.28, 'font-weight': 700, fill: 'currentColor', 'font-family': 'Inter, system-ui, sans-serif' });
    t.textContent = `${Math.floor(pct * 100)}%`;
  }
  return svg;
}

function tintIcon(name, color, size = 18) {
  return h('span', { class: 'lead-ic tint', style: `--c:${color}` }, icon(name, size));
}

function loadSpots() {
  spotsLoading ||= fetch('data/spots.json').then((r) => {
    if (!r.ok) throw new Error(`spots.json: ${r.status}`);
    return r.json();
  }).then((d) => {
    spots = d;
    spots.catById = new Map(d.categories.map((c) => [c.id, c]));
    spotIndex = d.categories.flatMap((c) => c.items.map((it) => ({ id: it[0], name: it[1], it, cat: c, n: norm(`${it[1]} ${it[5] >= 0 ? d.types[it[5]].name : ''}`) })));
    if (!(spotRegion >= -1 && spotRegion < (d.regions || []).length)) spotRegion = -1;
    if (tab === 'spots') render();
  }).catch((err) => {
    spotsLoading = null;
    if (tab === 'spots') document.getElementById('view').replaceChildren(h('div', { class: 'page' },
      h('div', { class: 'lead' }, h('h1', { class: 'page-title' }, 'Fundorte')), emptyCard(`Fundorte konnten nicht geladen werden: ${err.message}`)));
  });
  return spotsLoading;
}

const foundCount = (items) => items.reduce((n, [id]) => n + (state.found[id] ? 1 : 0), 0);
const inRegion = (it) => spotRegion < 0 || it[2] === spotRegion;
const regionItems = (c) => c.items.filter(inRegion);
const regionName = (i) => spots.regions?.[i]?.name || '';
const placeName = (i) => (i >= 0 ? spots.places?.[i] || '' : '');
const typeName = (i) => (i >= 0 ? spots.types?.[i]?.name || '' : '');
const typeKind = (i) => (i >= 0 ? spots.types?.[i]?.kind || '' : '');
/** Gebiet passend zum Story-Fortschritt (Kapitel 1: Keys, 2: Port Gellhorn, danach Vice City). */
function storyRegion() {
  const id = { keys: 'keys', gellhorn: 'gellhorn', vice: 'vice' }[sceneFor(curChapter())];
  return (spots.regions || []).findIndex((r) => r.id === id);
}
function setSpotRegion(i) {
  spotRegion = i;
  localStorage.setItem('gta6-spot-region', String(i));
  spotLimit = 150;
  render();
}
function regionChips() {
  const here = storyRegion();
  return h('div', { class: 'chips-scroll region-chips', role: 'group', 'aria-label': 'Gebiet' },
    h('span', { class: 'chips-label' }, icon('map', 15), 'Gebiet'),
    [[-1, 'Alle'], ...(spots.regions || []).map((r, i) => [i, r.name])].map(([i, t]) =>
      h('button', { class: `chip ${i === here ? 'here' : ''}`, 'aria-pressed': String(spotRegion === i), title: i === here ? 'Hier spielt gerade deine Story' : null, onclick: () => setSpotRegion(i) },
        i === here && icon('map-pin', 14), t)));
}

function pctBar(done, total, label) {
  const pct = total ? Math.round((done / total) * 100) : 0;
  return h('div', { class: 'story-progress', role: 'progressbar', 'aria-valuenow': pct, 'aria-valuemin': 0, 'aria-valuemax': 100 },
    h('div', { class: 'track' }, h('i', { style: `width:${pct}%` })),
    h('span', { class: 'pct' }, `${pct} %`, label && h('span', { class: 'lbl' }, ` ${label}`)));
}

/** Zähler der aktuellen Fundort-Ansicht neu zeichnen (ohne die ganze Liste). Wird von der Ansicht gesetzt. */
let spotPatch = null;

function patchSpotRow(row, on) {
  row.classList.toggle('done', on);
  const cb = row.querySelector('.cb');
  cb.classList.toggle('on', on);
  cb.setAttribute('aria-checked', String(on));
  cb.querySelector('.box').replaceChildren(...(on ? [icon('check', 16)] : []));
}

function toggleFound(id, name) {
  const prev = state;
  const found = { ...state.found };
  const was = !!found[id];
  if (was) delete found[id]; else found[id] = true;
  const rows = document.querySelectorAll(`.li.spot[data-spot="${CSS.escape(id)}"]`);
  if (spotPatch && rows.length) {
    // Schneller Weg: nur Zeile und Zähler aktualisieren – große Listen bleiben flüssig
    state = { ...state, found };
    try { localStorage.setItem(STORAGE_KEY, JSON.stringify(state)); } catch { snack('Speichern fehlgeschlagen (Speicher voll oder gesperrt).'); }
    rows.forEach((row) => patchSpotRow(row, !was));
    spotPatch();
  } else {
    save({ ...state, found });
  }
  if (!was && navigator.vibrate && !reducedMotion()) navigator.vibrate(10);
  snack(`${was ? 'Wieder offen' : 'Gefunden'}: ${name}`, undoTo(prev));
}

function spotRow(it, { cat = null, showRegion = spotRegion < 0 } = {}) {
  const [id, name, region, place, photo, type = -1] = it;
  const done = !!state.found[id];
  const pl = placeName(place); const rg = showRegion ? regionName(region) : '';
  const where = (pl && rg.includes(pl) ? [rg] : [pl, rg]).filter(Boolean).join(' · ');
  const row = h('div', { class: `li spot ${done ? 'done' : ''}`, 'data-spot': id },
    checkbox(done, `${name} gefunden`, () => toggleFound(id, name)),
    h('a', { class: 'main spot-link', href: spotLink(id), target: '_blank', rel: 'noopener noreferrer',
      'aria-label': `${name}${where ? `, ${where}` : ''} – ${photo ? 'Foto und Ort' : 'Ort'} auf der GTABase-Karte zeigen` },
      h('div', { class: 't' }, name),
      (cat || where || photo || type >= 0) && h('div', { class: 'sub spot-sub', style: cat ? `--c:${catColor(cat)}` : null },
        type >= 0 && h('span', { class: 'type-pill' }, typeName(type)),
        cat && h('span', { class: 'cat-sub' }, icon(catIcon(cat), 13), cat.name),
        where && h('span', {}, where),
        photo ? h('span', { class: 'has-photo', title: 'Foto auf GTABase' }, icon('camera', 13), 'Foto') : null)),
    h('a', { class: 'icon-btn', href: spotLink(id), target: '_blank', rel: 'noopener noreferrer', 'aria-label': 'Auf der Karte zeigen', tabindex: -1 }, icon('map-pin', 19)));
  addSwipe(row, { right: () => toggleFound(id, name), left: () => {} });
  return row;
}

let spotsScrollY = 0;
function openSpotCat(c) {
  spotsScrollY = window.scrollY;
  spotCat = c.id; spotCatQuery = ''; spotCatFilter = 'all'; spotType = 'all'; spotLimit = 150;
  render(); window.scrollTo(0, 0); armBack();
}
function closeSpotCat() {
  spotCat = null; render();
  requestAnimationFrame(() => window.scrollTo(0, spotsScrollY));
}

function spotTile(c) {
  const items = regionItems(c);
  const d = foundCount(items);
  const n = items.length;
  return h('button', { class: `tile ${d === n ? 'complete' : ''}`, style: `--c:${catColor(c)}`, onclick: () => openSpotCat(c) },
    h('div', { class: 'tile-art' }, thumbImg(catArtEntity(c)), h('span', { class: 'tile-ic' }, icon(catIcon(c), 16))),
    h('div', { class: 'tile-body' },
      h('div', { class: 'tile-text' }, h('div', { class: 'tn' }, c.name), h('div', { class: 'tc' }, `${d} / ${n}`)),
      ring(d, n, 34, catColor(c))));
}

function groupHead(g, done, total) {
  return h('div', { class: 'gh' }, tintIcon(GROUP_ICON[g.id] || 'map-pin', GROUP_COLOR[g.id], 16),
    h('b', {}, g.name), h('span', { class: 'count' }, `${done.toLocaleString('de-DE')} / ${total.toLocaleString('de-DE')}`));
}

function viewSpots() {
  if (!spots) {
    loadSpots();
    return h('div', { class: 'page' }, h('div', { class: 'lead' }, h('h1', { class: 'page-title' }, 'Fundorte'), h('div', { class: 'lead-meta' }, 'Wird geladen …')));
  }
  if (spotCat && spots.catById.has(spotCat)) return viewSpotCategory(spots.catById.get(spotCat));
  const page = h('div', { class: 'page' });
  const pool = spotIndex.filter((x) => inRegion(x.it));
  const leadStats = () => {
    const done = pool.reduce((n, x) => n + (state.found[x.id] ? 1 : 0), 0);
    return [h('div', { class: 'lead-meta' }, `${done.toLocaleString('de-DE')} von ${pool.length.toLocaleString('de-DE')} gefunden${spotRegion >= 0 ? ` · ${regionName(spotRegion)}` : ''}`),
      pctBar(done, pool.length, 'gefunden')];
  };
  const stats = h('div', {}, leadStats());
  page.append(h('div', { class: 'lead' }, h('h1', { class: 'page-title' }, 'Fundorte'), stats));
  spotPatch = () => stats.replaceChildren(...leadStats());
  page.append(searchBox('Fundort suchen, z. B. Revolver', spotQuery, (v) => { spotQuery = v; spotLimit = 150; }, 'spq'));
  page.append(regionChips());
  const q = norm(spotQuery);
  if (q) {
    const hits = pool.filter((x) => x.n.includes(q) || norm(x.cat.name).includes(q) || norm(placeName(x.it[3])).includes(q));
    page.append(sectionH('Treffer', hits.length.toLocaleString('de-DE')));
    if (!hits.length) { page.append(emptyCard(spotRegion >= 0 ? `Kein Fundort in ${regionName(spotRegion)} gefunden.` : 'Kein Fundort gefunden.')); return page; }
    const box = h('div', { class: 'list' }, hits.slice(0, spotLimit).map((x) => spotRow(x.it, { cat: x.cat })));
    if (hits.length > spotLimit) box.append(h('button', { class: 'li-more', onclick: () => { spotLimit += 150; render(); } }, icon('chevron-down', 18), `Weitere ${Math.min(150, hits.length - spotLimit)} anzeigen`));
    page.append(box);
    return page;
  }
  page.append(h('div', { class: 'chips-scroll', role: 'group', 'aria-label': 'Art' },
    h('span', { class: 'chips-label' }, icon('layers', 15), 'Art'),
    [['all', 'Alle'], ...spots.groups.map((g) => [g.id, GROUP_SHORT[g.id] || g.name])].map(([v, t]) =>
      h('button', { class: 'chip', style: v !== 'all' ? `--c:${GROUP_COLOR[v]}` : null, 'aria-pressed': String(spotGroup === v), onclick: () => { spotGroup = v; render(); } },
        v !== 'all' && icon(GROUP_ICON[v] || 'map-pin', 15), t))));
  let shownAny = false;
  for (const g of spots.groups) {
    if (spotGroup !== 'all' && spotGroup !== g.id) continue;
    const cats = spots.categories.filter((c) => c.group === g.id && regionItems(c).length);
    if (!cats.length) continue;
    shownAny = true;
    const gItems = cats.flatMap(regionItems);
    page.append(groupHead(g, foundCount(gItems), gItems.length));
    if (g.id === 'secrets') { page.append(h('div', { class: 'tiles' }, cats.map(spotTile))); continue; }
    page.append(h('div', { class: 'list' }, cats.map((c) => {
      const items = regionItems(c);
      const d = foundCount(items);
      return h('button', { class: `li ${d === items.length ? 'complete' : ''}`, onclick: () => openSpotCat(c) },
        tintIcon(catIcon(c), catColor(c)),
        h('div', { class: 'main' }, h('div', { class: 't' }, c.name), h('div', { class: 'sub' }, `${d} von ${items.length} gefunden`)),
        h('div', { class: 'trail' }, ring(d, items.length, 30, catColor(c)), icon('chevron-right', 18)));
    })));
  }
  if (!shownAny) page.append(h('div', { style: 'margin-top:16px' }, emptyCard(`In ${regionName(spotRegion)} gibt es dafür keine Fundorte.`)));
  page.append(h('p', { class: 'fine' }, `Fundorte und Gebiete nach der interaktiven Karte von GTABase (Stand ${new Date(spots.updated).toLocaleDateString('de-DE')}). Antippen öffnet den Ort direkt auf der Karte – Beschreibung und Fotos (Kamera-Symbol) findest du dort.`));
  return page;
}

const SPOT_FILTERS = [['all', 'Alle'], ['open', 'Offen'], ['found', 'Gefunden']];
const letterOf = (name) => { const ch = norm(name).charAt(0).toUpperCase(); return /[A-Z]/.test(ch) ? ch : '#'; };

function viewSpotCategory(c) {
  const page = h('div', { class: 'page' });
  const items = regionItems(c);
  const d = foundCount(items);
  const n = items.length;
  const color = catColor(c);
  const groupName = spots.groups.find((g) => g.id === c.group)?.name || '';
  page.append(h('div', { class: 'lead' },
    h('button', { class: 'back', onclick: closeSpotCat }, icon('chevron-right', 18), 'Fundorte'),
    h('div', { class: 'eyebrow' }, [groupName, spotRegion >= 0 ? regionName(spotRegion) : null].filter(Boolean).join(' · ')),
    h('h1', { class: 'page-title' }, c.name)));
  const heroStats = (dd) => [ring(dd, n, 64, color, true),
    h('div', { class: 'hs-text' },
      h('div', { class: 'hs-big' }, `${dd} von ${n} gefunden`),
      h('div', { class: 'hs-small' }, n && dd === n ? 'Alles gefunden!' : `Noch ${n - dd} offen${spotRegion >= 0 ? ` in ${regionName(spotRegion)}` : ''}`))];
  const statsBox = h('div', { class: 'hero-stats' }, heroStats(d));
  page.append(h('div', { class: 'card spot-hero', style: `--c:${color}` },
    art(catArtEntity(c), c.name),
    statsBox,
    h('div', { class: 'card-body', style: 'padding-top:0' },
      h('a', { class: 'btn btn-block', href: spotCategoryLink(c.feature), target: '_blank', rel: 'noopener noreferrer' }, icon('map', 18), 'Alle auf der GTABase-Karte zeigen'))));
  if (c.id === 'hunting') {
    page.append(h('button', { class: 'notice hunt-now', onclick: () => openHunt() }, h('span', { class: 'ic' }, icon('paw-print', 20)),
      h('div', {}, h('div', { class: 'nt' }, 'Welches Tier ist das?'), h('div', { class: 'nb' }, 'Alle Jagdtiere mit Foto, wo und wann du sie findest – und Brets Jagdsets.')),
      h('span', { class: 'chev' }, icon('chevron-right', 18))));
  }
  page.append(h('div', { style: 'margin-top:4px' }, regionChips()));
  // Art-Filter (z. B. Auto/Motorrad/Boot oder Pistole/Revolver/Sturmgewehr), nur wenn die Kategorie Typen hat
  const kindCount = (k) => items.filter((it) => typeKind(it[5] ?? -1) === k).length;
  const kinds = [...new Set(items.map((it) => typeKind(it[5] ?? -1)).filter(Boolean))].sort((a, b) => kindCount(b) - kindCount(a) || a.localeCompare(b, 'de'));
  if (!kinds.includes(spotType)) spotType = 'all';
  if (kinds.length > 1) {
    page.append(h('div', { class: 'chips-scroll', role: 'group', 'aria-label': 'Typ', style: 'margin-top:12px' },
      h('span', { class: 'chips-label' }, icon('list-checks', 15), 'Typ'),
      [['all', 'Alle'], ...kinds.map((k) => [k, k])].map(([v, t]) => {
        const cnt = v === 'all' ? items.length : kindCount(v);
        return h('button', { class: 'chip', style: `--c:${color}`, 'aria-pressed': String(spotType === v), onclick: () => { spotType = v; spotLimit = 150; render(); } },
          t, h('span', { class: 'chip-n' }, String(cnt)));
      })));
  }
  const typed = spotType === 'all' ? items : items.filter((it) => typeKind(it[5] ?? -1) === spotType);
  if (n > 8) page.append(h('div', { style: 'margin-top:12px' }, searchBox(`In „${c.name}“ suchen`, spotCatQuery, (v) => { spotCatQuery = v; spotLimit = 150; }, 'scq')));
  const tn = typed.length;
  const segButtons = (dd) => SPOT_FILTERS.map(([v, t]) => h('button', { 'aria-pressed': String(spotCatFilter === v), onclick: () => { spotCatFilter = v; spotLimit = 150; render(); } },
    t, v === 'open' ? ` ${tn - dd}` : v === 'found' ? ` ${dd}` : ` ${tn}`));
  const seg = h('div', { class: 'seg' }, segButtons(foundCount(typed)));
  page.append(seg);
  spotPatch = () => { statsBox.replaceChildren(...heroStats(foundCount(items))); seg.replaceChildren(...segButtons(foundCount(typed))); };
  const q = norm(spotCatQuery);
  let list = typed.filter(([id, name, , place, , type = -1]) => (spotCatFilter === 'all' || (spotCatFilter === 'found') === !!state.found[id])
    && (!q || norm(name).includes(q) || norm(placeName(place)).includes(q) || norm(typeName(type)).includes(q)));
  if (!list.length) { page.append(h('div', { style: 'margin-top:14px' }, emptyCard(spotCatFilter === 'open' && n ? 'Alles gefunden!' : 'Keine Einträge.'))); return page; }
  const hasTypes = kinds.length > 0;
  if (spotSort === 'type' && !hasTypes) spotSort = 'az';
  const byArea = spotSort === 'area';
  const byType = spotSort === 'type';
  if (list.length > 8 && !q) {
    page.append(h('div', { class: 'sort-row' }, h('span', {}, 'Sortieren:'),
      [['az', 'A–Z'], ...(hasTypes ? [['type', 'Nach Typ']] : []), ['area', spotRegion < 0 ? 'Nach Gebiet' : 'Nach Ort']].map(([v, t]) =>
        h('button', { class: 'chip small', 'aria-pressed': String(spotSort === v), onclick: () => { spotSort = v; spotLimit = 150; render(); } }, t))));
  }
  // Überschriften: A–Z, nach Typ, nach Gebiet (alle Gebiete) oder nach Ort (ein Gebiet)
  const headOf = byType ? (it) => typeName(it[5] ?? -1) || 'Ohne Typ'
    : byArea ? (it) => (spotRegion < 0 ? regionName(it[2]) : placeName(it[3]) || 'Weitere Orte')
      : (it) => letterOf(it[1]);
  if (byArea || byType) {
    const order = byType ? (it) => ((it[5] ?? -1) >= 0 ? `0${typeName(it[5])}` : '1')
      : (it) => (spotRegion < 0 ? String(it[2]).padStart(2, '0') : (it[3] >= 0 ? `0${placeName(it[3])}` : '1'));
    list = [...list].sort((a, b) => order(a).localeCompare(order(b), 'de') || a[1].localeCompare(b[1], 'de', { numeric: true }));
  }
  const withHeads = !q && (byArea || byType || list.length > 30);
  const box = h('div', { class: `list ${withHeads ? 'letters' : ''}`, style: 'margin-top:12px' });
  let last = null;
  for (const it of list.slice(0, spotLimit)) {
    if (withHeads) {
      const head = headOf(it);
      if (head !== last) {
        const count = byArea || byType ? list.filter((x) => headOf(x) === head).length : null;
        box.append(h('div', { class: 'li-letter', style: `--c:${color}` }, head, count != null && h('span', { class: 'lc' }, String(count))));
        last = head;
      }
    }
    box.append(spotRow(it, { showRegion: spotRegion < 0 && !byArea }));
  }
  if (list.length > spotLimit) box.append(h('button', { class: 'li-more', onclick: () => { spotLimit += 150; render(); } }, icon('chevron-down', 18), `Weitere ${Math.min(150, list.length - spotLimit)} anzeigen`));
  page.append(box);
  return page;
}

/* ---------- Reiter: Mehr ---------- */

function viewMore() {
  const fn = { items: viewItems, goals: viewGoals, money: viewMoney, share: viewShare, backup: viewBackup, hunt: viewHunt }[sub];
  if (fn) return fn();
  const page = h('div', { class: 'page' });
  const open = items.filter((it) => status(it) === 'offen').length;
  page.append(h('div', { class: 'lead' }, h('h1', { class: 'page-title' }, 'Mehr')));
  const nav = (ic, t, s, go) => h('button', { class: 'li', onclick: () => { sub = go; render(); window.scrollTo(0, 0); armBack(); } },
    h('span', { class: 'lead-ic' }, icon(ic, 18)), h('div', { class: 'main' }, h('div', { class: 't' }, t), s && h('div', { class: 'sub' }, s)),
    h('div', { class: 'trail' }, icon('chevron-right', 18)));
  page.append(sectionH('Checkliste'), h('div', { class: 'list' },
    nav('list-checks', 'Alle Aufgaben', `${open} offen von ${items.length}`, 'items'),
    nav('trophy', 'Trophäen & 100 %', 'Aufgaben, die dafür zählen', 'goals')));
  page.append(sectionH('Jagd'), h('div', { class: 'list' },
    h('button', { class: 'li', onclick: () => openHunt() }, h('span', { class: 'lead-ic' }, icon('target', 18)),
      h('div', { class: 'main' }, h('div', { class: 't' }, 'Tiere & Jagdsets'), h('div', { class: 'sub' }, 'Alle Jagdtiere mit Foto, Brets 15 Jagdsets abhaken')),
      h('div', { class: 'trail' }, icon('chevron-right', 18)))));
  page.append(sectionH('Werkzeuge'), h('div', { class: 'list' },
    nav('piggy-bank', 'Geld-Rechner', 'Geld vor dem Ende von Kapitel 1 retten', 'money'),
    nav('share-2', 'Auf anderes Gerät übertragen', 'Link oder QR-Code', 'share'),
    nav('download', 'Sicherung', 'Exportieren und importieren', 'backup')));
  page.append(sectionH('Hilfe'), h('div', { class: 'list' },
    h('button', { class: 'li', onclick: showProgressHelp }, h('span', { class: 'lead-ic' }, icon('gamepad-2', 18)),
      h('div', { class: 'main' }, h('div', { class: 't' }, 'Fortschritt im Spiel finden'), h('div', { class: 'sub' }, 'Wo GTA 6 zeigt, was du geschafft hast')),
      h('div', { class: 'trail' }, icon('chevron-right', 18))),
    h('button', { class: 'li', onclick: findMission }, h('span', { class: 'lead-ic' }, icon('search', 18)),
      h('div', { class: 'main' }, h('div', { class: 't' }, 'Mission suchen'), h('div', { class: 'sub' }, 'Story und Nebenmissionen, auch unter anderen Namen')),
      h('div', { class: 'trail' }, icon('chevron-right', 18)))));
  const sw = h('button', { class: 'switch', role: 'switch', 'aria-checked': String(spoiler()), 'aria-label': 'Spoiler-Schutz',
    onclick: () => save({ ...state, settings: { ...state.settings, spoilerProtection: !spoiler() } }) });
  page.append(sectionH('Einstellungen'), h('div', { class: 'list' },
    h('div', { class: 'li' }, h('span', { class: 'lead-ic' }, icon('eye', 18)),
      h('div', { class: 'main' }, h('div', { class: 't' }, 'Spoiler-Schutz'), h('div', { class: 'sub' }, 'Kommende Missionen und spätere Kapitel ausblenden')), sw),
    h('button', { class: 'li', onclick: resetAll }, h('span', { class: 'lead-ic', style: 'color:var(--red)' }, icon('trash-2', 18)),
      h('div', { class: 'main' }, h('div', { class: 't', style: 'color:var(--red)' }, 'Alles zurücksetzen')))));
  page.append(h('p', { class: 'fine' }, 'Privates Fan-Tool, nicht mit Rockstar Games verbunden. Kein Zugriff auf Spielstände – der Fortschritt ist, was du hier einträgst. Missionsdaten nach GTABase und weiteren Guides (Quellen je Aufgabe). Illustrationen sind eigene Zeichnungen.'));
  return page;
}

function subHead(title, meta) {
  return h('div', { class: 'lead' },
    h('button', { class: 'back', onclick: () => { sub = null; render(); } }, icon('chevron-right', 18), 'Mehr'),
    h('h1', { class: 'page-title' }, title), meta && h('div', { class: 'lead-meta' }, meta));
}

const STATUS_SEG = [['offen', 'Offen'], ['erledigt', 'Erledigt'], ['verpasst', 'Verpasst'], ['', 'Alle']];

function viewItems() {
  const page = h('div', { class: 'page' }, subHead('Alle Aufgaben', `${items.filter((it) => status(it) === 'erledigt').length} von ${items.length} erledigt`));
  page.append(searchBox('Aufgabe suchen', itemFilters.q, (v) => { itemFilters = { ...itemFilters, q: v }; }, 'iq'));
  page.append(h('div', { class: 'seg' }, STATUS_SEG.map(([v, t]) => h('button', { 'aria-pressed': String(itemFilters.status === v), onclick: () => { itemFilters = { ...itemFilters, status: v }; render(); } }, t))));
  const sel = (k, opts, label) => h('select', { 'aria-label': label, onchange: (e) => { itemFilters = { ...itemFilters, [k]: e.target.value }; render(); } },
    h('option', { value: '' }, label), opts.map(([v, t]) => h('option', { value: v, selected: itemFilters[k] === v }, t)));
  page.append(h('div', { class: 'filters' },
    sel('chapter', [...new Set(missions.map((m) => m.chapter))].map((c) => [String(c), chapterLabel(c)]), 'Alle Kapitel'),
    sel('category', CATEGORIES.map((c) => [c, c]), 'Alle Kategorien')));
  const q = norm(itemFilters.q);
  const cur = curChapter();
  let list = items.filter((it) => (!itemFilters.chapter || String(itemChapter(it, missions)) === itemFilters.chapter)
    && (!itemFilters.category || it.category === itemFilters.category)
    && (!itemFilters.status || status(it) === itemFilters.status)
    && (!q || norm(`${it.title} ${it.description} ${it.location}`).includes(q)));
  const later = spoiler() && !q ? list.filter((it) => itemChapter(it, missions) > cur) : [];
  const laterOpen = revealed.has('items-future');
  if (!laterOpen) list = list.filter((it) => !later.includes(it));
  const future = laterOpen ? [] : later;
  page.append(sectionH('Aufgaben', list.length));
  const box = h('div', { class: 'list' }, list.map((it) => itemRow(it)));
  if (future.length) box.append(hiddenRow(`${future.length} Aufgaben aus späteren Kapiteln ausgeblendet – anzeigen`, () => { revealed.add('items-future'); render(); }, 'items-future'));
  else if (laterOpen && later.length) box.append(collapseRow('Aufgaben aus späteren Kapiteln wieder ausblenden', 'items-future', () => revealed.delete('items-future')));
  page.append(list.length || future.length ? box : emptyCard('Keine Aufgaben für diesen Filter.'));
  return page;
}

function viewGoals() {
  const list = items.filter((it) => goalMatch(it, 'any'));
  const page = h('div', { class: 'page' }, subHead('Trophäen & 100 %', `${list.filter((it) => status(it) === 'erledigt').length} von ${list.length} erledigt`));
  page.append(h('div', { class: 'notice' }, h('span', { class: 'ic' }, icon('info', 20)),
    h('div', { class: 'nb', style: 'margin:0' }, 'Diese Aufgaben zählen laut mindestens einer Quelle für eine Trophäe oder für 100 %. Bei „unsicher“ widersprechen sich die Guides – Details beim Antippen.')));
  page.append(sectionH('Aufgaben', list.length), h('div', { class: 'list' }, list.map((it) => itemRow(it))));
  return page;
}

function viewMoney() {
  const page = h('div', { class: 'page' }, subHead('Geld-Rechner', 'Ende von Kapitel 1'));
  const out = h('div');
  const update = () => {
    const p = moneyPlan(moneyInputs);
    const steps = [];
    if (p.depositCash > 0) steps.push(`${fmt(p.depositCash)} Bargeld am ATM aufs Girokonto einzahlen.`);
    if (p.toSavings > 0) steps.push(`In BuckMe unter „Buck Yourself“ ${fmt(p.toSavings)} ins Family Savings schieben.`);
    if (p.spend > 0) steps.push(`Die restlichen ${fmt(p.spend)} ausgeben – z. B. für Waffen bei Ammu-Nation, die bleiben dir.`);
    out.replaceChildren(steps.length ? h('ol', { class: 'plan' }, steps.map((t) => h('li', {}, t))) : h('p', { class: 'plan-note' }, 'Trag oben deine Beträge ein.'),
      h('p', { class: 'plan-note' }, p.full ? `Family Savings ist dann voll (${fmt(FAMILY_SAVINGS_CAP)}) – nur das nimmst du mit.` : `Du nimmst ${fmt(p.kept)} mit. Mehr als ${fmt(FAMILY_SAVINGS_CAP)} passen nicht ins Family Savings.`));
  };
  const field = (k, label) => h('label', {}, label, h('input', { type: 'text', inputmode: 'numeric', placeholder: '0 $', value: moneyInputs[k],
    oninput: (e) => { moneyInputs = { ...moneyInputs, [k]: e.target.value }; update(); } }));
  update();
  page.append(h('div', { class: 'notice' }, h('span', { class: 'ic' }, icon('info', 20)),
    h('div', { class: 'nb', style: 'margin:0' }, 'Am Ende von Kapitel 1 verfallen Bargeld, Girokonto und Bodenversteck. Nur das Family Savings (ab „Buck mich“) bleibt – höchstens 5.000 $.')));
  page.append(h('div', { class: 'card', style: 'margin-top:12px' }, h('div', { class: 'card-body' },
    h('div', { class: 'money-grid' }, field('cash', 'Bargeld'), field('checking', 'Girokonto'), field('savings', 'Schon im Family Savings')), out)));
  return page;
}

const shareLink = () => `${location.origin}${location.pathname}#import=${encodeShare(state)}`;

function viewShare() {
  const page = h('div', { class: 'page' }, subHead('Übertragen', 'Auf ein anderes Gerät'));
  const qrBox = h('div', { class: 'qr-box' });
  page.append(h('div', { class: 'card' }, h('div', { class: 'card-body' },
    h('p', { class: 'desc', style: 'margin:0 0 16px;color:var(--text-2)' }, 'Öffne den Link oder scanne den QR-Code auf dem anderen Gerät. Dort wird dein Stand nach einer Rückfrage übernommen.'),
    h('div', { class: 'btn-row' },
      h('button', { class: 'btn btn-primary', onclick: shareProgress }, icon('share-2', 18), 'Link teilen'),
      h('button', { class: 'btn', onclick: async () => {
        if (qrBox.firstChild) { qrBox.replaceChildren(); return; }
        try { qrBox.replaceChildren(await qrSvg(shareLink())); } catch { snack('QR-Code konnte nicht erstellt werden.'); }
      } }, icon('qr-code', 18), 'QR-Code')),
    qrBox)));
  return page;
}

function viewBackup() {
  const page = h('div', { class: 'page' }, subHead('Sicherung', 'Fortschritt als Datei'));
  const fileInput = h('input', { type: 'file', accept: 'application/json', hidden: true, onchange: importFile });
  page.append(h('div', { class: 'list' },
    h('button', { class: 'li', onclick: exportJson }, h('span', { class: 'lead-ic' }, icon('download', 18)),
      h('div', { class: 'main' }, h('div', { class: 't' }, 'Exportieren'), h('div', { class: 'sub' }, 'Speichert eine JSON-Datei auf deinem Gerät'))),
    h('button', { class: 'li', onclick: () => fileInput.click() }, h('span', { class: 'lead-ic' }, icon('upload', 18)),
      h('div', { class: 'main' }, h('div', { class: 't' }, 'Importieren'), h('div', { class: 'sub' }, 'Ersetzt den aktuellen Stand nach Rückfrage')))), fileInput);
  return page;
}

async function shareProgress() {
  const url = shareLink();
  try {
    if (navigator.share) { await navigator.share({ title: 'GTA 6 Checkliste – mein Stand', url }); return; }
    await navigator.clipboard.writeText(url);
    snack('Link kopiert.');
  } catch (err) {
    if (err?.name !== 'AbortError') prompt('Link kopieren:', url);
  }
}

/** QR-Code als SVG aus DOM-Elementen (kein innerHTML). */
async function qrSvg(text) {
  const { default: qrcode } = await import('./vendor/qrcode.js');
  const q = qrcode(0, 'L');
  q.addData(text);
  q.make();
  const n = q.getModuleCount();
  const pad = 4;
  let d = '';
  for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) if (q.isDark(r, c)) d += `M${c + pad} ${r + pad}h1v1h-1z`;
  const NS = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(NS, 'svg');
  svg.setAttribute('viewBox', `0 0 ${n + 2 * pad} ${n + 2 * pad}`);
  svg.setAttribute('class', 'qr');
  svg.setAttribute('role', 'img');
  svg.setAttribute('aria-label', 'QR-Code mit deinem Fortschritt');
  const bg = document.createElementNS(NS, 'rect');
  bg.setAttribute('width', '100%'); bg.setAttribute('height', '100%'); bg.setAttribute('fill', '#fff');
  const path = document.createElementNS(NS, 'path');
  path.setAttribute('d', d); path.setAttribute('fill', '#000');
  svg.append(bg, path);
  return svg;
}

async function importFromHash() {
  const m = location.hash.match(/^#import=([A-Za-z0-9_-]+)$/);
  if (!m) return;
  history.replaceState({ gta6Base: true }, '', location.pathname + location.search);
  armBack();
  let incoming;
  try { incoming = decodeShare(m[1], missions); } catch { snack('Der Link enthält keinen gültigen Fortschritt.'); return; }
  const last = missionById(incoming.lastCompletedMissionId);
  const ok = await confirmSheet('Fortschritt übernehmen?', [
    h('p', {}, `Zuletzt gespielt: ${last ? `„${mName(last)}“` : 'noch nichts'} · ${Object.keys(incoming.doneItems).length} Aufgaben erledigt.`),
    h('p', {}, 'Dein bisheriger Stand auf diesem Gerät wird ersetzt.'),
  ], 'Übernehmen');
  if (ok) { const prev = state; save(incoming); snack('Fortschritt übernommen', undoTo(prev)); }
}

function exportJson() {
  const blob = new Blob([JSON.stringify(state, null, 2)], { type: 'application/json' });
  const a = h('a', { href: URL.createObjectURL(blob), download: `gta6-fortschritt-${new Date().toISOString().slice(0, 10)}.json` });
  document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

async function importFile(e) {
  const file = e.target.files[0];
  if (!file) return;
  try {
    if (file.size > 1_000_000) throw new Error('Datei zu groß');
    const raw = JSON.parse(await file.text());
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('Ungültiges Format');
    if (await confirmSheet('Importieren?', h('p', {}, 'Aktuellen Fortschritt durch die Datei ersetzen?'), 'Ersetzen')) {
      const prev = state; save(sanitizeState(raw, missions)); snack('Fortschritt importiert', undoTo(prev));
    }
  } catch (err) {
    snack(`Import fehlgeschlagen: ${err.message}`);
  }
  e.target.value = '';
}

async function resetAll() {
  if (await confirmSheet('Alles zurücksetzen?', h('p', {}, 'Fortschritt, Haken und eigene Kartenlinks werden gelöscht. Tipp: vorher unter „Sicherung“ exportieren.'), 'Alles löschen')) {
    const prev = state; save(defaultState()); snack('Alles zurückgesetzt', undoTo(prev));
  }
}

/* ---------- Jagd & Tiere ----------
   Alle Jagdtiere mit Foto des echten Vorbilds, damit man ein gesuchtes Tier erkennt, bevor man es im Spiel entdeckt hat,
   dazu Brets 15 Jagdsets zum Abhaken. Fotos: Wikimedia Commons (freie Lizenzen, Nachweis je Bild). */

let hunt = null;
let huntLoading = null;
let huntQuery = '';
let huntFilter = 'all';
let huntReturn = null; // { tab, sub, y } – woher man gekommen ist
const HUNT_FILTERS = [['all', 'Alle'], ['deck', 'Für Bret'], ['rare', 'Selten'], ['unique', 'Einzigartig']];
const FAMILY_LABEL = {
  deer: 'Hirsche', boar: 'Wildschweine', bear: 'Bären', cat: 'Raubkatzen', fox: 'Füchse', coyote: 'Kojoten',
  'small-mammal': 'Kleine Säugetiere', rabbit: 'Kaninchen', crocodilian: 'Alligatoren & Krokodile', snake: 'Schlangen',
  turtle: 'Schildkröten', lizard: 'Echsen', amphibian: 'Kröten & Frösche', bird: 'Vögel', other: 'Weitere',
};
const KIND_ANIMAL = { common: 'Jagdtier', rare: 'Seltene Variante', unique: 'Einzigartiges Tier' };
const TIME_TEXT = { day: 'Tagsüber', night: 'Nur nachts', any: 'Tag und Nacht' };
const TIME_ICON = { day: 'sun', night: 'moon', any: 'clock' };
const HABITAT_TEXT = { forest: 'Wald', wetland: 'Sumpf', coastal: 'Küste', freshwater: 'Flüsse & Seen', urban: 'Stadtrand', field: 'Felder & Wiesen' };
const WEAPON_TEXT = { 'SM-69': 'SM-69 (großes Jagdgewehr)', 'W-22': 'W-22 (Kleinkaliber)', Mediator: 'Mediator (mittleres Gewehr)' };
const TRANSPORT = {
  carry: ['car', 'Selbst ins Auto laden und zu Bret bringen'],
  photo: ['camera', 'Zu schwer zum Tragen: Foto an Bret schicken, sein Team holt es ab'],
  deliver: ['truck', 'Selbst zu Brets Laden bringen'],
};
const HUNT_SIDE = new Set(['veteran-hunted', 'brets-hunting-decks']);
const TAB_NAME = { now: 'Jetzt', story: 'Story', side: 'Neben', spots: 'Fundorte', more: 'Mehr' };
const huntUnlocked = () => !!state.doneSide['veteran-hunted'] || !!state.doneSide['brets-hunting-decks']
  || Object.keys(state.doneDecks).length > 0 || Object.keys(state.deckAnimals).length > 0;

function loadHunt() {
  huntLoading ||= fetch('data/animals.json').then((r) => {
    if (!r.ok) throw new Error(`animals.json: ${r.status}`);
    return r.json();
  }).then((d) => {
    hunt = { ...d, byId: new Map(d.animals.map((a) => [a.id, a])) };
    if (tab === 'more' && sub === 'hunt') render();
  }).catch((err) => {
    huntLoading = null;
    if (tab === 'more' && sub === 'hunt') document.getElementById('view').replaceChildren(h('div', { class: 'page' }, huntHead(), emptyCard(`Tiere konnten nicht geladen werden: ${err.message}`)));
  });
  return huntLoading;
}

/** Jagd-Seite öffnen – von überall. Zurück führt dorthin, wo man herkam. */
function openHunt(animalId = null) {
  closeSheet();
  if (!(tab === 'more' && sub === 'hunt')) huntReturn = { tab, sub, y: window.scrollY };
  tab = 'more'; sub = 'hunt'; huntQuery = '';
  render(); window.scrollTo(0, 0); armBack();
  if (animalId) loadHunt().then(() => { const a = hunt?.byId.get(animalId); if (a) showAnimal(a); });
}

function leaveHunt() {
  const r = huntReturn;
  huntReturn = null;
  if (r && !(r.tab === 'more' && !r.sub)) { tab = r.tab; sub = r.sub; render(); requestAnimationFrame(() => window.scrollTo(0, r.y)); return; }
  sub = null; render(); window.scrollTo(0, 0);
}

function huntHead(meta) {
  const back = huntReturn && !(huntReturn.tab === 'more' && !huntReturn.sub) ? (huntReturn.tab === 'more' ? 'Mehr' : TAB_NAME[huntReturn.tab]) : 'Mehr';
  return h('div', { class: 'lead' },
    h('button', { class: 'back', onclick: leaveHunt }, icon('chevron-right', 18), back),
    h('h1', { class: 'page-title' }, 'Jagd & Tiere'), meta && h('div', { class: 'lead-meta' }, meta));
}

function animalImg(a, big = false) {
  const p = a.photo;
  if (!p) return h('span', { class: 'ph-none' }, icon('paw-print', big ? 40 : 20));
  return big
    ? h('img', { src: p.src, alt: `Foto: ${p.caption || a.nameDe}`, width: p.w, height: p.h, decoding: 'async' })
    : h('img', { src: p.thumb, alt: '', width: 216, height: 162, loading: 'lazy', decoding: 'async' });
}

const animalSub = (a) => [a.time && a.time !== 'day' ? h('span', { class: 'nw' }, TIME_TEXT[a.time]) : null, a.weapon ? h('span', { class: 'nw' }, `Waffe: ${a.weapon}`) : null]
  .filter(Boolean).flatMap((x, i) => (i ? [' · ', x] : [x]));

function toggleDeckAnimal(d, a) {
  const prev = state;
  const prog = deckProgress(d, state);
  const doneDecks = { ...state.doneDecks };
  const deckAnimals = { ...state.deckAnimals };
  if (prog.done) { delete doneDecks[d.n]; d.animals.forEach((id) => { deckAnimals[deckAnimalKey(d.n, id)] = true; }); }
  const k = deckAnimalKey(d.n, a.id);
  const now = !deckAnimals[k];
  if (now) deckAnimals[k] = true; else delete deckAnimals[k];
  save({ ...state, doneDecks, deckAnimals });
  const after = deckProgress(d, state);
  if (now && navigator.vibrate && !reducedMotion()) navigator.vibrate(10);
  snack(after.done ? `Jagdset ${d.n} komplett – Bret schickt dir das nächste` : `${now ? 'Abgegeben' : 'Wieder offen'}: ${a.nameDe}`, undoTo(prev));
}

function toggleDeck(d) {
  const prev = state;
  const done = deckProgress(d, state).done;
  const doneDecks = { ...state.doneDecks };
  const deckAnimals = { ...state.deckAnimals };
  if (done) { delete doneDecks[d.n]; d.animals.forEach((id) => delete deckAnimals[deckAnimalKey(d.n, id)]); } else doneDecks[d.n] = true;
  save({ ...state, doneDecks, deckAnimals });
  snack(`Jagdset ${d.n} ${done ? 'wieder offen' : 'erledigt'}`, undoTo(prev));
}

function deckAnimalRow(d, a, { inSheet = false } = {}) {
  const prog = deckProgress(d, state);
  const on = prog.done || !!state.deckAnimals[deckAnimalKey(d.n, a.id)];
  return h('div', { class: `li animal-row ${on ? 'done' : ''}` },
    checkbox(on, `${a.nameDe} für Jagdset ${d.n} abgegeben`, () => { toggleDeckAnimal(d, a); if (inSheet) showDeck(d); }),
    h('button', { class: 'main animal-open', onclick: () => showAnimal(a) },
      h('span', { class: 'thumb photo' }, animalImg(a)),
      h('span', { class: 'txt' }, h('span', { class: 't' }, a.nameDe), h('span', { class: 'sub' }, animalSub(a)))),
    h('span', { class: 'trail' }, icon('chevron-right', 18)));
}

function deckTitle(d) {
  return [h('div', { class: 'eyebrow plain' }, `Jagdset ${d.n} von ${hunt.decks.length}`),
    h('div', { class: 'deck-name' }, d.nameDe),
    d.nameEn && d.nameEn !== d.nameDe && h('div', { class: 'en' }, d.nameEn)];
}

function deckCard(d) {
  const prog = deckProgress(d, state);
  return h('div', { class: 'card deck-card' },
    h('div', { class: 'card-body' }, ...deckTitle(d),
      d.areas?.length > 0 && h('div', { class: 'deck-meta' }, icon('map-pin', 15), d.areas.join(' · ')),
      h('div', { class: 'deck-meta' }, icon('list-checks', 15), `${prog.got} von ${prog.total} Tieren abgegeben`, d.pay ? ` · ca. ${fmt(d.pay)}` : '')),
    h('div', { class: 'list flush' }, d.animals.map((id) => hunt.byId.get(id)).filter(Boolean).map((a) => deckAnimalRow(d, a))),
    h('div', { class: 'card-body deck-actions' },
      d.note && h('p', { class: 'deck-note' }, d.note),
      h('div', { class: 'btn-row' },
        h('button', { class: 'btn', onclick: () => showDeck(d) }, icon('info', 18), 'Details'),
        h('button', { class: 'btn btn-primary', onclick: () => toggleDeck(d) }, icon('check', 18), 'Jagdset erledigt'))));
}

function showDeck(d) {
  const prog = deckProgress(d, state);
  openSheet(h('div', { class: 'sheet-body no-art' },
    ...deckTitle(d),
    h('div', { class: 'kv' },
      d.areas?.length > 0 && h('div', {}, icon('map-pin', 18), `Suchgebiete: ${d.areas.join(', ')}`),
      d.pay ? h('div', {}, icon('banknote', 18), `Bezahlung: ca. ${fmt(d.pay)}`) : null,
      d.rewards && h('div', {}, icon('trophy', 18), d.rewards)),
    d.note && h('div', { class: 'note' }, d.note),
    sectionH('Gesuchte Tiere', `${prog.got} / ${prog.total}`),
    h('div', { class: 'list' }, d.animals.map((id) => hunt.byId.get(id)).filter(Boolean).map((a) => deckAnimalRow(d, a, { inSheet: true }))),
    h('div', { class: 'btn-row' },
      h('button', { class: `btn ${prog.done ? '' : 'btn-primary'}`, onclick: () => { closeSheet(); toggleDeck(d); } },
        icon(prog.done ? 'rotate-ccw' : 'check', 18), prog.done ? 'Doch nicht erledigt' : 'Jagdset erledigt'))));
}

function deckRow(d, cur) {
  const prog = deckProgress(d, state);
  return h('div', { class: `li deck-row ${prog.done ? 'done' : ''} ${cur === d ? 'current' : ''}` },
    checkbox(prog.done, `Jagdset ${d.n} erledigt`, () => toggleDeck(d)),
    h('button', { class: 'main', onclick: () => showDeck(d) },
      h('span', { class: 't' }, `${d.n}. ${d.nameDe}`),
      h('span', { class: 'sub' }, d.animals.map((id) => hunt.byId.get(id)?.nameDe || id).join(' · '))),
    h('span', { class: 'trail' }, cur === d && !prog.done ? h('span', { class: 'pill now' }, 'Aktuell') : (prog.got && !prog.done ? `${prog.got}/${prog.total}` : null), icon('chevron-right', 18)));
}

function animalTile(a) {
  const decks = hunt.decks.filter((d) => d.animals.includes(a.id));
  return h('button', { class: `animal-tile kind-${a.kind}`, onclick: () => showAnimal(a) },
    h('span', { class: 'at-photo' }, animalImg(a),
      a.kind !== 'common' && h('span', { class: 'at-badge' }, icon('sparkles', 12), a.kind === 'unique' ? 'Einzigartig' : 'Selten'),
      a.time === 'night' && h('span', { class: 'at-night', title: 'Nur nachts' }, icon('moon', 13))),
    h('span', { class: 'at-text' },
      h('span', { class: 'at-name' }, a.nameDe),
      h('span', { class: 'at-sub' }, decks.length ? `Jagdset ${decks.map((d) => d.n).join(', ')}` : (HABITAT_TEXT[a.habitat?.[0]] || ''))));
}

function animalGrid(list) {
  return h('div', { class: 'animal-grid' }, list.map(animalTile));
}

function huntFilterPass(a) {
  if (huntFilter === 'deck') return hunt.decks.some((d) => d.animals.includes(a.id));
  if (huntFilter === 'rare') return a.kind === 'rare';
  if (huntFilter === 'unique') return a.kind === 'unique';
  return true;
}

function viewHunt() {
  if (!hunt) {
    loadHunt();
    return h('div', { class: 'page' }, huntHead('Wird geladen …'));
  }
  const decks = hunt.decks;
  const doneN = decks.filter((d) => deckProgress(d, state).done).length;
  const page = h('div', { class: 'page' }, huntHead(`${doneN} von ${decks.length} Jagdsets · ${hunt.animals.length} Tiere`));
  page.append(searchBox('Tier suchen, z. B. Nutria oder Fox', huntQuery, (v) => { huntQuery = v; }, 'hq'));
  if (huntQuery.trim()) {
    const hits = hunt.animals.filter((a) => animalMatches(a, huntQuery));
    page.append(sectionH('Treffer', hits.length));
    page.append(hits.length ? animalGrid(hits) : emptyCard('Kein Tier gefunden. Probier den englischen Namen aus dem Spiel oder nur einen Teil, z. B. „Fuchs“.'));
    return page;
  }
  if (!huntUnlocked()) {
    page.append(h('div', { class: 'notice info', style: 'margin-top:14px' }, h('span', { class: 'ic' }, icon('info', 20)),
      h('div', {}, h('div', { class: 'nt' }, 'Jagdsets gibt es nach „Von Veteranen gejagt“'),
        h('div', { class: 'nb' }, hunt.info?.unlock || 'Bret Vogel meldet sich in Kapitel 2 bei Jason. Nach seiner Einführung schickt er dir die Jagdsets nacheinander. Die Tiere kannst du dir schon jetzt ansehen.'))));
  }
  const cur = currentDeck(decks, state);
  if (cur) page.append(sectionH('Aktuelles Jagdset'), deckCard(cur));
  else page.append(sectionH('Brets Jagdsets'), h('div', { class: 'card' }, h('div', { class: 'empty' }, icon('trophy', 26), 'Alle Jagdsets erledigt – Bret ist zufrieden.')));
  page.append(sectionH(cur ? 'Alle Jagdsets' : 'Erledigt', `${doneN} / ${decks.length}`),
    h('div', { class: 'list' }, decks.map((d) => deckRow(d, cur))));
  if (hunt.info?.where) page.append(h('p', { class: 'filter-note' }, hunt.info.where));
  if (hunt.info?.rules) page.append(h('div', { class: 'note hunt-rules' }, h('b', {}, 'So nimmt Bret die Tiere an: '), hunt.info.rules));

  page.append(sectionH('Alle Jagdtiere', hunt.animals.length));
  page.append(h('div', { class: 'seg seg-many', role: 'group', 'aria-label': 'Tiere filtern' },
    HUNT_FILTERS.map(([v, t]) => h('button', { 'aria-pressed': String(huntFilter === v), onclick: () => { huntFilter = v; render(); } }, t))));
  const shown = hunt.animals.filter(huntFilterPass);
  if (huntFilter === 'all') {
    const fams = [...new Set(shown.map((a) => a.family))].sort((x, y) => Object.keys(FAMILY_LABEL).indexOf(x) - Object.keys(FAMILY_LABEL).indexOf(y));
    for (const f of fams) {
      const list = shown.filter((a) => a.family === f);
      page.append(h('div', { class: 'fam-h' }, FAMILY_LABEL[f] || f, h('span', { class: 'count' }, list.length)), animalGrid(list));
    }
  } else {
    page.append(h('div', { style: 'margin-top:12px' }, shown.length ? animalGrid(shown) : emptyCard('Keine Tiere in diesem Filter.')));
  }
  page.append(h('p', { class: 'fine' }, 'Die Fotos zeigen das echte Tier, nach dem das Spiel modelliert ist (Wikimedia Commons, Urheber und Lizenz im jeweiligen Blatt). Wie das Tier im Spiel aussieht, zeigt der GTABase-Link im Blatt. Jagd-Infos nach GTABase und mehreren Guides, Stand ' +
    `${new Date(hunt.updated).toLocaleDateString('de-DE')}.`));
  return page;
}

function photoCredit(p) {
  const page = safeHttpsUrl(p.page);
  const lic = safeHttpsUrl(p.licenseUrl);
  return h('figcaption', {},
    p.caption && h('span', { class: 'cap' }, p.caption),
    h('span', { class: 'credit' }, 'Foto: ', page ? h('a', { href: page, target: '_blank', rel: 'noopener noreferrer' }, p.author) : p.author, ', ',
      lic ? h('a', { href: lic, target: '_blank', rel: 'noopener noreferrer' }, p.license) : p.license, ', Wikimedia Commons'));
}

function showAnimal(a) {
  const decks = hunt.decks.filter((d) => d.animals.includes(a.id));
  const base = a.base ? hunt.byId.get(a.base) : null;
  const variants = hunt.animals.filter((x) => x.base === a.id);
  const cur = currentDeck(hunt.decks, state);
  const inCur = cur && cur.animals.includes(a.id);
  const got = inCur && !!state.deckAnimals[deckAnimalKey(cur.n, a.id)];
  const link = safeHttpsUrl(a.url);
  const tr = TRANSPORT[a.transport];
  const where = [...(a.habitat || []).map((x) => HABITAT_TEXT[x]).filter(Boolean)];
  openSheet(
    a.photo ? h('figure', { class: 'animal-photo' }, animalImg(a, true), photoCredit(a.photo)) : null,
    h('div', { class: `sheet-body ${a.photo ? '' : 'no-art'}` },
      h('div', { class: 'eyebrow plain' }, [KIND_ANIMAL[a.kind], ...decks.map((d) => `Jagdset ${d.n}`)].filter(Boolean).join(' · ')),
      h('h2', {}, a.nameDe),
      a.nameEn && a.nameEn !== a.nameDe && h('div', { class: 'en' }, `Englisch: ${a.nameEn}`),
      a.akaDe?.length > 0 && h('div', { class: 'en' }, `Auch: ${a.akaDe.join(' · ')}`),
      a.look && h('div', { class: 'note' }, h('b', {}, 'So erkennst du es: '), a.look),
      a.where && h('p', {}, a.where),
      h('div', { class: 'kv' },
        a.time && h('div', {}, icon(TIME_ICON[a.time] || 'clock', 18), [TIME_TEXT[a.time], a.timeNote].filter(Boolean).join(' – ')),
        (where.length > 0 || a.areas?.length > 0) && h('div', {}, icon('map-pin', 18), [where.join(', '), a.areas?.join(', ')].filter(Boolean).join(': ')),
        a.weapon && h('div', {}, icon('crosshair', 18), `Empfohlene Waffe: ${WEAPON_TEXT[a.weapon] || a.weapon}`),
        tr && h('div', {}, icon(tr[0], 18), tr[1])),
      a.tip && h('div', { class: 'note' }, h('b', {}, 'Tipp: '), a.tip),
      decks.length > 0 && [sectionH('Gesucht in'), h('div', { class: 'list' }, decks.map((d) => {
        const p = deckProgress(d, state);
        return h('button', { class: `li ${p.done ? 'done' : ''}`, onclick: () => showDeck(d) },
          h('span', { class: 'lead-ic' }, icon('target', 18)),
          h('span', { class: 'main' }, h('span', { class: 't' }, `Jagdset ${d.n}: ${d.nameDe}`), h('span', { class: 'sub' }, p.done ? 'Erledigt' : `${p.got} von ${p.total} abgegeben`)),
          h('span', { class: 'trail' }, icon('chevron-right', 18)));
      }))],
      (base || variants.length > 0) && [sectionH(base ? 'Normale Art' : 'Varianten'), h('div', { class: 'list' }, (base ? [base] : variants).map((x) =>
        h('button', { class: 'li', onclick: () => showAnimal(x) },
          h('span', { class: 'thumb photo' }, animalImg(x)),
          h('span', { class: 'main' }, h('span', { class: 't' }, x.nameDe), h('span', { class: 'sub' }, KIND_ANIMAL[x.kind])),
          h('span', { class: 'trail' }, icon('chevron-right', 18)))))],
      h('div', { class: 'btn-row' },
        inCur && h('button', { class: `btn ${got ? '' : 'btn-primary'}`, onclick: () => { toggleDeckAnimal(cur, a); showAnimal(a); } },
          icon(got ? 'rotate-ccw' : 'check', 18), got ? 'Doch nicht abgegeben' : `Für Jagdset ${cur.n} abgegeben`),
        link && h('a', { class: 'btn', href: link, target: '_blank', rel: 'noopener noreferrer' }, icon('external-link', 18), 'So sieht es im Spiel aus')),
      a.photo && !a.photo.exact && h('p', { class: 'photo-hint' }, 'Das Foto zeigt ein echtes Tier als Vorbild. Im Spiel sieht es etwas anders aus – siehe „So erkennst du es“.'),
      a.sources?.length > 0 && h('div', { class: 'sources' }, 'Quellen: ', a.sources.map((src, i) => {
        const u = safeHttpsUrl(src);
        return u ? [i ? ', ' : '', h('a', { href: u, target: '_blank', rel: 'noopener noreferrer' }, new URL(u).hostname.replace(/^www\./, ''))] : null;
      }))));
}

/** Kleine Karte auf „Jetzt“: das aktuelle Jagdset, sobald die Jagd freigeschaltet ist. */
function huntNowCard() {
  if (!hunt || !huntUnlocked()) return null;
  const cur = currentDeck(hunt.decks, state);
  if (!cur) return null;
  const prog = deckProgress(cur, state);
  const open = cur.animals.filter((id) => !state.deckAnimals[deckAnimalKey(cur.n, id)]).map((id) => hunt.byId.get(id)).filter(Boolean);
  return h('button', { class: 'notice hunt-now', onclick: () => openHunt() },
    h('span', { class: 'ic' }, icon('target', 20)),
    h('div', {}, h('div', { class: 'nt' }, `Brets Jagdset ${cur.n}: ${cur.nameDe}`),
      h('div', { class: 'nb' }, `${prog.got} von ${prog.total} abgegeben · noch: ${open.map((a) => a.nameDe).join(', ')}`)),
    h('span', { class: 'chev' }, icon('chevron-right', 18)));
}

/** Treffer bei den Tieren für die gemeinsame Suche. */
function animalSearchBlock(query) {
  if (!hunt) return [];
  const hits = hunt.animals.filter((a) => animalMatches(a, query));
  if (!hits.length) return [];
  return [sectionH('Bei den Jagdtieren', hits.length), h('div', { class: 'list' }, hits.slice(0, 8).map((a) =>
    h('button', { class: 'li', onclick: () => openHunt(a.id) },
      h('span', { class: 'thumb photo' }, animalImg(a)),
      h('span', { class: 'main' }, h('span', { class: 't' }, a.nameDe), h('span', { class: 'sub' }, [KIND_ANIMAL[a.kind], a.nameEn].filter(Boolean).join(' · '))),
      h('span', { class: 'trail' }, icon('chevron-right', 18)))))];
}

/* ---------- Aufgabe im Detail ---------- */

const yesNo = (v) => (v === true ? 'ja' : v === false ? 'nein' : 'unklar');

function showItem(it) {
  const st = status(it);
  const target = mapTarget(it, state);
  const from = missionById(it.availableFrom);
  const lost = missionById(it.lostAt?.mission);
  const input = h('input', { type: 'url', placeholder: 'https://www.gtabase.com/de/gta-6/karte/#…', value: state.gtabaseUrls[it.id] || '' });
  openSheet(h('div', { class: 'sheet-body no-art' },
    h('div', { class: 'eyebrow', style: 'text-shadow:none' }, [it.category, chapterLabel(itemChapter(it, missions))].join(' · ')),
    h('h2', {}, it.title),
    h('p', {}, it.description),
    h('div', { class: 'kv' },
      from && h('div', {}, icon('play', 18), `Möglich ab: nach „${mName(from)}“`),
      h('div', {}, icon('clock', 18), lost ? `Geht verloren: ${it.lostAt.when === 'start' ? `sobald „${mName(lost)}“ startet` : `nach „${mName(lost)}“`}` : 'Geht verloren: Zeitpunkt nicht bekannt'),
      it.location && h('div', {}, icon('map-pin', 18), it.location),
      h('div', {}, icon('trophy', 18), `Trophäe: ${yesNo(it.trophy)} · 100 %: ${yesNo(it.completion100)}`)),
    it.note && h('div', { class: 'note' }, it.confidence === 'umstritten' && h('b', {}, 'Unsicher: '), it.note),
    h('div', { class: 'btn-row' },
      st !== 'verpasst' && h('button', { class: `btn ${st === 'erledigt' ? '' : 'btn-primary'}`, onclick: () => { closeSheet(); setDone(it.id, st !== 'erledigt'); } },
        icon(st === 'erledigt' ? 'rotate-ccw' : 'check', 18), st === 'erledigt' ? 'Doch nicht erledigt' : 'Erledigt'),
      target.kind !== 'map' && h('a', { class: 'btn', href: target.url, target: '_blank', rel: 'noopener noreferrer' }, icon('map-pin', 18), target.kind === 'marker' ? 'Auf der Karte' : 'Orte auf der Karte')),
    sectionH('Eigener Kartenlink'),
    h('p', { style: 'margin-top:0;font-size:14px' }, 'Auf der GTABase-Karte einen Marker antippen, „Link kopieren“ und hier einfügen.'),
    input,
    h('div', { class: 'btn-row', style: 'margin-top:12px' },
      h('button', { class: 'btn', onclick: () => {
        const v = input.value.trim();
        const safe = safeHttpsUrl(v);
        if (v && !safe) { snack('Nur https-Links erlaubt.'); return; }
        const gtabaseUrls = { ...state.gtabaseUrls };
        if (safe) gtabaseUrls[it.id] = safe; else delete gtabaseUrls[it.id];
        closeSheet(); save({ ...state, gtabaseUrls }); snack(safe ? 'Kartenlink gespeichert' : 'Kartenlink entfernt');
      } }, 'Link speichern'),
      h('button', { class: 'btn btn-danger', onclick: () => { closeSheet(); setMissed(it.id, !state.missedItems[it.id]); } },
        state.missedItems[it.id] ? 'Nicht verpasst' : 'Als verpasst markieren')),
    it.sources?.length > 0 && h('div', { class: 'sources' }, 'Quellen: ', it.sources.map((src, i) => {
      const u = safeHttpsUrl(src);
      return u ? [i ? ', ' : '', h('a', { href: u, target: '_blank', rel: 'noopener noreferrer' }, new URL(u).hostname.replace(/^www\./, ''))] : null;
    }))));
}

/* ---------- Geld-Hinweis ---------- */

const CH1_END = 'tourist-trap';
function showMoneyHint(next) {
  const end = missionIndexById(missions, CH1_END);
  return end >= 0 && next >= end - 2 && next <= end;
}

/* ---------- Gemeinsame Bausteine ---------- */

function searchBox(placeholder, value, set, id) {
  return h('label', { class: 'search' }, icon('search', 18),
    h('input', { type: 'search', id, placeholder, value, 'aria-label': placeholder,
      oninput: (e) => { set(e.target.value); render(); const el = document.getElementById(id); el.focus(); el.setSelectionRange(el.value.length, el.value.length); } }));
}

function emptyCard(text) {
  return h('div', { class: 'card' }, h('div', { class: 'empty' }, icon('circle-help', 26), text));
}

/* ---------- Kulisse ---------- */

let sceneLoc = null;
function updateScene() {
  const loc = sceneFor(curChapter());
  if (loc !== sceneLoc) {
    sceneLoc = loc;
    document.getElementById('scene').replaceChildren(scene(loc, 'dusk', { animated: !reducedMotion() }));
  }
  const c = curChapter();
  document.getElementById('appsub').textContent = `${chapterLabel(c)} · ${SCENE_NAMES[loc]}`;
}

/* ---------- Rendern / Start ---------- */

function render() {
  const view = document.getElementById('view');
  spotPatch = null;
  const fn = { now: viewNow, story: viewStory, side: viewSide, spots: viewSpots, more: viewMore }[tab];
  view.replaceChildren(fn());
  document.body.className = `tab-${tab}`;
  document.querySelectorAll('#tabs button').forEach((b) => {
    b.classList.toggle('active', b.dataset.tab === tab);
    b.setAttribute('aria-current', b.dataset.tab === tab ? 'page' : 'false');
  });
  updateScene();
}

function goTab(t) {
  if (t === tab && t === 'more' && sub) sub = null;
  if (t === tab && t === 'spots' && spotCat) spotCat = null;
  huntReturn = null;
  tab = t;
  render();
  window.scrollTo(0, 0);
  armBack();
  if (t === 'story') requestAnimationFrame(() => document.querySelector('.li.current')?.scrollIntoView({ block: 'center' }));
}

async function init() {
  document.querySelectorAll('#tabs button').forEach((b) => b.prepend(h('span', { class: 'ic-wrap' }, icon(b.dataset.icon, 22))));
  try {
    const [m, i, c] = await Promise.all(['missions', 'items', 'chapters'].map((n) => fetch(`data/${n}.json`).then((r) => {
      if (!r.ok) throw new Error(`${n}.json: ${r.status}`);
      return r.json();
    })));
    missions = m; items = i; chapters = c;
    sideMissions = await fetch('data/sidemissions.json').then((r) => (r.ok ? r.json() : [])).catch(() => []);
  } catch (err) {
    document.getElementById('view').replaceChildren(h('div', { class: 'page' }, h('div', { class: 'lead' }, h('h1', { class: 'page-title' }, 'Fehler')),
      emptyCard(`Daten konnten nicht geladen werden: ${err.message}`)));
    return;
  }
  state = loadState();
  document.getElementById('tabs').addEventListener('click', (e) => {
    const t = e.target.closest('button')?.dataset.tab;
    if (t) goTab(t);
  });
  render();
  importFromHash();
  window.addEventListener('hashchange', importFromHash);
  setTimeout(warmThumbs, 1200);
  setTimeout(() => loadHunt().then(() => { if (tab === 'now' && hunt && huntUnlocked() && !dlg().open) render(); }), 600);
  setupUpdates();
  setupBackNavigation();
  if (sessionStorage.getItem('gta6-updated')) {
    sessionStorage.removeItem('gta6-updated');
    snack('App aktualisiert – dein Fortschritt ist erhalten.');
  }
}

/* ---------- Zurück-Geste / Zurück-Taste ----------
   Die System-Geste (vom Rand wischen) löst im Browser „Zurück“ aus. Damit sie in der App eine Ebene zurückgeht
   statt die App zu verlassen, liegt immer ein Wächter-Eintrag im Verlauf. Wird er verbraucht, geht die App
   eine Ebene zurück und stellt den Wächter neu auf. Auf „Jetzt“ beendet erst ein zweites Zurück die App. */

let lastSheetClose = 0;
let exitHintAt = 0;

function armBack() {
  if (history.state?.gta6Guard) return;
  history.pushState({ gta6Guard: true }, '');
}

/** Eine Ebene zurück. Gibt false zurück, wenn es in der App nichts mehr zurückzugehen gibt. */
function inAppBack() {
  if (dlg().open) { closeSheet(); return true; }
  if (Date.now() - lastSheetClose < 350) return true; // Blatt wurde gerade schon vom Browser geschlossen
  if (tab === 'spots' && spotCat) { closeSpotCat(); return true; }
  if (tab === 'more' && sub === 'hunt') { leaveHunt(); return true; }
  if (tab === 'more' && sub) { sub = null; render(); window.scrollTo(0, 0); return true; }
  if (tab !== 'now') { tab = 'now'; render(); window.scrollTo(0, 0); return true; }
  return false;
}

function setupBackNavigation() {
  dlg().addEventListener('close', () => { lastSheetClose = Date.now(); });
  sessionStorage.removeItem('gta6-reload'); // Seite ist frisch geladen – ein offener Neulade-Wunsch ist erledigt
  // Neu geladen, während der Wächter aktiv war (z. B. Seite aktualisiert): Eintrag so lassen.
  if (!history.state?.gta6Guard) {
    if (!history.state?.gta6Base) history.replaceState({ gta6Base: true }, '');
    armBack();
  }
  window.addEventListener('popstate', () => {
    if (sessionStorage.getItem('gta6-reload')) { sessionStorage.removeItem('gta6-reload'); location.reload(); return; }
    if (history.state?.gta6Guard) return; // Vorwärts-Navigation o. Ä.
    if (inAppBack()) { armBack(); return; }
    // Auf „Jetzt“: Hinweis zeigen und kurz keinen Wächter aufstellen – das nächste Zurück verlässt die App.
    exitHintAt = Date.now();
    snack('Zum Beenden nochmal zurückwischen');
    setTimeout(() => { if (Date.now() - exitHintAt >= 2400) armBack(); }, 2500);
  });
  setupEdgeSwipe();
}

/**
 * Auf iPhones gibt es in der installierten App keine System-Geste für „Zurück“.
 * Dort übernimmt die App das Wischen vom linken oder rechten Rand selbst.
 */
function setupEdgeSwipe() {
  const iosStandalone = window.navigator.standalone === true;
  if (!iosStandalone) return;
  const EDGE = 24; const TRIGGER = 70;
  let start = null;
  const hint = h('div', { class: 'edge-hint', 'aria-hidden': 'true' }, icon('chevron-right', 22));
  document.body.append(hint);
  document.addEventListener('touchstart', (e) => {
    const t = e.touches[0];
    if (e.touches.length !== 1) return;
    const side = t.clientX < EDGE ? 'left' : t.clientX > innerWidth - EDGE ? 'right' : null;
    start = side ? { x: t.clientX, y: t.clientY, side } : null;
  }, { passive: true });
  document.addEventListener('touchmove', (e) => {
    if (!start) return;
    const t = e.touches[0];
    const dx = start.side === 'left' ? t.clientX - start.x : start.x - t.clientX;
    if (Math.abs(t.clientY - start.y) > 50) { start = null; hint.className = 'edge-hint'; return; }
    const p = Math.max(0, Math.min(1, dx / TRIGGER));
    hint.className = `edge-hint show ${start.side} ${p >= 1 ? 'ready' : ''}`;
    hint.style.setProperty('--p', p.toFixed(2));
    hint.style.top = `${t.clientY - 22}px`;
  }, { passive: true });
  document.addEventListener('touchend', (e) => {
    if (!start) return;
    const t = e.changedTouches[0];
    const dx = start.side === 'left' ? t.clientX - start.x : start.x - t.clientX;
    hint.className = 'edge-hint';
    start = null;
    if (dx >= TRIGGER) inAppBack();
  }, { passive: true });
}

/* ---------- Updates ----------
   Eine neue Version wird im Hintergrund geladen. Dann erscheint oben eine Karte, die bleibt, bis man sie antippt.
   Wechselt man vorher aus der App heraus, wird beim Zurückkehren automatisch aktualisiert. */

let updatePending = false;
let reloadOnReturn = false;

function applyUpdate() {
  sessionStorage.setItem('gta6-updated', '1');
  // Erst den Zurück-Wächter abbauen, dann neu laden – sonst bleibt ein verwaister Eintrag im Verlauf.
  if (history.state?.gta6Guard) { sessionStorage.setItem('gta6-reload', '1'); history.back(); } else location.reload();
}

function showUpdate() {
  const el = document.getElementById('update');
  if (!el || !el.hidden) return;
  el.replaceChildren(
    h('div', { class: 'upd-ic' }, icon('download', 22)),
    h('div', { class: 'upd-text' },
      h('div', { class: 'upd-title' }, 'Neue Version verfügbar'),
      h('div', { class: 'upd-sub' }, 'Ein Tipp genügt – dein Fortschritt bleibt erhalten.')),
    h('div', { class: 'upd-actions' },
      h('button', { class: 'upd-go', onclick: applyUpdate }, 'Jetzt aktualisieren'),
      h('button', { class: 'upd-later', onclick: () => { el.hidden = true; } }, 'Später')));
  el.hidden = false;
  if (navigator.vibrate && !reducedMotion()) navigator.vibrate([15, 60, 15]);
}

function setupUpdates() {
  if (!('serviceWorker' in navigator)) return;
  // Erstes Übernehmen durch den Service Worker ist kein Update – erst ein Wechsel von einer Version zur nächsten.
  let current = navigator.serviceWorker.controller;
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    const previous = current;
    current = navigator.serviceWorker.controller;
    if (!previous || updatePending) return;
    updatePending = true;
    showUpdate();
  });
  navigator.serviceWorker.register('sw.js').then((reg) => {
    // Beim Zurückkehren in die App nach Updates sehen bzw. ein wartendes Update automatisch anwenden.
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'hidden') { if (updatePending) reloadOnReturn = true; return; }
      if (reloadOnReturn) { applyUpdate(); return; }
      reg.update().catch(() => {});
    });
    setInterval(() => { if (document.visibilityState === 'visible') reg.update().catch(() => {}); }, 30 * 60 * 1000);
  }).catch(() => {});
}

init();
