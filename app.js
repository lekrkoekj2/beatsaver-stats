import { chart, hideTip } from "./chart.js";
import { REPO, TIME_ZONE } from "./config.js";
import { h } from "./dom.js";
import { clearToken, getToken, load, unlock, updateEvents } from "./store.js";

const main = document.getElementById("main");
const header = document.querySelector("header");
const lock = document.getElementById("lock");

const TYPES = {
  upload: { icon: "🎵", label: "Upload", auto: true },
  award: { icon: "🏆", label: "Award or nomination" },
  ranking: { icon: "⭐", label: "Ranking" },
  feature: { icon: "📣", label: "Feature (Map of the Week, …)" },
  curated: { icon: "✅", label: "Curated", auto: true },
  update: { icon: "🔧", label: "Map updated", auto: true },
  other: { icon: "📌", label: "Something else" },
};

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
let db; // what load() returns, plus: dates, events, trackedDates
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

function mapRows(id) {
  const snaps = [];
  for (const date of db.trackedDates) {
    const v = db.daily[date][id];
    if (!v) continue;
    const [up, down, score, reviews] = v;
    // A map that appeared after tracking began started from zero.
    const fresh = snaps.length === 0 && date !== db.trackedDates[0];
    snaps.push({ date, up, down, score, reviews, fresh });
  }
  return toRows(snaps);
}

function prepare(data) {
  db = data;
  db.trackedDates = Object.keys(db.daily).sort();
  series = toRows(Object.keys(db.totals).sort().map((date) => ({ date, ...db.totals[date] })));
  prepareEvents();
}

function prepareEvents() {
  const automatic = Object.values(db.maps).flatMap((map) => [
    { type: "upload", date: localDate(new Date(map.uploaded)), mapId: map.id, title: map.name },
    map.curatedAt && { type: "curated", date: localDate(new Date(map.curatedAt)), mapId: map.id, title: `Curated: ${map.name}` },
  ]).filter(Boolean);
  const changes = db.autoEvents.map((e) => ({ ...e, title: `${e.title}: ${db.maps[e.mapId]?.name ?? e.mapId}` }));
  db.allEvents = [...automatic, ...changes, ...db.events.map((e) => ({ ...e, manual: true }))]
    .map((e) => ({ ...e, icon: (TYPES[e.type] ?? TYPES.other).icon }))
    .sort((a, b) => b.date.localeCompare(a.date));
}

// Change per map between the last snapshot before `from` and the last one up to `to`.
function mapGains(from, to) {
  const dates = db.trackedDates;
  const end = dates.findLast((d) => d <= to);
  const start = dates.findLast((d) => d < from);
  if (!end || end < from) return null;
  const base = start ?? dates[0];
  const gains = new Map();
  for (const [id, now] of Object.entries(db.daily[end])) {
    const before = db.daily[base][id] ?? [0, 0];
    gains.set(id, { up: now[0] - before[0], down: now[1] - before[1] });
  }
  // Without a snapshot before the period, the numbers only cover part of it.
  return { gains, base, end, whole: !!start };
}

const latestOf = (id) => db.trackedDates.findLast((d) => db.daily[d][id]);

// ---------- Range and grouping, shared by all pages ----------
const view = {
  preset: localStorage.getItem("range") ?? "90",
  group: localStorage.getItem("group") ?? "auto",
  hidden: new Set(JSON.parse(localStorage.getItem("hiddenEvents") ?? '["curated","update"]')),
  from: null,
  to: null,
};

function range() {
  const last = today(), first = series[0]?.date ?? last;
  if (view.preset === "custom") return { from: view.from ?? first, to: view.to ?? last };
  return { from: view.preset === "all" ? first : addDays(last, 1 - Number(view.preset)), to: last };
}
const grouping = () => {
  if (view.group !== "auto") return view.group;
  const { from, to } = range();
  return daysBetween(from, to) > 100 ? "week" : "day";
};

