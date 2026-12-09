// Reine Logik ohne DOM – testbar mit `node --test`.

export const URGENCY = { RED: 'rot', ORANGE: 'orange', NORMAL: 'normal' };

export function missionIndexById(missions, id) {
  return missions.findIndex((m) => m.id === id);
}

/** Index der nächsten (noch nicht abgeschlossenen) Mission; == missions.length, wenn alles fertig. */
export function nextIndex(missions, lastCompletedId) {
  if (!lastCompletedId) return 0;
  const i = missionIndexById(missions, lastCompletedId);
  return i < 0 ? 0 : i + 1;
}

/** Letzter Missionsindex, bis zu dem der Eintrag noch machbar ist (Verlust bei Start/Ende dieser Mission). */
export function deadlineIndex(item, missions) {
  if (!item.lostAt) return Infinity;
  const i = missionIndexById(missions, item.lostAt.mission);
  return i < 0 ? Infinity : i;
}

/** Eintrag ist frei, sobald availableFrom abgeschlossen ist (null = sofort). */
export function isAvailable(item, missions, next) {
  if (!item.availableFrom) return true;
  const i = missionIndexById(missions, item.availableFrom);
  return i >= 0 && i < next;
}

export function nextPonrIndex(missions, next) {
  for (let i = next; i < missions.length; i++) if (missions[i].pointOfNoReturn) return i;
  return -1;
}

export function itemStatus(item, state, missions) {
  if (state.doneItems[item.id]) return 'erledigt';
  if (state.missedItems[item.id]) return 'verpasst';
  const next = nextIndex(missions, state.lastCompletedMissionId);
  return deadlineIndex(item, missions) < next ? 'verpasst' : 'offen';
}

export function urgency(item, missions, next) {
  const d = deadlineIndex(item, missions);
  if (d === next) return URGENCY.RED;
  const ponr = nextPonrIndex(missions, next);
  if (ponr >= 0 && d <= ponr) return URGENCY.ORANGE;
  return URGENCY.NORMAL;
}

const URGENCY_RANK = { [URGENCY.RED]: 0, [URGENCY.ORANGE]: 1, [URGENCY.NORMAL]: 2 };
const IMPORTANCE_RANK = { kritisch: 0, wichtig: 1, 'nice-to-have': 2 };

export function sortOpen(items, missions, next) {
  return [...items].sort((a, b) => {
    const u = URGENCY_RANK[urgency(a, missions, next)] - URGENCY_RANK[urgency(b, missions, next)];
    if (u) return u;
    const da = deadlineIndex(a, missions);
    const db = deadlineIndex(b, missions);
    if (da !== db) return da - db;
    return IMPORTANCE_RANK[a.importance] - IMPORTANCE_RANK[b.importance];
  });
}

/** Offene Einträge, die jetzt machbar sind. */
export function openNow(items, state, missions) {
  const next = nextIndex(missions, state.lastCompletedMissionId);
  const currentChapter = missions[Math.min(next, missions.length - 1)].chapter;
  // Einträge ohne Verlustpunkt aus früheren Kapiteln nicht mehr aufdrängen (bleiben unter „Einträge“).
  const stale = (i) => !i.lostAt && itemChapter(i, missions) < currentChapter;
  return sortOpen(
    items.filter((i) => itemStatus(i, state, missions) === 'offen' && isAvailable(i, missions, next) && !stale(i)),
    missions,
    next,
  );
}

/** Offene Einträge, die mit Abschluss der nächsten Mission verloren gehen. */
export function redItems(items, state, missions) {
  const next = nextIndex(missions, state.lastCompletedMissionId);
  return openNow(items, state, missions).filter((i) => urgency(i, missions, next) === URGENCY.RED);
}

/** Kapitel eines Eintrags: Kapitel der Verlust-Mission, sonst der Verfügbarkeit. */
export function itemChapter(item, missions) {
  if (item.lostAt) {
    const m = missions.find((x) => x.id === item.lostAt.mission);
    return m ? m.chapter : 0;
  }
  // Ohne Verlustpunkt: Kapitel der Mission, die nach der Freischaltung kommt.
  const i = missionIndexById(missions, item.availableFrom);
  const m = missions[i + 1] || missions[i];
  return m ? m.chapter : 0;
}

