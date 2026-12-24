/**
 * RescueBench: a reproducible evaluation of matching, allocation and rescue accounting on fictional data.
 *
 *   npx vitest run tests/rescuebench.test.ts     run as a regression test (part of the normal suite)
 *   npm run bench                                same, and write docs/rescuebench/results.json and RESULTS.md
 *
 * Results describe how this software behaves on synthetic scenarios. They are not real-world food rescue impact.
 */
import { execSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import { afterAll, describe, expect, it } from 'vitest';
import { matchingPerformance, runScenario, scenarios, ORGS, type ScenarioResult } from './rescuebench/scenarios';
import { BENCH_NOW, RESTAURANT } from './rescuebench/fixtures';

const results: ScenarioResult[] = [];
let perf: Record<string, number> = {};

describe('RescueBench', () => {
  for (const s of scenarios) {
    it(s.title, async () => {
      const r = await runScenario(s);
      results.push(r);
      if (r.error) throw new Error(r.error);
      for (const c of r.checks) expect.soft(c.actual, c.name).toEqual(c.expected);
    });
  }
  it('matching performance', async () => {
    perf = await matchingPerformance();
    expect(perf.intakeSamples).toBeGreaterThan(0);
    expect(perf.rankEligible).toBeGreaterThan(0);
  });
});

afterAll(() => {
  if (process.env.RESCUEBENCH_REPORT !== '1') return;
  const dir = 'docs/rescuebench';
  fs.mkdirSync(dir, { recursive: true });
  const git = (c: string) => { try { return execSync(c, { encoding: 'utf8' }).trim(); } catch { return 'unknown'; } };
  const checks = results.flatMap((r) => r.checks);
  const summary = {
    label: 'SYNTHETIC BENCHMARK. Fictional restaurants, organizations and donations. Not real-world food rescue impact.',
    generatedAt: new Date().toISOString(), commit: git('git rev-parse --short HEAD'), dirty: git('git status --porcelain --untracked-files=no') !== '',
    environment: { node: process.version, platform: `${os.platform()} ${os.arch()}`, cpu: os.cpus()[0]?.model ?? 'unknown', database: 'local PostgreSQL (throwaway schema)' },
    scenarioClock: BENCH_NOW, scenarios: results.length, scenariosPassed: results.filter((r) => r.pass).length,
    checks: checks.length, checksPassed: checks.filter((c) => c.pass).length,
  };
  fs.writeFileSync(`${dir}/results.json`, JSON.stringify({ summary, matchingPerformance: perf, fixture: { restaurant: RESTAURANT.name, organizations: ORGS.map((o) => ({ name: o.name, purpose: o.purpose })) }, results }, null, 2) + '\n');
  const v = (x: unknown) => '`' + JSON.stringify(x) + '`';
  const md = [
    '# RescueBench results',
    '',
    `> **${summary.label}**`,
    '',
    `Generated ${summary.generatedAt} from commit \`${summary.commit}\`${summary.dirty ? ' (with uncommitted changes)' : ''} on ${summary.environment.platform}, Node ${summary.environment.node}, ${summary.environment.database}.`,
    `Scenario clock: ${BENCH_NOW} (Tuesday 11:02 PM, America/New_York). Regenerate with \`npm run bench\`.`,
    '',
    `**${summary.scenariosPassed} of ${summary.scenarios} scenarios passed · ${summary.checksPassed} of ${summary.checks} checks passed.**`,
    '',
    '| Scenario | Checks passed | Time (ms) | Result |', '|---|---|---|---|',
    ...results.map((r) => `| ${r.title} | ${r.checks.filter((c) => c.pass).length} / ${r.checks.length} | ${r.durationMs} | ${r.pass ? 'pass' : '**FAIL**'} |`),
    '',
    '## Matching performance',
    '',
    'Measured on this machine against a local database. Timings vary between machines and runs; compare runs on the same machine only.',
    '',
    `- Donation intake including eligibility evaluation, ranking and database writes (${perf.intakeSamples} donations, 7 candidate organizations): p50 ${perf.intakeP50Ms} ms, p95 ${perf.intakeP95Ms} ms, max ${perf.intakeMaxMs} ms.`,
    `- Pure eligibility and ranking function over ${perf.rankCandidates} synthetic candidates: ${perf.rankMsPerEvaluation} ms per evaluation (${perf.rankEligible} eligible).`,
    ...results.filter((r) => Object.keys(r.metrics).length).map((r) => `- ${r.title}: ${Object.entries(r.metrics).map(([k, x]) => `${k} = ${x}`).join(', ')}.`),
    '',
    '## Checks',
    '',
    ...results.flatMap((r) => [`### ${r.title}`, '', '| Check | Expected | Actual | |', '|---|---|---|---|',
      ...r.checks.map((c) => `| ${c.name} | ${v(c.expected)} | ${v(c.actual)} | ${c.pass ? 'pass' : '**FAIL**'} |`), ...(r.error ? ['', '```', r.error.split('\n').slice(0, 6).join('\n'), '```'] : []), '']),
  ].join('\n');
  fs.writeFileSync(`${dir}/RESULTS.md`, md + '\n');
});
