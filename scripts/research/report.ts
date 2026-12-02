/**
 * scripts/research/report.ts — Generates Markdown & CSV Reports for Stage R1 Research
 */

import {
  BONFERRONI_ALPHA,
  MIN_VALIDATION_TRADES,
  NUM_HYPOTHESES,
  computeHypothesisBlockStats,
  computePooledSummaryStats,
  evaluateSurvival,
  type HypothesisBlockStats,
  type PooledBlockStats,
  type SurvivalEvaluation,
} from './stats.ts';
import {
  PRE_REGISTERED_HYPOTHESES,
  computeHypothesesParamHash,
  type HypothesisId,
} from './hypotheses.ts';
import type { ResearchSimulationOutput, ResearchTradeRecord } from './simulator.ts';
import {
  ResearchSummarySchema,
  type ResearchSummary,
} from '../../src/utils/testResultsSchema.ts';

export interface HypothesisSummaryRow {
  id: HypothesisId;
  shortName: string;
  description: string;
  learning: HypothesisBlockStats;
  validation: HypothesisBlockStats;
  survival: SurvivalEvaluation;
}

function fmtR(val: number | null): string {
  if (val === null || !Number.isFinite(val)) return 'N/A';
  const sign = val > 0 ? '+' : '';
  return `${sign}${val.toFixed(4)}R`;
}

function fmtCi(st: HypothesisBlockStats): string {
  if (st.ci95LowR === null || st.ci95HighR === null) return 'N/A';
  return `[${fmtR(st.ci95LowR)}, ${fmtR(st.ci95HighR)}]`;
}

function fmtP(p: number | null): string {
  if (p === null || !Number.isFinite(p)) return 'N/A';
  if (p < 0.0001) return '< 0.0001';
  return p.toFixed(4);
}

function fmtDateOnly(iso: string): string {
  return iso.slice(0, 10);
}

export function buildResearchSummaries(sim: ResearchSimulationOutput): HypothesisSummaryRow[] {
  return PRE_REGISTERED_HYPOTHESES.map((hyp) => {
    const trades = sim.tradesByHypothesis[hyp.id] || [];
    const learnR = trades.filter((t) => t.block === 'learning').map((t) => t.netR);
    const valR = trades.filter((t) => t.block === 'validation').map((t) => t.netR);

    const learning = computeHypothesisBlockStats(learnR, NUM_HYPOTHESES);
    const validation = computeHypothesisBlockStats(valR, NUM_HYPOTHESES);
    const survival = evaluateSurvival({
      learning,
      validation,
      minValidationTrades: MIN_VALIDATION_TRADES,
      numHypotheses: NUM_HYPOTHESES,
    });

    return {
      id: hyp.id,
      shortName: hyp.shortName,
      description: hyp.description,
      learning,
      validation,
      survival,
    };
  });
}

