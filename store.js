// Reads the data files next to the site, and saves events through the GitHub API.
import { BRANCH, PROFILE, REPO } from "./config.js";

const local = location.hostname === "localhost";
const fileUrl = (name) => `${local ? "/api" : "https://api.github.com"}/repos/${REPO}/contents/data/${name}.json`;
const TOKEN_KEY = "beatsaver-stats-token";

export const getToken = () => localStorage.getItem(TOKEN_KEY);
export const clearToken = () => localStorage.removeItem(TOKEN_KEY);

async function read(name) {
  const res = await fetch(`data/${name}.json`, { cache: "no-cache" });
  if (!res.ok) throw new Error(`Couldn't load ${name} (${res.status}).`);
  return res.json();
}

async function call(name, token, options = {}, query = "") {
  const res = await fetch(fileUrl(name) + query, {
    cache: "no-store",
    ...options,
    headers: { Authorization: `Bearer ${token}`, Accept: "application/vnd.github+json", "X-GitHub-Api-Version": "2022-11-28" },
  });
  if (res.status === 401) throw new Error("GitHub doesn't accept this token. It may be mistyped or expired.");
  if (res.status === 403) throw new Error("This token isn't allowed to save. It needs read and write access to Contents of this repository.");
  return res;
}
async function ok(res) {
  if (res.status === 404) throw new Error("GitHub can't find the stats with this token. It needs read and write access to Contents of this repository.");
  if (!res.ok) throw new Error(`GitHub answered with an error (${res.status}).`);
  return res;
}

const decode = (b64) => new TextDecoder().decode(Uint8Array.from(atob(b64.replace(/\s/g, "")), (c) => c.charCodeAt(0)));
const encode = (text) => btoa(Array.from(new TextEncoder().encode(text), (b) => String.fromCharCode(b)).join(""));

async function newest(name, token) {
  const res = await call(name, token, {}, `?ref=${BRANCH}`);
  if (res.status === 404 && name !== "events") {
    await newest("events", token); // throws if the token is the problem
    return { list: [] }; // the file isn't there yet, saving creates it
  }
  const file = await (await ok(res)).json();
  return { sha: file.sha, list: JSON.parse(decode(file.content)) };
}

// Checks the token before keeping it.
export async function unlock(token) {
  await newest("events", token);
  localStorage.setItem(TOKEN_KEY, token);
}

export async function load() {
  const [totals, maps, autoEvents, publishedEvents, playlists, packMaps, publishedPlans] =
    await Promise.all(["totals", "maps", "auto-events", "events", "packs", "pack-maps", "planned-packs"].map(read));
  // Days with a map count come from the collector, which also stores every map in a file per month.
  const months = [...new Set(Object.keys(totals).filter((d) => totals[d].maps != null).map((d) => d.slice(0, 7)))].sort();
  const readDays = async (folder) => Object.assign({}, ...await Promise.all(months.map((m) => read(`${folder}/${m}`))));
  // Plays are counted after a day is over, so the newest month may not have any yet.
  const optional = (name) => read(name).catch(() => ({}));
  const [daily, packDaily, boards, estimated, ...playMonths] = await Promise.all([readDays("daily"), readDays("pack-daily"), optional("play-boards"), optional("plays-estimated"), ...months.map((m) => optional(`plays/${m}`))]);
  let events = publishedEvents, plans = publishedPlans;
  if (getToken()) {
    // The published site lags a minute or so behind something you saved, so ask GitHub directly.
    try {
      [events, plans] = (await Promise.all(["events", "planned-packs"].map((name) => newest(name, getToken())))).map((file) => file.list);
    } catch (err) { console.warn("Using the published events", err); }
  }
  // Maps that were just added to a planned pack aren't in the collector's files yet, so get their names from BeatSaver.
  const waiting = [...new Set(plans.flatMap((plan) => plan.maps))].filter((id) => !maps[id] && !packMaps[id]);
  try {
    for (let i = 0; i < waiting.length; i += 50) for (const map of await lookUp(waiting.slice(i, i + 50))) packMaps[map.id] = map;
  } catch (err) { console.warn("Couldn't look up new maps", err); }
  return { totals, maps, daily, autoEvents, events, playlists, plans, packMaps, packDaily, boards, estimated, plays: Object.assign({}, ...playMonths) };
}

// Applies `change` to the newest version of a list, so edits from another device are kept.
async function update(name, change, message) {
  const token = getToken();
  for (let attempt = 1; ; attempt++) {
    const file = await newest(name, token);
    const list = change(file.list);
    const content = encode(`[\n${list.map((e) => JSON.stringify(e)).join(",\n")}\n]\n`);
    const res = await call(name, token, {
      method: "PUT",
      body: JSON.stringify({ message, content, sha: file.sha, branch: BRANCH }),
    });
    if (res.ok) return list;
    if (![409, 422].includes(res.status) || attempt === 4) await ok(res);
  }
}
export const updateEvents = (change, message) => update("events", (all) => change(all).sort((a, b) => a.date.localeCompare(b.date)), message);
export const updatePlans = (change, message) => update("planned-packs", change, message);

async function beatSaver(path) {
  const res = await fetch(`https://api.beatsaver.com${path}`);
  if (!res.ok) throw new Error(`BeatSaver answered with an error (${res.status}).`);
  return res.json();
}
const fromBeatSaver = (map) => ({
  id: map.id, name: map.name, song: map.metadata.songName.trim(), sub: map.metadata.songSubName.trim(), artist: map.metadata.songAuthorName.trim(),
  mappers: [map.uploader, ...(map.collaborators ?? [])].map(({ id, name }) => ({ id, name })),
  uploaded: map.uploaded, curatedAt: map.curatedAt ?? null, cover: map.versions.find((v) => v.state === "Published")?.coverURL ?? null,
});

// For live votes: one small request to see if anything changed, and the votes themselves when it did.
export const getProfile = async () => (await beatSaver(`/users/id/${PROFILE.id}`)).stats;
const withVotes = (map) => ({
  map: { ...fromBeatSaver(map), diffs: [], tags: map.tags ?? [], ssRanked: !!map.ranked, blRanked: !!map.blRanked },
  votes: [map.stats.upvotes, map.stats.downvotes, map.stats.score, map.stats.reviews ?? 0],
});
export async function getVotes(ids) {
  const parts = [];
  for (let i = 0; i < ids.length; i += 50) parts.push(...Object.values(await beatSaver(`/maps/ids/${ids.slice(i, i + 50).join(",")}`)));
  return parts.filter(Boolean).map(withVotes);
}
export const getNewestMaps = async () => (await beatSaver(`/maps/uploader/${PROFILE.id}/0`)).docs.map(withVotes);

// Looks up maps that the collector doesn't know yet. Maps that aren't published are left out.
export const lookUp = async (ids) => Object.values(await beatSaver(`/maps/ids/${ids.join(",")}`)).filter(Boolean).map(fromBeatSaver);
export const searchMaps = async (text) => (await beatSaver(`/search/text/0?sortOrder=Relevance&q=${encodeURIComponent(text)}`)).docs.map(fromBeatSaver);
