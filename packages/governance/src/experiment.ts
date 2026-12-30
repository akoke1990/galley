/**
 * Reads the result of a split test without overstating it. Pure arithmetic on counts a platform reported: it never fills a gap.
 *
 * Clicks decide, not opens, because mail privacy features load images for people who never opened the message.
 * The size of the test is fixed before it starts. Checking early and stopping on a good day finds winners that aren't there.
 */
export interface ArmCounts { sent: number; clicks: number }
export interface Arm { key: string; label: string; counts: ArmCounts | null }
export interface ExperimentPlan { /** Share of people expected to click today. */ baseline: number; /** Smallest relative lift worth acting on: 0.2 means 20% more clicks. */ lift: number }
export type Verdict = 'no_data' | 'unusable' | 'collecting' | 'no_clear_winner' | 'winner' | 'control_wins';
export interface ArmReading { key: string; label: string; sent: number | null; rate: number | null; /** Against the control, in share of people. */ difference: number | null; interval: [number, number] | null; /** Corrected for the number of versions compared. */ p: number | null }
export interface Reading { verdict: Verdict; best: string | null; needed: number; missing: number; arms: ArmReading[]; summary: string }

export const ALPHA = 0.05, POWER = 0.8;
export const DEFAULT_PLAN: ExperimentPlan = { baseline: 0.03, lift: 0.2 };

/** Upper tail of the standard normal, from the complementary error function (Numerical Recipes erfcc, relative error under 1.2e-7). */
function tail(z: number): number {
  const x = Math.abs(z) / Math.SQRT2, t = 1 / (1 + x / 2);
  const c = [-1.26551223, 1.00002368, 0.37409196, 0.09678418, -0.18628806, 0.27886807, -1.13520398, 1.48851587, -0.82215223, 0.17087277];
  const erfc = t * Math.exp(-x * x + c.reduceRight((sum, k) => sum * t + k, 0));
  return z >= 0 ? erfc / 2 : 1 - erfc / 2;
}
/** The z above which a share `p` of the curve lies. Bisection is plenty for a number read once per page. */
function zFor(p: number): number { let lo = 0, hi = 10; for (let i = 0; i < 80; i++) { const mid = (lo + hi) / 2; if (tail(mid) > p) lo = mid; else hi = mid; } return (lo + hi) / 2; }

/** People needed in each version to see the planned lift four times out of five. */
export function sampleSize(plan: ExperimentPlan, comparisons = 1): number {
  const p1 = Math.min(0.95, Math.max(0.0005, plan.baseline)), p2 = Math.min(0.99, p1 * (1 + Math.max(0.01, plan.lift))), mean = (p1 + p2) / 2;
  const a = zFor(ALPHA / 2 / Math.max(1, comparisons)), b = zFor(1 - POWER);
  return Math.ceil((a * Math.sqrt(2 * mean * (1 - mean)) + b * Math.sqrt(p1 * (1 - p1) + p2 * (1 - p2))) ** 2 / (p2 - p1) ** 2);
}

/** The smallest lift worth planning for with this many people in each version. Null when even five times as many clicks might not show. */
export function smallestLift(people: number, baseline: number, comparisons = 1): number | null {
  const enough = (lift: number) => sampleSize({ baseline, lift }, comparisons) <= people;
  if (!enough(5)) return null;
  let lo = 0.02, hi = 5; if (enough(lo)) return lo;
  for (let i = 0; i < 40; i++) { const mid = (lo + hi) / 2; if (enough(mid)) hi = mid; else lo = mid; }
  return hi;
}

/** Some of a list bounces or has left since, so a plan that needed every name on it would never finish. */
const REACHED = 0.9;
/** What a list split between the control and its rivals can show. The plan it returns always finishes with the people it says it needs. */
export function planFor(list: number, baseline: number, rivals = 1): { each: number; plan: ExperimentPlan | null } {
  const each = Math.floor((Math.max(0, list) * REACHED) / (rivals + 1)), lift = smallestLift(each, baseline, rivals);
  // Rounded up, because a lift rounded down needs more people than there are.
  return { each, plan: lift === null ? null : { baseline, lift: Math.min(5, Math.ceil(lift * 1000) / 1000) } };
}