export function buildResearchMarkdownReport(params: {
  generatedAtIso: string;
  sim: ResearchSimulationOutput;
  summaries: HypothesisSummaryRow[];
}): string {
  const { generatedAtIso, sim, summaries } = params;
  const { timeSplit, lockedForwardBlock, symbolsIncluded, h8SelectedRules } = sim;

  const survivors = summaries.filter((s) => s.survival.verdict === 'SURVIVES');
  const lines: string[] = [];

  lines.push('# Stage R1 Pre-Registered Strategy Research Report');
  lines.push('');
  lines.push(`Generated: ${generatedAtIso}`);
  lines.push(`Pre-registered parameter hash (SHA-256): ${computeHypothesesParamHash()}`);
  lines.push(
    `Dataset span: ${fmtDateOnly(timeSplit.globalStartIso)} to ${fmtDateOnly(lockedForwardBlock.endIso)} (~${Math.round(timeSplit.totalDays)} calendar days — note: the data covers only about one year).`
  );
  lines.push(
    `Universe (${symbolsIncluded.length} non-synthetic symbols): ${symbolsIncluded.join(', ')}`
  );
  lines.push('');

  lines.push('## Plain-English Summary');
  lines.push('');
  lines.push(
    `**${survivors.length} of ${NUM_HYPOTHESES} hypotheses survived** pre-registered out-of-sample testing after spread costs and Bonferroni multiple-testing correction.`
  );
  lines.push('');
  if (survivors.length > 0) {
    lines.push(
      `Surviving hypothesis/hypotheses: ${survivors
        .map(
          (s) =>
            `${s.id} (${s.shortName}: n=${s.validation.trades}, avg=${fmtR(s.validation.avgR)}, 95% CI=${fmtCi(s.validation)}, p=${fmtP(s.validation.pValueOneSided)})`
        )
        .join('; ')}.`
    );
  } else {
    lines.push(
      'None of the 8 pre-registered hypotheses cleared all survival gates (at least 100 validation trades, positive validation average R after spread costs, 95% CI strictly above 0, Bonferroni-corrected p < 0.00625, and non-negative learning average R).'
    );
  }
  lines.push('');
  lines.push('These results are historical and do not predict future performance.');
  lines.push('');
  lines.push(
    `- **Data length note**: The cached dataset covers only about one year (~${Math.round(timeSplit.totalDays)} days total). Because 20% is locked for future paper trading and 50% is used for learning, the validation window spans ~${Math.round(timeSplit.validationDays)} days. On ~${Math.round(timeSplit.validationDays)} days of data, smaller positive edges can fail to reach statistical power.`
  );
  lines.push(
    `- **Time split**: Learning (50%) = ${fmtDateOnly(timeSplit.globalStartIso)} to ${fmtDateOnly(timeSplit.learningEndIso)} (~${Math.round(timeSplit.learningDays)}d) | Validation (30%) = ${fmtDateOnly(timeSplit.learningEndIso)} to ${fmtDateOnly(timeSplit.validationEndIso)} (~${Math.round(timeSplit.validationDays)}d) | **LOCKED Forward Block (20%)** = ${fmtDateOnly(lockedForwardBlock.startIso)} to ${fmtDateOnly(lockedForwardBlock.endIso)} (~${Math.round(timeSplit.lockedForwardDays)}d, **UNREAD / 0 trades evaluated**).`
  );
  lines.push(
    `- **Survival rule**: Must pass ALL five checks: (1) validation trades >= ${MIN_VALIDATION_TRADES}, (2) validation avg R > 0 after spread costs, (3) 95% CI excludes 0, (4) one-sided p-value < ${BONFERRONI_ALPHA.toFixed(5)} (0.05 / ${NUM_HYPOTHESES} Bonferroni), (5) learning avg R >= 0.`
  );
  lines.push('');

  lines.push('## 1. Pre-Registered Hypotheses (Fixed Before Testing)');
  lines.push('');
  for (const h of PRE_REGISTERED_HYPOTHESES) {
    lines.push(`- **${h.id} — ${h.shortName}**: ${h.description} (${h.maxHoldNote}; fixed params: \`${JSON.stringify(h.parameters)}\`)`);
  }
  lines.push('');

  lines.push('## 2. Validation Block Results (30% Out-of-Sample, After Spread Costs)');
  lines.push('');
  lines.push(
    '| ID | Strategy | Trades | Win Rate | Avg R | Total R | Max DD (R) | 95% CI (Avg R) | p-value (Avg R > 0) | Bonf. Pass (<0.00625) | Min Detectable Avg R (80% Power) | Verdict |'
  );
  lines.push('|---|---|---:|---:|---:|---:|---:|---|---:|:---:|---:|---|');

  for (const row of summaries) {
    const v = row.validation;
    const powerStr =
      v.minDetectableAvgR80Bonf !== null
        ? `+${v.minDetectableAvgR80Bonf.toFixed(4)}R (uncorr: +${(v.minDetectableAvgR80Uncorr ?? 0).toFixed(4)}R)`
        : 'N/A (n < 2)';
    lines.push(
      `| ${row.id} | ${row.shortName} | ${v.trades} | ${v.winRatePct.toFixed(2)}% | ${fmtR(v.avgR)} | ${fmtR(v.totalR)} | ${v.maxDrawdownR.toFixed(2)}R | ${fmtCi(v)} | ${fmtP(v.pValueOneSided)} | ${v.passesBonferroni ? 'YES' : 'NO'} | ${powerStr} | **${row.survival.verdict}** |`
    );
  }
  lines.push('');

  lines.push('## 3. Learning Block (50%) vs Validation Block (30%) & Survival Decisions');
  lines.push('');
  lines.push(
    '| ID | Learning Trades | Learning Win Rate | Learning Avg R | Learning Total R | Learning Max DD | Validation Verdict & Reason |'
  );
  lines.push('|---|---:|---:|---:|---:|---:|---|');
  for (const row of summaries) {
    const l = row.learning;
    const verdictDetail =
      row.survival.verdict === 'SURVIVES'
        ? '**SURVIVES** — cleared all 5 pre-registered criteria'
        : `**DOES NOT SURVIVE** — ${row.survival.failureReasons.join('; ')}`;
    lines.push(
      `| ${row.id} | ${l.trades} | ${l.winRatePct.toFixed(2)}% | ${fmtR(l.avgR)} | ${fmtR(l.totalR)} | ${l.maxDrawdownR.toFixed(2)}R | ${verdictDetail} |`
    );
  }
  lines.push('');

  lines.push('## 4. Statistical Power Summary (One-Year Sample Limitations)');
  lines.push('');
  lines.push(
    `At Bonferroni-corrected one-sided alpha = ${BONFERRONI_ALPHA.toFixed(5)} and 80% statistical power, the smallest average R per trade each validation sample can reliably detect (Minimum Detectable Effect Size) is:`
  );
  lines.push('');
  for (const row of summaries) {
    const v = row.validation;
    if (v.minDetectableAvgR80Bonf !== null && v.sdR !== null) {
      lines.push(
        `- **${row.id}** (n=${v.trades}, SD=${v.sdR.toFixed(3)}R): smallest detectable avg R = **+${v.minDetectableAvgR80Bonf.toFixed(4)}R** per trade (single-test 5% power threshold: +${(v.minDetectableAvgR80Uncorr ?? 0).toFixed(4)}R).`
      );
    } else {
      lines.push(`- **${row.id}** (n=${v.trades}): insufficient sample size (n < 2) to compute statistical power.`);
    }
  }
  lines.push('');

  lines.push('## 5. H8 Learning Selection Log (Hour-of-Day Drift)');
  lines.push('');
  if (h8SelectedRules.length === 0) {
    lines.push('- Zero `(symbol, UTC hour)` pairs met `|t| >= 2.0` (with n >= 20) in the learning block.');
  } else {
    lines.push(
      `- ${h8SelectedRules.length} \`(symbol, UTC hour)\` pairs met \`|t| >= 2.0\` in the 50% learning block and were carried frozen into the 30% validation block:`
    );
    for (const rule of h8SelectedRules.slice(0, 30)) {
      lines.push(
        `  - ${rule.symbol} @ ${String(rule.utcHour).padStart(2, '0')}:00 UTC -> ${rule.direction} (learning n=${rule.learningCount}, t=${rule.learningTStat.toFixed(2)})`
      );
    }
    if (h8SelectedRules.length > 30) {
      lines.push(`  - ...and ${h8SelectedRules.length - 30} additional symbol-hour pairs.`);
    }
  }
  lines.push('');

  lines.push('## Ideas for a future pre-registered round');
  lines.push('');
  lines.push(
    '- Collect a multi-year intraday dataset (3–5+ years) before re-testing slow daily trend systems like H7 (55-day Donchian) so validation has >= 100 completed trades.'
  );
  lines.push(
    '- Test a time-stop / trailing-stop variant of H1 (EMA trend pullback) capped at H4 swing structure rather than fixed 2R.'
  );
  lines.push(
    '- Pre-register a London-open range expansion hypothesis (07:00–10:00 UTC) with fixed Asian-range ATR ratio bounds.'
  );
  lines.push(
    '- Test cross-sectional FX currency strength ranking on D1/H4 using fixed equal-risk rebalancing windows.'
  );
  lines.push('');

  const markdown = lines.join('\n');
  if (/\baccuracy\b/i.test(markdown) || /probability of winning/i.test(markdown)) {
    throw new Error('Report contains forbidden wording ("accuracy" or "probability of winning").');
  }
  return markdown;
}

