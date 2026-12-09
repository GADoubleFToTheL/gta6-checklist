import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  nextIndex, urgency, openNow, redItems, itemStatus, defaultState,
  sanitizeState, safeHttpsUrl, nextPonrIndex, missionIndexById, itemChapter, mapTarget,
  moneyPlan, goalMatch, encodeShare, decodeShare, encodeFound, decodeFound, spotFlags, spotLink,
  matchesQuery, similarMissions, normText, sideState, sideExpired,
  deckProgress, currentDeck, deckAnimalKey, animalMatches,
} from '../logic.js';
import { existsSync } from 'node:fs';

const missions = JSON.parse(readFileSync(new URL('../data/missions.json', import.meta.url)));
const items = JSON.parse(readFileSync(new URL('../data/items.json', import.meta.url)));
const stateAt = (id, extra = {}) => ({ ...defaultState(), lastCompletedMissionId: id, ...extra });

test('Daten: Missions-IDs eindeutig, Reihenfolge lückenlos', () => {
  assert.equal(new Set(missions.map((m) => m.id)).size, missions.length);
  missions.forEach((m, i) => assert.equal(m.order, i + 1));
});

test('Daten: alle Item-Referenzen zeigen auf bekannte Missionen', () => {
  for (const it of items) {
    if (it.availableFrom) assert.ok(missionIndexById(missions, it.availableFrom) >= 0, it.id);
    if (it.lostAt) assert.ok(missionIndexById(missions, it.lostAt.mission) >= 0, it.id);
  }
});

test('Daten: Item-IDs eindeutig, Quellen gültige https-URLs', () => {
  assert.equal(new Set(items.map((i) => i.id)).size, items.length);
  for (const it of items) for (const s of it.sources) assert.ok(safeHttpsUrl(s), `${it.id}: ${s}`);
});

test('Points of no Return: Tourist Trap, Checking Out, Sunset, Unfinished Business', () => {
  const ids = missions.filter((m) => m.pointOfNoReturn).map((m) => m.id);
  assert.deepEqual(ids, ['tourist-trap', 'checking-out', 'sunset', 'unfinished-business']);
});

test('Eintrag ohne Verlustpunkt: Kapitel folgt der Freischaltung, alte erscheinen nicht mehr in „Jetzt“', () => {
  const race = items.find((i) => i.id === 'race-against-yago');
  assert.equal(itemChapter(race, missions), 3);
  const cigars = items.find((i) => i.id === 'macizo-cigars');
  assert.ok(openNow(items, stateAt('pipework'), missions).some((i) => i.id === cigars.id));
  assert.ok(!openNow(items, stateAt('ambulance-chaser'), missions).some((i) => i.id === cigars.id));
});

test('Eintrag ohne Verlustpunkt bleibt offen und ist nie rot', () => {
  const it = items.find((i) => i.lostAt === null);
  assert.ok(it);
  assert.equal(itemStatus(it, stateAt('sunset'), missions), 'offen');
  assert.equal(urgency(it, missions, nextIndex(missions, 'prologue')), 'normal');
});

test('nextIndex: ohne Fortschritt 0, sonst Folgemission', () => {
  assert.equal(nextIndex(missions, null), 0);
  assert.equal(nextIndex(missions, 'prologue'), 1);
});

test('Tourist Trap ist der erste Point of no Return', () => {
  const next = nextIndex(missions, 'prologue');
  assert.equal(missions[nextPonrIndex(missions, next)].id, 'tourist-trap');
});

test('rot: Eintrag, der mit der nächsten Mission verschwindet', () => {
  const s = stateAt('feng-shui'); // nächste = Coming Home
  const red = redItems(items, s, missions).map((i) => i.id);
  assert.ok(red.includes('lucia-necklace'));
  assert.ok(red.includes('house-repairs'));
});

test('orange: verschwindet bis zum nächsten PoNR', () => {
  const next = nextIndex(missions, 'prologue');
  const rum = items.find((i) => i.id === 'shirleys-rum');
  assert.equal(urgency(rum, missions, next), 'orange');
});

test('noch nicht verfügbare Einträge fehlen in openNow', () => {
  const ids = openNow(items, stateAt('prologue'), missions).map((i) => i.id);
  assert.ok(!ids.includes('meditation-lucia'));
  assert.ok(ids.includes('manual-save'));
});

