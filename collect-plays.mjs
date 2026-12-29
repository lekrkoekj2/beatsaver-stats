// Counts the new and improved scores on ScoreSaber and BeatLeader, once a day after midnight (see README.md).
// A day that's stored never changes. If this fails nothing is stored, and a later run tries again: at most 3 times a day.
import { countPlays } from "./count-plays.mjs";
import { addDays, get, localDate, read, sleep, startOf, write } from "./lib.mjs";

const SCORESABER = "https://scoresaber.com/api", BEATLEADER = "https://api.beatleader.com";
const LEVELS = { Easy: 1, Normal: 3, Hard: 5, Expert: 7, ExpertPlus: 9 };

const now = Date.now();
const day = addDays(localDate(now), -1);
const fileOf = (date) => `plays/${date.slice(0, 7)}.json`;
const stored = { ...read(fileOf(addDays(`${day.slice(0, 7)}-01`, -1)), {}), ...read(fileOf(day), {}) };
const lastDay = Object.keys(stored).sort().at(-1);
if (lastDay >= day) {
  console.log(`The plays of ${day} are already stored`);
  process.exit(0);
}

// Every try takes about a thousand requests, so spread them over the day: hours to wait after the first and second one.
const WAIT = [2, 9];
const failed = read("plays-failed.json", {});
const tries = failed.day === day ? failed.tries : 0;
if (tries > WAIT.length || (tries && now - Date.parse(failed.at) < WAIT[tries - 1] * 36e5)) {
  console.log(`::warning::The plays of ${day} failed ${tries} time(s), ${tries > WAIT.length ? "not trying again today" : "waiting before the next try"}`);
  process.exit(0);
}
const from = startOf(lastDay ? addDays(lastDay, 1) : day), to = startOf(addDays(day, 1));

// Stays well below the limits: ScoreSaber allows 400 requests per minute, BeatLeader 50 per 10 seconds.
let requests = 0;
function paced(ms) {
  let next = 0;
  return async () => {
    requests++;
    const time = Math.max(Date.now(), next);
    next = time + ms;
    await sleep(time - Date.now());
  };
}
const ssPace = paced(200), blPace = paced(260);
const ss = (path) => get(SCORESABER + path, { missing: true, before: ssPace });
const bl = (path) => get(BEATLEADER + path, { missing: true, before: blPace });

const latest = Object.values(read(`pack-daily/${localDate(now - 36e5).slice(0, 7)}.json`, {})).at(-1) ?? {};
const packMaps = read("pack-maps.json", {});
const maps = [...Object.values(read("maps.json", {})).filter((m) => !m.removed), ...Object.keys(latest).map((id) => packMaps[id])].filter((m) => m?.hash && m.diffs);
const boards = read("play-boards.json", {}); // the totals of the last time
const lastRun = Math.max(0, ...Object.values(boards).map((b) => Date.parse(b.at)));

const ssBoard = (map, [mode, level]) => `/leaderboard/by-hash/${map.hash}/scores?difficulty=${LEVELS[level]}&gameMode=Solo${mode}&page=1`;

const recentOf = new Map(); // a player often sets more than one score, so ask once
function recentScores(player) {
  if (!recentOf.has(player)) recentOf.set(player, ss(`/player/${player}/scores?limit=100&sort=recent&page=1`));
  return recentOf.get(player);
}
// ScoreSaber only searches for names of 3 to 32 characters.
function searchable(name) {
  const letters = [...(name ?? "").trim()];
  while (letters.join("").length > 32) letters.pop();
  const text = letters.join("").trim();
  return text.length >= 3 ? text : null;
}
// When this player set their score on ScoreSaber, or null.
async function timeOnSs(score, map, diff) {
  const player = String(score.playerId);
  const recent = await recentScores(player);
  const here = ({ leaderboard: l }) => l.songHash.toLowerCase() === map.hash.toLowerCase()
    && l.difficulty.difficulty === LEVELS[diff[1]] && l.difficulty.gameMode === `Solo${diff[0]}`;
  const hit = recent?.playerScores.find(here);
  if (hit) return Date.parse(hit.score.timeSet);
  if (recent && recent.metadata.total <= 100) return null; // that was everything
  // It may be older. Some players also have another id there, those are recognized by their name and the time.
  const name = score.player?.name, search = searchable(name);
  if (!search) {
    // Can't be searched for, so go through all scores of this player.
    for (let page = 2; recent && page <= Math.ceil(recent.metadata.total / 100); page++) {
      const older = (await ss(`/player/${player}/scores?limit=100&sort=recent&page=${page}`))?.playerScores.find(here);
      if (older) return Date.parse(older.score.timeSet);
    }
    return null;
  }
  const found = await ss(`${ssBoard(map, diff)}&search=${encodeURIComponent(search)}`).catch((err) => {
    if (!err.message.endsWith("HTTP 400")) throw err;
    console.log(`::warning::ScoreSaber can't search for a player: ${err.message}`); // one player isn't worth losing the whole day
    return null;
  });
  const same = found?.scores?.find(({ leaderboardPlayerInfo: p, timeSet }) => String(p.id) === player
    || (p.name === name && Math.abs(Date.parse(timeSet) - score.timepost * 1000) < 10 * 60e3));
  return same ? Date.parse(same.timeSet) : null;
}

