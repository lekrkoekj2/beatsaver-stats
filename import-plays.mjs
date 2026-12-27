// Estimates the plays of the days before collect-plays.mjs started counting. Meant to run once by hand, it takes about half an hour:
//   deno run -A import-plays.mjs <folder outside this repository>
// That folder keeps what was read so far, so it can continue after an interruption. It contains player ids: don't commit it.
//
// Both sites only keep a player's latest score, so each score counts on the day it was last set.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { addDays, get, localDate, read, sleep, startOf, write } from "./lib.mjs";

const folder = process.argv[2];
if (!folder) throw new Error("Give a folder for the scores that were read");
const LEVELS = { Easy: 1, Normal: 3, Hard: 5, Expert: 7, ExpertPlus: 9 };

const counted = [...new Set(["2026-12", localDate(Date.now()).slice(0, 7)])].flatMap((month) => Object.keys(read(`plays/${month}.json`, {}))).sort();
const end = addDays(counted[0], 1); // the first exactly counted day
const before = startOf(end);

function paced(ms) {
  let next = 0;
  return async () => {
    const time = Math.max(Date.now(), next);
    next = time + ms;
    await sleep(time - Date.now());
  };
}
const ssPace = paced(190), blPace = paced(260); // the same calm pace as every day

async function fromScoreSaber(hash, [mode, level]) {
  const page = (n) => get(`https://scoresaber.com/api/leaderboard/by-hash/${hash}/scores?difficulty=${LEVELS[level]}&gameMode=Solo${mode}&page=${n}`, { missing: true, before: ssPace });
  const first = await page(1);
  if (!first) return [];
  const pages = Math.ceil(first.metadata.total / first.metadata.itemsPerPage);
  const rest = await Promise.all(Array.from({ length: Math.max(0, pages - 1) }, (_, i) => page(i + 2)));
  return [first, ...rest].flatMap((p) => p?.scores ?? []).map((s) => [String(s.leaderboardPlayerInfo.id), s.leaderboardPlayerInfo.name, Date.parse(s.timeSet)]);
}
async function fromBeatLeader(id) {
  const scores = [];
  for (let page = 1; id && page <= 500; page++) {
    const board = await get(`https://api.beatleader.com/leaderboard/${id}?page=${page}&count=100&sortBy=date&order=asc`, { missing: true, before: blPace });
    const some = board?.scores ?? [];
    scores.push(...some.map((s) => [String(s.playerId), s.player?.name ?? "", s.timepost * 1000]));
    if (some.length < 100) break;
  }
  return scores;
}

// One play per player: someone on both sites counts on the earliest of the two dates, as that's the closest to their first play.
// Returns [{ time, site }], with site "both", "bl" or "ss".
export function merge(ss, bl) {
  const plays = new Map(bl.map(([id, , time]) => [id, { time, site: "bl" }]));
  const byName = Map.groupBy(bl, ([, name]) => name);
  const seen = new Set();
  for (const [id, name, time] of ss) {
    if (seen.has(id)) continue; // pages can shift while reading
    seen.add(id);
    // Some players have another id on each site: the same name at the same time is the same person.
    const same = plays.has(id) ? id : byName.get(name)?.find((s) => Math.abs(s[2] - time) < 10 * 60e3)?.[0];
    const other = plays.get(same);
    plays.set(same ?? id, other ? { time: Math.min(time, other.time), site: "both" } : { time, site: "ss" });
  }
  return [...plays.values()];
}

const boards = Object.entries(read("play-boards.json", {})).flatMap(([map, { hash, boards }]) =>
  Object.entries(boards).map(([key, b]) => ({ map, hash, key, ...b, file: `${folder}/${map}-${key.replace(" ", "-")}.json` })));
const queue = [...boards].sort((a, b) => b.ss - a.ss);
let done = 0, said = 0;
await Promise.all(Array.from({ length: 6 }, async () => {
  for (let board; (board = queue.shift());) {
    if (!existsSync(board.file)) {
      const [ss, bl] = await Promise.all([board.ss ? fromScoreSaber(board.hash, board.key.split(" ")) : [], fromBeatLeader(board.id)]);
      writeFileSync(board.file, JSON.stringify({ hash: board.hash, ss, bl }));
    }
    done += board.ss + board.bl;
    if (Date.now() - said > 60e3) { said = Date.now(); console.log(`${new Date().toISOString().slice(11, 19)} ${boards.length - queue.length} of ${boards.length} leaderboards, ${done} scores`); }
  }
}));

const perMap = {};
let total = 0;
for (const { map, file } of boards) {
  const { ss, bl } = JSON.parse(readFileSync(file, "utf8"));
  const days = perMap[map] ??= new Map();
  for (const { time, site } of merge(ss, bl)) {
    if (!(time < before)) continue;
    const day = localDate(time);
    if (!days.has(day)) days.set(day, { all: 0, both: 0, bl: 0, ss: 0 });
    days.get(day).all++;
    days.get(day)[site]++;
    total++;
  }
}
// Per map: the first day, and the plays of that day and every day after it. Also how many of those were on both sites or only on ScoreSaber.
const out = {};
for (const [map, days] of Object.entries(perMap)) {
  const from = [...days.keys()].sort()[0];
  if (!from) continue;
  const last = [...days.keys()].sort().at(-1);
  const list = (key) => Array.from({ length: Math.round((Date.parse(last) - Date.parse(from)) / 864e5) + 1 }, (_, i) => days.get(addDays(from, i))?.[key] ?? 0);
  out[map] = { from, plays: list("all"), both: list("both"), onlySs: list("ss") };
}
write("plays-estimated.json", out);
console.log(`Estimated ${total} plays of ${Object.keys(out).length} maps, before ${end}`);