function filters() {
  const { from, to } = range();
  const preset = (value, label) => h("button", {
    "aria-pressed": String(view.preset === value),
    onclick: () => {
      Object.assign(view, { preset: value, group: localStorage.getItem("group") ?? "auto" }); // also undoes zooming in
      localStorage.setItem("range", value);
      render();
    },
  }, label);
  const dateInput = (key, value) => h("input", {
    type: "date", value, min: series[0]?.date, max: today(), "aria-label": key === "from" ? "From" : "To",
    onchange: (e) => {
      if (!e.target.value) return;
      Object.assign(view, { from, to }, { [key]: e.target.value, preset: "custom" });
      if (view.from > view.to) [view.from, view.to] = [view.to, view.from];
      render();
    },
  });
  return h("div", { class: "filters" },
    h("div", { class: "segments", role: "group", "aria-label": "Period" },
      preset("30", "30 days"), preset("90", "90 days"), preset("365", "1 year"), preset("all", "All")),
    h("span", { class: "dates" }, dateInput("from", from), "to", dateInput("to", to)),
    h("label", {}, "Per ", h("select", {
      value: view.group,
      onchange: (e) => { view.group = e.target.value; localStorage.setItem("group", view.group); render(); },
    }, h("option", { value: "auto" }, `auto (${grouping()})`), h("option", { value: "day" }, "day"),
      h("option", { value: "week" }, "week"), h("option", { value: "month" }, "month"))),
    h("details", { class: "menu" }, h("summary", {}, "Event markers"),
      h("div", {}, Object.entries(TYPES).map(([type, t]) => h("label", {}, h("input", {
        type: "checkbox", checked: !view.hidden.has(type),
        onchange: (e) => {
          view.hidden[e.target.checked ? "delete" : "add"](type);
          localStorage.setItem("hiddenEvents", JSON.stringify([...view.hidden]));
          drawCharts?.();
        },
      }), ` ${t.icon} ${t.label}`)))));
}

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

function grouped(rows, mapId) {
  const { from, to } = range(), group = grouping();
  const events = db.allEvents.filter((e) => !view.hidden.has(e.type) && (!mapId || e.mapId === mapId));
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
      label: group === "day" ? long(g.start) : group === "week" ? `${short(g.start)} – ${medium(end)}`
        : fmtDate(g.start, { month: "long", year: "numeric" }),
      short: group === "month" || view.preset === "all" ? fmtDate(g.start, { month: "short", year: "2-digit" }) : short(g.start),
      events: events.filter((e) => e.date >= g.start && e.date <= end),
      onClick: group === "day" ? () => { location.hash = `#/day/${g.start}`; } : () => {
        Object.assign(view, { preset: "custom", group: "day", from: g.start, to: end < today() ? end : today() });
        render();
      },
    };
  });
}

function chartCards(rows, mapId) {
  const box = h("div", { class: "charts" });
  const draw = () => {
    const data = grouped(rows, mapId), per = grouping();
    const pick = (key, extra) => data.map((d) => ({ ...d, average: undefined, value: d[key], ...extra?.(d) }));
    const card = (title, hint, content, wide) => h("section", { class: wide ? "card wide" : "card" },
      h("h2", {}, title), hint && h("p", { class: "hint" }, hint), content);
    const hasAverage = data.some((d) => d.average != null);
    box.replaceChildren(
      card(`Upvotes gained per ${per}`,
        `${per === "day" ? "Click a day to see what happened" : `Click a ${per} to zoom in`}. ▼ marks events.${hasAverage ? " The dashed line is the 7-day average." : ""}`,
        chart(pick("dUp", (d) => ({ average: d.average })), {
          kind: "bar", color: "--up", format: hasAverage ? one : int, name: "Upvotes gained", averageName: hasAverage && "7-day average",
        }), true),
      card("Total upvotes", null, chart(pick("up"), { kind: "line", color: "--up", format: int, name: "Upvotes in total" })),
      card(mapId ? "Rating" : "Average rating", null,
        chart(pick("score"), { kind: "line", color: "--score", format: percent, name: "Rating", integers: false })),
      card(`Downvotes gained per ${per}`, null, chart(pick("dDown"), { kind: "bar", color: "--down", format: int, name: "Downvotes gained" })),
      card("Total downvotes", null, chart(pick("down"), { kind: "line", color: "--down", format: int, name: "Downvotes in total" })),
      h("details", { class: "card wide" }, h("summary", {}, "Show these numbers as a table"),
        table([
          { name: "Period", value: (d) => d.start, cell: (d) => d.label },
          { name: "Upvotes gained", value: (d) => d.dUp, cell: (d) => signed(d.dUp), num: true },
          { name: "Downvotes gained", value: (d) => d.dDown, cell: (d) => signed(d.dDown), num: true },
          { name: "Upvotes", value: (d) => d.up, cell: (d) => int(d.up), num: true },
          { name: "Downvotes", value: (d) => d.down, cell: (d) => int(d.down), num: true },
          { name: "Rating", value: (d) => d.score, cell: (d) => percent(d.score), num: true },
          { name: "Events", value: (d) => d.events.length, cell: (d) => d.events.map((e) => `${e.icon} ${e.title}`).join(", ") },
        ], data, { sort: 0 })),
    );
  };
  drawCharts = draw;
  draw();
  return box;
}