export function buildResearchTradesCsv(sim: ResearchSimulationOutput): string {
  const headers = [
    'hypothesis_id',
    'hypothesis_name',
    'block',
    'symbol',
    'entry_time_iso',
    'exit_time_iso',
    'direction',
    'entry_price',
    'stop_loss',
    'take_profit',
    'exit_reason',
    'gross_r',
    'cost_r',
    'net_r',
  ];

  const allTrades: ResearchTradeRecord[] = Object.values(sim.tradesByHypothesis).flat();
  allTrades.sort((a, b) => a.entryTimeSec - b.entryTimeSec || a.hypothesisId.localeCompare(b.hypothesisId));

  const rows = [headers.join(',')];
  for (const t of allTrades) {
    const safeName = `"${t.hypothesisName.replace(/"/g, '""')}"`;
    rows.push(
      [
        t.hypothesisId,
        safeName,
        t.block,
        t.symbol,
        t.entryTimeIso,
        t.exitTimeIso,
        t.direction,
        t.entryPrice,
        t.stopLoss,
        t.takeProfit,
        t.exitReason,
        t.grossR.toFixed(5),
        t.costR.toFixed(5),
        t.netR.toFixed(5),
      ].join(',')
    );
  }
  return rows.join('\n') + '\n';
}

// ============================================================================
// STAGE R3: DUKASCOPY OUT-OF-SAMPLE + 1.5x SPREAD STRESS + POOLED INFO-ONLY
// ============================================================================

export interface R1ValidationRow {
  id: HypothesisId;
  trades: number;
  wins: number;
  avgR: number;
  totalR: number;
  sdR: number | null;
  exactNetR: number[] | null;
}