test('abgehakte Einträge verschwinden aus openNow, Status erledigt', () => {
  const s = stateAt('prologue', { doneItems: { 'manual-save': true } });
  assert.ok(!openNow(items, s, missions).some((i) => i.id === 'manual-save'));
  assert.equal(itemStatus(items.find((i) => i.id === 'manual-save'), s, missions), 'erledigt');
});

test('nach dem Verlustpunkt ist ein offener Eintrag verpasst (nicht gelöscht)', () => {
  const it = items.find((i) => i.id === 'lucia-necklace');
  assert.equal(itemStatus(it, stateAt('coming-home'), missions), 'verpasst');
  assert.equal(itemStatus(it, stateAt('feng-shui'), missions), 'offen');
});

test('Rücksprung im Fortschritt stellt verpasste Einträge wieder her', () => {
  const it = items.find((i) => i.id === 'lucia-necklace');
  assert.equal(itemStatus(it, stateAt('hey-arnold'), missions), 'offen');
});

test('safeHttpsUrl blockt javascript: und http:', () => {
  assert.equal(safeHttpsUrl('javascript:alert(1)'), '');
  assert.equal(safeHttpsUrl('http://x.de'), '');
  assert.ok(safeHttpsUrl('https://www.gtabase.com/x'));
});

test('sanitizeState verwirft Müll und unbekannte Missionen', () => {
  const s = sanitizeState(
    { lastCompletedMissionId: 'nope', doneItems: { a: true, b: 'x' }, gtabaseUrls: { a: 'javascript:1', b: 'https://e.de/' } },
    missions,
  );
  assert.equal(s.lastCompletedMissionId, null);
  assert.deepEqual(s.doneItems, { a: true });
  assert.deepEqual(Object.keys(s.gtabaseUrls), ['b']);
  assert.equal(sanitizeState(null, missions).settings.spoilerProtection, true);
});

test('mapTarget: eigener Link > Marker > Kategorie > Karte', () => {
  assert.equal(mapTarget({ id: 'x' }, defaultState()).kind, 'map');
  assert.equal(mapTarget({ id: 'x', mapFeature: 'gym' }, defaultState()).url, 'https://www.gtabase.com/de/gta-6/karte/?feature=gym');
  assert.equal(mapTarget({ id: 'x', mapFeature: 'a/../b' }, defaultState()).kind, 'map');
  assert.equal(mapTarget({ id: 'x', gtabaseUrl: 'javascript:alert(1)' }, defaultState()).kind, 'map');
  const own = { ...defaultState(), gtabaseUrls: { x: 'https://www.gtabase.com/de/gta-6/karte/#pool-005' } };
  assert.equal(mapTarget({ id: 'x', gtabaseUrl: 'https://www.gtabase.com/de/gta-6/karte/#gym-001' }, own).url, own.gtabaseUrls.x);
});