export function defaultState() {
  return {
    lastCompletedMissionId: null,
    doneItems: {},
    doneSide: {},
    found: {},
    doneDecks: {},
    deckAnimals: {},
    missedItems: {},
    gtabaseUrls: {},
    settings: { spoilerProtection: true, helpSeen: false },
  };
}

const DECK_KEY = /^([1-9]|[1-9][0-9])$/;
const DECK_ANIMAL_KEY = /^([1-9]|[1-9][0-9]):[a-z0-9-]{1,60}$/;

/** Importierte/gespeicherte Daten prüfen und auf bekannte Felder reduzieren. */
export function sanitizeState(raw, missions) {
  const base = defaultState();
  if (!raw || typeof raw !== 'object') return base;
  const ids = new Set(missions.map((m) => m.id));
  const last = ids.has(raw.lastCompletedMissionId) ? raw.lastCompletedMissionId : null;
  const bools = (o) =>
    Object.fromEntries(Object.entries(o && typeof o === 'object' ? o : {}).filter(([, v]) => v === true));
  const keyed = (o, re) => Object.fromEntries(Object.entries(bools(o)).filter(([k]) => re.test(k)));
  const urls = {};
  for (const [k, v] of Object.entries(raw.gtabaseUrls && typeof raw.gtabaseUrls === 'object' ? raw.gtabaseUrls : {})) {
    const safe = safeHttpsUrl(v);
    if (safe) urls[k] = safe;
  }
  return {
    lastCompletedMissionId: last,
    doneItems: bools(raw.doneItems),
    doneSide: bools(raw.doneSide),
    found: spotFlags(raw.found),
    doneDecks: keyed(raw.doneDecks, DECK_KEY),
    deckAnimals: keyed(raw.deckAnimals, DECK_ANIMAL_KEY),
    missedItems: bools(raw.missedItems),
    gtabaseUrls: urls,
    settings: { spoilerProtection: raw.settings?.spoilerProtection !== false, helpSeen: raw.settings?.helpSeen === true },
  };
}

/** Nur https-URLs zulassen (Schutz vor javascript:-Links aus Import/Eingabe). */
export function safeHttpsUrl(value) {
  if (typeof value !== 'string') return '';
  try {
    const u = new URL(value.trim());
    return u.protocol === 'https:' ? u.href : '';
  } catch {
    return '';
  }
}

export const MAP_URL = 'https://www.gtabase.com/de/gta-6/karte/';
const FEATURE_BASE = `${MAP_URL}?feature=`;

/** Karten-Ziel: eigener Link > hinterlegter Marker > passende Kategorie > allgemeine Karte. */
export function mapTarget(item, state) {
  const exact = safeHttpsUrl(state.gtabaseUrls[item.id]) || safeHttpsUrl(item.gtabaseUrl);
  if (exact) return { url: exact, kind: 'marker' };
  if (typeof item.mapFeature === 'string' && /^[a-z0-9]+(-[a-z0-9]+)*$/.test(item.mapFeature)) {
    return { url: FEATURE_BASE + item.mapFeature, kind: 'category' };
  }
  return { url: MAP_URL, kind: 'map' };
}

/* ---------- Geld vor Kapitelende ---------- */

export const FAMILY_SAVINGS_CAP = 5000;

const money = (v) => {
  if (String(v ?? '').trim().startsWith('-')) return 0;
  const n = Math.floor(Number(String(v ?? '').replace(/[^\d]/g, '')));
  return Number.isFinite(n) && n > 0 ? Math.min(n, 1e9) : 0;
};

/**
 * Plan für das Ende von Kapitel 1: Nur Family Savings (max. 5.000 $) überlebt.
 * Bargeld muss zuerst am ATM aufs Girokonto, von dort ins Family Savings.
 */
export function moneyPlan({ cash, checking, savings }) {
  const c = money(cash);
  const k = money(checking);
  const s = Math.min(money(savings), FAMILY_SAVINGS_CAP);
  const room = FAMILY_SAVINGS_CAP - s;
  const toSavings = Math.min(room, c + k);
  const depositCash = Math.max(0, toSavings - k); // so viel Bargeld muss erst an den ATM
  const spend = c + k - toSavings;
  return { toSavings, depositCash, spend, kept: s + toSavings, full: s + toSavings >= FAMILY_SAVINGS_CAP };
}

