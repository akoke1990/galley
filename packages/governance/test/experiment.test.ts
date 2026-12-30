import { describe, expect, it } from 'vitest';
import { DEFAULT_PLAN, planFor, readExperiment, sampleSize, smallestLift, type Arm } from '../src/index.js';

const arm = (key: string, sent: number, clicks: number): Arm => ({ key, label: key.toUpperCase(), counts: { sent, clicks } });
const none = (key: string): Arm => ({ key, label: key.toUpperCase(), counts: null });

describe('split test arithmetic', () => {
  it('agrees with SciPy on how many people a test needs', () => {
    expect([sampleSize({ baseline: 0.03, lift: 0.2 }), sampleSize({ baseline: 0.03, lift: 0.2 }, 2), sampleSize({ baseline: 0.1, lift: 0.1 }), sampleSize({ baseline: 0.02, lift: 0.5 }, 3)]).toEqual([13914, 16850, 14751, 5103]);
  });
  it('says what a list of this size can show, and that a tiny one can’t show anything', () => {
    for (const [people, baseline, rivals] of [[13_914, 0.03, 1], [6_666, 0.03, 2], [50_000, 0.012, 1], [900, 0.2, 3]] as const) {
      const lift = smallestLift(people, baseline, rivals)!; expect(sampleSize({ baseline, lift }, rivals)).toBeLessThanOrEqual(people); expect(sampleSize({ baseline, lift: lift * 0.99 }, rivals)).toBeGreaterThan(people);
    }
    expect(smallestLift(13_914, 0.03)).toBeCloseTo(0.2, 3); expect(smallestLift(40, 0.03)).toBeNull(); expect(smallestLift(0, 0.03)).toBeNull(); expect(smallestLift(100_000_000, 0.5)).toBe(0.02);
  });
  it('makes plans that finish with the list they were made for, even when some mail bounces', () => {
    for (const list of [2_000, 20_000, 30_000, 31_337, 250_000, 5_000_000]) for (const baseline of [0.005, 0.03, 0.12, 0.4]) for (const rivals of [1, 2, 5]) {
      const { each, plan } = planFor(list, baseline, rivals); if (!plan) continue;
      const people = Math.floor((list * 0.9) / (rivals + 1)), clicks = Math.round(people * baseline); expect(each).toBe(people); expect(sampleSize(plan, rivals)).toBeLessThanOrEqual(people);
      expect(readExperiment(Array.from({ length: rivals + 1 }, (_, i) => arm('abcdef'[i]!, people, clicks)), plan).verdict).toBe('no_clear_winner');
    }
    expect(planFor(40, 0.03)).toEqual({ each: 18, plan: null });
  });
  it('agrees with SciPy on chance and with Newcombe’s published interval', () => {
    const r = readExperiment([arm('a', 14000, 420), arm('b', 14000, 505)]).arms[1]!;
    expect(r.p).toBeCloseTo(0.004481422, 6);
    expect(readExperiment([arm('a', 14000, 420), arm('b', 14000, 430)]).arms[1]!.p).toBeCloseTo(0.727596127, 6);
    expect(r.interval![0]).toBeCloseTo(0.001884694, 6); expect(r.interval![1]).toBeCloseTo(0.010271861, 6);
    // Newcombe 1998, table II: 56/70 against 48/80 gives 0.0524 to 0.3339.
    const known = readExperiment([arm('a', 80, 48), arm('b', 70, 56)]).arms[1]!;
    expect(known.interval![0]).toBeCloseTo(0.0524, 4); expect(known.interval![1]).toBeCloseTo(0.3339, 4);
  });
});

describe('what it will and won’t say', () => {
  const n = sampleSize(DEFAULT_PLAN);
  it('has nothing to say without results', () => {
    const r = readExperiment([none('a'), none('b')]);
    expect(r).toMatchObject({ verdict: 'no_data', best: null }); expect(r.arms.every((a) => a.rate === null && a.sent === null)).toBe(true);
    expect(readExperiment([arm('a', 9000, 300), none('b')])).toMatchObject({ verdict: 'collecting', best: null });
  });
  it('doesn’t call it early, however good it looks', () => {
    const r = readExperiment([arm('a', 1000, 30), arm('b', 1000, 60)]);
    expect(r.arms[1]!.p).toBeLessThan(0.01);
    expect(r).toMatchObject({ verdict: 'collecting', best: null, missing: n - 1000 });
  });
  it('names a winner only for a real gap at full size', () => {
    expect(readExperiment([arm('a', n, Math.round(n * 0.03)), arm('b', n, Math.round(n * 0.038))])).toMatchObject({ verdict: 'winner', best: 'b' });
    expect(readExperiment([arm('a', n, Math.round(n * 0.03)), arm('b', n, Math.round(n * 0.031))])).toMatchObject({ verdict: 'no_clear_winner', best: null });
    expect(readExperiment([arm('a', n, Math.round(n * 0.04)), arm('b', n, Math.round(n * 0.03))])).toMatchObject({ verdict: 'control_wins', best: 'a' });
  });
  it('refuses counts that can’t be a share of people', () => {
    for (const bad of [arm('b', 100, 140), arm('b', 100.5, 3), arm('b', -5, 0)]) expect(readExperiment([arm('a', 20000, 600), bad]).verdict).toBe('unusable');
  });
});

describe('how often it is wrong', () => {
  // A fixed seed, so a failure means the code changed and not the weather.
  let s = 20261229; const uniform = () => { s = (s + 0x6d2b79f5) | 0; let t = Math.imul(s ^ (s >>> 15), 1 | s); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  const clicks = (n: number, p: number) => Math.max(0, Math.round(n * p + Math.sqrt(n * p * (1 - p)) * Math.sqrt(-2 * Math.log(1 - uniform())) * Math.cos(2 * Math.PI * uniform())));
  const runs = 6000, share = (f: () => boolean) => { let k = 0; for (let i = 0; i < runs; i++) if (f()) k++; return k / runs; };
  it('finds a difference between identical versions at most 1 time in 20, with 2, 3 or 5 versions', () => {
    for (const arms of [2, 3, 5]) {
      const n = sampleSize(DEFAULT_PLAN, arms - 1);
      const wrong = share(() => { const r = readExperiment(Array.from({ length: arms }, (_, i) => arm(`v${i}`, n, clicks(n, 0.03)))); return r.verdict === 'winner' || r.verdict === 'control_wins'; });
      expect(wrong, `${arms} versions`).toBeLessThan(0.06);
    }
  });
  it('finds the lift it was planned for about 4 times out of 5', () => {
    const n = sampleSize(DEFAULT_PLAN), found = share(() => readExperiment([arm('a', n, clicks(n, 0.03)), arm('b', n, clicks(n, 0.036))]).verdict === 'winner');
    expect(found).toBeGreaterThan(0.77); expect(found).toBeLessThan(0.84);
  });
});