// ---------- Building blocks ----------
const tile = (label, value, detail) =>
  h("div", { class: "tile" }, h("div", { class: "label" }, label), h("div", { class: "value" }, value), detail && h("div", { class: "detail" }, detail));

// columns: [{ name, value (sorting), cell (display), num }]
function table(columns, rows, { sort = 0, descending = true } = {}) {
  const body = h("tbody"), headRow = h("tr");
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
const mapLink = (map) => h("a", { class: "maplink", href: `#/map/${map.id}` }, cover(map),
  h("span", {}, h("span", { class: "song" }, map.song), h("span", { class: "dim" }, map.artist)));

function eventItem(event, { withDate = true } = {}) {
  const map = db.maps[event.mapId];
  return h("li", {},
    h("span", { class: "icon", title: (TYPES[event.type] ?? TYPES.other).label }, event.icon),
    h("div", { class: "grow" },
      map ? h("a", { href: `#/map/${map.id}` }, event.title) : h("span", {}, event.title),
      event.note && h("div", { class: "dim" }, event.note)),
    withDate && h("a", { class: "dim date", href: `#/day/${event.date}` }, medium(event.date)),
    event.manual && getToken() && h("button", { class: "quiet", onclick: () => editEvent(event) }, "Edit"));
}

function editEvent(event, date = today()) {
  const isNew = !event;
  const e = event ?? { date, type: "award", title: "", mapId: null, note: "" };
  const field = (label, input) => h("label", { class: "field" }, label, input);
  const maps = Object.values(db.maps).sort((a, b) => b.uploaded.localeCompare(a.uploaded));
  const inputs = {
    title: h("input", { required: true, value: e.title, maxlength: 200, placeholder: "For example: Beasties nominees announced" }),
    date: h("input", { type: "date", required: true, value: e.date }),
    type: h("select", { value: e.type }, Object.entries(TYPES).filter(([, t]) => !t.auto).map(([k, t]) => h("option", { value: k }, `${t.icon} ${t.label}`))),
    mapId: h("select", { value: e.mapId ?? "" }, h("option", { value: "" }, "No specific map"), maps.map((m) => h("option", { value: m.id }, `${m.artist} – ${m.song}`))),
    note: h("textarea", { rows: 3, value: e.note ?? "" }),
  };
  const error = h("p", { class: "error", role: "alert" });
  let buttons = [];
  const save = async (change, message) => {
    buttons.forEach((b) => { b.disabled = true; });
    error.textContent = "";
    try {
      db.events = await updateEvents(change, message);
      prepareEvents();
      dialog.close();
      render();
    } catch (err) {
      error.textContent = err.message;
      buttons.forEach((b) => { b.disabled = false; });
    }
  };
  buttons.push(
    !isNew && h("button", {
      type: "button", class: "danger",
      onclick: () => confirm(`Delete "${e.title}"?`) && save((all) => all.filter((x) => x.id !== e.id), "Delete event"),
    }, "Delete"),
    h("button", { type: "button", onclick: () => dialog.close() }, "Cancel"),
    h("button", { type: "submit", class: "primary" }, "Save"),
  );
  buttons = buttons.filter(Boolean);
  const dialog = h("dialog", { onclose: () => dialog.remove() }, h("form", {
    onsubmit: (ev) => {
      ev.preventDefault();
      const next = {
        id: e.id ?? crypto.randomUUID(), date: inputs.date.value, type: inputs.type.value,
        mapId: inputs.mapId.value || null, title: inputs.title.value.trim(), note: inputs.note.value.trim(),
      };
      save((all) => [...all.filter((x) => x.id !== next.id), next], isNew ? "Add event" : "Edit event");
    },
  }, h("h2", {}, isNew ? "Add event" : "Edit event"),
    field("What happened", inputs.title), field("Date", inputs.date), field("Kind", inputs.type),
    field("Map", inputs.mapId), field("Note", inputs.note), error, h("div", { class: "actions" }, buttons)));
  document.body.append(dialog);
  dialog.showModal();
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
  const pace = average(full.slice(-90));
  const goal = (Math.floor(now.up / 10000) + 1) * 10000;
  const eta = pace > 0 ? Math.ceil((goal - now.up) / pace) : null;

  const { from, to } = range();
  const result = mapGains(from, to);
  const top = result ? [...result.gains].filter(([id, g]) => g.up > 0 && db.maps[id]).sort((a, b) => b[1].up - a[1].up).slice(0, 8) : [];
  const recent = db.allEvents.filter((e) => e.date >= from && e.date <= to && !view.hidden.has(e.type)).slice(0, 8);

  return [
    h("div", { class: "tiles" },
      tile("Upvotes", int(now.up), now.partial ? `${signed(now.dUp)} today so far` : `${signed(now.dUp)} on ${short(now.date)}`),
      tile("Downvotes", int(now.down), now.partial ? `${signed(now.dDown)} today so far` : `${signed(now.dDown)} on ${short(now.date)}`),
      tile("Average rating", percent(now.score), `${Object.values(db.maps).filter((m) => !m.removed).length} maps`),
      tile("Upvotes per day, last 7 days", one(week), `${one(before)} the 7 days before`),
      tile(`Until ${int(goal)} upvotes`, eta == null ? "–" : `${int(eta)} days`, eta == null ? null : `${medium(addDays(today(), eta))}, at ${one(pace)} per day (last 90 days)`)),
    filters(),
    chartCards(series),
    h("div", { class: "charts" },
      h("section", { class: "card" }, h("h2", {}, "Most upvoted maps in this period"),
        result && !result.whole && h("p", { class: "hint" }, `Counted from ${medium(result.base)}, when tracking per map began.`),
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
  const go = (d) => { location.hash = `#/day/${d}`; };
  const first = series[0].date;

  let perMap;
  if (!result) {
    perMap = h("p", { class: "empty" }, date < db.trackedDates[0]
      ? `Tracking per map began on ${medium(db.trackedDates[0])}. For earlier days only the totals are known.`
      : "There is no snapshot for this day.");
  } else {
    const rows = Object.entries(db.daily[date]).filter(([id]) => db.maps[id]).map(([id, v]) => ({
      map: db.maps[id], up: v[0], down: v[1], score: v[2], ...(result.whole && { dUp: result.gains.get(id).up, dDown: result.gains.get(id).down }),
    }));
    const box = h("div");
    const draw = (all) => {
      const shown = all ? rows : rows.filter((r) => r.dUp || r.dDown);
      box.replaceChildren(shown.length ? table([
        { name: "Map", value: (r) => r.map.song, cell: (r) => mapLink(r.map) },
        { name: "Upvotes gained", value: (r) => r.dUp, cell: (r) => signed(r.dUp), num: true },
        { name: "Downvotes gained", value: (r) => r.dDown, cell: (r) => signed(r.dDown), num: true },
        { name: "Upvotes", value: (r) => r.up, cell: (r) => int(r.up), num: true },
        { name: "Downvotes", value: (r) => r.down, cell: (r) => int(r.down), num: true },
        { name: "Rating", value: (r) => r.score, cell: (r) => percent(r.score), num: true },
      ], shown, { sort: result.whole ? 1 : 3 }) : h("p", { class: "empty" }, "No map gained or lost votes."));
    };
    draw(!result.whole);
    perMap = [
      result.whole
        ? h("label", { class: "hint" }, h("input", { type: "checkbox", onchange: (e) => draw(e.target.checked) }), " Also show maps without new votes")
        : h("p", { class: "hint" }, "This is the first day tracked per map, so there is nothing to compare it with yet."),
      box,
    ];
  }

  return [
    h("div", { class: "title" },
      h("h1", {}, long(date)),
      h("div", { class: "daynav" },
        h("button", { "aria-label": "Previous day", disabled: date <= first, onclick: () => go(addDays(date, -1)) }, "←"),
        h("input", { type: "date", value: date, min: first, max: today(), "aria-label": "Day", onchange: (e) => e.target.value && go(e.target.value) }),
        h("button", { "aria-label": "Next day", disabled: date >= today(), onclick: () => go(addDays(date, 1)) }, "→"))),
    row ? h("div", { class: "tiles" },
      tile("Upvotes gained", signed(row.dUp), row.partial ? "Still counting" : row.span > 1 ? `Covers ${row.span} days, a snapshot was missed` : null),
      tile("Downvotes gained", signed(row.dDown)),
      tile("Upvotes", int(row.up)), tile("Downvotes", int(row.down)), tile("Average rating", percent(row.score)))
      : h("p", { class: "empty" }, "There are no totals for this day."),
    h("section", { class: "card" }, h("div", { class: "title" }, h("h2", {}, "Events"),
      getToken() && h("button", { onclick: () => editEvent(null, date) }, "Add event")),
      events.length ? h("ul", { class: "list" }, events.map((e) => eventItem(e, { withDate: false }))) : h("p", { class: "empty" }, "Nothing noted for this day.")),
    h("section", { class: "card" }, h("h2", {}, "Per map"), perMap),
  ];
}

const statusOf = (m) => [
  m.removed && "Removed", m.ssRanked && "Ranked (ScoreSaber)", m.blRanked && "Ranked (BeatLeader)",
  !m.ssRanked && m.ssQualified && "Qualified (ScoreSaber)", !m.blRanked && m.blQualified && "Qualified (BeatLeader)", m.curatedAt && "Curated",
].filter(Boolean);

function mapsPage() {
  // Leave a period blank until there is a snapshot from before it.
  const gain = (days) => { const r = mapGains(addDays(today(), 1 - days), today()); return r?.whole ? r.gains : null; };
  const periods = [1, 7, 30].map(gain);
  const rows = Object.values(db.maps).filter((m) => latestOf(m.id)).map((map) => {
    const [up, down, score, reviews] = db.daily[latestOf(map.id)][map.id];
    return { map, up, down, score, reviews, gains: periods.map((g) => g?.get(map.id)?.up), date: localDate(new Date(map.uploaded)) };
  });
  const box = h("div");
  const draw = (query = "") => {
    const q = query.toLowerCase();
    box.replaceChildren(table([
      { name: "Map", value: (r) => r.map.song, cell: (r) => mapLink(r.map) },
      { name: "Uploaded", value: (r) => r.map.uploaded, cell: (r) => medium(r.date), num: true },
      { name: "Upvotes", value: (r) => r.up, cell: (r) => int(r.up), num: true },
      { name: "Downvotes", value: (r) => r.down, cell: (r) => int(r.down), num: true },
      { name: "Rating", value: (r) => r.score, cell: (r) => percent(r.score), num: true },
      { name: "Today", value: (r) => r.gains[0], cell: (r) => signed(r.gains[0]), num: true },
      { name: "7 days", value: (r) => r.gains[1], cell: (r) => signed(r.gains[1]), num: true },
      { name: "30 days", value: (r) => r.gains[2], cell: (r) => signed(r.gains[2]), num: true },
      { name: "Reviews", value: (r) => r.reviews, cell: (r) => int(r.reviews), num: true },
      { name: "Status", value: (r) => statusOf(r.map).join(", "), cell: (r) => statusOf(r.map).join(", ") },
    ], rows.filter((r) => `${r.map.name} ${r.map.artist} ${r.map.song}`.toLowerCase().includes(q)), { sort: 2 }));
  };
  draw();
  return [
    h("div", { class: "title" }, h("h1", {}, `${rows.length} maps`),
      h("input", { type: "search", placeholder: "Search maps", "aria-label": "Search maps", oninput: (e) => draw(e.target.value) })),
    !periods[2] && h("p", { class: "hint" }, `Tracking per map began on ${medium(db.trackedDates[0])}. Upvotes per period appear once there is a snapshot from before that period.`),
    h("section", { class: "card" }, box),
  ];
}

function mapPage(id) {
  const map = db.maps[id];
  const rows = map ? mapRows(id) : [];
  if (!rows.length) return notFound();
  const now = rows.at(-1);
  const events = db.allEvents.filter((e) => e.mapId === id);
  return [
    h("div", { class: "maphead" }, cover(map, 96), h("div", {}, h("h1", {}, map.name),
      h("p", { class: "dim" }, `Uploaded ${medium(localDate(new Date(map.uploaded)))}${statusOf(map).map((s) => ` · ${s}`).join("")}`),
      h("a", { href: `https://beatsaver.com/maps/${encodeURIComponent(id)}`, target: "_blank", rel: "noopener" }, "Open on BeatSaver"))),
    h("div", { class: "tiles" },
      tile("Upvotes", int(now.up), now.dUp == null ? null : `${signed(now.dUp)} ${now.partial ? "today so far" : `on ${short(now.date)}`}`),
      tile("Downvotes", int(now.down)), tile("Rating", percent(now.score)), tile("Reviews", int(now.reviews))),
    filters(),
    rows.length < 3 && h("p", { class: "hint" }, `Tracking this map began on ${medium(rows[0].date)}, the charts fill up from there.`),
    chartCards(rows, id),
    h("section", { class: "card" }, h("h2", {}, "Events"), h("ul", { class: "list" }, events.map((e) => eventItem(e)))),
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
    h("div", { class: "title" }, h("h1", {}, "Events"), getToken() && h("button", { class: "primary", onclick: () => editEvent() }, "Add event")),
    h("p", { class: "hint" }, `Uploads, curations, rankings and new versions are noticed automatically. ${getToken() ? "Add anything else yourself." : "Unlock editing to add others."}`),
    h("div", { class: "filters" }, h("label", {}, "Show ", h("select", {
      value: eventFilter, onchange: (e) => { eventFilter = e.target.value; draw(); },
    }, h("option", { value: "manual" }, "added by me"), h("option", { value: "all" }, "everything"),
      Object.entries(TYPES).map(([k, t]) => h("option", { value: k }, `${t.icon} ${t.label}`))))),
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
  const [, page = "", arg] = location.hash.split("/");
  const pages = { "": overview, day: () => dayPage(arg), maps: mapsPage, map: () => mapPage(arg), events: eventsPage };
  const last = series.at(-1);
  const age = (Date.now() - Date.parse(last.at)) / 36e5;
  main.replaceChildren(...[
    age > 12 && h("p", { class: "banner", role: "alert" }, `The last snapshot is ${int(age)} hours old. `,
      h("a", { href: `https://github.com/${REPO}/actions`, target: "_blank", rel: "noopener" }, "Check the collector on GitHub")),
    ...(pages[page] ?? notFound)().flat(),
    h("footer", { class: "dim" }, `Last snapshot ${new Date(last.at).toLocaleString("en-GB", { dateStyle: "medium", timeStyle: "short", timeZone: TIME_ZONE })}`),
  ].filter(Boolean));
  const tab = page === "map" ? "maps" : page;
  for (const a of document.querySelectorAll("nav a")) {
    if (a.hash.slice(2) === tab) a.setAttribute("aria-current", "page"); else a.removeAttribute("aria-current");
  }
}

async function start() {
  main.replaceChildren(h("p", { class: "empty" }, "Loading…"));
  try {
    prepare(await load());
    if (!series.length || !db.trackedDates.length) throw new Error("There are no snapshots in the repository yet.");
    header.hidden = false;
    lock.textContent = getToken() ? "Lock editing" : "Unlock editing";
    render();
  } catch (err) {
    db = null;
    console.error(err);
    main.replaceChildren(h("section", { class: "card login" }, h("h1", {}, "Couldn't load the stats"), h("p", {}, err.message), h("button", { onclick: start }, "Try again")));
  }
}

addEventListener("hashchange", () => { render(); scrollTo(0, 0); });
lock.addEventListener("click", () => {
  if (!getToken()) return unlockDialog();
  clearToken();
  start();
});
// Fetch new numbers when returning to a tab that has been open for a while.
let loadedAt = Date.now();
document.addEventListener("visibilitychange", async () => {
  if (document.hidden || !db || document.querySelector("dialog") || Date.now() - loadedAt < 30 * 60e3) return;
  loadedAt = Date.now();
  try { prepare(await load()); render(); } catch (err) { console.warn("Refresh failed", err); }
});
start();
