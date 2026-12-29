import { chart, counter, hideTip, withTip } from "./chart.js";
import { REPO, TIME_ZONE } from "./config.js";
import { h } from "./dom.js";
import { icon } from "./icons.js";
import { buildShell, setGlow, setLive, setLocked, updateShell } from "./shell.js";
import { clearToken, getNewestMaps, getProfile, getToken, getVotes, load, lookUp, searchMaps, unlock, updateEvents, updatePlans } from "./store.js";

const main = document.getElementById("main");

// The colors are classes in style.css (t-upload, …).
const TYPES = {
  upload: { icon: "cloud-upload-alt", label: "Upload", auto: true },
  pack: { icon: "compact-disc", label: "Pack release" },
  award: { icon: "trophy", label: "Award or nomination" },
  ranking: { icon: "star", label: "Ranking" },
  feature: { icon: "bullhorn", label: "Map of the Week" },
  curated: { icon: "award", label: "Curated", auto: true },
  update: { icon: "sync-alt", label: "Map updated", auto: true },
  other: { icon: "thumbtack", label: "Something else" },
};
const typeIcon = (type) => icon((TYPES[type] ?? TYPES.other).icon, `t-${TYPES[type] ? type : "other"}`);

// ---------- Dates and numbers ----------
const DAY = 864e5;
const localDate = (time) => new Intl.DateTimeFormat("sv-SE", { timeZone: TIME_ZONE }).format(time);
// The first hour after midnight belongs to the previous day, as in the collector.
const today = () => localDate(Date.now() - 36e5);
const addDays = (date, n) => new Date(Date.parse(date) + n * DAY).toISOString().slice(0, 10);
const daysBetween = (a, b) => Math.round((Date.parse(b) - Date.parse(a)) / DAY);
const fmtDate = (date, options) => new Date(date).toLocaleDateString("en-GB", { timeZone: "UTC", ...options });
const long = (date) => fmtDate(date, { weekday: "short", day: "numeric", month: "short", year: "numeric" });
const medium = (date) => fmtDate(date, { day: "numeric", month: "short", year: "numeric" });
const short = (date) => fmtDate(date, { day: "numeric", month: "short" });
const int = (n) => Math.round(n).toLocaleString("en-GB");
const one = (n) => n.toLocaleString("en-GB", { maximumFractionDigits: 1 });
const signed = (n) => (n == null ? "–" : n > 0 ? `+${int(n)}` : n < 0 ? `−${int(-n)}` : "0");
const percent = (n) => `${(n * 100).toFixed(1)}%`;

// ---------- Data ----------
let db; // what load() returns, plus: allEvents, packs, packIds, trackedDates, firstSeen
let series; // one row per day for the whole profile

// Turns snapshots into rows with the change since the previous snapshot.
function toRows(snapshots) {
  return snapshots.map((snap, i) => {
    const prev = snapshots[i - 1];
    return {
      ...snap,
      dUp: prev ? snap.up - prev.up : snap.fresh ? snap.up : null,
      dDown: prev ? snap.down - prev.down : snap.fresh ? snap.down : null,
      span: prev ? daysBetween(prev.date, snap.date) : 1,
      partial: snap.date === today(),
    };
  });
}

// Maps by others only show up in packs, and are kept apart from my own.
const mapOf = (id) => db.maps[id] ?? db.packMaps[id];
const numbersOf = (date, id) => db.daily[date]?.[id] ?? db.packDaily[date]?.[id];

// Whether we saw the map start from zero. Maps by others can join a pack long after they were uploaded.
function isFresh(id) {
  const first = db.firstSeen.get(id);
  if (!first || first === db.trackedDates[0]) return false;
  return !!db.maps[id] || addDays(localDate(new Date(mapOf(id).uploaded)), 1) >= first;
}
// The first day whose gains are known for all these maps (or for my maps in general), null if that's their whole life.
function trackedSince(ids) {
  if (!ids) return addDays(db.trackedDates[0], 1);
  const starts = ids.filter((id) => db.firstSeen.has(id) && !isFresh(id)).map((id) => addDays(db.firstSeen.get(id), 1));
  return starts.sort().at(-1) ?? null;
}
// Says so when the chosen period starts before the votes were tracked per map.
function trackingNotice(ids, what = "Map-specific tracking") {
  const since = trackedSince(ids);
  return since && range().from < since && `${what} ${since > today() ? "starts" : "started"} on ${medium(since)}, so data from before that date is incomplete.`;
}

function mapRows(id) {
  const snaps = [];
  for (const date of db.trackedDates) {
    const v = numbersOf(date, id);
    if (!v) continue;
    const [up, down, score, reviews] = v;
    snaps.push({ date, up, down, score, reviews, fresh: snaps.length === 0 && isFresh(id) });
  }
  return toRows(snaps);
}

// All maps of a pack added up. Before a map was tracked it counts with its first known votes, so the total doesn't jump.
function packRows(pack) {
  const all = pack.maps.map((id) => new Map(mapRows(id).map((row) => [row.date, row]))).filter((rows) => rows.size);
  const last = all.map((rows) => { const first = rows.values().next().value; return first.fresh ? null : first; });
  return db.trackedDates.map((date) => {
    const sum = { date, up: 0, down: 0, score: 0, dUp: null, dDown: null, span: 1, partial: date === today() };
    let count = 0;
    all.forEach((rows, i) => {
      const row = rows.get(date);
      if (row) last[i] = row;
      if (row?.dUp != null) { sum.dUp += row.dUp; sum.dDown += row.dDown; sum.span = Math.max(sum.span, row.span); }
      if (last[i]) { sum.up += last[i].up; sum.down += last[i].down; sum.score += last[i].score; count++; }
    });
    return count ? { ...sum, score: sum.score / count } : null;
  }).filter(Boolean);
}

function prepare(data) {
  db = data;
  db.trackedDates = Object.keys(db.daily).sort();
  db.playDates = Object.keys(db.plays).filter((d) => Object.keys(db.plays[d]).length).sort();
  // Exact counting starts the day after the first totals were stored. Before that there are estimates.
  const firstTotals = Object.keys(db.plays).sort()[0];
  db.exactFrom = firstTotals ? addDays(firstTotals, 1) : null;
  db.firstPlay = Object.keys(db.exactFrom ? db.estimated : {}).filter(mapOf).map((id) => db.estimated[id].from).sort()[0] ?? null;
  db.firstSeen = new Map();
  for (const date of db.trackedDates) {
    for (const id of [...Object.keys(db.daily[date]), ...Object.keys(db.packDaily[date] ?? {})]) if (!db.firstSeen.has(id)) db.firstSeen.set(id, date);
  }
  series = toRows(Object.keys(db.totals).sort().map((date) => ({ date, ...db.totals[date] })));
  preparePacks();
  prepareEvents();
}

// Packs are playlists on BeatSaver, or planned here until they're linked to one. A linked pack goes by the playlist's id.
const packIdOf = (id) => db.packIds.get(id) ?? id;
function preparePacks() {
  db.packs = { ...db.playlists };
  db.packIds = new Map();
  for (const plan of db.plans) {
    const list = db.playlists[plan.playlistId];
    if (list) {
      db.packIds.set(plan.id, list.id);
      db.packs[list.id] = { ...list, plan, maps: list.maps.length ? list.maps : plan.maps };
    } else {
      db.packs[plan.id] = { ...plan, plan, planned: true, curatedAt: null, cover: plan.maps.map((id) => mapOf(id)?.cover).find(Boolean) ?? null };
    }
  }
}

function prepareEvents() {
  const ofMap = (map) => [
    { type: "upload", date: localDate(new Date(map.uploaded)), mapId: map.id, label: "Uploaded" },
    map.curatedAt && { type: "curated", date: localDate(new Date(map.curatedAt)), mapId: map.id, label: "Curated" },
  ].filter(Boolean);
  const automatic = [
    ...Object.values(db.maps).flatMap(ofMap),
    ...Object.values(db.packs).filter((p) => p.curatedAt).map((p) => ({ type: "curated", date: localDate(new Date(p.curatedAt)), packId: p.id, label: "Curated" })),
  ];
  // Maps by others only matter on the pages of packs they're in.
  db.otherEvents = Object.values(db.packMaps).filter((map) => !db.maps[map.id]).flatMap((map) => [
    ...ofMap(map),
    map.blRankedAt && { type: "ranking", date: localDate(new Date(map.blRankedAt)), mapId: map.id, label: "Got ranked on BeatLeader" },
  ]).filter(Boolean);
  const changes = db.autoEvents.map(({ title, ...e }) => ({ ...e, label: title }));
  db.allEvents = [...automatic, ...changes, 
    ...db.events.map((e) => ({ ...e, ...(e.packId && { packId: packIdOf(e.packId) }), manual: true, label: e.title ? undefined : TYPES[e.type]?.label }))]
    .sort((a, b) => b.date.localeCompare(a.date));
}

// A playlist is a pack when BeatSaver curated it, when it has a release date, or when it was planned here.
const releaseOf = (pack) => db.allEvents.find((e) => e.type === "pack" && e.packId === pack.id);
const packDate = (pack) => releaseOf(pack)?.date ?? localDate(new Date(pack.curatedAt ?? pack.created));
const releasedOn = (release) => `${release.date > today() ? "Releases" : "Released"} on ${medium(release.date)}`;
const allPacks = () => Object.values(db.packs).filter((p) => p.curatedAt || p.plan || releaseOf(p)).sort((a, b) => packDate(b).localeCompare(packDate(a)));

// Change per map between the last snapshot before `from` and the last one up to `to`. Without ids: all of my maps.
function mapGains(from, to, ids) {
  const dates = db.trackedDates;
  const end = dates.findLast((d) => d <= to);
  const start = dates.findLast((d) => d < from);
  if (!end || end < from) return null;
  const base = start ?? dates[0];
  const gains = new Map();
  for (const id of ids ?? Object.keys(db.daily[end])) {
    const now = numbersOf(end, id);
    if (!now) continue;
    const before = numbersOf(base, id) ?? (isFresh(id) ? [0, 0] : numbersOf(db.firstSeen.get(id), id));
    gains.set(id, { up: now[0] - before[0], down: now[1] - before[1] });
  }
  // Without a snapshot before the period, the numbers only cover part of it.
  const since = trackedSince(ids);
  return { gains, base, end, whole: !!start && (!ids || !since || from >= since) };
}