export function parseR1ValidationMetrics(params: {
  r1ReportMarkdown: string;
  r1TradesCsvText?: string | null;
}): Partial<Record<HypothesisId, R1ValidationRow>> {
  const result: Partial<Record<HypothesisId, R1ValidationRow>> = {};

  // 1. Try exact validation trade net_r array from R1 CSV if present
  if (params.r1TradesCsvText && params.r1TradesCsvText.trim().length > 0) {
    const csvLines = params.r1TradesCsvText.trim().split(/\r?\n/);
    if (csvLines.length > 1) {
      const headerCols = csvLines[0].split(',').map((s) => s.trim());
      const idIdx = headerCols.indexOf('hypothesis_id');
      const blockIdx = headerCols.indexOf('block');
      const netRIdx = headerCols.indexOf('net_r');
      if (idIdx >= 0 && blockIdx >= 0 && netRIdx >= 0) {
        const byHyp = new Map<HypothesisId, number[]>();
        for (let i = 1; i < csvLines.length; i++) {
          const line = csvLines[i];
          if (!line) continue;
          // Note: hypothesis_name may be quoted with commas; parse CSV fields safely
          const fields: string[] = [];
          let cur = '';
          let inQuotes = false;
          for (let c = 0; c < line.length; c++) {
            const ch = line[c];
            if (ch === '"') {
              if (inQuotes && line[c + 1] === '"') {
                cur += '"';
                c++;
              } else {
                inQuotes = !inQuotes;
              }
            } else if (ch === ',' && !inQuotes) {
              fields.push(cur);
              cur = '';
            } else {
              cur += ch;
            }
          }
          fields.push(cur);

          const hypId = fields[idIdx]?.trim() as HypothesisId;
          const block = fields[blockIdx]?.trim();
          const netR = Number(fields[netRIdx]);
          if (block === 'validation' && /^H[1-8]$/.test(hypId) && Number.isFinite(netR)) {
            const list = byHyp.get(hypId) ?? [];
            list.push(netR);
            byHyp.set(hypId, list);
          }
        }
        for (const [id, rVals] of byHyp.entries()) {
          const st = computeHypothesisBlockStats(rVals, NUM_HYPOTHESES);
          result[id] = {
            id,
            trades: st.trades,
            wins: st.wins,
            avgR: st.avgR,
            totalR: st.totalR,
            sdR: st.sdR,
            exactNetR: rVals,
          };
        }
      }
    }
  }

  // 2. Parse markdown Section 2 & Section 4 for any hypotheses not filled from CSV
  const sdByHyp = new Map<HypothesisId, number>();
  const powerRegex = /^-\s+\*\*(H[1-8])\*\*\s+\(n=(\d+),\s+SD=([0-9.]+)R\)/gm;
  let pm: RegExpExecArray | null;
  while ((pm = powerRegex.exec(params.r1ReportMarkdown)) !== null) {
    const id = pm[1] as HypothesisId;
    const sd = Number(pm[3]);
    if (Number.isFinite(sd)) {
      sdByHyp.set(id, sd);
    }
  }

  const rowRegex =
    /^\|\s*(H[1-8])\s*\|\s*[^|]+\|\s*(\d+)\s*\|\s*([0-9.]+)%\s*\|\s*([+-]?[0-9.]+)R\s*\|\s*([+-]?[0-9.]+)R\s*\|/gm;
  let rm: RegExpExecArray | null;
  while ((rm = rowRegex.exec(params.r1ReportMarkdown)) !== null) {
    const id = rm[1] as HypothesisId;
    if (result[id]) continue;
    const trades = Number(rm[2]);
    const winRatePct = Number(rm[3]);
    const avgR = Number(rm[4]);
    const totalR = Number(rm[5]);
    const wins = Math.round((winRatePct / 100) * trades);
    result[id] = {
      id,
      trades,
      wins,
      avgR,
      totalR,
      sdR: sdByHyp.get(id) ?? null,
      exactNetR: null,
    };
  }

  return result;
}

export interface DukaHypothesisSummaryRow {
  id: HypothesisId;
  shortName: string;
  description: string;
  scopeNote: string;
  earlier: HypothesisBlockStats;
  testOos: HypothesisBlockStats;
  survival: SurvivalEvaluation;
  stressEarlier: HypothesisBlockStats;
  stressTestOos: HypothesisBlockStats;
  stressSurvival: SurvivalEvaluation;
  r1Validation: R1ValidationRow | null;
  pooledInfoOnly: PooledBlockStats | null;
}

function getDukaScopeTrades(
  hypId: HypothesisId,
  trades: ResearchTradeRecord[]
): {
  scopeNote: string;
  earlierTrades: ResearchTradeRecord[];
  testTrades: ResearchTradeRecord[];
} {
  if (hypId === 'H8') {
    const earlierTrades = trades.filter((t) => t.block === 'learning');
    const testTrades = trades.filter((t) => t.block === 'validation');
    return {
      scopeNote: '2nd 50% OOS (selected in 1st 50%)',
      earlierTrades,
      testTrades,
    };
  }
  const earlierTrades = trades.filter((t) => t.block === 'learning');
  return {
    scopeNote: 'Full 2y OOS (2023-11-24..2025-11-24)',
    earlierTrades,
    testTrades: trades,
  };
}