/** Wilson interval for one share. It stays inside 0 to 1 and behaves with few clicks. */
function wilson(x: number, n: number, z: number): [number, number] {
  const p = x / n, d = 1 + z * z / n, mid = (p + z * z / (2 * n)) / d, half = (z / d) * Math.sqrt(p * (1 - p) / n + z * z / (4 * n * n));
  return [Math.max(0, mid - half), Math.min(1, mid + half)];
}
/** Newcombe's interval for the difference between two shares. */
function between(a: ArmCounts, b: ArmCounts, z: number): [number, number] {
  const pa = a.clicks / a.sent, pb = b.clicks / b.sent, [la, ua] = wilson(a.clicks, a.sent, z), [lb, ub] = wilson(b.clicks, b.sent, z), d = pb - pa;
  return [d - Math.hypot(pb - lb, ua - pa), d + Math.hypot(ub - pb, pa - la)];
}
function pValue(a: ArmCounts, b: ArmCounts): number {
  const pool = (a.clicks + b.clicks) / (a.sent + b.sent), se = Math.sqrt(pool * (1 - pool) * (1 / a.sent + 1 / b.sent));
  return se === 0 ? 1 : Math.min(1, 2 * tail(Math.abs(b.clicks / b.sent - a.clicks / a.sent) / se));
}
const whole = (n: number) => Number.isInteger(n) && n >= 0;
const share = (x: number) => `${(x * 100).toFixed(1)}%`, count = (n: number) => n.toLocaleString('en-US');

/** The first version is the control. Every other version is compared with it. */
export function readExperiment(arms: Arm[], plan: ExperimentPlan = DEFAULT_PLAN): Reading {
  const rivals = Math.max(1, arms.length - 1), needed = sampleSize(plan, rivals);
  const plain = (a: Arm): ArmReading => ({ key: a.key, label: a.label, sent: a.counts?.sent ?? null, rate: a.counts?.sent ? a.counts.clicks / a.counts.sent : null, difference: null, interval: null, p: null });
  const out = (verdict: Verdict, summary: string, more: Partial<Reading> = {}): Reading => ({ verdict, best: null, needed, missing: 0, arms: arms.map(plain), summary, ...more });

  const silent = arms.filter((a) => !a.counts || a.counts.sent === 0);
  if (arms.length < 2 || silent.length === arms.length) return out('no_data', 'No results yet. They come from the platform that sends each version.', { missing: needed });
  // More clicks than people means the platform counts every click. A share of people can't be worked out from that.
  const odd = arms.find((a) => a.counts && (!whole(a.counts.sent) || !whole(a.counts.clicks) || a.counts.clicks > a.counts.sent));
  if (odd) return out('unusable', `${odd.label} reports more clicks than people, so the platform is counting repeat clicks. These numbers can't show which version did better.`);
  if (silent.length) return out('collecting', `Waiting for results from ${silent.map((a) => a.label).join(' and ')}.`, { missing: needed });

  const control = arms[0]!.counts!, compared = arms.slice(1).map((a) => ({ a, p: pValue(control, a.counts!) }));
  // Holm: the more versions compared, the more likely one looks good by luck.
  const ranked = [...compared].sort((x, y) => x.p - y.p); let floor = 0; const fair = new Map<string, number>();
  ranked.forEach((x, i) => { floor = Math.max(floor, Math.min(1, x.p * (ranked.length - i))); fair.set(x.a.key, floor); });
  const z = zFor(ALPHA / 2 / rivals);
  const read = arms.map((a, i): ArmReading => (i === 0 ? plain(a) : { ...plain(a), difference: a.counts!.clicks / a.counts!.sent - control.clicks / control.sent, interval: between(control, a.counts!, z), p: fair.get(a.key)! }));

  const least = Math.min(...arms.map((a) => a.counts!.sent)), missing = Math.max(0, needed - least);
  if (missing > 0) return out('collecting', `Too early to call. Each version needs about ${count(needed)} people, and the smallest has ${count(least)}.`, { arms: read, missing });

  const real = read.slice(1).filter((x) => x.p! < ALPHA), up = real.filter((x) => x.difference! > 0).sort((x, y) => y.rate! - x.rate!)[0];
  if (up) return out('winner', `${up.label} got more clicks: ${share(up.rate!)} against ${share(read[0]!.rate!)} for ${read[0]!.label}. A gap this size is unlikely to be luck.`, { arms: read, best: up.key });
  if (real.length === rivals) return out('control_wins', `${read[0]!.label} did better than every other version. Keep it.`, { arms: read, best: read[0]!.key });
  return out('no_clear_winner', 'No clear winner. The versions are close enough that the difference could be luck, so choose the one you prefer.', { arms: read });
}
