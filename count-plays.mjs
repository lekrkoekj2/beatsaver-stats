// Turns what the two sites say about one leaderboard into plays of a day. No requests here, so the rules can be tested.

// Both sites keep one score per player, so an improved score replaces the old one and doesn't raise the total.
//
// from, to: the day, in milliseconds. at: when the totals were last read (usually just after midnight).
// bl: BeatLeader's scores since then, [{ time, improvedFrom (time of the score it replaced, or null), ss (time of the player's score on ScoreSaber, or null) }]
// blGain, ssGain: how much the totals went up since `at`.
export function countPlays({ from, to, at, bl, blGain, ssGain }) {
  // A score improved after midnight, before we looked, still means a play on the day itself.
  const onDay = (s) => (s.time >= from && s.time < to) || (s.time >= to && s.improvedFrom != null && s.improvedFrom >= from && s.improvedFrom < to);
  const unclear = (s) => s.improvedFrom != null && s.improvedFrom >= from; // set twice on this day: was the first one new, or an improvement too?
  const isFirst = (s) => s.improvedFrom == null;

  // The total tells how many of the unclear ones were new.
  const recent = bl.filter((s) => s.time > at);
  const room = Math.max(0, blGain - recent.filter(isFirst).length);
  const doubtful = recent.filter(unclear).sort((a, b) => onDay(b) - onDay(a));
  const improvements = new Set(doubtful.slice(room));
  const isNew = (s) => isFirst(s) || (unclear(s) && !improvements.has(s));

  // A new player on BeatLeader may have been on ScoreSaber for longer. The clocks can differ a bit around midnight.
  const wasOnSs = (s) => s.ss != null && s.ss < from && Math.abs(s.ss - s.time) > 10 * 60e3;
  const fresh = bl.filter((s) => isNew(s) && !wasOnSs(s));
  const today = fresh.filter(onDay);
  let both = today.filter((s) => s.ss != null).length;
  const onlyBl = today.length - both;

  // ScoreSaber's total went up by its new players: those also seen on BeatLeader, and the rest.
  const matched = fresh.filter((s) => s.ss != null && s.ss > at).length;
  const onlySs = Math.max(0, ssGain - matched);
  // More matches than new players: the others had a ScoreSaber score before, and improved it.
  both -= Math.min(both, Math.max(0, matched - Math.max(0, ssGain)));

  return { both, onlyBl, onlySs, improved: bl.filter((s) => onDay(s) && !isNew(s)).length };
}