export function buildDukaResearchSummaries(params: {
  simBaseline: ResearchSimulationOutput;
  simStress15x: ResearchSimulationOutput;
  r1ValidationByHypothesis: Partial<Record<HypothesisId, R1ValidationRow>>;
}): DukaHypothesisSummaryRow[] {
  const { simBaseline, simStress15x, r1ValidationByHypothesis } = params;

  return PRE_REGISTERED_HYPOTHESES.map((hyp) => {
    const baseAll = simBaseline.tradesByHypothesis[hyp.id] || [];
    const stressAll = simStress15x.tradesByHypothesis[hyp.id] || [];

    const baseSplit = getDukaScopeTrades(hyp.id, baseAll);
    const stressSplit = getDukaScopeTrades(hyp.id, stressAll);

    const baseTestR = baseSplit.testTrades.map((t) => t.netR);
    const baseEarlierR = baseSplit.earlierTrades.map((t) => t.netR);
    const stressTestR = stressSplit.testTrades.map((t) => t.netR);
    const stressEarlierR = stressSplit.earlierTrades.map((t) => t.netR);

    const earlier = computeHypothesisBlockStats(baseEarlierR, NUM_HYPOTHESES);
    const testOos = computeHypothesisBlockStats(baseTestR, NUM_HYPOTHESES);
    const survival = evaluateSurvival({
      learning: earlier,
      validation: testOos,
      minValidationTrades: MIN_VALIDATION_TRADES,
      numHypotheses: NUM_HYPOTHESES,
    });

    const stressEarlier = computeHypothesisBlockStats(stressEarlierR, NUM_HYPOTHESES);
    const stressTestOos = computeHypothesisBlockStats(stressTestR, NUM_HYPOTHESES);
    const stressSurvival = evaluateSurvival({
      learning: stressEarlier,
      validation: stressTestOos,
      minValidationTrades: MIN_VALIDATION_TRADES,
      numHypotheses: NUM_HYPOTHESES,
    });

    const r1Validation = r1ValidationByHypothesis[hyp.id] ?? null;
    let pooledInfoOnly: PooledBlockStats | null = null;
    if (r1Validation) {
      if (r1Validation.exactNetR) {
        const pooledStats = computeHypothesisBlockStats(
          [...baseTestR, ...r1Validation.exactNetR],
          NUM_HYPOTHESES
        );
        pooledInfoOnly = {
          trades: pooledStats.trades,
          wins: pooledStats.wins,
          losses: pooledStats.losses,
          winRatePct: pooledStats.winRatePct,
          avgR: pooledStats.avgR,
          totalR: pooledStats.totalR,
          sdR: pooledStats.sdR,
          seR: pooledStats.seR,
          ci95LowR: pooledStats.ci95LowR,
          ci95HighR: pooledStats.ci95HighR,
          tStat: pooledStats.tStat,
          pValueOneSided: pooledStats.pValueOneSided,
          passesBonferroni: pooledStats.passesBonferroni,
        };
      } else {
        pooledInfoOnly = computePooledSummaryStats(
          {
            trades: testOos.trades,
            wins: testOos.wins,
            avgR: testOos.avgR,
            totalR: testOos.totalR,
            sdR: testOos.sdR,
          },
          {
            trades: r1Validation.trades,
            wins: r1Validation.wins,
            avgR: r1Validation.avgR,
            totalR: r1Validation.totalR,
            sdR: r1Validation.sdR,
          },
          NUM_HYPOTHESES
        );
      }
    }

    return {
      id: hyp.id,
      shortName: hyp.shortName,
      description: hyp.description,
      scopeNote: baseSplit.scopeNote,
      earlier,
      testOos,
      survival,
      stressEarlier,
      stressTestOos,
      stressSurvival,
      r1Validation,
      pooledInfoOnly,
    };
  });
}

