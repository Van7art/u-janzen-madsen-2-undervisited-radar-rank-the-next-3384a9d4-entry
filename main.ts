// Undervisited Radar — pick the next Roblox breakouts.
//
// Given one snapshot ({snapshot_date, games: [...]}), this program returns
// the ids of up to ten games with fewer than 25,000 total visits that look
// most likely to reach 100,000 visits inside the 30 days after the snapshot,
// most likely first. If no game clears its bar, the answer is empty: on a
// week where nothing breaks out, any pick scores zero while an empty list
// scores one.
//
// How a game is judged (tuned against the kit's twelve public practice
// snapshots): a robust log-linear trend is fitted to the game's daily
// visits. The slope comes from the median of all pairwise slopes (Theil-Sen),
// which a single freak day cannot drag around, and interior days more than
// three times the median level are dropped outright. The slope is shrunk
// toward zero by n / (n + 8) for n usable days, because a launch with only
// two or three days of history has a slope that is mostly noise. Daily
// visits are then projected forward 30 days: they keep compounding at the
// shrunk rate while growth lasts, then hold flat. How long growth lasts
// starts at 22 days and stretches with staying power — a high fraction of
// visits turning into favorites and a long average session both mean the
// game keeps players, so its rise persists longer. A game is picked only
// when its projected 30-day total clears a bar: 90,000 for an established
// game, 200,000 for a young one with four or fewer usable days, since most
// fresh launches fizzle and only overwhelming evidence earns a pick.
// Survivors are ranked by projected total.
//
// I/O: the grader puts one case in /input/<id>.in and reads /output/<id>.out
// (or MAKEFUN_INPUT_DIR / MAKEFUN_OUTPUT_DIR outside a container). With no
// input directory the program reads stdin and writes stdout, so it can be
// run by hand: `node main.ts < snapshot.json`.
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";

const MAX_VISITS = 25000;
const TARGET_VISITS = 100000;
const DAYS_AHEAD = 30;
const SHRINK_DAYS = 8;
const SLOPE_FLOOR = -0.02;
const SLOPE_CEIL = 0.25;
const BASE_GROWTH_DAYS = 22;
const QUALITY_HALF = 0.5;
const BAR_ESTABLISHED = 90000;
const BAR_YOUNG = 200000;
const YOUNG_LIMIT = 4;
const SPIKE_MULTIPLE = 3;

type Game = {
  id: string;
  visits: number;
  favorites: number;
  avg_session_min: number;
  days_since_release: number;
  daily_visits: number[];
};

type Trend = { slope: number; level: number; days: number };

function middle(xs: number[]): number {
  if (xs.length === 0) return 0;
  const ordered = xs.slice().sort((a, b) => a - b);
  const half = Math.floor(ordered.length / 2);
  return ordered.length % 2 === 1 ? ordered[half] : (ordered[half - 1] + ordered[half]) / 2;
}

// Fit a robust log-linear trend to one game's daily visits. Returns the
// per-day log slope, the fitted visits on the last observed day, and the
// number of usable days. A flat or empty history yields a zero slope.
function fitTrend(daily: number[]): Trend {
  const present = daily.filter((v) => v > 0);
  if (present.length === 0) return { slope: 0, level: 0, days: 0 };
  const typical = middle(present);
  const xs: number[] = [];
  const ys: number[] = [];
  for (let d = 0; d < daily.length; d++) {
    const v = daily[d];
    if (v <= 0) continue;
    // Skip a one-day spike in the middle of the series: a single huge day
    // that fades within days says nothing about the trend. The newest day
    // is always kept, since it is the level the projection starts from.
    if (d < daily.length - 1 && v > SPIKE_MULTIPLE * Math.max(typical, 1)) continue;
    xs.push(d);
    ys.push(Math.log(v));
  }
  if (xs.length === 0) return { slope: 0, level: 0, days: 0 };
  if (xs.length === 1) return { slope: 0, level: daily[xs[0]], days: 1 };
  const pairSlopes: number[] = [];
  for (let i = 0; i < xs.length; i++) {
    for (let j = i + 1; j < xs.length; j++) {
      pairSlopes.push((ys[j] - ys[i]) / (xs[j] - xs[i]));
    }
  }
  const slope = middle(pairSlopes);
  const levelAt = middle(xs.map((x, k) => ys[k] - slope * x));
  const lastDay = xs[xs.length - 1];
  return { slope, level: Math.exp(levelAt + slope * lastDay), days: xs.length };
}