// ---------- Plays ----------
// First scores on a difficulty and improved ones, from ScoreSaber and BeatLeader. Counted per map after each day (see collect-plays.mjs).
const newPlays = ([both, onlyBl, onlySs]) => both + onlyBl + onlySs;
const myMaps = () => Object.keys(db.maps);
// The first day with counted plays for all these maps, or null if there's none yet.
function playsSince(ids) {
  const first = db.playDates[0];
  if (!first) return null;
  // Maps by others can start later. A new map of mine is counted from its first day.
  return (ids ?? []).filter((id) => !db.maps[id]).map((id) => db.playDates.find((d) => db.plays[d][id]) ?? addDays(today(), 1)).concat(first).sort().at(-1);
}
// All plays from `from` to `to` added up, also per map. Null if nothing is known about those days.
// Before db.exactFrom each player's latest score counts as their new play, and there are no improved scores (see import-plays.mjs).
function playsIn(from, to, ids = myMaps()) {
  const sum = { fresh: 0, improved: 0, both: 0, onlyBl: 0, onlySs: 0, days: 0, exact: false, perMap: new Map() };
  const add = (id, key, n) => {
    if (!sum.perMap.has(id)) sum.perMap.set(id, { fresh: 0, improved: 0, total: 0 });
    const map = sum.perMap.get(id);
    map[key] += n; map.total += n;
    sum[key] += n;
  };
  if (db.exactFrom && from < db.exactFrom) {
    const last = to < db.exactFrom ? to : addDays(db.exactFrom, -1);
    for (const id of ids) {
      const known = db.estimated[id];
      if (!known || last < known.from) continue;
      const start = Math.max(0, daysBetween(known.from, from)), end = daysBetween(known.from, last) + 1;
      const [n, both, onlySs] = [known.plays, known.both, known.onlySs].map((list) => list.slice(start, end).reduce((a, b) => a + b, 0));
      sum.both += both; sum.onlySs += onlySs; sum.onlyBl += n - both - onlySs;
      add(id, "fresh", n);
    }
  }
  for (const date of db.playDates) {
    if (date < from || date > to) continue;
    sum.days = Math.max(sum.days, db.plays[date].days ?? 1);
    for (const id of ids) {
      const v = db.plays[date][id];
      if (!v) continue;
      sum.exact = true;
      sum.both += v[0]; sum.onlyBl += v[1]; sum.onlySs += v[2];
      add(id, "fresh", newPlays(v));
      add(id, "improved", v[3]);
    }
  }
  sum.total = sum.fresh + sum.improved;
  return sum.perMap.size ? sum : null;
}
// The same for the last so many days, or null if not all of them are known. Today isn't counted yet.
function recentPlays(days, exact) {
  const to = addDays(today(), -1), from = addDays(to, 1 - days), since = exact ? playsSince() : db.firstPlay ?? playsSince();
  const upToDate = db.playDates.at(-1) >= to || (db.exactFrom > to && db.firstPlay);
  return since && since <= from && upToDate ? playsIn(from, to) : null;
}
const count = (n, one, many) => `${int(n)} ${n === 1 ? one : many}`;
function playsTile(ids) {
  const last = db.playDates.at(-1), plays = last && playsIn(last, last, ids);
  return plays && plays.exact && tile(`New plays on ${short(last)}`, int(plays.fresh), `and ${count(plays.improved, "improved score", "improved scores")}`, "c-plays");
}
const importedNotice = () => `Score tracking started on ${medium(db.exactFrom)}, so data from before that date might be inaccurate.`;
// The totals of the chosen period, next to a chart's title. They count from what they last showed on this page.
let counted = { page: null, last: {} };
// A total that counts on when new votes come in, and is just there when the page opens.
function ticking(name, n) {
  const from = countFrom(`total ${name}`, n);
  return quiet ? counter(from, n, int) : int(n);
}
function countFrom(name, n) {
  if (counted.page !== location.hash) counted = { page: location.hash, last: {} };
  const from = counted.last[name] ?? 0;
  counted.last[name] = n;
  return from;
}
function totals(items) {
  return h("div", { class: "totals" }, items.filter(Boolean).map(({ name, n, format, lead, unit, extra, about }) => {
    const from = countFrom(name, n);
    const total = h("span", about ? { tabindex: 0 } : { title: `${name} in this period` }, lead, counter(from, n, format), unit && h("small", {}, unit));
    return h("span", { class: "compared" }, about ? withTip(total, about) : total, extra);
  }));
}
// A pill with the difference from the same number of days before the chosen period. Null if not all of those days are known.
// first: the first known day, end: the last one that counts, between(a, b): the total of those days.
function comparison({ name, what, first, end, between, downvotes, notes = [] }) {
  const { from } = range();
  const days = daysBetween(from, end) + 1, before = addDays(from, -days), last = addDays(from, -1);
  if (days < 1 || !first || first > before) return null;
  const was = between(before, last), diff = between(from, end) - was;
  // More is good and points up, but more downvotes is bad and points down. The color follows the number while it counts.
  const kindOf = (n) => (!n ? "same" : (n > 0) !== !!downvotes ? "good" : downvotes ? "bad downvotes" : "bad");
  const text = `${diff ? `${int(Math.abs(diff))} ${diff > 0 ? "more" : "fewer"}` : "Just as many"} ${what} ${diff ? "than" : "as"} in the ${days === 1 ? "day" : `${int(days)} days`} before that`;
  const dates = `${days === 1 ? medium(before) : `${medium(before)} – ${medium(last)}`}: ${signed(was)}`;
  const pill = h("span", { tabindex: 0, role: "note", "aria-label": `${text}. ${dates}` }, h("i"));
  pill.append(counter(countFrom(`${name} compared`, diff), diff, signed, (n) => { pill.className = `change ${kindOf(n)}`; }));
  return withTip(pill, [text, dates, ...notes]);
}
function compareVotes(rows, key, what) {
  const to = range().to, end = to < today() ? to : today();
  return comparison({ name: key, what, end, downvotes: key === "dDown", first: rows.find((row) => row[key] != null)?.date,
    between: (a, b) => rows.reduce((n, row) => (row.date >= a && row.date <= b ? n + (row[key] ?? 0) : n), 0),
    notes: [end === today() && "Today is still being counted"] });
}
// Plays are counted after midnight, so this only compares the days that were counted.
function comparePlays(key, what, first, ids) {
  // The day the first totals were stored is known too, from the import.
  const to = range().to, counted = Object.keys(db.plays).sort().at(-1);
  if (!counted || !first) return null;
  const end = to < counted ? to : counted;
  return comparison({ name: key, what, end, first, between: (a, b) => playsIn(a, b, ids)?.[key] ?? 0,
    notes: [end < to && "Today isn't included, as it's counted after midnight"] });
}
const sumOf = (data, key) => { const known = data.map((d) => d[key]).filter((n) => n != null); return known.length ? known.reduce((a, b) => a + b, 0) : null; };

function playsCard(per, about, animate) {
  const ids = about?.ids, since = playsSince(ids);
  // Plays go back further than the votes per map, so this has its own days: from the first known play in the chosen period.
  const { from, to } = range();
  const firstPlay = db.exactFrom && (ids ?? myMaps()).map((id) => db.estimated[id]?.from).filter(Boolean).sort()[0];
  const first = [firstPlay, since].filter(Boolean).sort()[0] ?? to;
  const start = first > from ? first : from, end = to < today() ? to : today();
  const rows = Array.from({ length: Math.max(0, daysBetween(start, end) + 1) }, (_, i) => { const date = addDays(start, i); return { date, partial: date === today() }; });
  const points = grouped(rows, about).map((d) => {
    const plays = playsIn(d.start > from ? d.start : from, d.end < to ? d.end : to, ids);
    const point = { ...d, average: undefined, partial: false, notes: [], value: plays && plays.total,
      parts: plays && [{ n: plays.fresh, color: "--plays" }, { n: plays.improved, color: "--improved" }] };
    if (!plays) return { ...point, notes: [d.partial ? "Counted after midnight" : "Plays weren't counted yet"] };
    const split = [[plays.both, "on both sites"], [plays.onlyBl, "only on BeatLeader"], [plays.onlySs, "only on ScoreSaber"]].filter(([n]) => n);
    if (plays.days > 1) point.notes.push(`Includes ${plays.days} days that were counted at once`);
    point.lines = [
      h("div", {}, h("strong", {}, int(plays.fresh)), plays.fresh === 1 ? " new play" : " new plays"),
      split.length > 0 && h("div", { class: "dim" }, split.map(([n, where]) => `${int(n)} ${where}`).join(", ")),
      plays.exact && h("div", {}, h("strong", {}, int(plays.improved)), plays.improved === 1 ? " improved score" : " improved scores"),
    ].filter(Boolean);
    if (ids?.length !== 1) point.maps = () => {
      const list = [...plays.perMap].map(([id, p]) => ({ map: mapOf(id), n: p.total })).filter((x) => x.map && x.n).sort((a, b) => b.n - a.n);
      const rest = list.slice(8);
      return [
        ...list.slice(0, 8).map(({ map, n }) => h("div", { class: "tip-map" }, cover(map, 24), h("span", {}, mapName(map)), h("b", {}, int(n)))),
        rest.length > 0 && h("div", { class: "tip-map dim" }, h("span", {}, `and ${rest.length} more`), h("b", {}, int(rest.reduce((n, x) => n + x.n, 0)))),
      ].filter(Boolean);
    };
    return point;
  });
  const showsImported = !!firstPlay && start < db.exactFrom;
  const all = playsIn(from, to, ids);
  return h("section", { class: "card wide" },
    h("div", { class: "card-head" }, h("h2", {}, `Plays per ${per}`), all && totals([
      { name: "New plays", n: all.fresh, extra: comparePlays("fresh", "new plays", first, ids), format: int, unit: all.fresh === 1 ? "new play" : "new plays", lead: h("i", { class: "swatch" }), about: [
        `ScoreSaber: ${int(all.both + all.onlySs)}`, h("span", { class: "bright" }, `BeatLeader: ${int(all.both + all.onlyBl)}`),
        all.both > 0 && `${int(all.both)} on both sites, counted once`] },
      all.exact && { name: "Improved scores", n: all.improved, extra: comparePlays("improved", "improved scores", since && [since, db.exactFrom].sort().at(-1), ids), format: int, unit: all.improved === 1 ? "improved score" : "improved scores", lead: h("i", { class: "swatch improved" }), about: ["BeatLeader only"] },
    ])),
    showsImported && h("p", { class: "hint" }, importedNotice()),
    since && since > db.exactFrom && from < since && h("p", { class: "hint" }, `All these maps are counted exactly since ${medium(since)}.`),
    chart(points, { kind: "bar", color: "--plays", format: int, name: "Plays", animate }));
}
// How many scores each difficulty has on both sites.
function scoresCard(id) {
  const boards = Object.entries(db.boards[id]?.boards ?? {});
  if (!boards.length) return null;
  const order = ["Easy", "Normal", "Hard", "Expert", "ExpertPlus"];
  const rows = boards.map(([key, b]) => {
    const [mode, level] = key.split(" ");
    return { name: `${mode === "Standard" ? "" : `${mode} `}${level.replace("Plus", "+")}`, rank: (mode === "Standard" ? 10 : 0) + order.indexOf(level), ss: b.ss, bl: b.bl };
  });
  return h("section", { class: "card" }, h("h2", {}, "Scores per difficulty"),
    h("p", { class: "hint" }, `Everyone with a score, as of ${medium(localDate(new Date(db.boards[id].at)))}. Many players are on both sites.`),
    table([
      { name: "Difficulty", value: (r) => r.rank, cell: (r) => r.name },
      { name: "ScoreSaber", value: (r) => r.ss, cell: (r) => int(r.ss), num: true },
      { name: "BeatLeader", value: (r) => r.bl, cell: (r) => int(r.bl), num: true },
    ], rows));
}

const latestOf = (id) => db.trackedDates.findLast((d) => numbersOf(d, id));

// ---------- Range and grouping, shared by all pages ----------
const view = {
  preset: localStorage.getItem("range") ?? "90",
  group: localStorage.getItem("group") ?? "auto",
  hidden: new Set(JSON.parse(localStorage.getItem("hiddenEvents") ?? '["update"]')),
  from: null,
  to: null,
};

// The first day anything is known about, votes or plays.
const firstDay = () => [series[0]?.date, db.firstPlay, today()].filter(Boolean).sort()[0];