export function buildDukaResearchMarkdownReport(params: {
  generatedAtIso: string;
  paramHash: string;
  r1ReportPathLabel: string;
  simBaseline: ResearchSimulationOutput;
  simStress15x: ResearchSimulationOutput;
  summaries: DukaHypothesisSummaryRow[];
}): string {
  const {
    generatedAtIso,
    paramHash,
    r1ReportPathLabel,
    simBaseline,
    summaries,
  } = params;
  const { timeSplit, symbolsIncluded, h8SelectedRules } = simBaseline;

  const survivors = summaries.filter((s) => s.survival.verdict === 'SURVIVES');
  const stressSurvivors = summaries.filter((s) => s.stressSurvival.verdict === 'SURVIVES');
  const lines: string[] = [];

  lines.push('# Stage R3 Out-of-Sample Dukascopy Strategy Research Report');
  lines.push('');
  lines.push(`Generated: ${generatedAtIso}`);
  lines.push(`Pre-registered parameter hash (SHA-256): ${paramHash}`);
  lines.push(
    `Dataset: data/cache-duka (independent Dukascopy M1 bid/ask hourly UTC spreads, 1.0x baseline & 1.5x stress)`
  );
  lines.push(
    `Test period (UTC): ${fmtDateOnly(timeSplit.globalStartIso)} to ${fmtDateOnly(timeSplit.validationEndIso)} (~${Math.round(timeSplit.totalDays)} calendar days; R1 overlap 2025-11-24..2026-09-12 and R1 locked forward block 2026-09-12+ kept completely unread)`
  );
  lines.push(
    `Universe (${symbolsIncluded.length} non-synthetic symbols): ${symbolsIncluded.join(', ')}`
  );
  lines.push('');

  lines.push('## Plain-English Summary');
  lines.push('');
  lines.push(
    `**${survivors.length} of ${NUM_HYPOTHESES} hypotheses survived** fresh out-of-sample testing on independent Dukascopy data after hourly UTC spread costs and Bonferroni multiple-testing correction (and **${stressSurvivors.length} of ${NUM_HYPOTHESES}** survived under the 1.5x spread stress test).`
  );
  lines.push('');
  if (survivors.length > 0) {
    lines.push(
      `Surviving hypothesis/hypotheses (1.0x hourly spreads): ${survivors
        .map(
          (s) =>
            `${s.id} (${s.shortName}: n=${s.testOos.trades}, avg=${fmtR(s.testOos.avgR)}, 95% CI=${fmtCi(s.testOos)}, p=${fmtP(s.testOos.pValueOneSided)}; 1.5x stress avg=${fmtR(s.stressTestOos.avgR)}, verdict=${s.stressSurvival.verdict})`
        )
        .join('; ')}.`
    );
  } else {
    lines.push(
      'None of the 8 pre-registered hypotheses cleared all survival gates on the fresh Dukascopy out-of-sample test (at least 100 trades, positive average R after hourly UTC spread costs, 95% CI strictly above 0, Bonferroni-corrected p < 0.00625, and non-negative earlier-half average R).'
    );
  }
  lines.push('');
  lines.push('These results are historical and do not predict future performance.');
  lines.push('');
  lines.push(
    `- **Parameter integrity**: Computed SHA-256 of all fixed parameters in \`scripts/research/hypotheses.ts\` (\`${paramHash}\`) and verified exact equality with \`${r1ReportPathLabel}\`.`
  );
  lines.push(
    `- **Out-of-sample protocol**: H1–H7 ran strictly as registered across the full ${fmtDateOnly(timeSplit.globalStartIso)}..${fmtDateOnly(timeSplit.validationEndIso)} window (~${Math.round(timeSplit.totalDays)} days), with the first 50% (${fmtDateOnly(timeSplit.globalStartIso)}..${fmtDateOnly(timeSplit.learningEndIso)}) also checked as the earlier-half stability gate. H8 selected \`(symbol, UTC hour)\` pairs strictly on the first 50% and tested out-of-sample on the remaining 50% (${fmtDateOnly(timeSplit.learningEndIso)}..${fmtDateOnly(timeSplit.validationEndIso)}).`
  );
  lines.push(
    `- **Spread cost model**: Every trade deducted that symbol's measured Dukascopy average spread for its entry UTC hour from \`data/cache-duka/spreads.json\`, plus a 1.5x spread stress test.`
  );
  lines.push(
    `- **Survival rule**: Must pass ALL five checks: (1) test trades >= ${MIN_VALIDATION_TRADES}, (2) test avg R > 0 after costs, (3) 95% CI excludes 0, (4) one-sided p-value < ${BONFERRONI_ALPHA.toFixed(5)} (0.05 / ${NUM_HYPOTHESES} Bonferroni), (5) earlier-block avg R >= 0.`
  );
  lines.push('');

  lines.push('## 1. Fresh Out-of-Sample Results (1.0x Measured Hourly UTC Spreads)');
  lines.push('');
  lines.push(
    '| ID | Strategy | Scope | Trades | Win Rate | Avg R | Total R | Max DD (R) | 95% CI (Avg R) | p-value (Avg R > 0) | Bonf. (<0.00625) | Min Detectable Avg R (80% Power) | Earlier-Half Avg R | Verdict |'
  );
  lines.push('|---|---|---|---:|---:|---:|---:|---:|---|---:|:---:|---:|---:|---|');

  for (const row of summaries) {
    const t = row.testOos;
    const powerStr =
      t.minDetectableAvgR80Bonf !== null
        ? `+${t.minDetectableAvgR80Bonf.toFixed(4)}R (uncorr: +${(t.minDetectableAvgR80Uncorr ?? 0).toFixed(4)}R)`
        : 'N/A (n < 2)';
    const earlierStr = row.earlier.trades > 0 ? `${fmtR(row.earlier.avgR)} (n=${row.earlier.trades})` : 'N/A (n=0)';
    lines.push(
      `| ${row.id} | ${row.shortName} | ${row.scopeNote} | ${t.trades} | ${t.winRatePct.toFixed(2)}% | ${fmtR(t.avgR)} | ${fmtR(t.totalR)} | ${t.maxDrawdownR.toFixed(2)}R | ${fmtCi(t)} | ${fmtP(t.pValueOneSided)} | ${t.passesBonferroni ? 'YES' : 'NO'} | ${powerStr} | ${earlierStr} | **${row.survival.verdict}** |`
    );
  }
  lines.push('');

  lines.push('## 2. 1.5x Spread Stress Test Results');
  lines.push('');
  lines.push(
    '| ID | 1.0x Avg R | 1.5x Trades | 1.5x Win Rate | 1.5x Avg R | 1.5x Total R | 1.5x 95% CI | 1.5x p-value | 1.5x Bonf. | 1.5x Verdict & Reason |'
  );
  lines.push('|---|---:|---:|---:|---:|---:|---|---:|:---:|---|');
  for (const row of summaries) {
    const st = row.stressTestOos;
    const detail =
      row.stressSurvival.verdict === 'SURVIVES'
        ? '**SURVIVES** — cleared all 5 criteria under 1.5x spreads'
        : `**DOES NOT SURVIVE** — ${row.stressSurvival.failureReasons.join('; ')}`;
    lines.push(
      `| ${row.id} | ${fmtR(row.testOos.avgR)} | ${st.trades} | ${st.winRatePct.toFixed(2)}% | ${fmtR(st.avgR)} | ${fmtR(st.totalR)} | ${fmtCi(st)} | ${fmtP(st.pValueOneSided)} | ${st.passesBonferroni ? 'YES' : 'NO'} | ${detail} |`
    );
  }
  lines.push('');

  lines.push('## 3. Statistical Power Summary (Dukascopy OOS Sample)');
  lines.push('');
  lines.push(
    `At Bonferroni-corrected one-sided alpha = ${BONFERRONI_ALPHA.toFixed(5)} and 80% statistical power, the smallest average R per trade each sample can reliably detect is:`
  );
  lines.push('');
  for (const row of summaries) {
    const t = row.testOos;
    if (t.minDetectableAvgR80Bonf !== null && t.sdR !== null) {
      lines.push(
        `- **${row.id}** (n=${t.trades}, SD=${t.sdR.toFixed(3)}R): smallest detectable avg R = **+${t.minDetectableAvgR80Bonf.toFixed(4)}R** per trade (single-test 5% threshold: +${(t.minDetectableAvgR80Uncorr ?? 0).toFixed(4)}R).`
      );
    } else {
      lines.push(`- **${row.id}** (n=${t.trades}): insufficient sample size (n < 2) to compute statistical power.`);
    }
  }
  lines.push('');

  lines.push('## 4. H8 First-50% Learning Selection Log');
  lines.push('');
  if (h8SelectedRules.length === 0) {
    lines.push(
      '- Zero `(symbol, UTC hour)` pairs met `|t| >= 2.0` (with n >= 20) in the first 50% of 2023-11-24..2025-11-24.'
    );
  } else {
    lines.push(
      `- ${h8SelectedRules.length} \`(symbol, UTC hour)\` pairs met \`|t| >= 2.0\` in the first 50% and were tested frozen in the second 50%:`
    );
    for (const rule of h8SelectedRules.slice(0, 30)) {
      lines.push(
        `  - ${rule.symbol} @ ${String(rule.utcHour).padStart(2, '0')}:00 UTC -> ${rule.direction} (first-50% n=${rule.learningCount}, t=${rule.learningTStat.toFixed(2)})`
      );
    }
    if (h8SelectedRules.length > 30) {
      lines.push(`  - ...and ${h8SelectedRules.length - 30} additional symbol-hour pairs.`);
    }
  }
  lines.push('');

  lines.push('## 5. Pooled Summary: Dukascopy OOS + R1 Validation (INFORMATION-ONLY)');
  lines.push('');
  lines.push(
    '> **INFORMATION-ONLY**: This table pools the fresh Dukascopy out-of-sample results (1.0x spreads) with the Stage R1 validation block (`reports/research-2026-11-30.md`) strictly for reference. It is **not** used for hypothesis selection, parameter tuning, or survival decisions.'
  );
  lines.push('');
  lines.push(
    '| ID | Strategy | Duka OOS Trades | Duka Avg R | R1 Val Trades | R1 Val Avg R | Pooled Trades | Pooled Win Rate | Pooled Avg R | Pooled Total R | Pooled 95% CI | Pooled p-value | Pooled Bonf. |'
  );
  lines.push('|---|---|---:|---:|---:|---:|---:|---:|---:|---:|---|---:|:---:|');

  for (const row of summaries) {
    const d = row.testOos;
    const r1 = row.r1Validation;
    const p = row.pooledInfoOnly;
    if (!r1 || !p) {
      lines.push(
        `| ${row.id} | ${row.shortName} | ${d.trades} | ${fmtR(d.avgR)} | N/A | N/A | N/A | N/A | N/A | N/A | N/A | N/A | N/A |`
      );
      continue;
    }
    const ciStr =
      p.ci95LowR !== null && p.ci95HighR !== null
        ? `[${fmtR(p.ci95LowR)}, ${fmtR(p.ci95HighR)}]`
        : 'N/A';
    lines.push(
      `| ${row.id} | ${row.shortName} | ${d.trades} | ${fmtR(d.avgR)} | ${r1.trades} | ${fmtR(r1.avgR)} | ${p.trades} | ${p.winRatePct.toFixed(2)}% | ${fmtR(p.avgR)} | ${fmtR(p.totalR)} | ${ciStr} | ${fmtP(p.pValueOneSided)} | ${p.passesBonferroni ? 'YES' : 'NO'} |`
    );
  }
  lines.push('');

  const markdown = lines.join('\n');
  if (/\baccuracy\b/i.test(markdown) || /probability of winning/i.test(markdown)) {
    throw new Error('Report contains forbidden wording ("accuracy" or "probability of winning").');
  }
  return markdown;
}