// Projected visits over the next 30 days, from the fitted trend and the
// game's staying-power signals. Returns the projection together with the
// number of usable days, so the caller can apply the young-game bar
// without fitting the same trend a second time.
function forecastTotal(g: Game): [number, number] {
  const t = fitTrend(g.daily_visits);
  if (t.level <= 0) return [0, t.days];
  const raw = Math.min(SLOPE_CEIL, Math.max(SLOPE_FLOOR, t.slope));
  const slope = (raw * t.days) / (t.days + SHRINK_DAYS);
  const favShare = g.favorites / Math.max(g.visits, 1);
  const quality = 1 + QUALITY_HALF * (favShare - 0.05) * 8 + QUALITY_HALF * (g.avg_session_min - 13) / 30;
  const growthDays = Math.min(DAYS_AHEAD, Math.max(3, BASE_GROWTH_DAYS * quality));
  const dailyGrowth = 1 + slope;
  let visits = 0;
  let today = t.level;
  for (let d = 1; d <= DAYS_AHEAD; d++) {
    if (d <= growthDays) today *= dailyGrowth;
    visits += today;
  }
  return [visits, t.days];
}

// Rank the eligible games by projected 30-day total and keep the best ten
// that clear their bar. Returns an empty list when nothing qualifies.
function pick(snapshot: { games: Game[] }): string[] {
  const picks: { id: string; total: number }[] = [];
  for (const g of snapshot.games ?? []) {
    if (typeof g.id !== "string") continue;
    if (!(g.visits < MAX_VISITS)) continue;
    if (!Array.isArray(g.daily_visits) || g.daily_visits.length === 0) continue;
    const [total, usableDays] = forecastTotal(g);
    const bar = usableDays <= YOUNG_LIMIT ? BAR_YOUNG : BAR_ESTABLISHED;
    if (total >= bar) picks.push({ id: g.id, total });
  }
  picks.sort((a, b) => b.total - a.total || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  return picks.slice(0, 10).map((p) => p.id);
}

function loadInput(): { text: string; caseId: string | null } {
  const dir = process.env.MAKEFUN_INPUT_DIR ?? (existsSync("/input") ? "/input" : null);
  if (dir !== null) {
    const found = readdirSync(dir).filter((f) => f.endsWith(".in"));
    if (found.length > 0) {
      found.sort();
      return { text: readFileSync(join(dir, found[0]), "utf8"), caseId: basename(found[0], ".in") };
    }
  }
  if (process.argv.length >= 4) {
    return { text: readFileSync(process.argv[2], "utf8"), caseId: null };
  }
  return { text: readFileSync(0, "utf8"), caseId: null };
}

function main(): void {
  const { text, caseId } = loadInput();
  let snapshot: { games: Game[] } = { games: [] };
  try {
    snapshot = JSON.parse(text) as { games: Game[] };
  } catch {
    // A malformed snapshot ranks nothing rather than crashing the case.
  }
  const answer = JSON.stringify({ ranked: pick(snapshot) });
  const outDir = process.env.MAKEFUN_OUTPUT_DIR ?? (existsSync("/output") ? "/output" : null);
  if (outDir !== null && caseId !== null) {
    mkdirSync(outDir, { recursive: true });
    writeFileSync(join(outDir, `${caseId}.out`), `${answer}\n`);
  } else if (process.argv.length >= 4) {
    writeFileSync(process.argv[3], `${answer}\n`);
  } else {
    process.stdout.write(`${answer}\n`);
  }
}

main();
