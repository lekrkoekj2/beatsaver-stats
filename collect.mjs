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

async function get(path, api = API) {
  for (let attempt = 1; ; attempt++) {
    try {
      const res = await fetch(api + path, {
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

// BeatSaver doesn't say when a map got ranked, BeatLeader does. Nice to have, so it never fails the run.
async function getRankedDate(hash) {
  try {
    const { leaderboards } = await get(`/leaderboards/hash/${hash}`, "https://api.beatleader.com");
    const times = leaderboards.map((l) => l.difficulty?.rankedTime).filter((t) => t > 0);
    return times.length ? new Date(Math.min(...times) * 1000).toISOString() : null;
  } catch (err) {
    console.warn(`No ranked date: ${err.message}`);
    return null;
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

async function getMapsById(ids) {
  const maps = [];
  for (let i = 0; i < ids.length; i += 50) maps.push(...Object.values(await get(`/maps/ids/${ids.slice(i, i + 50).join(",")}`)));
  return maps.filter(Boolean);
}

async function getPlaylists() {
  const lists = [];
  for (let page = 0; page < 50; page++) {
    const { docs } = await get(`/playlists/user/${USER_ID}/${page}`);
    if (!Array.isArray(docs)) throw new Error("Unexpected response for the playlists");
    if (docs.length === 0) return lists.filter((p) => p.type === "Public");
    lists.push(...docs);
  }
  throw new Error("The playlists never ended");
}

async function getPlaylistMaps(id) {
  const maps = [];
  for (let page = 0; page < 50; page++) {
    const { playlist, maps: some } = await get(`/playlists/id/${id}/${page}`);
    maps.push(...some.sort((a, b) => a.order - b.order).map((m) => m.map));
    if (some.length === 0 || maps.length >= playlist.stats.totalMaps) break;
  }
  return maps;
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

const clean = (text) => String(text ?? "").replace(/\s+/g, " ").trim();
const person = ({ id, name }) => ({ id, name });
async function describe(map, before) {
  const latest = map.versions.find((v) => v.state === "Published") ?? map.versions[0];
  const current = {
    id: map.id,
    name: map.name,
    song: clean(map.metadata.songName),
    sub: clean(map.metadata.songSubName),
    artist: clean(map.metadata.songAuthorName),
    mappers: map.collaborators || !before?.mappers ? [map.uploader, ...(map.collaborators ?? [])].map(person) : before.mappers,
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
  current.blRankedAt = current.blRanked ? before?.blRankedAt ?? await getRankedDate(current.hash) : null;
  return current;
}
const numbers = ({ stats }) => [stats.upvotes, stats.downvotes, stats.score, stats.reviews ?? 0];

// The map list leaves out who else worked on a map. Nice to have, so it never fails the run.
try {
  for (const map of await getMapsById([...fetched.keys()])) if (fetched.has(map.id)) fetched.get(map.id).collaborators = map.collaborators ?? [];
} catch (err) {
  console.log(`::warning::The mappers couldn't be updated: ${err.message}`);
}

const snapshot = {};
for (const map of fetched.values()) {
  const before = known[map.id];
  const current = await describe(map, before);
  if (before) {
    const became = (key) => current[key] && !before[key];
    if (became("ssQualified")) log("ranking", map, "Qualified on ScoreSaber");
    if (became("ssRanked")) log("ranking", map, "Ranked on ScoreSaber");
    if (became("blQualified")) log("ranking", map, "Qualified on BeatLeader");
    if (became("blRanked")) log("ranking", map, "Ranked on BeatLeader");
    if (before.hash !== current.hash) log("update", map, "New version published");
  }
  known[map.id] = current;
  snapshot[map.id] = numbers(map);
}
if (complete) {
  for (const map of Object.values(known)) {
    if (!fetched.has(map.id) && !map.removed) {
      map.removed = true;
      log("update", map, "Removed from BeatSaver");
    }
  }
}

// Packs are the profile's curated playlists, those with a "Pack release" event, and packs planned on the site. They also contain maps by others,
// which are kept apart from the profile's own maps. A problem here never loses the snapshot of the profile.
const packs = read("packs.json", {});
const packMaps = read("pack-maps.json", {});
const packSnapshot = {};
try {
  const planned = read("planned-packs.json", []);
  const released = new Set([...read("events.json", []).filter((e) => e.type === "pack").map((e) => e.packId), ...planned.map((p) => p.playlistId)]);
  const track = async (map) => {
    if (fetched.has(map.id) || packSnapshot[map.id]) return;
    map.collaborators ??= [];
    packMaps[map.id] = await describe(map, packMaps[map.id]);
    packSnapshot[map.id] = numbers(map);
  };
  const playlists = await getPlaylists();
  for (const list of playlists) {
    const id = String(list.playlistId);
    const isPack = !!list.curatedAt || released.has(id);
    const content = isPack ? await getPlaylistMaps(id) : [];
    for (const map of content) await track(map);
    packs[id] = {
      id, name: clean(list.name), cover: list.playlistImage512 ?? list.playlistImage ?? null,
      created: list.createdAt, curatedAt: list.curatedAt ?? null, maps: content.map((m) => m.id),
    };
  }
  // Until its playlist is public, a planned pack has its own list of maps.
  const waiting = planned.filter((p) => !playlists.some((list) => String(list.playlistId) === p.playlistId));
  for (const map of await getMapsById([...new Set(waiting.flatMap((p) => p.maps))].filter((id) => !fetched.has(id)))) await track(map);
} catch (err) {
  console.log(`::warning::The packs couldn't be updated: ${err.message}`);
}

const totals = read("totals.json", {});
totals[day] = {
  at: now.toISOString(),
  up: profile.totalUpvotes,
  down: profile.totalDownvotes,
  score: +(profile.avgScore / 100).toFixed(4),
  maps: profile.totalMaps,
};

const month = day.slice(0, 7);
const addDay = (folder, value) => {
  mkdirSync(new URL(`${folder}/`, root), { recursive: true });
  const file = `${folder}/${month}.json`;
  const days = read(file, {});
  write(file, Object.keys(value).length ? { ...days, [day]: value } : days);
};
addDay("daily", snapshot);
addDay("pack-daily", packSnapshot);
write("packs.json", packs);
write("pack-maps.json", packMaps);
write("maps.json", known);
write("auto-events.json", autoEvents);
write("totals.json", totals);
for (const name of ["events.json", "planned-packs.json"]) if (!existsSync(new URL(name, root))) write(name, []);

console.log(`${day}: ${profile.totalUpvotes} up, ${profile.totalDownvotes} down, ${fetched.size} maps, ${Object.keys(packSnapshot).length} by others in packs`);