export function buildDukaResearchTradesCsv(
  simBaseline: ResearchSimulationOutput,
  simStress15x: ResearchSimulationOutput
): string {
  const headers = [
    'spread_multiplier',
    'hypothesis_id',
    'hypothesis_name',
    'block',
    'symbol',
    'entry_time_iso',
    'exit_time_iso',
    'direction',
    'entry_price',
    'stop_loss',
    'take_profit',
    'exit_reason',
    'gross_r',
    'cost_r',
    'net_r',
  ];

  const rows = [headers.join(',')];
  const sets: Array<{ mult: string; sim: ResearchSimulationOutput }> = [
    { mult: '1.0', sim: simBaseline },
    { mult: '1.5', sim: simStress15x },
  ];

  for (const { mult, sim } of sets) {
    const allTrades: ResearchTradeRecord[] = Object.values(sim.tradesByHypothesis).flat();
    allTrades.sort(
      (a, b) => a.entryTimeSec - b.entryTimeSec || a.hypothesisId.localeCompare(b.hypothesisId)
    );
    for (const t of allTrades) {
      const safeName = `"${t.hypothesisName.replace(/"/g, '""')}"`;
      rows.push(
        [
          mult,
          t.hypothesisId,
          safeName,
          t.block,
          t.symbol,
          t.entryTimeIso,
          t.exitTimeIso,
          t.direction,
          t.entryPrice,
          t.stopLoss,
          t.takeProfit,
          t.exitReason,
          t.grossR.toFixed(5),
          t.costR.toFixed(5),
          t.netR.toFixed(5),
        ].join(',')
      );
    }
  }

  return rows.join('\n') + '\n';
}