test('Hinterlegte Karten-Links zeigen auf einen GTABase-Marker', () => {
  for (const it of items) {
    if (it.gtabaseUrl) assert.match(it.gtabaseUrl, /^https:\/\/www\.gtabase\.com\/de\/gta-6\/karte\/#[a-z0-9-]+$/, it.id);
    if (it.mapFeature) assert.equal(mapTarget(it, defaultState()).kind, it.gtabaseUrl ? 'marker' : 'category', it.id);
  }
});

test('moneyPlan: füllt Family Savings bis 5.000 $, Rest ausgeben', () => {
  assert.deepEqual(moneyPlan({ cash: '3.000', checking: 1000, savings: 0 }),
    { toSavings: 4000, depositCash: 3000, spend: 0, kept: 4000, full: false });
  const p = moneyPlan({ cash: 8000, checking: 2000, savings: 1000 });
  assert.equal(p.toSavings, 4000); assert.equal(p.depositCash, 2000); assert.equal(p.spend, 6000); assert.ok(p.full);
  assert.equal(moneyPlan({ cash: 500, checking: 0, savings: 5000 }).spend, 500);
  assert.equal(moneyPlan({ cash: 'abc', checking: -5, savings: '' }).toSavings, 0);
});

test('goalMatch: Trophäe/100 % inkl. umstrittener Einträge', () => {
  assert.ok(goalMatch({ trophy: 'umstritten', completion100: false }, 'trophy'));
  assert.ok(!goalMatch({ trophy: false, completion100: false }, 'any'));
  assert.ok(goalMatch({ trophy: false, completion100: true }, 'any'));
  assert.ok(items.some((i) => goalMatch(i, 'trophy')));
});

test('Teilen: encode/decode ergibt denselben Zustand, Müll wird abgelehnt', () => {
  const s = { ...stateAt('feng-shui'), doneItems: { 'lucia-necklace': true }, missedItems: { 'prologue-jetski': true },
    gtabaseUrls: { a: 'https://www.gtabase.com/de/gta-6/karte/#pool-005', b: 'https://example.com/x' },
    settings: { spoilerProtection: false, helpSeen: true } };
  const code = encodeShare(s);
  assert.match(code, /^[A-Za-z0-9_-]+$/);
  assert.deepEqual(decodeShare(code, missions), s);
  assert.throws(() => decodeShare('<script>', missions));
  const evil = Buffer.from(JSON.stringify({ v: 1, m: 'nope', d: [1, 'x'], u: { a: 'javascript:alert(1)' } })).toString('base64url');
  const r = decodeShare(evil, missions);
  assert.equal(r.lastCompletedMissionId, null); assert.deepEqual(r.gtabaseUrls, {}); assert.deepEqual(r.doneItems, { x: true });
});

test('index.html: Kulisse, Logo und vier Reiter vorhanden', () => {
  const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
  assert.match(html, /id="scene"/);
  assert.match(html, /icons\/logo\.svg/);
  for (const t of ['now', 'story', 'side', 'spots', 'more']) assert.match(html, new RegExp(`data-tab="${t}"`));
  const art = readFileSync(new URL('../art.js', import.meta.url), 'utf8');
  for (const loc of ['keys', 'gellhorn', 'vice']) assert.match(art, new RegExp(`loc === '${loc}'`));
  assert.match(art, /class: animated \? `sway/);
});

test('Jede Mission und Nebenmission hat ein Bild-Motiv und eine Beschreibung', async () => {
  const { MOTIFS, LOCATIONS } = await import('../art.js');
  const side = JSON.parse(readFileSync(new URL('../data/sidemissions.json', import.meta.url)));
  for (const x of [...missions, ...side]) {
    assert.ok(x.art && MOTIFS.includes(x.art.motif) && LOCATIONS.includes(x.art.loc), `${x.id}: ${JSON.stringify(x.art)}`);
  }
  for (const m of missions) assert.ok(m.desc && m.desc.length > 10, m.id);
});

test('Missionen: jede hat einen deutschen Titel', () => {
  for (const m of missions) assert.ok(typeof m.nameDe === 'string' && m.nameDe.trim(), m.id);
  assert.equal(missions.find((m) => m.id === 'girls-trip').nameDe, 'Girls-Trip');
});

test('Nebenmissionen: IDs eindeutig, Verweise gültig, nur https-Links', () => {
  const side = JSON.parse(readFileSync(new URL('../data/sidemissions.json', import.meta.url)));
  assert.ok(side.length > 30);
  assert.ok(!side.some((x) => x.kind === 'step'), 'Story-Aufgaben gehören in missions.json');
  assert.equal(new Set(side.map((x) => x.id)).size, side.length);
  for (const x of side) {
    assert.ok(['optional', 'stranger'].includes(x.kind), x.id);
    assert.ok(x.nameDe && x.name, x.id);
    if (x.after) assert.ok(missionIndexById(missions, x.after) >= 0, `${x.id}: ${x.after}`);
    assert.ok(safeHttpsUrl(x.url), x.id);
  }
});

test('Story-Reihenfolge folgt GTABase: Schritte zwischen den Missionen, Kapitel nie rückwärts', () => {
  const i = (id) => missionIndexById(missions, id);
  assert.ok(i('girls-trip') < i('painkiller-supplier') && i('painkiller-supplier') < i('daily-driver'));
  assert.ok(missions.find((m) => m.id === 'painkiller-supplier').step);
  for (let k = 1; k < missions.length; k++) assert.ok(missions[k].chapter >= missions[k - 1].chapter, missions[k].id);
});

test('Jede Aufgabe ist vor ihrem Verlust freigeschaltet', () => {
  for (const it of items) {
    if (!it.availableFrom || !it.lostAt) continue;
    assert.ok(missionIndexById(missions, it.availableFrom) + 1 <= missionIndexById(missions, it.lostAt.mission), it.id);
  }
});

test('Fundorte: Daten gültig, IDs eindeutig, Links auf GTABase-Marker', () => {
  const spots = JSON.parse(readFileSync(new URL('../data/spots.json', import.meta.url)));
  assert.ok(spots.total > 1000 && spots.categories.length > 50);
  const ids = spots.categories.flatMap((c) => c.items.map(([id]) => id));
  assert.equal(ids.length, spots.total);
  assert.equal(new Set(ids).size, ids.length);
  const groups = new Set(spots.groups.map((g) => g.id));
  for (const c of spots.categories) {
    assert.ok(groups.has(c.group), c.id);
    for (const [id, name, region, place, photo, type] of c.items) {
      assert.match(spotLink(id), /^https:\/\/www\.gtabase\.com\/de\/gta-6\/karte\/#[a-z0-9-]+-\d{3}$/, id);
      assert.ok(name, id);
      assert.ok(Number.isInteger(region) && region >= 0 && region < spots.regions.length, `${id} Gebiet`);
      assert.ok(Number.isInteger(place) && place >= -1 && place < spots.places.length, `${id} Ort`);
      assert.ok(photo === 0 || photo === 1, `${id} Foto`);
      assert.ok(Number.isInteger(type) && type >= -1 && type < spots.types.length, `${id} Typ`);
    }
  }
  assert.ok(spots.categories.find((c) => c.id === 'unique-weapon' && c.group === 'secrets'));
  assert.deepEqual(spots.regions.map((r) => r.id), ['vice', 'keys', 'grassrivers', 'gellhorn', 'leonida', 'kalaga']);
  const shirley = spots.categories.flatMap((c) => c.items).find((it) => it[1] === 'Shirley, the Neighbor');
  assert.equal(spots.regions[shirley[2]].id, 'keys');
  const byName = (n) => spots.categories.flatMap((c) => c.items).find((it) => it[1] === n);
  assert.equal(spots.types[byName("Donnie's H&L .38")[5]].name, 'Revolver');
  assert.equal(spots.types[byName('Assassin Nipper .38')[5]].name, 'Pistole');
  const wpn = spots.categories.find((c) => c.id === 'unique-weapon');
  assert.ok(wpn.items.filter((it) => it[5] >= 0).length / wpn.items.length > 0.95, 'Waffentypen fehlen');
});

test('Fundorte: gefunden-Liste übersteht Link/QR und Import, Müll wird verworfen', () => {
  const found = { 'unique-weapon-039': true, 'unique-weapon-001': true, 'hidden-package-124': true, 'easter-egg-000': true };
  assert.deepEqual(decodeFound(encodeFound(found)), found);
  assert.deepEqual(spotFlags({ 'unique-weapon-039': true, 'javascript:x': true, 'a-1': true, 'b-002': 'yes' }), { 'unique-weapon-039': true });
  const s = { ...stateAt('girls-trip'), found };
  assert.deepEqual(decodeShare(encodeShare(s), missions).found, found);
  assert.deepEqual(decodeFound({ '../x': 'AAAA', ok: 12 }), {});
});

test('Missionssuche: Wörter in beliebiger Reihenfolge, andere Namen, Tippfehler', () => {
  const side = JSON.parse(readFileSync(new URL('../data/sidemissions.json', import.meta.url)));
  const all = [...missions, ...side];
  const find = (q) => all.filter((x) => matchesQuery(x, q)).map((x) => x.id);
  assert.equal(normText('Mädels-Trip!'), 'madels trip');
  assert.equal(normText('Straße'), 'strasse');
  assert.ok(find('girls trip').includes('girls-trip'));
  assert.ok(find('party eddie').includes('attend-eddie-acostas-party'));
  assert.ok(find('yasmani').length >= 3, 'Auftraggeber/Name');
  assert.ok(find('shirley').includes('get-shirleys-rum'));
  assert.deepEqual(find(''), []);
  assert.ok(matchesQuery({ id: 'x', name: 'X', nameDe: 'Y', aka: ['Mädelstrip'] }, 'madelstrip'), 'aka');
  assert.equal(similarMissions('Mädelstrip', all)[0].id, 'girls-trip');
  assert.deepEqual(similarMissions('dive', all), [], 'kurze Wörter ohne Zufallstreffer');
});

test('Andere Namen (aka): gültig, und alte App-Namen und Kartentexte finden die Mission', () => {
  const side = JSON.parse(readFileSync(new URL('../data/sidemissions.json', import.meta.url)));
  const all = [...missions, ...side];
  for (const x of all) {
    if (!('aka' in x)) continue;
    assert.ok(Array.isArray(x.aka) && x.aka.length, `${x.id}: aka leer`);
    const seen = new Set([normText(x.name), normText(x.nameDe)]);
    for (const a of x.aka) {
      assert.ok(typeof a === 'string' && a.trim(), `${x.id}: leerer Name`);
      assert.ok(!seen.has(normText(a)), `${x.id}: doppelt „${a}“`);
      seen.add(normText(a));
    }
  }
  const find = (q) => all.filter((x) => matchesQuery(x, q)).map((x) => x.id);
  assert.ok(find('Angeln gegangen').includes('gone-fishing'), 'alter App-Name');
  assert.ok(find('Angeltour').includes('gone-fishing'), 'Titel im Spiel');
  assert.ok(find('Lucias Freilassung').includes('coming-home'), 'Text auf der Karte');
  assert.ok(find('Pick Up Another Gun').includes('gear-up'), 'englischer Kartentext');
  assert.ok(find('Steal the Zorrusso').includes('steal-the-zorrusso-for-randy'), 'alter GTABase-Name');
  assert.ok(find('Search for the Skunk Ape').includes('search-for-the-skunk-ape'));
  assert.ok(find('Rufe Nate an').includes('cash-injections'));
  for (const id of ['search-the-dive-sites', 'defeat-satan', 'manhunt-hyde-island', 'mushroom-trip', 'scarlet-sun', 'steal-the-gold-blammer',
    'dale-mamba', 'mansion-thrax', 'delivery-day', 'collect-the-tempesta', 'by-invitation-only', 'president-russos-bunkers',
    'project-rumba-brainwashing', 'maritime-disputes', 'no-paws-clause']) assert.ok(side.some((x) => x.id === id), `fehlt: ${id}`);
  assert.ok(find('Tauchspots').includes('search-the-dive-sites'));
  assert.ok(find('Capri Cops').includes('by-invitation-only'));
  assert.ok(find('Fuchskostüm').includes('no-paws-clause'));
});

test('Nebenmissionen „Verfügbar“: Story-Stand, Voraussetzungen, Zeitfenster', () => {
  const ms = [
    { id: 'a', chapter: 1 }, { id: 'b', chapter: 1 }, { id: 'c', chapter: 2 }, { id: 'd', chapter: 2 }, { id: 'e', chapter: 3 },
  ];
  const done = new Set(); const missed = new Set();
  const st = (sm, next) => sideState(sm, { missions: ms, next, isDone: (id) => done.has(id), isMissed: (id) => missed.has(id) });
  // after: erst nach gespielter Story-Mission
  const s1 = { id: 's1', chapter: 1, after: 'b' };
  assert.deepEqual(st(s1, 1), { state: 'locked', waitFor: { mission: 'b' } });
  assert.equal(st(s1, 2).state, 'available');
  // ohne after: Kapitel muss erreicht sein (Kapitel der nächsten Mission)
  const s2 = { id: 's2', chapter: 2 };
  assert.deepEqual(st(s2, 1), { state: 'locked', waitFor: { chapter: 2 } });
  assert.equal(st(s2, 2).state, 'available');
  // requires: Nebenmission davor muss erledigt sein; verpasst sperrt nicht für immer
  const s3 = { id: 's3', chapter: 1, requires: ['s1'] };
  assert.deepEqual(st(s3, 3), { state: 'locked', waitFor: { side: ['s1'] } });
  done.add('s1');
  assert.equal(st(s3, 3).state, 'available');
  done.delete('s1'); missed.add('s1');
  assert.equal(st(s3, 3).state, 'available');
  // until: mit dem Start dieser Story-Mission weg – solange sie die nächste ist, geht es noch
  const s4 = { id: 's4', chapter: 1, after: 'a', until: 'c' };
  assert.equal(st(s4, 2).state, 'available');
  assert.equal(sideExpired(s4, ms, 2), false);
  assert.equal(st(s4, 3).state, 'missed');
  // erledigt schlägt alles; Story fertig: nichts mehr gesperrt durch Kapitel
  done.add('s4');
  assert.equal(st(s4, 3).state, 'done');
  assert.equal(st({ id: 's5', chapter: 3 }, ms.length).state, 'available');
});

test('Nebenmissionen: Freischalt-Felder verweisen auf vorhandene Missionen', () => {
  const side = JSON.parse(readFileSync(new URL('../data/sidemissions.json', import.meta.url)));
  const ids = new Set(side.map((x) => x.id));
  for (const x of side) {
    if (x.until) {
      assert.ok(missionIndexById(missions, x.until) >= 0, `${x.id}: until ${x.until}`);
      if (x.after) assert.ok(missionIndexById(missions, x.after) < missionIndexById(missions, x.until), `${x.id}: after vor until`);
    }
    for (const r of x.requires || []) assert.ok(ids.has(r) && r !== x.id, `${x.id}: requires ${r}`);
    if ('who' in x) assert.ok(['Jason', 'Lucia'].includes(x.who), `${x.id}: who ${x.who}`);
    if ('start' in x) assert.ok(typeof x.start === 'string' && x.start.length > 10 && x.start.length < 260, `${x.id}: start`);
  }
  // keine Kreise in requires
  const byId = new Map(side.map((x) => [x.id, x]));
  const seen = (id, path = new Set()) => {
    assert.ok(!path.has(id), `Kreis bei ${id}`);
    for (const r of byId.get(id)?.requires || []) seen(r, new Set([...path, id]));
  };
  for (const x of side) seen(x.id);
});

/* ---------- Jagd & Tiere ---------- */

const hunt = JSON.parse(readFileSync(new URL('../data/animals.json', import.meta.url)));

test('Jagdsets: Fortschritt, aktuelles Set, Abhaken per Set oder per Tier', () => {
  const decks = [{ n: 1, animals: ['a', 'b'] }, { n: 2, animals: ['c'] }, { n: 3, animals: ['d', 'e'] }];
  const st = defaultState();
  assert.equal(currentDeck(decks, st).n, 1);
  assert.deepEqual(deckProgress(decks[0], st), { got: 0, total: 2, done: false });
  const one = { ...st, deckAnimals: { [deckAnimalKey(1, 'a')]: true } };
  assert.deepEqual(deckProgress(decks[0], one), { got: 1, total: 2, done: false });
  const both = { ...st, deckAnimals: { '1:a': true, '1:b': true } };
  assert.ok(deckProgress(decks[0], both).done, 'alle Tiere abgegeben = Set erledigt');
  assert.equal(currentDeck(decks, both).n, 2);
  const ticked = { ...st, doneDecks: { 1: true, 2: true } };
  assert.deepEqual(deckProgress(decks[0], ticked), { got: 2, total: 2, done: true });
  assert.equal(currentDeck(decks, ticked).n, 3);
  assert.equal(currentDeck(decks, { ...st, doneDecks: { 1: true, 2: true, 3: true } }), null);
  // ein späteres Set abgehakt, ein früheres offen: das frühere ist aktuell
  assert.equal(currentDeck(decks, { ...st, doneDecks: { 2: true } }).n, 1);
});

test('Jagdsets: übersteht Speichern, Link/QR und Import; Müll wird verworfen', () => {
  const st = { ...defaultState(), doneDecks: { 1: true, 15: true }, deckAnimals: { '2:wild-boar': true } };
  const back = decodeShare(encodeShare(st), missions);
  assert.deepEqual(back.doneDecks, { 1: true, 15: true });
  assert.deepEqual(back.deckAnimals, { '2:wild-boar': true });
  const dirty = sanitizeState({ doneDecks: { 1: true, 0: true, abc: true, 2: 'yes', 999: true }, deckAnimals: { '1:ok-id': true, 'x:y': true, '3:<script>': true, '4:b': false } }, missions);
  assert.deepEqual(dirty.doneDecks, { 1: true });
  assert.deepEqual(dirty.deckAnimals, { '1:ok-id': true });
  assert.deepEqual(sanitizeState({}, missions).doneDecks, {});
});

test('Tiersuche: deutsch, englisch, Teilwörter, Umlaute', () => {
  const a = { nameDe: 'Weißwedelhirsch', nameEn: 'Whitetail Deer', akaDe: ['Hirschkuh'] };
  assert.ok(animalMatches(a, 'weisswedel'));
  assert.ok(animalMatches(a, 'Whitetail'));
  assert.ok(animalMatches(a, 'deer white'));
  assert.ok(animalMatches(a, 'hirschkuh'));
  assert.ok(!animalMatches(a, 'fuchs'));
  assert.ok(!animalMatches(a, ''));
});

test('Tierdaten: IDs eindeutig, Jagdsets 1–15 vollständig, Verweise gültig', () => {
  const ids = new Set(hunt.animals.map((a) => a.id));
  assert.equal(ids.size, hunt.animals.length, 'IDs eindeutig');
  assert.deepEqual(hunt.decks.map((d) => d.n), Array.from({ length: 15 }, (_, i) => i + 1));
  for (const d of hunt.decks) {
    assert.ok(d.nameDe && d.animals.length >= 1 && d.animals.length <= 4, `Jagdset ${d.n}`);
    for (const id of d.animals) assert.ok(ids.has(id), `Jagdset ${d.n}: ${id} fehlt`);
    if (d.pay != null) assert.ok(Number.isInteger(d.pay) && d.pay > 0 && d.pay < 100000, `Jagdset ${d.n}: pay`);
  }
  for (const a of hunt.animals) {
    assert.match(a.id, /^[a-z0-9-]{1,60}$/, a.id);
    assert.ok(a.nameDe && a.nameEn, `${a.id}: Namen`);
    assert.ok(['common', 'rare', 'unique'].includes(a.kind), `${a.id}: kind`);
    assert.ok(['day', 'night', 'any'].includes(a.time), `${a.id}: time`);
    if (a.base) assert.ok(ids.has(a.base) && a.base !== a.id, `${a.id}: base ${a.base}`);
    if (a.url) assert.ok(safeHttpsUrl(a.url)?.startsWith('https://www.gtabase.com/'), `${a.id}: url`);
    for (const s of a.sources || []) assert.ok(safeHttpsUrl(s), `${a.id}: Quelle ${s}`);
    for (const t of [a.look, a.where, a.tip, a.timeNote, a.photo?.caption].filter(Boolean)) {
      assert.doesNotMatch(t, /\b(Sie|Ihnen|Ihr(e[mnrs]?)?)\b/, `${a.id}: du-Form`);
      assert.doesNotMatch(t, /PushSquare|PowerPyx|GTABase|GamePro|PlayCentral|outputlag|Etalon|meowdb|Sicherheit\)/i, `${a.id}: keine Quellen im Text`);
    }
    assert.ok(a.look && a.look.length <= 320, `${a.id}: look (${a.look?.length})`);
    assert.ok(a.where && a.where.length <= 420, `${a.id}: where (${a.where?.length})`);
    assert.ok(!a.tip || a.tip.length <= 300, `${a.id}: tip (${a.tip.length})`);
    assert.deepEqual(a.decks || [], hunt.decks.filter((d) => d.animals.includes(a.id)).map((d) => d.n), `${a.id}: decks passen zu den Jagdsets`);
  }
  for (const k of ['unlock', 'where', 'rules']) assert.ok(hunt.info?.[k], `info.${k}`);
});

test('Tierfotos: Datei vorhanden, freie Lizenz, Urheber und Quelle angegeben', () => {
  const FREE = /^(Public domain|PD|CC0|CC BY(-SA)? \d(\.\d)?( [A-Za-z]+)?|CC BY(-SA)?)$/i;
  for (const a of hunt.animals) {
    const p = a.photo;
    if (!p) continue;
    for (const f of [p.src, p.thumb]) {
      assert.match(f, /^img\/animals\/[a-z0-9-]+(-s)?\.webp$/, `${a.id}: Pfad ${f}`);
      assert.ok(existsSync(new URL(`../${f}`, import.meta.url)), `${a.id}: ${f} fehlt`);
    }
    assert.match(p.license, FREE, `${a.id}: Lizenz ${p.license}`);
    assert.doesNotMatch(p.license, /NC|ND/, `${a.id}: keine NC/ND-Lizenz`);
    assert.ok(p.author && p.author.length < 120, `${a.id}: Urheber`);
    assert.ok(safeHttpsUrl(p.page)?.startsWith('https://commons.wikimedia.org/wiki/File:'), `${a.id}: Quelle`);
    if (!/public domain|^PD|CC0/i.test(p.license)) assert.ok(safeHttpsUrl(p.licenseUrl), `${a.id}: Lizenz-Link`);
    assert.ok(Number.isInteger(p.w) && Number.isInteger(p.h), `${a.id}: Bildgröße`);
  }
  const pages = hunt.animals.filter((a) => a.photo).map((a) => a.photo.page);
  assert.equal(new Set(pages).size, pages.length, 'jedes Tier hat ein eigenes Foto');
});