async function newestScores(id, since) {
  const scores = [];
  for (let page = 1; page <= 100; page++) {
    const board = await bl(`/leaderboard/${id}?page=${page}&count=${since == null ? 1 : 20}&sortBy=date&order=desc`);
    if (!board) return { total: 0, scores };
    if (!Number.isInteger(board.plays)) throw new Error(`BeatLeader gave no total for ${id}`);
    const some = board.scores ?? [];
    if (since != null) scores.push(...some.filter((s) => s.timepost * 1000 >= since));
    if (since == null || some.length < 20 || some.at(-1).timepost * 1000 < since) return { total: board.plays, scores };
  }
  throw new Error(`The scores of ${id} never ended`);
}

async function collect(map) {
  const old = boards[map.id];
  // Totals to compare with: the last ones, or zero for a leaderboard that didn't exist yet.
  // An older map that's new here only gets its totals today.
  const before = old ? { at: Date.parse(old.at), boards: old.hash === map.hash ? old.boards : {} }
    : lastRun && Date.parse(map.uploaded) >= lastRun ? { at: lastRun, boards: {} } : null;
  const names = map.diffs.map((d) => d.split(" ")).filter(([, level]) => LEVELS[level]);
  let ids = Object.fromEntries(Object.entries(old?.hash === map.hash ? old.boards : {}).map(([key, b]) => [key, b.id]));
  if (names.some((diff) => !ids[diff.join(" ")])) {
    const list = (await bl(`/leaderboards/hash/${map.hash}`))?.leaderboards ?? [];
    ids = Object.fromEntries(names.map((diff) => [diff.join(" "), list.find((l) => l.difficulty.modeName === diff[0] && l.difficulty.value === LEVELS[diff[1]])?.id ?? null]));
  }
  const sum = { both: 0, onlyBl: 0, onlySs: 0, improved: 0, ss: 0, bl: 0 };
  const current = {};
  let at = 0;
  await Promise.all(names.map(async (diff) => {
    const key = diff.join(" ");
    const [ssPage, blPage] = await Promise.all([ss(ssBoard(map, diff)), ids[key] ? newestScores(ids[key], before && Math.min(from, before.at)) : { total: 0, scores: [] }]);
    const total = { id: ids[key], ss: ssPage?.metadata.total ?? 0, bl: blPage.total };
    if (!Number.isInteger(total.ss)) throw new Error(`ScoreSaber gave no total for ${map.id}`);
    current[key] = total;
    at = Date.now();
    sum.ss += total.ss;
    sum.bl += total.bl;
    if (!before) return;
    const scores = await Promise.all(blPage.scores.map(async (score) => {
      const replaced = Number((await bl(`/score/${score.id}`))?.scoreImprovement?.timeset) || null;
      const improvedFrom = replaced && replaced * 1000;
      const known = improvedFrom != null && improvedFrom < from; // surely an improvement, so ScoreSaber doesn't matter
      return { time: score.timepost * 1000, improvedFrom, ss: known || !total.ss ? null : await timeOnSs(score, map, diff) };
    }));
    const last = before.boards[key] ?? { ss: 0, bl: 0 };
    const plays = countPlays({ from, to, at: before.at, bl: scores, blGain: total.bl - last.bl, ssGain: total.ss - last.ss });
    for (const [name, n] of Object.entries(plays)) sum[name] += n;
  }));
  // In the order of the map itself, so the file doesn't change for no reason.
  const inOrder = Object.fromEntries(names.map((diff) => [diff.join(" "), current[diff.join(" ")]]));
  return { id: map.id, board: { hash: map.hash, at: new Date(at || now).toISOString(), boards: inOrder }, sum, counted: !!before };
}

try {
  const results = await Promise.all(maps.map(collect));
  const month = read(fileOf(day), {});
  month[day] = {};
  const days = Math.round((to - from) / 864e5);
  if (days > 1) month[day].days = days; // the runs of a day all failed, so this covers more
  const all = { new: 0, improved: 0 };
  for (const { id, board, sum, counted } of results) {
    boards[id] = board;
    if (!counted) continue;
    month[day][id] = [sum.both, sum.onlyBl, sum.onlySs, sum.improved, sum.ss, sum.bl];
    all.new += sum.both + sum.onlyBl + sum.onlySs;
    all.improved += sum.improved;
  }
  write(fileOf(day), month);
  write("play-boards.json", boards);
  console.log(`${day}: ${all.new} new plays, ${all.improved} improved scores, ${results.length} maps, ${requests} requests in ${Math.round((Date.now() - now) / 1000)} s`);
} catch (err) {
  write("plays-failed.json", { day, tries: tries + 1, at: new Date(now).toISOString() });
  console.log(`::warning::The plays of ${day} couldn't be counted (try ${tries + 1} of ${WAIT.length + 1}): ${err.message}`);
}
process.exit(0);