function roundR4(val: number): number {
  return parseFloat(val.toFixed(4));
}

export function buildR1ResearchSummaryJson(params: {
  generatedAtIso: string;
  sim: ResearchSimulationOutput;
  summaries: HypothesisSummaryRow[];
}): ResearchSummary {
  const { generatedAtIso, sim, summaries } = params;
  const allTrades = Object.values(sim.tradesByHypothesis).flat();
  const learningCount = allTrades.filter((t) => t.block === 'learning').length;
  const valNetR = allTrades.filter((t) => t.block === 'validation').map((t) => t.netR);
  const pooledVal = computeHypothesisBlockStats(valNetR, NUM_HYPOTHESES);

  return ResearchSummarySchema.parse({
    kind: 'research',
    generatedAt: generatedAtIso,
    dateRange: {
      start: fmtDateOnly(sim.timeSplit.globalStartIso),
      end: fmtDateOnly(sim.lockedForwardBlock.endIso),
    },
    dataSource: 'Deriv historical candles (1.0x per-symbol spreads)',
    groups: [
      { name: 'Learning (50%)', trades: learningCount },
      { name: 'Validation (30%)', trades: valNetR.length },
      { name: 'Locked forward (20%)', trades: 0 },
    ],
    pooled: {
      trades: pooledVal.trades,
      avgR: pooledVal.trades > 0 ? roundR4(pooledVal.avgR) : null,
      winRatePct: pooledVal.trades > 0 ? pooledVal.winRatePct : null,
      ci95LowR: pooledVal.ci95LowR !== null ? roundR4(pooledVal.ci95LowR) : null,
      ci95HighR: pooledVal.ci95HighR !== null ? roundR4(pooledVal.ci95HighR) : null,
    },
    hypotheses: summaries.map((s) => ({
      id: s.id,
      name: s.shortName,
      trades: s.validation.trades,
      avgR: s.validation.trades > 0 ? roundR4(s.validation.avgR) : null,
      ci95LowR: s.validation.ci95LowR !== null ? roundR4(s.validation.ci95LowR) : null,
      ci95HighR: s.validation.ci95HighR !== null ? roundR4(s.validation.ci95HighR) : null,
      survived: s.survival.verdict === 'SURVIVES',
    })),
  });
}

export function buildDukaResearchSummaryJson(params: {
  generatedAtIso: string;
  simBaseline: ResearchSimulationOutput;
  simStress15x: ResearchSimulationOutput;
  summaries: DukaHypothesisSummaryRow[];
}): ResearchSummary {
  const { generatedAtIso, simBaseline, simStress15x, summaries } = params;

  const baseEvalTrades: ResearchTradeRecord[] = [];
  const stressEvalTrades: ResearchTradeRecord[] = [];
  for (const hyp of PRE_REGISTERED_HYPOTHESES) {
    const baseAll = simBaseline.tradesByHypothesis[hyp.id] || [];
    const stressAll = simStress15x.tradesByHypothesis[hyp.id] || [];
    const baseSplit = getDukaScopeTrades(hyp.id, baseAll);
    const stressSplit = getDukaScopeTrades(hyp.id, stressAll);
    baseEvalTrades.push(...baseSplit.testTrades);
    stressEvalTrades.push(...stressSplit.testTrades);
  }

  const pooledOos = computeHypothesisBlockStats(
    baseEvalTrades.map((t) => t.netR),
    NUM_HYPOTHESES
  );

  return ResearchSummarySchema.parse({
    kind: 'research',
    generatedAt: generatedAtIso,
    dateRange: {
      start: fmtDateOnly(simBaseline.timeSplit.globalStartIso),
      end: fmtDateOnly(simBaseline.timeSplit.validationEndIso),
    },
    dataSource: 'Dukascopy historical M1 bid/ask candles (1.0x measured hourly UTC spreads)',
    groups: [
      { name: 'Out-of-sample (1.0x spread)', trades: baseEvalTrades.length },
      { name: 'Spread stress (1.5x)', trades: stressEvalTrades.length },
    ],
    pooled: {
      trades: pooledOos.trades,
      avgR: pooledOos.trades > 0 ? roundR4(pooledOos.avgR) : null,
      winRatePct: pooledOos.trades > 0 ? pooledOos.winRatePct : null,
      ci95LowR: pooledOos.ci95LowR !== null ? roundR4(pooledOos.ci95LowR) : null,
      ci95HighR: pooledOos.ci95HighR !== null ? roundR4(pooledOos.ci95HighR) : null,
    },
    hypotheses: summaries.map((s) => ({
      id: s.id,
      name: s.shortName,
      trades: s.testOos.trades,
      avgR: s.testOos.trades > 0 ? roundR4(s.testOos.avgR) : null,
      ci95LowR: s.testOos.ci95LowR !== null ? roundR4(s.testOos.ci95LowR) : null,
      ci95HighR: s.testOos.ci95HighR !== null ? roundR4(s.testOos.ci95HighR) : null,
      survived: s.survival.verdict === 'SURVIVES',
    })),
  });
}
