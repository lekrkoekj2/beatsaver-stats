// What both collectors share: the files in data/, requests and dates.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";

export const TIME_ZONE = "Europe/Amsterdam";
const root = new URL("./data/", import.meta.url);

export const has = (name) => existsSync(new URL(name, root));
export const read = (name, fallback) => (has(name) ? JSON.parse(readFileSync(new URL(name, root), "utf8")) : fallback);
// One entry per line, so git diffs stay small and readable.
export function write(name, value) {
  const isArray = Array.isArray(value);
  const lines = isArray
    ? value.map((v) => JSON.stringify(v))
    : Object.entries(value).map(([k, v]) => `${JSON.stringify(k)}: ${JSON.stringify(v)}`);
  const [open, close] = isArray ? "[]" : "{}";
  const url = new URL(name, root);
  mkdirSync(new URL("./", url), { recursive: true });
  writeFileSync(url, `${open}\n${lines.join(",\n")}\n${close}\n`);
}

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
// Tries a few times. With `missing`, a 404 is an answer too: null.
export async function get(url, { missing = false, before } = {}) {
  for (let attempt = 1; ; attempt++) {
    try {
      await before?.();
      const res = await fetch(url, { headers: { "User-Agent": "beatsaver-stats-tracker" }, signal: AbortSignal.timeout(20_000) });
      if (missing && res.status === 404) return null;
      if (res.status === 429) await sleep(10_000);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return await res.json();
    } catch (err) {
      if (attempt === 5 || err.message === "HTTP 400") throw new Error(`${url} failed after ${attempt} attempts: ${err.message}`);
      await sleep(2 ** attempt * 1000);
    }
  }
}

export const localDate = (time) => new Intl.DateTimeFormat("sv-SE", { timeZone: TIME_ZONE }).format(time);
export const addDays = (date, n) => new Date(Date.parse(date) + n * 864e5).toISOString().slice(0, 10);
// When a day starts, in milliseconds. Midnight there is one or two hours before midnight UTC.
export const startOf = (date) => [2, 1].map((hours) => Date.parse(date) - hours * 36e5).find((time) => localDate(time) === date && localDate(time - 1) !== date);
