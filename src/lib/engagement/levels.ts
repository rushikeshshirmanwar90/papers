import type { RulesVersion } from "@/lib/engagement/config";

// Levels.
// v1: reaching level L takes 50 × L × (L − 1) XP in total (L1 = 0, L2 = 100, L5 = 1,000, L10 = 4,500).
// v2 (XP_LEVELS_LEADERBOARD_PLAN.md §5): fast start, long road. The step from L to L + 1 is
//   L 1–9: 50 + 25(L − 1) · L 10–19: 300 + 50(L − 10) · L 20–29: 800 + 75(L − 20) · L 30+: 1,550 + 150(L − 30)
// so L5 = 350, L10 = 1,350, L20 = 6,600, L30 = 17,975, L40 = 40,225, L50 = 77,475.
// Every v2 total is below the v1 total of the same level: switching never lowers a level.

/** XP to go from `level` to `level + 1` under v2. */
export function stepV2(level: number) {
  if (level < 10) return 50 + 25 * (level - 1);
  if (level < 20) return 300 + 50 * (level - 10);
  if (level < 30) return 800 + 75 * (level - 20);
  return 1550 + 150 * (level - 30);
}

/** v2 totals, worked out once: TOTALS_V2[L] = total XP to reach level L. Grown on demand past the end. */
const TOTALS_V2 = [0, 0];
function totalV2(level: number) {
  while (TOTALS_V2.length <= level) TOTALS_V2.push(TOTALS_V2[TOTALS_V2.length - 1] + stepV2(TOTALS_V2.length - 1));
  return TOTALS_V2[level];
}

/** v1 total XP needed to reach `level`. */
export const xpForLevel = (level: number) => 50 * level * (level - 1);

/** v1 level for a total. */
export function levelForXp(xp: number) {
  const total = Math.max(0, Math.floor(xp));
  let level = Math.max(1, Math.floor((1 + Math.sqrt(1 + (4 * total) / 50)) / 2));
  // Guard against floating-point error at the exact boundaries.
  while (xpForLevel(level + 1) <= total) level++;
  while (level > 1 && xpForLevel(level) > total) level--;
  return level;
}

/** v2 level for a total. */
export function levelForXpV2(xp: number) {
  const total = Math.max(0, Math.floor(xp));
  let level = 1;
  while (totalV2(level + 1) <= total) level++;
  return level;
}

/** Level titles (cosmetic only): the first level of each band and its name. */
export const TITLES = [
  { from: 1, title: "Atom" },
  { from: 5, title: "Molecule" },
  { from: 10, title: "Compound" },
  { from: 15, title: "Catalyst" },
  { from: 20, title: "Reactor" },
  { from: 30, title: "Quantum" },
  { from: 40, title: "Nova" },
  { from: 50, title: "Supernova" },
] as const;

/** A level's title; from level 60 Supernova gains a star for every 10 levels ("Supernova ★2" at 70). */
export function titleOf(level: number) {
  const band = [...TITLES].reverse().find((t) => level >= t.from) ?? TITLES[0];
  const stars = level >= 60 ? Math.floor((level - 50) / 10) : 0;
  return stars ? `${band.title} ★${stars}` : band.title;
}

/** The next title and the level it starts at; null past the last band (Supernova gains stars instead). */
export function nextTitleOf(level: number): { title: string; level: number } | null {
  const next = TITLES.find((t) => t.from > level);
  return next ? { title: next.title, level: next.from } : null;
}

function progressWith(xp: number, toLevel: (xp: number) => number, total: (level: number) => number) {
  const sum = Math.max(0, Math.floor(xp));
  const level = toLevel(sum);
  const start = total(level);
  const next = total(level + 1);
  return {
    level,
    title: titleOf(level),
    levelStartXp: start,
    nextLevelXp: next,
    intoLevel: sum - start,
    toNext: next - sum,
    /** 0 ≤ progress < 1 */
    progress: (sum - start) / (next - start),
  };
}

/** Where a total sits within its level (v1), for the level chip's bar. */
export const levelProgress = (xp: number) => progressWith(xp, levelForXp, xpForLevel);

/** The level functions of a rules version. Call them with one argument each. */
export function levelsFor(version: RulesVersion) {
  return version === 2
    ? { xpForLevel: (level: number) => totalV2(level), levelForXp: (xp: number) => levelForXpV2(xp), levelProgress: (xp: number) => progressWith(xp, levelForXpV2, totalV2) }
    : { xpForLevel: (level: number) => xpForLevel(level), levelForXp: (xp: number) => levelForXp(xp), levelProgress: (xp: number) => levelProgress(xp) };
}