/* ---------- Trophäen / 100 % ---------- */

/** Zählt der Eintrag (sicher oder laut einem Teil der Quellen) für Trophäen bzw. 100 %? */
export function goalMatch(item, goal) {
  const v = goal === 'trophy' ? item.trophy : goal === 'completion' ? item.completion100 : null;
  if (goal === 'any') return goalMatch(item, 'trophy') || goalMatch(item, 'completion');
  return v === true || v === 'umstritten';
}

/* ---------- Fortschritt teilen (Link / QR) ---------- */

const MAP_PREFIX = 'https://www.gtabase.com/de/gta-6/karte/#';

function b64urlEncode(str) {
  const bytes = new TextEncoder().encode(str);
  let bin = '';
  bytes.forEach((b) => { bin += String.fromCharCode(b); });
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function b64urlDecode(s) {
  const bin = atob(s.replace(/-/g, '+').replace(/_/g, '/'));
  return new TextDecoder().decode(Uint8Array.from(bin, (c) => c.charCodeAt(0)));
}

/** Kompakter Text für Link/QR-Code. */
export function encodeShare(state) {
  const u = {};
  for (const [k, v] of Object.entries(state.gtabaseUrls)) u[k] = v.startsWith(MAP_PREFIX) ? `#${v.slice(MAP_PREFIX.length)}` : v;
  const data = {
    v: 1,
    m: state.lastCompletedMissionId,
    d: Object.keys(state.doneItems),
    n: Object.keys(state.doneSide || {}),
    f: encodeFound(state.found || {}),
    j: Object.keys(state.doneDecks || {}),
    t: Object.keys(state.deckAnimals || {}),
    x: Object.keys(state.missedItems),
    s: [state.settings.spoilerProtection ? 1 : 0, state.settings.helpSeen ? 1 : 0],
  };
  if (Object.keys(u).length) data.u = u;
  return b64urlEncode(JSON.stringify(data));
}

/** Gegenstück zu encodeShare; liefert einen geprüften Zustand oder wirft bei kaputten Daten. */
export function decodeShare(text, missions) {
  if (typeof text !== 'string' || text.length > 20000 || !/^[A-Za-z0-9_-]+$/.test(text)) throw new Error('Ungültiger Link');
  const d = JSON.parse(b64urlDecode(text));
  if (!d || d.v !== 1) throw new Error('Unbekanntes Format');
  const flags = (arr) => Object.fromEntries((Array.isArray(arr) ? arr : []).filter((k) => typeof k === 'string').map((k) => [k, true]));
  const urls = {};
  for (const [k, v] of Object.entries(d.u && typeof d.u === 'object' ? d.u : {})) {
    if (typeof v === 'string') urls[k] = v.startsWith('#') ? MAP_PREFIX + v.slice(1) : v;
  }
  return sanitizeState({
    lastCompletedMissionId: d.m,
    doneItems: flags(d.d),
    doneSide: flags(d.n),
    found: decodeFound(d.f),
    doneDecks: flags(d.j),
    deckAnimals: flags(d.t),
    missedItems: flags(d.x),
    gtabaseUrls: urls,
    settings: { spoilerProtection: d.s?.[0] !== 0, helpSeen: d.s?.[1] === 1 },
  }, missions);
}

/* ---------- Nebenmissionen ---------- */

/** Kapitel einer Nebenmission: eigenes Kapitel, sonst Kapitel der Story-Mission, nach der sie kommt. */
export function sideChapter(sm, missions) {
  if (Number.isInteger(sm.chapter)) return sm.chapter;
  const m = missions.find((x) => x.id === sm.after);
  return m ? m.chapter : null;
}

/** Ist die Nebenmission schon freigeschaltet (Story-Mission davor gespielt)? */
export function sideUnlocked(sm, missions, next) {
  if (!sm.after) return true;
  const i = missionIndexById(missions, sm.after);
  return i < 0 || i < next;
}

/** Ist das Zeitfenster vorbei? `until` = Story-Mission, mit deren Start die Nebenmission wegfällt. */
export function sideExpired(sm, missions, next) {
  if (!sm.until) return false;
  const i = missionIndexById(missions, sm.until);
  return i >= 0 && next > i;
}

/**
 * Wo steht eine Nebenmission für den Spieler gerade?
 * - `done`: abgehakt
 * - `missed`: Zeitfenster vorbei (`until`) oder verknüpfte Aufgabe verpasst
 * - `locked`: Story-Mission (`after`) noch nicht gespielt, Kapitel noch nicht erreicht (ohne `after`)
 *   oder eine Nebenmission aus `requires` noch offen – `waitFor` nennt, worauf
 * - `available`: kann jetzt im Spiel gestartet werden
 * `isDone(id)` / `isMissed(id)` bekommen Nebenmissions-IDs. Eine verpasste Voraussetzung sperrt nicht für immer.
 */
export function sideState(sm, { missions, next, isDone, isMissed = () => false }) {
  if (isDone(sm.id)) return { state: 'done' };
  if (isMissed(sm.id) || sideExpired(sm, missions, next)) return { state: 'missed' };
  if (sm.after) {
    const i = missionIndexById(missions, sm.after);
    if (i >= 0 && i >= next) return { state: 'locked', waitFor: { mission: sm.after } };
  } else if (Number.isInteger(sm.chapter) && missions.length) {
    const cur = missions[Math.min(next, missions.length - 1)].chapter;
    if (cur < sm.chapter) return { state: 'locked', waitFor: { chapter: sm.chapter } };
  }
  const open = (sm.requires || []).filter((id) => !isDone(id) && !isMissed(id));
  if (open.length) return { state: 'locked', waitFor: { side: open } };
  return { state: 'available' };
}

/* ---------- Fundorte (GTABase-Marker) ---------- */

export const SPOT_ID = /^[a-z0-9]+(?:-[a-z0-9]+)*-\d{3}$/;
export const SPOT_MAP = 'https://www.gtabase.com/de/gta-6/karte/';

/** Nur gültige Marker-IDs übernehmen. */
export function spotFlags(o) {
  const out = {};
  if (o && typeof o === 'object') for (const [k, v] of Object.entries(o)) if (v === true && SPOT_ID.test(k)) out[k] = true;
  return out;
}

export const spotLink = (id) => (SPOT_ID.test(id) ? `${SPOT_MAP}#${id}` : SPOT_MAP);
export const spotCategoryLink = (feature) => `${SPOT_MAP}?feature=${encodeURIComponent(feature)}`;

/**
 * Gefundene Marker kompakt für Link/QR: je Präfix ein Bitfeld über die Nummer (z. B. „unique-weapon-039“ → Bit 39).
 * Unabhängig von der Reihenfolge der Daten, bleibt also auch nach Aktualisierungen gültig.
 */
export function encodeFound(found) {
  const bits = {};
  for (const id of Object.keys(found)) {
    if (!found[id] || !SPOT_ID.test(id)) continue;
    const i = id.lastIndexOf('-');
    const pre = id.slice(0, i); const n = Number(id.slice(i + 1));
    (bits[pre] ||= []).push(n);
  }
  const out = {};
  for (const [pre, nums] of Object.entries(bits)) {
    const bytes = new Uint8Array(Math.floor(Math.max(...nums) / 8) + 1);
    for (const n of nums) bytes[n >> 3] |= 1 << (n & 7);
    let bin = '';
    bytes.forEach((b) => { bin += String.fromCharCode(b); });
    out[pre] = btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  }
  return out;
}

export function decodeFound(f) {
  const out = {};
  if (!f || typeof f !== 'object') return out;
  for (const [pre, b64] of Object.entries(f)) {
    if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(pre) || typeof b64 !== 'string' || b64.length > 200 || !/^[A-Za-z0-9_-]*$/.test(b64)) continue;
    const bin = atob(b64.replace(/-/g, '+').replace(/_/g, '/'));
    for (let i = 0; i < bin.length; i++) {
      const byte = bin.charCodeAt(i);
      for (let bit = 0; bit < 8; bit++) {
        if (byte & (1 << bit)) {
          const n = i * 8 + bit;
          if (n < 1000) out[`${pre}-${String(n).padStart(3, '0')}`] = true;
        }
      }
    }
  }
  return out;
}