// The periods to pick from: the last so many days, and calendar months and years.
// On a map's page there are also periods from its upload on. Everything is stored per day, so the day of the upload is the first one.
function sinceUpload(now) {
  const [, page, id] = location.hash.split("/");
  const uploaded = page === "map" && mapOf(id)?.uploaded;
  if (!uploaded) return {};
  const from = localDate(new Date(uploaded));
  return Object.fromEntries([2, 7, 30].map((days) => {
    const to = addDays(from, days - 1);
    return [`first${days}`, { label: `First ${days} days`, from, to: to < now ? to : now }];
  }));
}
// The chosen period, or the last general one on pages that don't have it.
const activePreset = (all) => [view.preset, localStorage.getItem("range")].find((key) => all[key]) ?? "90";
function periods() {
  const now = today(), first = firstDay();
  const month = `${now.slice(0, 7)}-01`, lastMonth = `${addDays(month, -1).slice(0, 7)}-01`;
  const year = Number(now.slice(0, 4));
  const name = (date) => fmtDate(date, { month: "long" });
  const rolling = (days, label) => ({ label, from: addDays(now, 1 - days), to: now });
  return {
    7: rolling(7, "7 days"),
    30: rolling(30, "30 days"),
    90: rolling(90, "90 days"),
    365: rolling(365, "1 year"),
    all: { label: "All time", from: first, to: now },
    month: { label: name(month), from: month, to: now },
    lastmonth: { label: name(lastMonth), from: lastMonth, to: addDays(month, -1) },
    year: { label: String(year), from: `${year}-01-01`, to: now },
    lastyear: { label: String(year - 1), from: `${year - 1}-01-01`, to: `${year - 1}-12-31` },
    ...sinceUpload(now),
  };
}
function range() {
  const all = periods();
  if (view.preset === "custom") return { label: "Custom", from: view.from ?? all.all.from, to: view.to ?? all.all.to };
  return all[activePreset(all)];
}
const grouping = () => {
  if (view.group !== "auto") return view.group;
  const { from, to } = range();
  return daysBetween(from, to) > 100 ? "week" : "day";
};

let keepMenuOpen = false; // when changing "Per", so you can see what it does
function filters() {
  const { label, from, to } = range();
  const all = periods();
  const preset = (key) => h("button", {
    type: "button", "aria-pressed": String(view.preset !== "custom" && activePreset(all) === key),
    onclick: () => {
      Object.assign(view, { preset: key, group: localStorage.getItem("group") ?? "auto" }); // also undoes zooming in
      if (!key.startsWith("first")) localStorage.setItem("range", key);
      render();
    },
  }, all[key].label);
  const input = (name, value) => h("input", { type: "date", required: true, value, min: firstDay(), max: today(), "aria-label": name });
  const inputs = [input("From", from), input("To", to)];
  const per = (value, text) => h("button", {
    type: "button", "aria-pressed": String(view.group === value),
    onclick: () => { view.group = value; localStorage.setItem("group", value); keepMenuOpen = true; render(); },
  }, text);
  const menu = h("details", { class: "menu", open: keepMenuOpen },
    h("summary", {}, icon("calendar-alt"), label, icon("chevron-down")),
    h("div", { class: "period" },
      h("div", { class: "presets", role: "group", "aria-label": "Period" },
        h("div", {}, ["7", "30", "90", "365", "all"].map(preset)),
        h("div", {}, ["month", "lastmonth", "year", "lastyear"].map(preset))),
      all.first2 && [h("h3", {}, "Since upload"), h("div", { class: "segments", role: "group", "aria-label": "Since upload" }, ["first2", "first7", "first30"].map(preset))],
      h("h3", {}, "Custom"),
      h("form", { class: "custom", onsubmit: (e) => {
        e.preventDefault();
        const [a, b] = inputs.map((i) => i.value).sort();
        Object.assign(view, { preset: "custom", from: a, to: b });
        render();
      } }, inputs[0], "to", inputs[1], h("button", { class: view.preset === "custom" && "primary" }, "Apply")),
      h("h3", {}, "Show per"),
      h("div", { class: "segments", role: "group", "aria-label": "Show per" },
        per("auto", "Auto"), per("day", "Day"), per("week", "Week"), per("month", "Month"))));
  keepMenuOpen = false;
  // Which events are marked on the charts, with one checkbox on top for all of them.
  const types = Object.entries(TYPES);
  const mark = (chosen, on) => {
    for (const type of chosen) view.hidden[on ? "delete" : "add"](type);
    localStorage.setItem("hiddenEvents", JSON.stringify([...view.hidden]));
    showMarked();
    drawCharts?.();
  };
  const boxes = types.map(([type]) => h("input", { type: "checkbox", onchange: (e) => mark([type], e.target.checked) }));
  const everything = h("input", { type: "checkbox", onchange: (e) => mark(types.map(([type]) => type), e.target.checked) });
  const showMarked = () => {
    types.forEach(([type], i) => { boxes[i].checked = !view.hidden.has(type); });
    everything.checked = boxes.every((box) => box.checked);
    everything.indeterminate = !everything.checked && boxes.some((box) => box.checked);
  };
  showMarked();
  return h("div", { class: "filters sticky" },
    h("strong", { class: "range" }, from === to ? medium(from) : `${from.slice(0, 4) === to.slice(0, 4) ? short(from) : medium(from)} – ${medium(to)}`),
    menu,
    h("details", { class: "menu" }, h("summary", {}, icon("filter"), "Event markers", icon("chevron-down")),
      h("div", {}, h("label", { class: "all" }, everything, "All events"), types.map(([type, t], i) => h("label", {}, boxes[i], typeIcon(type), t.label)))));
}
// Menus close when you click elsewhere or press Escape.
document.addEventListener("click", (e) => {
  for (const menu of document.querySelectorAll("details.menu[open]")) if (e.target.isConnected && !menu.contains(e.target)) menu.open = false;
});
document.addEventListener("keydown", (e) => {
  if (e.key === "Escape") for (const menu of document.querySelectorAll("details.menu[open]")) { e.preventDefault(); menu.open = false; menu.firstChild.focus(); }
});

let drawCharts; // redraws the charts on the page without touching the filters

function groupStart(date, group) {
  if (group === "day") return date;
  if (group === "month") return `${date.slice(0, 7)}-01`;
  return addDays(date, -((new Date(date).getUTCDay() + 6) % 7)); // Monday
}
function groupEnd(start, group) {
  if (group === "day") return start;
  if (group === "week") return addDays(start, 6);
  return addDays(groupStart(addDays(start, 31), "month"), -1);
}

const MARKER_ORDER = ["pack", "award", "feature", "ranking", "upload", "curated", "update", "other"];
function grouped(rows, about) {
  const { from, to } = range(), group = grouping();
  // A marker shows the icon of the first event: those of the pack itself go first on its page, then the most special ones.
  const rank = (e) => (about && e.packId === about.id ? 0 : 10) + MARKER_ORDER.indexOf(e.type);
  const events = (about?.events ?? db.allEvents).filter((e) => !view.hidden.has(e.type)).sort((a, b) => rank(a) - rank(b));
  const groups = new Map();
  rows.forEach((row, i) => {
    if (row.date < from || row.date > to) return;
    const start = groupStart(row.date, group);
    if (!groups.has(start)) groups.set(start, { start, dUp: null, dDown: null, notes: [] });
    const g = groups.get(start);
    if (row.dUp != null) { g.dUp = (g.dUp ?? 0) + row.dUp; g.dDown = (g.dDown ?? 0) + row.dDown; }
    Object.assign(g, { up: row.up, down: row.down, score: row.score, partial: row.partial });
    if (row.partial) g.notes.push("Today, still counting");
    if (row.span > 1) g.notes.push(`${medium(row.date)} covers ${row.span} days, a snapshot was missed`);
    if (group === "day") {
      const week = rows.slice(Math.max(0, i - 6), i + 1).filter((r) => r.dUp != null && !r.partial);
      const days = week.reduce((n, r) => n + r.span, 0);
      if (days >= 7) g.average = week.reduce((n, r) => n + r.dUp, 0) / days;
    }
  });
  return [...groups.values()].map((g) => {
    const end = groupEnd(g.start, group);
    return {
      ...g,
      end,
      label: group === "day" ? long(g.start) : group === "week" ? `${short(g.start)} – ${medium(end)}`
        : fmtDate(g.start, { month: "long", year: "numeric" }),
      short: group === "month" || daysBetween(from, to) > 400 ? fmtDate(g.start, { month: "short", year: "2-digit" }) : short(g.start),
      events: events.filter((e) => e.date >= g.start && e.date <= end).map((e) => ({
        text: () => (!e.label ? [e.title] : about?.id !== (e.mapId ?? e.packId) && subjectOf(e) ? subjectName(e) : [e.label]), icon: () => typeIcon(e.type),
      })),
      onClick: group === "day" ? () => { location.hash = `#/day/${g.start}`; } : () => {
        Object.assign(view, { preset: "custom", group: "day", from: g.start, to: end < today() ? end : today() });
        render();
      },
    };
  });
}

// about: which map or pack the rows belong to, or nothing for the whole profile:
// { id, ids (its maps), events (that belong to it), notice }
function chartCards(rows, about) {
  const box = h("div", { class: "charts" });
  const draw = (animate) => {
    const data = grouped(rows, about), per = grouping();
    const pick = (key, extra) => data.map((d) => ({ ...d, average: undefined, value: d[key], ...extra?.(d) }));
    const card = (title, hints, content, wide, total) => h("section", { class: wide ? "card wide" : "card" },
      h("div", { class: "card-head" }, h("h2", {}, title), total), [hints].flat().filter(Boolean).map((hint) => h("p", { class: "hint" }, hint)), content);
    const notice = about ? about.notice : trackingNotice();
    // Which maps the votes of a bar came from. Made when it's hovered; on a map's own page there's nothing to split up.
    const breakdown = (d, key) => (about?.ids.length === 1 ? undefined : () => {
      const result = mapGains(d.start, d.end, about?.ids);
      if (!result || (!result.whole && result.base === result.end)) return null;
      const list = [...result.gains].map(([id, g]) => ({ map: mapOf(id), n: g[key] })).filter((x) => x.map && x.n)
        .sort((x, y) => Math.abs(y.n) - Math.abs(x.n));
      const rest = list.slice(8);
      return [
        ...list.slice(0, 8).map(({ map, n }) => h("div", { class: "tip-map" }, cover(map, 24), h("span", {}, mapName(map)), h("b", {}, signed(n)))),
        rest.length > 0 && h("div", { class: "tip-map dim" }, h("span", {}, `and ${rest.length} more`), h("b", {}, signed(rest.reduce((n, x) => n + x.n, 0)))),
        !result.whole && h("div", { class: "dim" }, `Per map only since ${medium(trackedSince(about?.ids))}`),
      ].filter(Boolean);
    });
    const gained = (key, name, what) => {
      const n = sumOf(data, key);
      return n != null && totals([{ name, n, format: signed, extra: compareVotes(rows, key, what) }]);
    };
    const hasAverage = data.some((d) => d.average != null);
    box.replaceChildren(
      card(`Upvotes gained per ${per}`,
        notice,
        chart(pick("dUp", (d) => ({ average: d.average, maps: breakdown(d, "up") })), {
          kind: "bar", color: "--up", format: hasAverage ? one : int, name: "Upvotes gained", averageName: hasAverage && "average over the last 7 days", animate,
        }), true, gained("dUp", "Upvotes gained", "upvotes")),
      card(`Downvotes gained per ${per}`, notice, chart(pick("dDown", (d) => ({ maps: breakdown(d, "down") })), {
        kind: "bar", color: "--down", format: int, name: "Downvotes gained", animate,
      }), false, gained("dDown", "Downvotes gained", "downvotes")),
      card(about?.ids.length === 1 ? "Rating" : "Average rating", null,
        chart(pick("score"), { kind: "line", color: "--score", format: percent, name: "Rating", integers: false, animate })),
      playsCard(per, about, animate),
      card("Total upvotes", null, chart(pick("up"), { kind: "line", color: "--up", format: int, name: "Upvotes in total", animate })),
      card("Total downvotes", null, chart(pick("down"), { kind: "line", color: "--down", format: int, name: "Downvotes in total", animate })),
    );
  };
  drawCharts = () => draw(false);
  draw(!quiet);
  return box;
}

