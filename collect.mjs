// Takes a snapshot of a BeatSaver profile and all its maps and stores it under data/.
// No dependencies: runs with `node collect.mjs` (or `deno run -A collect.mjs`).
// Safe to run as often as you like: each run overwrites the snapshot of the current day,
// so a day's final numbers are those of its last run.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";

const USER_ID = 4285738; // Lekrkoekj
const TIME_ZONE = "Europe/Amsterdam";
const GRACE_MS = 60 * 60 * 1000; // a run in the first hour after midnight still closes off the previous day
const API = "https://api.beatsaver.com";

const root = new URL("./data/", import.meta.url);
const read = (name, fallback) => {
  const url = new URL(name, root);
  return existsSync(url) ? JSON.parse(readFileSync(url, "utf8")) : fallback;
};
// One entry per line, so git diffs stay small and readable.
const write = (name, value) => {
  const isArray = Array.isArray(value);
  const lines = isArray
    ? value.map((v) => JSON.stringify(v))
    : Object.entries(value).map(([k, v]) => `${JSON.stringify(k)}: ${JSON.stringify(v)}`);
  const [open, close] = isArray ? "[]" : "{}";
  writeFileSync(new URL(name, root), `${open}\n${lines.join(",\n")}\n${close}\n`);
};

async function get(path) {
  for (let attempt = 1; ; attempt++) {
    try {
      const res = await fetch(API + path, {
        headers: { "User-Agent": "beatsaver-stats-tracker" },
        signal: AbortSignal.timeout(20_000),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return await res.json();
    } catch (err) {
      if (attempt === 5) throw new Error(`${path} failed after ${attempt} attempts: ${err.message}`);
      await new Promise((r) => setTimeout(r, 2 ** attempt * 1000));
    }
  }
}

async function getAllMaps() {
  const maps = new Map();
  for (let page = 0; page < 200; page++) {
    const { docs } = await get(`/maps/uploader/${USER_ID}/${page}`);
    if (!Array.isArray(docs)) throw new Error("Unexpected response for the map list");
    if (docs.length === 0) return maps;
    for (const map of docs) maps.set(map.id, map);
  }
  throw new Error("The map list never ended");
}

const now = new Date();
const day = new Intl.DateTimeFormat("sv-SE", { timeZone: TIME_ZONE }).format(new Date(now.getTime() - GRACE_MS));

const profile = (await get(`/users/id/${USER_ID}`)).stats;
let fetched = await getAllMaps();
if (fetched.size !== profile.totalMaps) fetched = await getAllMaps(); // an upload may have shifted the pages
const complete = fetched.size === profile.totalMaps;

const known = read("maps.json", {});
const active = Object.values(known).filter((m) => !m.removed).length;

// Refuse to store nonsense: a failed run is visible, silently wrong data is not.
if (![profile.totalUpvotes, profile.totalDownvotes, profile.avgScore].every(Number.isFinite)) {
  throw new Error("The profile is missing its vote totals");
}
if (fetched.size === 0 || fetched.size < active * 0.8) {
  throw new Error(`Got only ${fetched.size} maps while ${active} are known, not saving this`);
}
if (!complete) console.warn(`Profile says ${profile.totalMaps} maps, the list has ${fetched.size}`);

const autoEvents = read("auto-events.json", []);
const log = (type, map, title) => autoEvents.push({ date: day, type, mapId: map.id, title });

const snapshot = {};
for (const map of fetched.values()) {
  const latest = map.versions.find((v) => v.state === "Published") ?? map.versions[0];
  const before = known[map.id];
  const current = {
    id: map.id,
    name: map.name,
    song: [map.metadata.songName, map.metadata.songSubName].filter(Boolean).join(" "),
    artist: map.metadata.songAuthorName,
    uploaded: map.uploaded,
    curatedAt: map.curatedAt ?? null,
    cover: latest?.coverURL ?? before?.cover ?? null,
    hash: latest?.hash ?? before?.hash ?? null,
    tags: map.tags ?? [],
    ssRanked: !!map.ranked,
    ssQualified: !!map.qualified,
    blRanked: !!map.blRanked,
    blQualified: !!map.blQualified,
  };
  if (before) {
    const became = (key) => current[key] && !before[key];
    if (became("ssQualified")) log("ranking", map, "Qualified on ScoreSaber");
    if (became("ssRanked")) log("ranking", map, "Ranked on ScoreSaber");
    if (became("blQualified")) log("ranking", map, "Qualified on BeatLeader");
    if (became("blRanked")) log("ranking", map, "Ranked on BeatLeader");
    if (before.hash !== current.hash) log("update", map, "New version published");
  }
  known[map.id] = current;
  const { upvotes, downvotes, score, reviews } = map.stats;
  snapshot[map.id] = [upvotes, downvotes, score, reviews ?? 0];
}
if (complete) {
  for (const map of Object.values(known)) {
    if (!fetched.has(map.id) && !map.removed) {
      map.removed = true;
      log("update", map, "Removed from BeatSaver");
    }
  }
}

const totals = read("totals.json", {});
totals[day] = {
  at: now.toISOString(),
  up: profile.totalUpvotes,
  down: profile.totalDownvotes,
  score: +(profile.avgScore / 100).toFixed(4),
  maps: profile.totalMaps,
};

mkdirSync(new URL("daily/", root), { recursive: true });
const monthFile = `daily/${day.slice(0, 7)}.json`;
write(monthFile, { ...read(monthFile, {}), [day]: snapshot });
write("maps.json", known);
write("auto-events.json", autoEvents);
write("totals.json", totals);
if (!existsSync(new URL("events.json", root))) write("events.json", []);

console.log(`${day}: ${profile.totalUpvotes} up, ${profile.totalDownvotes} down, ${fetched.size} maps`);
