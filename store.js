// Reads the data files next to the site, and saves events through the GitHub API.
import { BRANCH, REPO } from "./config.js";

const local = location.hostname === "localhost";
const eventsUrl = `${local ? "/api" : "https://api.github.com"}/repos/${REPO}/contents/data/events.json`;
const TOKEN_KEY = "beatsaver-stats-token";

export const getToken = () => localStorage.getItem(TOKEN_KEY);
export const clearToken = () => localStorage.removeItem(TOKEN_KEY);

async function read(name) {
  const res = await fetch(`data/${name}.json`, { cache: "no-cache" });
  if (!res.ok) throw new Error(`Couldn't load ${name} (${res.status}).`);
  return res.json();
}

async function callEvents(token, options = {}, query = "") {
  const res = await fetch(eventsUrl + query, {
    cache: "no-store",
    ...options,
    headers: { Authorization: `Bearer ${token}`, Accept: "application/vnd.github+json", "X-GitHub-Api-Version": "2022-11-28" },
  });
  if (res.status === 401) throw new Error("GitHub doesn't accept this token. It may be mistyped or expired.");
  if (res.status === 403 || res.status === 404) {
    throw new Error("This token isn't allowed to save events. It needs read and write access to Contents of this repository.");
  }
  return res;
}
async function ok(res) {
  if (!res.ok) throw new Error(`GitHub answered with an error (${res.status}).`);
  return res;
}

const decode = (b64) => new TextDecoder().decode(Uint8Array.from(atob(b64.replace(/\s/g, "")), (c) => c.charCodeAt(0)));
const encode = (text) => btoa(Array.from(new TextEncoder().encode(text), (b) => String.fromCharCode(b)).join(""));

async function newestEvents(token) {
  const file = await (await ok(await callEvents(token, {}, `?ref=${BRANCH}`))).json();
  return { sha: file.sha, events: JSON.parse(decode(file.content)) };
}

// Checks the token before keeping it.
export async function unlock(token) {
  await newestEvents(token);
  localStorage.setItem(TOKEN_KEY, token);
}

export async function load() {
  const [totals, maps, autoEvents, published] = await Promise.all(["totals", "maps", "auto-events", "events"].map(read));
  // Days with a map count come from the collector, which also stores every map in a file per month.
  const months = [...new Set(Object.keys(totals).filter((d) => totals[d].maps != null).map((d) => d.slice(0, 7)))].sort();
  const daily = Object.assign({}, ...await Promise.all(months.map((m) => read(`daily/${m}`))));
  let events = published;
  if (getToken()) {
    // The published site lags a minute or so behind a saved event, so ask GitHub directly.
    try { ({ events } = await newestEvents(getToken())); } catch (err) { console.warn("Using the published events", err); }
  }
  return { totals, maps, daily, autoEvents, events };
}

// Applies `change` to the newest version of the manual events, so edits from another device are kept.
export async function updateEvents(change, message) {
  const token = getToken();
  for (let attempt = 1; ; attempt++) {
    const file = await newestEvents(token);
    const events = change(file.events).sort((a, b) => a.date.localeCompare(b.date));
    const content = encode(`[\n${events.map((e) => JSON.stringify(e)).join(",\n")}\n]\n`);
    const res = await callEvents(token, {
      method: "PUT",
      body: JSON.stringify({ message, content, sha: file.sha, branch: BRANCH }),
    });
    if (res.ok) return events;
    if (![409, 422].includes(res.status) || attempt === 4) await ok(res);
  }
}