// ---------- Building blocks ----------
const votes = (up, down) => h("span", { class: "votes" },
  h("span", { class: "up" }, icon("arrow-up"), int(up)), h("span", { class: "down" }, icon("arrow-down"), int(down)));
const tile = (label, value, detail, color) =>
  h("div", { class: `tile ${color ?? ""}` }, h("div", { class: "label" }, label), h("div", { class: "value" }, value), detail && h("div", { class: "detail" }, detail));

// columns: [{ name, value (sorting), cell (display), num }]
const kept = new Map(); // how lists on this page were sorted or opened, so new numbers don't undo it
function table(columns, rows, { sort = 0, descending = true } = {}) {
  const body = h("tbody"), headRow = h("tr");
  const key = `${location.hash} ${columns[0].name}`;
  if (kept.has(key)) [sort, descending] = kept.get(key);
  const draw = () => {
    const col = columns[sort];
    const sorted = [...rows].sort((a, b) => {
      const x = col.value(a), y = col.value(b);
      if (x == null || y == null) return (x == null) - (y == null);
      const order = typeof x === "string" ? x.localeCompare(y) : x - y;
      return descending ? -order : order;
    });
    headRow.replaceChildren(...columns.map((c, i) => h("th", {
      class: c.num && "num", scope: "col", "aria-sort": i === sort ? (descending ? "descending" : "ascending") : null,
    }, h("button", {
      onclick: () => {
        descending = i === sort ? !descending : !!c.num;
        sort = i;
        kept.set(key, [sort, descending]);
        draw();
        headRow.children[i].firstChild.focus();
      },
    }, c.name, i === sort ? (descending ? " ↓" : " ↑") : ""))));
    body.replaceChildren(...sorted.map((r) => h("tr", {}, columns.map((c) => h("td", { class: c.num && "num" }, c.cell(r))))));
  };
  draw();
  return h("div", { class: "scroll" }, h("table", {}, h("thead", {}, headRow), body));
}

const cover = (map, size = 40) => map.cover
  ? h("img", { src: map.cover, alt: "", width: size, height: size, loading: "lazy", class: "cover" })
  : h("span", { class: "cover" });
// Maps are called "Artist - Song", with the song's subtitle in italics.
const songName = (map) => [map.song, map.sub && [" ", h("em", {}, map.sub)]].flat();
const mapName = (map) => [map.artist && `${map.artist} - `, ...songName(map)];
const plainName = (map) => [map.artist && `${map.artist} -`, map.song, map.sub].filter(Boolean).join(" ");
const mapLink = (map) => h("a", { class: "maplink", href: `#/map/${map.id}`, title: map.name }, cover(map),
  h("span", {}, h("span", { class: "song" }, songName(map)), h("span", { class: "dim" }, map.artist)));

// Events noticed automatically show just the map, as the icon says what happened. On the map's own page it's the other way around.
const packLink = (pack) => h("a", { class: "maplink", href: `#/pack/${pack.id}` }, cover(pack),
  h("span", {}, h("span", { class: "song" }, pack.name), h("span", { class: "dim" }, "Pack")));
// The map or pack an event is about.
const subjectOf = (e) => mapOf(e.mapId) ?? db.packs[e.packId];
const subjectName = (e) => (mapOf(e.mapId) ? mapName(mapOf(e.mapId)) : [db.packs[e.packId].name]);

function eventItem(event, { withDate = true, onPageOf } = {}) {
  const subject = subjectOf(event);
  const isMap = !!mapOf(event.mapId);
  const linked = subject && subject.id !== onPageOf;
  return h("li", {},
    h("span", { class: "event-icon", title: event.label ?? (TYPES[event.type] ?? TYPES.other).label }, typeIcon(event.type)),
    h("div", { class: "grow" },
      event.label ? (linked ? (isMap ? mapLink : packLink)(subject) : event.label)
        : linked ? h("a", { class: "maplink", href: `#/${isMap ? "map" : "pack"}/${subject.id}`, title: subject.name }, cover(subject),
          h("span", {}, h("span", { class: "song" }, event.title), h("span", { class: "dim" }, subjectName(event))))
        : event.title,
      event.note && h("div", { class: "dim" }, event.note)),
    withDate && h("a", { class: "dim date", href: `#/day/${event.date}` }, medium(event.date)),
    event.manual && getToken() && h("button", { class: "quiet", onclick: () => editEvent(event) }, icon("pen"), "Edit"));
}

// Starts with the first ten, the rest is one click away.
function longList(items) {
  const key = `${location.hash} list`;
  const list = h("ul", { class: "list" }, items.slice(0, 10));
  if (items.length <= 12 || kept.get(key)) { list.append(...items.slice(10)); return list; }
  const more = h("button", { type: "button", onclick: () => { kept.set(key, true); list.append(...items.slice(10)); more.remove(); } }, `Show all ${items.length} events`);
  return h("div", { class: "longlist" }, list, more);
}

// A dropdown in the style of the other menus. options: [{ value, text, type (for its icon) }]
function dropdown(label, options, value, onchange) {
  const button = h("summary", {});
  const show = () => {
    const now = options.find((o) => o.value === value) ?? options[0];
    button.replaceChildren(...[now.type && typeIcon(now.type), h("span", {}, now.text), icon("chevron-down")].filter(Boolean));
    button.setAttribute("aria-label", `${label}: ${now.text}`);
    options.forEach((o, i) => buttons[i].setAttribute("aria-pressed", String(o === now)));
  };
  const buttons = options.map((o) => h("button", {
    type: "button", onclick: () => { value = o.value; menu.open = false; show(); button.focus(); onchange?.(value); },
  }, o.type && typeIcon(o.type), o.text));
  const menu = h("details", { class: "menu select" }, button, h("div", { class: "sorts", role: "group", "aria-label": label }, buttons));
  show();
  return menu;
}

// A field to type in, with the matching options below it. options: [{ value, text, search, content }]
let pickers = 0;
// With `adds`, every choice is passed on and the field is emptied for the next one. `ontext` gets pasted text first, and says if it used it.
// `more` looks further than the options, while you type.
function picker(label, options, value, onchange, placeholder, { adds = false, ontext, more } = {}) {
  const all = () => (typeof options === "function" ? options() : options);
  const id = `picker-${++pickers}`;
  const plain = (text) => text.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
  let shown = [], active = -1, search = 0;
  const textOf = () => (adds ? "" : all().find((o) => o.value === value)?.text ?? "");
  const list = h("div", { class: "options", id, role: "listbox", "aria-label": label, hidden: true, onpointerdown: (e) => e.preventDefault() }); // keeps the focus in the field
  const mark = (i) => {
    list.children[active]?.removeAttribute("aria-selected");
    active = i;
    const el = shown.length ? list.children[i] : null;
    el?.setAttribute("aria-selected", "true");
    el?.scrollIntoView({ block: "nearest" });
    if (el) input.setAttribute("aria-activedescendant", el.id); else input.removeAttribute("aria-activedescendant");
  };
  const open = (query) => {
    const words = plain(query).split(/\s+/).filter(Boolean);
    shown = all().filter((o) => words.every((w) => plain(o.search).includes(w)));
    const further = more && query.trim().length > 1;
    fill(further ? "Searching BeatSaver…" : null);
    list.hidden = false;
    input.setAttribute("aria-expanded", "true");
    mark(words.length ? 0 : shown.findIndex((o) => o.value === value));
    const mine = ++search;
    if (further) setTimeout(async () => {
      if (mine !== search) return; // typed on, or closed
      let found = [], problem = null;
      try { found = await more(query.trim()); } catch (err) { problem = `Couldn't search BeatSaver. ${err.message}`; }
      if (mine !== search) return;
      const at = Math.max(active, 0);
      shown.push(...found.filter((o) => !shown.some((x) => x.value === o.value)));
      fill(problem);
      mark(at);
    }, 350);
  };
  const fill = (note) => {
    active = -1;
    list.replaceChildren(...shown.map((o, i) => h("div", { class: "option", role: "option", id: `${id}-${i}`, onclick: () => choose(o) }, o.content())));
    if (note || !shown.length) list.append(h("p", { class: "dim" }, note ?? "Nothing found."));
  };
  const close = () => { search++; list.hidden = true; input.setAttribute("aria-expanded", "false"); input.removeAttribute("aria-activedescendant"); input.value = textOf(); };
  const set = (next) => { if (adds) { if (next != null) onchange(next); } else if (next !== value) { value = next; onchange(value); } };
  const choose = (o) => { set(o.value); close(); };
  const input = h("input", {
    type: "text", role: "combobox", "aria-label": label, "aria-expanded": "false", "aria-controls": id, "aria-autocomplete": "list", autocomplete: "off", placeholder, value: textOf(),
    onfocus: () => { input.select(); open(""); },
    onclick: () => { if (list.hidden) open(""); },
    oninput: () => open(input.value),
    onpaste: (e) => { if (ontext?.(e.clipboardData.getData("text"))) { e.preventDefault(); close(); } },
    onblur: () => { if (!input.value.trim()) set(null); close(); },
    onkeydown: (e) => {
      if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        e.preventDefault();
        if (list.hidden) open("");
        else if (shown.length) mark(e.key === "ArrowDown" ? Math.min(shown.length - 1, active + 1) : Math.max(0, active - 1));
      } else if (e.key === "Enter" && !list.hidden) {
        e.preventDefault();
        if (ontext?.(input.value)) close();
        else if (shown[active]) choose(shown[active]);
      } else if (e.key === "Escape" && !list.hidden) {
        e.preventDefault(); // so the popup itself stays open
        close();
      }
    },
  });
  return h("div", { class: "picker" }, icon("search"), input, list);
}

const mapOption = (m) => ({
  value: `map ${m.id}`, text: plainName(m), search: `${plainName(m)} ${m.name}`,
  content: () => [cover(m, 32), h("span", {}, mapName(m)), h("span", { class: "dim" }, medium(localDate(new Date(m.uploaded))))],
});
const packOption = (p) => ({
  value: `pack ${p.id}`, text: p.name, search: `${p.name} pack`, content: () => [cover(p, 32), h("span", {}, p.name), h("span", { class: "dim" }, p.planned ? "Planned pack" : "Pack")],
});