/* ---------- Suche über Missionen ---------- */

/** Kleinbuchstaben, ohne Akzente/Umlaut-Punkte und Satzzeichen – „Mädels-Trip!“ → „madels trip“. */
export const normText = (t) => String(t || '').toLowerCase().replace(/ß/g, 'ss').normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]+/g, ' ').trim();

/** Alle Namen, unter denen man eine Mission sucht: deutsch, englisch, frühere Namen, Auftraggeber. */
export const missionNames = (x) => [x.nameDe, x.name, ...(x.aka || [])].filter(Boolean);

/** Trifft, wenn jedes Suchwort irgendwo vorkommt – oder der Suchtext ohne Leerzeichen im Namen steckt. */
export function matchesQuery(x, query) {
  const words = normText(query).split(' ').filter(Boolean);
  if (!words.length) return false;
  const hay = normText([...missionNames(x), x.giver, x.id && x.id.replace(/-/g, ' ')].join(' '));
  return words.every((w) => hay.includes(w)) || hay.replace(/ /g, '').includes(words.join(''));
}

const trigrams = (s) => {
  const p = `  ${s} `;
  const g = new Set();
  for (let i = 0; i < p.length - 2; i++) g.add(p.slice(i, i + 3));
  return g;
};
const dice = (a, b) => {
  let n = 0;
  for (const g of a) if (b.has(g)) n++;
  return (2 * n) / (a.size + b.size || 1);
};

/** Ähnlich klingende Missionen für Tippfehler oder abweichende Übersetzungen („Mädelstrip“ → „Girls-Trip“). */
export function similarMissions(query, list, max = 5) {
  const q = normText(query).replace(/ /g, '');
  if (q.length < 4) return [];
  const qg = trigrams(q);
  const score = (name) => {
    const t = normText(name).replace(/ /g, '');
    const whole = dice(qg, trigrams(t));
    // Teilstück: „kartell“ findet „Der Kartellüberfall“ – erst ab 6 Zeichen, sonst zu viele Zufallstreffer
    let part = 0;
    if (q.length >= 6) for (let i = 0; i + q.length <= t.length; i++) part = Math.max(part, dice(qg, trigrams(t.slice(i, i + q.length))));
    return Math.max(whole >= 0.4 ? whole : 0, part >= 0.5 ? part * 0.9 : 0);
  };
  return list
    .map((x) => ({ x, s: Math.max(...missionNames(x).map(score)) }))
    .filter((r) => r.s > 0)
    .sort((a, b) => b.s - a.s)
    .slice(0, max)
    .map((r) => r.x);
}

/* ---------- Jagd: Brets Jagdsets ---------- */

/** Schlüssel für „dieses Tier für dieses Jagdset abgegeben“. */
export const deckAnimalKey = (n, animalId) => `${n}:${animalId}`;

/** Fortschritt eines Jagdsets: abgegebene Tiere und ob es erledigt ist (abgehakt oder alle Tiere abgegeben). */
export function deckProgress(deck, state) {
  const got = deck.animals.filter((id) => state.deckAnimals?.[deckAnimalKey(deck.n, id)]).length;
  const done = !!state.doneDecks?.[String(deck.n)] || (deck.animals.length > 0 && got === deck.animals.length);
  return { got: done ? deck.animals.length : got, total: deck.animals.length, done };
}

/** Das Jagdset, an dem man gerade sitzt: das erste nicht erledigte (Bret schickt sie der Reihe nach). */
export function currentDeck(decks, state) {
  return decks.find((d) => !deckProgress(d, state).done) || null;
}

/** Tiersuche: deutsche und englische Namen sowie weitere Bezeichnungen. */
export function animalMatches(a, query) {
  const words = normText(query).split(' ').filter(Boolean);
  if (!words.length) return false;
  const hay = normText([a.nameDe, a.nameEn, ...(a.akaDe || [])].join(' '));
  return words.every((w) => hay.includes(w)) || hay.replace(/ /g, '').includes(words.join(''));
}