// `event` is an event to edit, or just the fields to start a new one with.
function editEvent(event = {}) {
  const isNew = !event.id;
  const e = { date: today(), type: "award", title: "", mapId: null, packId: null, note: "", ...event };
  const mapOptions = Object.values(db.maps).sort((a, b) => b.uploaded.localeCompare(a.uploaded)).map(mapOption);
  // For a release: only playlists that don't have one yet, besides the one being edited.
  const unreleased = Object.values(db.packs).filter((p) => [undefined, e.id].includes(releaseOf(p)?.id)).sort((a, b) => b.created.localeCompare(a.created));
  const none = { value: null, text: "", search: "", content: () => h("span", { class: "dim" }, "No specific map or pack") };
  const pick = (value) => {
    const [kind, id] = value?.split(" ") ?? [];
    e.mapId = kind === "map" ? id : null;
    e.packId = kind === "pack" ? id : null;
  };

  const title = h("input", { value: e.title, maxlength: 200, placeholder: "For example: Beasties nominees announced" });
  const date = h("input", { type: "date", required: true, value: e.date });
  const note = h("textarea", { rows: 3, value: e.note ?? "" });
  const titleField = field("Event title", title), dateLabel = h("span", {});
  const subject = h("div", { class: "field" });
  // A pack release is about a pack and needs no title.
  const update = () => {
    const isRelease = e.type === "pack";
    if (isRelease) {
      e.mapId = null;
      if (!unreleased.some((p) => p.id === e.packId)) e.packId = null;
    }
    titleField.hidden = isRelease;
    title.required = !isRelease;
    dateLabel.textContent = isRelease ? "Release date" : "Date";
    const label = isRelease ? "Pack" : "Map or pack";
    const value = e.mapId ? `map ${e.mapId}` : e.packId ? `pack ${e.packId}` : null;
    subject.replaceChildren(h("span", {}, label), isRelease
      ? picker(label, unreleased.map(packOption), value, pick, "Search packs without a release date")
      : picker(label, [none, ...allPacks().map(packOption), ...mapOptions], value, pick, "Search by name or artist, or leave empty"));
  };
  const types = Object.entries(TYPES).filter(([, t]) => !t.auto).map(([type, t]) => ({ value: type, text: t.label, type }));
  const typeMenu = dropdown("Event type", types, e.type, (type) => { e.type = type; update(); });
  update();

  popup(isNew ? "Add event" : "Edit event", [
    group("Event type", typeMenu), subject, titleField, h("label", { class: "field" }, dateLabel, date), field("Note", note),
  ], {
    save: async () => {
      const isRelease = e.type === "pack";
      const next = {
        id: e.id ?? crypto.randomUUID(), date: date.value, type: e.type, mapId: e.mapId, ...(e.packId && { packId: e.packId }),
        title: isRelease ? "" : title.value.trim(), note: note.value.trim(),
      };
      if (isRelease && !next.packId) throw new Error("Pick a pack first.");
      db.events = await updateEvents((all) => {
        const others = all.filter((x) => x.id !== next.id);
        if (isRelease && others.some((x) => x.type === "pack" && packIdOf(x.packId) === next.packId)) throw new Error("This pack already has a release date. Edit that event instead.");
        return [...others, next];
      }, isNew ? "Add event" : "Edit event");
    },
    remove: isNew ? null : {
      question: `Delete "${event.title || event.label || "this event"}"?`,
      run: async () => { db.events = await updateEvents((all) => all.filter((x) => x.id !== e.id), "Delete event"); },
    },
  });
  if (isNew) typeMenu.firstChild.focus();
}

const field = (label, input) => h("label", { class: "field" }, label, input);
// Not a <label>: that would pass clicks on to whatever is in it.
const group = (label, ...content) => h("div", { class: "field" }, h("span", {}, label), content);

// A dialog with a form. `save` and `remove.run` store the changes, or throw an error to show.
function popup(title, fields, { save, remove }) {
  const error = h("p", { class: "error", role: "alert" });
  const run = async (action) => {
    buttons.forEach((b) => { b.disabled = true; });
    error.textContent = "";
    try {
      await action();
      preparePacks();
      prepareEvents();
      dialog.close();
      render();
    } catch (err) {
      error.textContent = err.message;
      buttons.forEach((b) => { b.disabled = false; });
    }
  };
  const buttons = [
    remove && h("button", { type: "button", class: "danger", onclick: () => confirm(remove.question) && run(remove.run) }, "Delete"),
    h("button", { type: "button", onclick: () => dialog.close() }, "Cancel"),
    h("button", { type: "submit", class: "primary" }, "Save"),
  ].filter(Boolean);
  const dialog = h("dialog", { onclose: () => dialog.remove() }, h("form", { onsubmit: (e) => { e.preventDefault(); run(save); } },
    h("h2", {}, title), fields.filter(Boolean), error, h("div", { class: "actions" }, buttons)));
  document.body.append(dialog);
  dialog.showModal();
}

// Map ids in a pasted text: BeatSaver links and "!bsr" codes.
const mapIdsIn = (text) => [...text.matchAll(/(?:beatsaver\.com\/(?:maps|beatmap)\/|!?\bbsr\s+)([0-9a-f]+)/gi)].map((m) => m[1].toLowerCase());

const playlistUrl = (id) => `https://beatsaver.com/playlists/${id}`;

// Plans a pack before its playlist is public, or changes that plan.
function editPlan(plan) {
  const isNew = !plan;
  const id = plan?.id ?? `planned-${crypto.randomUUID()}`;
  let maps = [...(plan?.maps ?? [])];
  const name = h("input", { required: true, value: plan?.name ?? "", maxlength: 100 });
  const release = h("input", { type: "date" });
  const playlist = h("input", { value: plan?.playlistId ? playlistUrl(plan.playlistId) : "", placeholder: "https://beatsaver.com/playlists/…", autocomplete: "off" });

  const status = h("span", { class: "dim", role: "status" });
  const list = h("ul", { class: "list plan-maps" });
  const draw = () => {
    list.hidden = !maps.length;
    list.replaceChildren(...maps.map((mapId) => {
      const map = mapOf(mapId);
      return h("li", {}, map ? cover(map, 32) : h("span", { class: "cover" }), h("span", { class: "grow" }, map ? mapName(map) : mapId),
        h("button", { type: "button", class: "quiet", "aria-label": `Remove ${map ? plainName(map) : mapId}`, onclick: () => { maps = maps.filter((x) => x !== mapId); draw(); } }, icon("times")));
    }));
  };
  const add = async (ids) => {
    ids = [...new Set(ids)].filter((x) => !maps.includes(x));
    status.textContent = "";
    const unknown = ids.filter((x) => !mapOf(x));
    if (unknown.length) {
      status.textContent = "Looking up on BeatSaver…";
      try {
        for (const map of await lookUp(unknown)) db.packMaps[map.id] = map;
        status.textContent = "";
      } catch (err) {
        status.textContent = `Couldn't look that up. ${err.message}`;
        return;
      }
      const missing = unknown.filter((x) => !mapOf(x));
      if (missing.length) status.textContent = `Not found on BeatSaver: ${missing.join(", ")}. Only published maps can be added.`;
    }
    maps.push(...ids.filter((x) => mapOf(x) && !maps.includes(x)));
    draw();
    list.lastChild?.scrollIntoView({ block: "nearest" });
  };
  const search = picker("Maps", () => [...Object.values(db.maps), ...Object.values(db.packMaps)].filter((m) => !maps.includes(m.id))
    .sort((a, b) => b.uploaded.localeCompare(a.uploaded)).map((m) => ({ ...mapOption(m), value: m.id })),
  null, (mapId) => add([mapId]), "Name, link or !bsr code", {
    adds: true,
    more: async (query) => {
      const code = query.match(/^(?:!?bsr\s+)?([0-9a-f]{1,6})$/i)?.[1].toLowerCase();
      const [byCode, byName] = await Promise.all([code ? lookUp([code]) : [], /^!?bsr\b/i.test(query) ? [] : searchMaps(query)]);
      return [...byCode, ...byName].filter((m, i, all) => !maps.includes(m.id) && all.findIndex((x) => x.id === m.id) === i)
        .map((m) => ({ value: m.id, content: () => [cover(m, 32), h("span", {}, mapName(m)), h("span", { class: "dim" }, m.mappers[0].name)] }));
    },
    ontext: (text) => { const ids = mapIdsIn(text); if (ids.length) add(ids); return ids.length > 0; },
  });
  draw();

  popup(isNew ? "Plan a pack" : "Edit planned pack", [
    field("Name", name),
    group("Maps", search, status, list),
    isNew && field("Release date (optional)", release),
    h("label", { class: "field" }, "BeatSaver playlist link (optional)", playlist,
      h("span", { class: "dim" }, "This can be your private playlist. Once it's public, the pack switches to it by itself: its name, cover and maps are used from then on, and the history stays.")),
  ], {
    save: async () => {
      const link = playlist.value.trim();
      const playlistId = link.match(/^(?:\S*\/playlists\/)?(\d+)(?:[/?#]\S*)?$/)?.[1] ?? null;
      if (link && !playlistId) throw new Error("That doesn't look like a BeatSaver playlist link.");
      if (playlistId && db.plans.some((x) => x.id !== id && x.playlistId === playlistId)) throw new Error("Another planned pack already uses this playlist.");
      const next = { id, name: name.value.trim(), maps, playlistId, created: plan?.created ?? new Date().toISOString() };
      db.plans = await updatePlans((all) => (all.some((x) => x.id === id) ? all.map((x) => (x.id === id ? next : x)) : [...all, next]), isNew ? "Plan pack" : "Edit planned pack");
      if (release.value) {
        db.events = await updateEvents((all) => [...all.filter((x) => !(x.type === "pack" && x.packId === id)),
          { id: crypto.randomUUID(), date: release.value, type: "pack", mapId: null, packId: id, title: "", note: "" }], "Add event");
      }
      location.hash = `#/pack/${db.playlists[playlistId] ? playlistId : id}`;
    },
    remove: isNew ? null : {
      question: db.playlists[plan.playlistId] ? `Delete the plan for "${plan.name}"? The playlist itself stays.` : `Delete "${plan.name}" and its events?`,
      run: async () => {
        const linked = db.playlists[plan.playlistId];
        // Events move to the playlist if there is one.
        if (db.events.some((x) => x.packId === id)) {
          db.events = await updateEvents((all) => (linked ? all.map((x) => (x.packId === id ? { ...x, packId: linked.id } : x)) : all.filter((x) => x.packId !== id)), "Delete planned pack");
        }
        db.plans = await updatePlans((all) => all.filter((x) => x.id !== id), "Delete planned pack");
        location.hash = "#/packs";
      },
    },
  });
}

// ---------- Pages ----------
function overview() {
  const now = series.at(-1);
  const full = series.filter((r) => r.dUp != null && !r.partial);
  const average = (rows) => {
    const days = rows.reduce((n, r) => n + r.span, 0);
    return days ? rows.reduce((n, r) => n + r.dUp, 0) / days : 0;
  };
  const week = average(full.slice(-7)), before = average(full.slice(-14, -7));
  const plays = playsIn(firstDay(), today());

  const { from, to } = range();
  const result = mapGains(from, to);
  const top = result ? [...result.gains].filter(([id, g]) => g.up > 0 && db.maps[id]).sort((a, b) => b[1].up - a[1].up).slice(0, 8) : [];
  const recent = db.allEvents.filter((e) => e.date >= from && e.date <= to && !view.hidden.has(e.type)).slice(0, 8);

  return [
    h("div", { class: "tiles" },
      tile("Upvotes", ticking("up", now.up), now.partial ? `${signed(now.dUp)} today so far` : `${signed(now.dUp)} on ${short(now.date)}`, "c-up"),
      tile("Downvotes", ticking("down", now.down), now.partial ? `${signed(now.dDown)} today so far` : `${signed(now.dDown)} on ${short(now.date)}`, "c-down"),
      tile("Average rating", percent(now.score), `${Object.values(db.maps).filter((m) => !m.removed).length} maps`, "c-score"),
      tile("Upvotes per day, last 7 days", one(week), `${one(before)} the 7 days before`, "c-pace"),
      playsTile(),
      plays && tile("Plays", int(plays.fresh), "On ScoreSaber and BeatLeader", "c-plays")),
    filters(),
    chartCards(series),
    h("div", { class: "charts" },
      h("section", { class: "card" }, h("h2", {}, "Most upvoted maps in this period"),
        trackingNotice() && h("p", { class: "hint" }, trackingNotice()),
        top.length ? h("ol", { class: "list" }, top.map(([id, g]) => h("li", {}, h("div", { class: "grow" }, mapLink(db.maps[id])), h("strong", {}, signed(g.up)))))
          : h("p", { class: "empty" }, "No upvotes per map recorded in this period yet.")),
      h("section", { class: "card" }, h("h2", {}, "Latest events in this period"),
        recent.length ? h("ul", { class: "list" }, recent.map((e) => eventItem(e))) : h("p", { class: "empty" }, "No events in this period."))),
  ];
}

function dayPage(date = today()) {
  if (!/^\d{4}-\d\d-\d\d$/.test(date) || Number.isNaN(Date.parse(date))) return notFound();
  const row = series.find((r) => r.date === date);
  const events = db.allEvents.filter((e) => e.date === date);
  const result = db.daily[date] ? mapGains(date, date) : null;
  const plays = playsIn(date, date);
  const playsTiles = plays && [
    tile("New plays", int(plays.fresh), plays.days > 1 ? `Covers ${plays.days} days` : !plays.exact && "Not fully accurate", "c-plays"),
    plays.exact && tile("Improved scores", int(plays.improved), "On BeatLeader", "c-pace"),
  ].filter(Boolean);
  const go = (d) => { location.hash = `#/day/${d}`; };
  const first = firstDay();

  let perMap;
  if (!result) {
    // Votes per map aren't known here, but plays can be.
    const played = plays && !plays.exact ? [...plays.perMap].map(([id, p]) => ({ map: mapOf(id), n: p.fresh })).filter((x) => x.map && x.n) : [];
    const early = date < db.trackedDates[0];
    perMap = [
      h("p", { class: played.length ? "hint" : "empty" }, early
        ? `Map-specific tracking started on ${medium(trackedSince())}. For earlier days only ${plays ? "the new plays per map are" : "the totals are"} known.`
        : "There is no snapshot for this day."),
      played.length > 0 && table([
        { name: "Map", value: (r) => r.map.song, cell: (r) => mapLink(r.map) },
        { name: "New plays", value: (r) => r.n, cell: (r) => int(r.n), num: true },
      ], played, { sort: 1 }),
    ].filter(Boolean);
  } else {
    const rows = Object.entries(db.daily[date]).filter(([id]) => db.maps[id]).map(([id, v]) => ({
      map: db.maps[id], up: v[0], down: v[1], score: v[2], ...(result.whole && { dUp: result.gains.get(id).up, dDown: result.gains.get(id).down }), plays: plays?.perMap.get(id),
    }));
    const box = h("div");
    const draw = (all) => {
      const shown = all ? rows : rows.filter((r) => r.dUp || r.dDown || r.plays?.total);
      box.replaceChildren(shown.length ? table([
        { name: "Map", value: (r) => r.map.song, cell: (r) => mapLink(r.map) },
        { name: "Upvotes gained", value: (r) => r.dUp, cell: (r) => signed(r.dUp), num: true },
        { name: "Downvotes gained", value: (r) => r.dDown, cell: (r) => signed(r.dDown), num: true },
        plays && { name: "New plays", value: (r) => r.plays?.fresh, cell: (r) => (r.plays ? int(r.plays.fresh) : "–"), num: true },
        plays?.exact && { name: "Improved scores", value: (r) => r.plays?.improved, cell: (r) => (r.plays ? int(r.plays.improved) : "–"), num: true },
        { name: "Upvotes", value: (r) => r.up, cell: (r) => int(r.up), num: true },
        { name: "Downvotes", value: (r) => r.down, cell: (r) => int(r.down), num: true },
        { name: "Rating", value: (r) => r.score, cell: (r) => percent(r.score), num: true },
      ].filter(Boolean), shown, { sort: result.whole ? 1 : plays?.exact ? 5 : plays ? 4 : 3 }) : h("p", { class: "empty" }, plays ? "No map got votes or plays." : "No map gained or lost votes."));
    };
    draw(!result.whole);
    perMap = [
      result.whole
        ? h("label", { class: "hint" }, h("input", { type: "checkbox", onchange: (e) => draw(e.target.checked) }), " Also show maps without anything new")
        : h("p", { class: "hint" }, `Map-specific tracking started on ${medium(trackedSince())}, so what each map gained on this day isn't known.`),
      box,
    ];
  }

  return [
    h("div", { class: "title" },
      h("h1", {}, long(date)),
      h("div", { class: "daynav" },
        h("button", { "aria-label": "Previous day", disabled: date <= first, onclick: () => go(addDays(date, -1)) }, icon("chevron-left")),
        h("input", { type: "date", value: date, min: first, max: today(), "aria-label": "Day", onchange: (e) => e.target.value && go(e.target.value) }),
        h("button", { "aria-label": "Next day", disabled: date >= today(), onclick: () => go(addDays(date, 1)) }, icon("chevron-right")))),
    row ? h("div", { class: "tiles" },
      tile("Upvotes gained", signed(row.dUp), row.partial ? "Still counting" : row.span > 1 ? `Covers ${row.span} days, a snapshot was missed` : null, "c-up"),
      tile("Downvotes gained", signed(row.dDown), null, "c-down"),
      ...(playsTiles ?? []),
      tile("Upvotes", int(row.up), null, "c-up"), tile("Downvotes", int(row.down), null, "c-down"), tile("Average rating", percent(row.score), null, "c-score"))
      : h("p", { class: "empty" }, "The votes of this day aren't known."),
    !row && plays && h("div", { class: "tiles" }, playsTiles),
    !plays && date === today() && h("p", { class: "hint" }, "The plays of today are counted after midnight."),
    h("section", { class: "card" }, h("div", { class: "title" }, h("h2", {}, "Events"),
      getToken() && h("button", { class: "primary", onclick: () => editEvent({ date }) }, icon("plus"), "Add event")),
      events.length ? h("ul", { class: "list" }, events.map((e) => eventItem(e, { withDate: false }))) : h("p", { class: "empty" }, "Nothing noted for this day.")),
    h("section", { class: "card" }, h("h2", {}, "Per map"), perMap),
  ];
}

function pill(status) {
  const ranked = status.startsWith("Ranked");
  const name = ranked ? "star" : status === "Planned" ? "clock" : null;
  return h("span", { class: `pill ${ranked ? "ranked" : ""}` }, name && icon(name), status);
}
// The faint wash of the cover behind a card.
function washed(map, el) {
  if (map.cover) el.style.setProperty("--cover", `url("${map.cover}")`);
  return el;
}

const statusOf = (m) => [
  m.removed && "Removed", m.ssRanked && "Ranked (ScoreSaber)", m.blRanked && "Ranked (BeatLeader)",
  !m.ssRanked && m.ssQualified && "Qualified (ScoreSaber)", !m.blRanked && m.blQualified && "Qualified (BeatLeader)", m.curatedAt && "Curated",
].filter(Boolean);

function mapsPage() {
  // Leave a period blank until there is a snapshot from before it.
  const gain = (days) => { const r = mapGains(addDays(today(), 1 - days), today()); return r?.whole ? r.gains : null; };
  const recent = [1, 7, 30].map(gain);
  const played = [1, 7, 30].map((days) => recentPlays(days)), improved = recentPlays(30, true);
  const rows = Object.values(db.maps).filter((m) => latestOf(m.id)).map((map) => {
    const [up, down, score, reviews] = db.daily[latestOf(map.id)][map.id];
    return { map, up, down, score, reviews, gains: recent.map((g) => g?.get(map.id)?.up),
      // A map without any plays in a counted period has none, but not if the map itself isn't counted yet.
      plays: played.map((p) => p?.perMap.get(map.id)?.fresh), improved: improved?.perMap.get(map.id)?.improved, date: localDate(new Date(map.uploaded)) };
  });
  const columns = [
    { name: "Map", value: (r) => r.map.song, cell: (r) => mapLink(r.map) },
    { name: "Uploaded", value: (r) => r.map.uploaded, cell: (r) => medium(r.date), num: true },
    { name: "Upvotes", value: (r) => r.up, cell: (r) => int(r.up), num: true },
    { name: "Downvotes", value: (r) => r.down, cell: (r) => int(r.down), num: true },
    { name: "Rating", value: (r) => r.score, cell: (r) => percent(r.score), num: true },
    { name: "Today", value: (r) => r.gains[0], cell: (r) => signed(r.gains[0]), num: true },
    { name: "7 days", value: (r) => r.gains[1], cell: (r) => signed(r.gains[1]), num: true },
    { name: "30 days", value: (r) => r.gains[2], cell: (r) => signed(r.gains[2]), num: true },
    { name: "New plays yesterday", value: (r) => r.plays[0], cell: (r) => (r.plays[0] == null ? "–" : int(r.plays[0])), num: true },
    { name: "New plays 7 days", value: (r) => r.plays[1], cell: (r) => (r.plays[1] == null ? "–" : int(r.plays[1])), num: true },
    { name: "New plays 30 days", value: (r) => r.plays[2], cell: (r) => (r.plays[2] == null ? "–" : int(r.plays[2])), num: true },
    { name: "Improved 30 days", value: (r) => r.improved, cell: (r) => (r.improved == null ? "–" : int(r.improved)), num: true },
    { name: "Reviews", value: (r) => r.reviews, cell: (r) => int(r.reviews), num: true },
    { name: "Status", value: (r) => statusOf(r.map).join(", "), cell: (r) => statusOf(r.map).join(", ") },
  ];
  // [most first, least first]
  const sorts = {
    Uploaded: ["Latest", "Oldest"],
    Upvotes: ["Most upvotes", "Fewest upvotes"],
    Downvotes: ["Most downvotes", "Fewest downvotes"],
    Rating: ["Highest rating", "Lowest rating"],
    Today: ["Most upvotes today", "Fewest upvotes today"],
    "7 days": ["Most upvotes in 7 days", "Fewest upvotes in 7 days"],
    "30 days": ["Most upvotes in 30 days", "Fewest upvotes in 30 days"],
    // Only what can be sorted by already
    ...(played[0] && { "New plays yesterday": ["Most new plays yesterday", "Fewest new plays yesterday"] }),
    ...(played[1] && { "New plays 7 days": ["Most new plays in 7 days", "Fewest new plays in 7 days"] }),
    ...(played[2] && { "New plays 30 days": ["Most new plays in 30 days", "Fewest new plays in 30 days"] }),
    ...(improved && { "Improved 30 days": ["Most improved scores in 30 days", "Fewest improved scores in 30 days"] }),
  };
  // What a card shows when sorting by plays, instead of the gained votes.
  const playsLabel = {
    "New plays yesterday": (r) => count(r.plays[0] ?? 0, "new play yesterday", "new plays yesterday"),
    "New plays 7 days": (r) => `${count(r.plays[1] ?? 0, "new play", "new plays")} in 7 days`,
    "New plays 30 days": (r) => `${count(r.plays[2] ?? 0, "new play", "new plays")} in 30 days`,
    "Improved 30 days": (r) => `${count(r.improved ?? 0, "improved score", "improved scores")} in 30 days`,
  };
  if (!sorts[maps.sort]) maps.sort = "Uploaded";
  const box = h("div");
  const draw = () => {
    const q = maps.query.toLowerCase();
    const shown = rows.filter((r) => `${r.map.name} ${plainName(r.map)}`.toLowerCase().includes(q));
    const by = columns.findIndex((c) => c.name === maps.sort);
    if (!shown.length) box.replaceChildren(h("p", { class: "empty" }, "No maps found."));
    else if (maps.layout === "table") box.replaceChildren(h("section", { class: "card" }, table(columns, shown, { sort: by, descending: !maps.reversed })));
    else {
      const value = columns[by].value;
      shown.sort((a, b) => {
        const x = value(a), y = value(b);
        if (x == null || y == null) return (x == null) - (y == null); // unknown always goes last
        return ((x < y) - (x > y) || b.up - a.up) * (maps.reversed ? -1 : 1);
      });
      box.replaceChildren(h("div", { class: "mapgrid" }, shown.map((r) => mapCard({ ...r, instead: playsLabel[maps.sort]?.(r) }))));
    }
  };
  // The menu, with a button attached that turns the order around. The names in the menu follow the order.
  const sortLabel = h("span", {});
  const sortButtons = Object.keys(sorts).map((key) => h("button", {
    type: "button", onclick: () => { maps.sort = key; sortMenu.open = false; updateSort(); },
  }));
  const reverse = h("button", { type: "button", class: "reverse", onclick: () => { maps.reversed = !maps.reversed; updateSort(); } });
  const sortMenu = h("details", { class: "menu" },
    h("summary", { title: "Sort by" }, sortLabel, icon("chevron-down")),
    h("div", { class: "sorts", role: "group", "aria-label": "Sort by" }, sortButtons));
  const showSort = () => {
    const order = Number(maps.reversed);
    sortLabel.textContent = sorts[maps.sort][order];
    Object.keys(sorts).forEach((key, i) => {
      sortButtons[i].textContent = sorts[key][order];
      sortButtons[i].setAttribute("aria-pressed", String(maps.sort === key));
    });
    reverse.replaceChildren(icon(maps.reversed ? "sort-amount-down-alt" : "sort-amount-down"));
    reverse.title = `Reverse the order (now: ${sorts[maps.sort][order].toLowerCase()})`;
    reverse.setAttribute("aria-label", reverse.title);
  };
  const updateSort = () => { showSort(); draw(); };
  showSort();
  const layout = (value, label, name) => h("button", {
    "aria-pressed": String(maps.layout === value),
    onclick: () => { maps.layout = value; localStorage.setItem("mapsLayout", value); render(); },
  }, icon(name), label);
  draw();
  return [
    h("h1", {}, `${rows.length} maps`),
    h("div", { class: "filters sticky" },
      h("label", { class: "search" }, icon("search"), h("input", {
        type: "search", placeholder: "Search maps", "aria-label": "Search maps", value: maps.query, oninput: (e) => { maps.query = e.target.value; draw(); },
      })),
      h("div", { class: "sort" }, reverse, sortMenu),
      h("div", { class: "segments", role: "group", "aria-label": "Layout" }, layout("cards", "Cards", "th-large"), layout("table", "Table", "table"))),
    !recent[2] && h("p", { class: "hint" }, `Map-specific tracking started on ${medium(trackedSince())}. Upvotes per period appear once the whole period is tracked.`),
    box,
  ];
}
const maps = { query: "", sort: "Uploaded", reversed: false, layout: localStorage.getItem("mapsLayout") ?? "cards" };

// The cover, with BeatSaver's badge on it if the map is curated.
const coverBox = (map, size) => h("div", { class: "cover-box" }, cover(map, size),
  map.curatedAt && h("span", { class: "curated-badge", title: "Curated" }, icon("award")));

// A big card for a map or pack.
function bigCard({ href, item, name, details, pills, up, down, score, gains = [], instead }) {
  const gain = (label, n) => n != null && h("span", { class: n > 0 ? "gain" : "gain none" }, `${signed(n)} ${label}`);
  const share = h("span", {});
  share.style.width = percent(score);
  return washed(item, h("a", { class: "mapcard", href },
    coverBox(item, 120),
    h("div", { class: "info" },
      h("div", { class: "card-title", title: item.name }, name),
      details.map(([name, text, title]) => h("div", { class: "detail dim", title }, icon(name), text)),
      pills && h("div", { class: "pills" }, pills),
      up != null && h("div", { class: "card-bottom" }, votes(up, down), h("span", { class: "dim" }, percent(score)),
        h("span", { class: "gains" }, instead ?? [gain("today", gains[0]), gain("in 7 days", gains[1])]))),
    up != null && h("span", { class: "rating-bar" }, share)));
}
const mapCard = (r) => bigCard({
  ...r, href: `#/map/${r.map.id}`, item: r.map, name: mapName(r.map), details: [["calendar-alt", medium(r.date), "Uploaded"]],
  pills: statusOf(r.map).filter((x) => x !== "Curated").map(pill),
});

const fact = (type, text) => h("span", {}, typeIcon(type), text);
function rankedOn(map, site) {
  // BeatLeader tells when; for ScoreSaber it's the day the collector noticed.
  const date = site === "BeatLeader" && map.blRankedAt ? localDate(new Date(map.blRankedAt))
    : db.autoEvents.findLast((e) => e.mapId === map.id && e.title === `Ranked on ${site}`)?.date;
  return `Ranked on ${site}${date ? ` on ${medium(date)}` : ""}`;
}

const mapperLinks = (map) => map.mappers.flatMap((m, i) => [i > 0 && ", ", h("a", { href: `https://beatsaver.com/profile/${m.id}`, target: "_blank", rel: "noopener" }, m.name)]);

function mapPage(id) {
  const map = mapOf(id);
  const rows = map ? mapRows(id) : [];
  if (!rows.length) return notFound();
  const now = rows.at(-1);
  const packs = allPacks().filter((p) => p.maps.includes(id));
  const isAbout = (e) => e.mapId === id || (e.type === "pack" && packs.some((p) => p.id === e.packId));
  const events = db.allEvents.filter(isAbout);
  const since = trackedSince([id]);
  return [
    washed(map, h("div", { class: "maphead" }, coverBox(map, 128), h("div", {}, h("h1", { title: map.name }, mapName(map)),
      h("div", {}, icon("user", "lead"), "Mapped by ", mapperLinks(map)),
      h("div", { class: "facts" },
        fact("upload", `Uploaded on ${medium(localDate(new Date(map.uploaded)))}`),
        map.curatedAt && fact("curated", `Curated on ${medium(localDate(new Date(map.curatedAt)))}`),
        map.ssRanked && fact("ranking", rankedOn(map, "ScoreSaber")),
        map.blRanked && fact("ranking", rankedOn(map, "BeatLeader")),
        since && h("span", {}, icon("chart-line"), `Tracking ${since > today() ? "starts" : "started"} on ${medium(since)}`),
        packs.map((p) => h("span", {}, typeIcon("pack"), "Part of ", h("a", { href: `#/pack/${p.id}` }, p.name)))),
      h("div", { class: "pills" }, statusOf(map).filter((x) => x !== "Curated" && !x.startsWith("Ranked")).map(pill)),
      h("a", { href: `https://beatsaver.com/maps/${encodeURIComponent(id)}`, target: "_blank", rel: "noopener" }, "Open on BeatSaver ", icon("external-link-alt"))))),
    h("div", { class: "tiles" },
      tile("Upvotes", ticking("up", now.up), now.dUp == null ? null : `${signed(now.dUp)} ${now.partial ? "today so far" : `on ${short(now.date)}`}`, "c-up"),
      tile("Downvotes", int(now.down), null, "c-down"), tile("Rating", percent(now.score), null, "c-score"), playsTile([id]), tile("Reviews", int(now.reviews), null, "c-total")),
    filters(),
    chartCards(rows, { id, ids: [id], events, notice: trackingNotice([id]) }),
    scoresCard(id),
    h("section", { class: "card" }, h("h2", {}, "Events related to this map"), events.length ? h("ul", { class: "list" }, events.map((e) => eventItem(e, { onPageOf: id }))) : h("p", { class: "empty" }, "No events yet.")),
  ];
}

function packsPage() {
  const packs = allPacks();
  const cards = packs.map((pack) => {
    const now = packRows(pack).at(-1);
    const count = `${pack.maps.length} ${pack.maps.length === 1 ? "map" : "maps"}`;
    const gains = [1, 7].map((days) => {
      const result = mapGains(addDays(today(), 1 - days), today(), pack.maps);
      return result?.whole ? [...result.gains.values()].reduce((n, g) => n + g.up, 0) : null;
    });
    const release = releaseOf(pack);
    return bigCard({ ...now, href: `#/pack/${pack.id}`, item: pack, name: pack.name, gains,
      details: [["calendar-alt", release ? medium(release.date) : "No release date yet", release && releasedOn(release)], ["map", count]], pills: pack.planned && [pill("Planned")] });
  });
  return [
    h("div", { class: "title" }, h("h1", {}, `${packs.length} packs`),
      getToken() && h("div", { class: "daynav" }, h("button", { onclick: () => editEvent({ type: "pack" }) }, icon("plus"), "Add pack release"),
        h("button", { class: "primary", onclick: () => editPlan() }, icon("plus"), "Plan a pack"))),
    h("p", { class: "hint" }, "Your curated BeatSaver playlists and planned packs. Votes are those of all maps in a pack, including maps by others."),
    cards.length ? h("div", { class: "mapgrid" }, cards) : h("p", { class: "empty" }, "No packs yet."),
  ];
}

function packPage(id) {
  const pack = db.packs[packIdOf(id)];
  if (!pack) return notFound();
  id = pack.id;
  const release = releaseOf(pack), rows = packRows(pack), now = rows.at(-1);
  const curated = pack.curatedAt && localDate(new Date(pack.curatedAt));
  // Packs are featured on Mondays, so that's the first guess.
  const setRelease = () => editEvent(release ?? { type: "pack", packId: id, date: curated ? groupStart(curated, "week") : addDays(groupStart(today(), "week"), 7) });
  // Also what happened to its maps, as that explains most peaks.
  const events = [...db.allEvents, ...db.otherEvents].filter((e) => e.packId === id || pack.maps.includes(e.mapId))
    .sort((a, b) => b.date.localeCompare(a.date) || !!b.packId - !!a.packId);
  const head = washed(pack, h("div", { class: "maphead" }, coverBox(pack, 128), h("div", {}, h("h1", {}, pack.name),
    h("div", { class: "facts" },
      fact("pack", release ? releasedOn(release) : "No release date yet"),
      curated && fact("curated", `Curated on ${medium(curated)}`)),
    pack.planned ? h("div", { class: "pills" }, pill("Planned"), pack.playlistId && h("span", { class: "dim" }, "Switches to your BeatSaver playlist once that's public"))
      : h("a", { href: playlistUrl(id), target: "_blank", rel: "noopener" }, "Open on BeatSaver ", icon("external-link-alt")),
    getToken() && h("div", { class: "filters" }, h("button", { type: "button", onclick: setRelease }, icon("pen"), release ? "Change release date" : "Set release date"),
      pack.plan && h("button", { type: "button", onclick: () => editPlan(pack.plan) }, icon("pen"), "Edit planned pack")))));
  const pending = pack.maps.filter((mapId) => !latestOf(mapId));
  const pendingNote = pending.length > 0 && h("section", { class: "card" }, h("h2", {}, "Waiting for their first snapshot"),
    h("p", { class: "hint" }, "Usually within a few minutes after saving. Reload the page to check."),
    h("ul", { class: "list" }, pending.map((mapId) => h("li", {}, mapOf(mapId) ? [cover(mapOf(mapId)), h("span", {}, mapName(mapOf(mapId)))] : mapId))));
  if (!now) return [head, pendingNote || h("p", { class: "empty" }, pack.planned ? "There are no maps in this pack yet." : "The maps of this pack show up after the next snapshot.")];

  const { from, to } = range();
  const result = mapGains(from, to, pack.maps);
  const maps = pack.maps.filter(latestOf).map((mapId) => {
    const [up, down, score] = numbersOf(latestOf(mapId), mapId);
    return { map: mapOf(mapId), mine: !!db.maps[mapId], up, down, score, gained: result?.gains.get(mapId)?.up };
  });
  const mine = maps.filter((m) => m.mine);
  const played = playsIn(from, to, pack.maps);
  const notice = trackingNotice(pack.maps, "Tracking of all maps in this pack");
  const gainedToday = now.dUp == null ? null : `${signed(now.dUp)} ${now.partial ? "today so far" : `on ${short(now.date)}`}`;
  return [
    head,
    h("div", { class: "tiles" },
      tile("Upvotes", int(now.up), gainedToday, "c-up"),
      tile("Downvotes", int(now.down), null, "c-down"),
      tile("Average rating", percent(now.score), null, "c-score"),
      playsTile(pack.maps),
      tile("Maps", int(maps.length), mine.length === maps.length ? "All uploaded by you" : `${mine.length} uploaded by you, with ${int(mine.reduce((n, m) => n + m.up, 0))} upvotes`, "c-total")),
    pendingNote,
    filters(),
    chartCards(rows, { id, ids: pack.maps, events, notice }),
    h("section", { class: "card" }, h("h2", {}, "Maps in this pack"), notice && h("p", { class: "hint" }, notice), table([
      { name: "Map", value: (r) => r.map.song, cell: (r) => mapLink(r.map) },
      { name: "Mappers", value: (r) => r.map.mappers[0].name, cell: (r) => r.map.mappers.map((m) => m.name).join(", ") },
      { name: "Upvotes gained", value: (r) => r.gained, cell: (r) => signed(r.gained), num: true },
      played && { name: "New plays", value: (r) => played.perMap.get(r.map.id)?.fresh, cell: (r) => (played.perMap.has(r.map.id) ? int(played.perMap.get(r.map.id).fresh) : "–"), num: true },
      { name: "Upvotes", value: (r) => r.up, cell: (r) => int(r.up), num: true },
      { name: "Downvotes", value: (r) => r.down, cell: (r) => int(r.down), num: true },
      { name: "Rating", value: (r) => r.score, cell: (r) => percent(r.score), num: true },
    ].filter(Boolean), maps, { sort: played ? 4 : 3 })),
    h("section", { class: "card" }, h("h2", {}, "Events related to this pack and its maps"),
      events.length ? longList(events.map((e) => eventItem(e, { onPageOf: id }))) : h("p", { class: "empty" }, "No events yet.")),
  ];
}

let eventFilter = "manual";
function eventsPage() {
  const list = h("ul", { class: "list" });
  const draw = () => {
    const shown = db.allEvents.filter((e) => eventFilter === "all" || (eventFilter === "manual" ? e.manual : e.type === eventFilter));
    list.replaceChildren(...(shown.length ? shown.map((e) => eventItem(e)) : [h("li", { class: "empty" }, "No events yet.")]));
  };
  draw();
  return [
    h("div", { class: "title" }, h("h1", {}, "Events"), getToken() && h("button", { class: "primary", onclick: () => editEvent() }, icon("plus"), "Add event")),
    h("p", { class: "hint" }, `Uploads, curations, rankings and new versions are noticed automatically. ${getToken() ? "Add anything else yourself." : "Unlock editing to add others."}`),
    h("div", { class: "filters" }, dropdown("Show", [{ value: "manual", text: "Added by me" }, { value: "all", text: "Everything" },
      ...Object.entries(TYPES).map(([type, t]) => ({ value: type, text: t.label, type }))], eventFilter, (value) => { eventFilter = value; draw(); })),
    h("section", { class: "card" }, list),
  ];
}

const notFound = () => [h("h1", {}, "Not found"), h("p", {}, h("a", { href: "#/" }, "Back to the overview"))];

function unlockDialog() {
  const [owner, name] = REPO.split("/");
  const params = new URLSearchParams({ name: "BeatSaver stats site", target_name: owner, contents: "write" });
  const input = h("input", { type: "password", required: true, autocomplete: "current-password", placeholder: "github_pat_…" });
  const error = h("p", { class: "error", role: "alert" });
  const dialog = h("dialog", { onclose: () => dialog.remove() }, h("form", {
    onsubmit: async (e) => {
      e.preventDefault();
      error.textContent = "";
      try {
        await unlock(input.value.trim());
        dialog.close();
        start();
      } catch (err) { error.textContent = err.message; }
    },
  }, h("h2", {}, "Unlock editing"),
    h("p", {}, "To add or edit events on this device, paste a GitHub access token."),
    h("label", { class: "field" }, "Access token", input), error,
    h("details", {}, h("summary", {}, "How do I get a token?"), h("ol", {},
      h("li", {}, "Log in to GitHub as ", h("strong", {}, owner), ", then ",
        h("a", { href: `https://github.com/settings/personal-access-tokens/new?${params}`, target: "_blank", rel: "noopener" }, "create a token"), "."),
      h("li", {}, "Under Repository access, pick Only select repositories, then ", h("strong", {}, name), "."),
      h("li", {}, "Under Permissions, check that Contents is set to Read and write."),
      h("li", {}, "Generate it and paste it here. It is only stored in this browser."))),
    h("div", { class: "actions" }, h("button", { type: "button", onclick: () => dialog.close() }, "Cancel"), h("button", { class: "primary" }, "Unlock"))));
  document.body.append(dialog);
  dialog.showModal();
}

// ---------- Routing ----------
function render() {
  if (!db) return;
  hideTip();
  drawCharts = null;
  if (!quiet) drawnAt = Date.now();
  const [, page = "", arg] = location.hash.split("/");
  const pages = { "": overview, day: () => dayPage(arg), maps: mapsPage, map: () => mapPage(arg), packs: packsPage, pack: () => packPage(arg), events: eventsPage };
  const age = (Date.now() - Date.parse(db.collectedAt)) / 36e5;
  main.replaceChildren(...[
    age > 12 && h("p", { class: "banner", role: "alert" }, `The last snapshot is ${int(age)} hours old. `,
      h("a", { href: `https://github.com/${REPO}/actions`, target: "_blank", rel: "noopener" }, "Check the collector on GitHub")),
    ...(pages[page] ?? notFound)().flat(),
    h("footer", { class: "dim" }, `Last snapshot ${new Date(db.collectedAt).toLocaleString("en-GB", { dateStyle: "medium", timeStyle: "short", timeZone: TIME_ZONE })}`),
  ].filter(Boolean));
  const tab = { map: "maps", pack: "packs" }[page] ?? page;
  updateShell(tab);
  const recent = Object.values(db.maps).filter((m) => !m.removed).sort((a, b) => b.uploaded.localeCompare(a.uploaded)).slice(0, 8);
  const subject = page === "map" ? mapOf(arg) : page === "pack" ? db.packs[packIdOf(arg)] : null;
  setGlow(subject ? [subject.cover] : recent.map((m) => m.cover));
  stick();
}

async function start() {
  main.replaceChildren(h("p", { class: "empty" }, "Loading…"));
  try {
    receive(await load());
    if (!series.length || !db.trackedDates.length) throw new Error("There are no snapshots in the repository yet.");
    setLocked(!getToken());
    // Start with the newest votes, unless BeatSaver is slow.
    drawnAt = Infinity;
    checkedAt = 0;
    await Promise.race([tick(), new Promise((done) => setTimeout(done, 1500))]);
    outdated = false;
    render();
  } catch (err) {
    db = null;
    console.error(err);
    main.replaceChildren(h("section", { class: "card login" }, h("h1", {}, "Couldn't load the stats"), h("p", {}, err.message), h("button", { onclick: start }, "Try again")));
  }
}

// The filters stay at the top while scrolling, and get a background once they're stuck there.
function stick() {
  const bar = document.querySelector("main > .filters.sticky");
  bar?.classList.toggle("stuck", scrollY > 0 && bar.getBoundingClientRect().top <= parseFloat(getComputedStyle(bar).top) + 1);
}
addEventListener("scroll", stick, { passive: true });

addEventListener("hashchange", () => { kept.clear(); render(); scrollTo(0, 0); });
buildShell(() => {
  if (!getToken()) return unlockDialog();
  clearToken();
  start();
});
// ---------- Live votes ----------
// While the site is on screen it looks at the vote totals of the profile every minute, and only when those changed at the votes of all maps.
// Nothing of this is stored: that's what the collector does. Its files are loaded again every half hour.
const LIVE_EVERY = 60e3, RELOAD_EVERY = 30 * 60e3;
let quiet = false; // drawing the same page with new numbers, so nothing has to animate in
let drawnAt = Infinity; // when the page last animated in
let loadedAt = Date.now(), checkedAt = 0, wait = LIVE_EVERY, checking = false, outdated = false;

function receive(data) {
  data.collectedAt = data.totals[Object.keys(data.totals).sort().at(-1)]?.at;
  loadedAt = Date.now();
  prepare(data);
}

// Returns whether there was anything new.
async function checkVotes() {
  const target = db, day = today();
  const profile = await getProfile();
  const mine = Object.values(target.maps).filter((m) => !m.removed).map((m) => m.id);
  const known = target.totals[Object.keys(target.totals).sort().at(-1)];
  if (target.totals[day] && known.up === profile.totalUpvotes && known.down === profile.totalDownvotes && known.maps === profile.totalMaps) return false;
  const others = allPacks().flatMap((pack) => pack.maps).filter((id) => !target.maps[id]);
  const found = await getVotes([...new Set([...mine, ...others])]);
  if (profile.totalMaps !== mine.length) found.push(...(await getNewestMaps()).filter(({ map }) => !target.maps[map.id]));
  if (db !== target) return false; // loaded again in the meantime
  const own = { ...target.daily[day] }, rest = { ...target.packDaily[day] };
  const isOther = new Set(others);
  for (const { map, votes } of found) {
    if (isOther.has(map.id)) { target.packMaps[map.id] ??= map; rest[map.id] = votes; continue; }
    target.maps[map.id] ??= map;
    target.maps[map.id].curatedAt = map.curatedAt;
    own[map.id] = votes;
  }
  target.daily[day] = own;
  target.packDaily[day] = rest;
  target.totals[day] = {
    at: new Date().toISOString(), up: profile.totalUpvotes, down: profile.totalDownvotes,
    score: +(profile.avgScore / 100).toFixed(4), maps: profile.totalMaps,
  };
  prepare(target);
  return true;
}

// Not while you're in the middle of something on the page.
const isBusy = () => Date.now() - drawnAt < 2500 || document.querySelector("dialog, details.menu[open], .drawer") || !document.getElementById("tip").hidden
  || document.activeElement?.matches("main input, main svg");
function redraw() {
  if (isBusy()) return;
  outdated = false;
  if (location.hash.startsWith("#/events")) return; // no votes there
  const y = scrollY;
  main.style.minHeight = `${main.offsetHeight}px`;
  quiet = true;
  try { render(); } finally { quiet = false; }
  scrollTo({ top: y, behavior: "instant" });
  requestAnimationFrame(() => requestAnimationFrame(() => { main.style.minHeight = ""; }));
}

async function tick() {
  if (document.hidden || !db) return;
  if (outdated) redraw();
  if (checking || Date.now() - checkedAt < wait) return;
  checking = true;
  checkedAt = Date.now();
  try {
    if (Date.now() - loadedAt > RELOAD_EVERY && !document.querySelector("dialog")) {
      const before = db, fresh = await load();
      if (db === before && !document.querySelector("dialog")) { receive(fresh); outdated = true; }
    }
    if (await checkVotes()) outdated = true;
    wait = LIVE_EVERY;
    setLive(true, `Checked at ${new Date().toLocaleTimeString("en-GB", { timeStyle: "short", timeZone: TIME_ZONE })}`);
  } catch (err) {
    wait = Math.min(wait * 2, 15 * 60e3); // leave BeatSaver alone when it has problems
    console.warn("Couldn't check for new votes", err);
    setLive(false, "BeatSaver couldn't be reached, trying again later");
  }
  checking = false;
  if (outdated) redraw();
}
setInterval(tick, 5000);
document.addEventListener("visibilitychange", tick);
start();
