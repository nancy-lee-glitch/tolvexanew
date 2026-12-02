/**
 * testResultsSchema.ts — Shared Zod schemas for machine-readable test summaries
 * and the published public/test-results.json bundle (Stage P2).
 *
 * Strict objects forbid raw trade arrays or unvalidated extra fields.
 */

import { z } from 'zod';

const isoTimestampSchema = z
  .string()
  .min(1)
  .refine((val) => Number.isFinite(Date.parse(val)) && /\d{4}-\d{2}-\d{2}T/.test(val), {
    message: 'Expected a valid ISO-8601 timestamp string',
  });

export const DateRangeSchema = z
  .object({
    start: z.string().min(1),
    end: z.string().min(1),
  })
  .strict();

export const GroupTradeCountSchema = z
  .object({
    name: z.string().min(1),
    trades: z.number().int().nonnegative(),
  })
  .strict();

export const BacktestMt5SummarySchema = z
  .object({
    trades: z.number().int().nonnegative(),
    avgR: z.number().finite().nullable(),
    winRatePct: z.number().finite().min(0).max(100).nullable(),
    ci95LowR: z.number().finite().nullable(),
    ci95HighR: z.number().finite().nullable(),
    groups: z.array(GroupTradeCountSchema),
  })
  .strict();

export const BacktestBinarySummarySchema = z
  .object({
    trades: z.number().int().nonnegative(),
    winRatePct: z.number().finite().min(0).max(100).nullable(),
    ci95LowPct: z.number().finite().min(0).max(100).nullable(),
    ci95HighPct: z.number().finite().min(0).max(100).nullable(),
    payoutPct: z.number().finite().positive().max(100),
    breakEvenWinRatePct: z.number().finite().positive().max(100),
    groups: z.array(GroupTradeCountSchema),
  })
  .strict();

export const BacktestSummarySchema = z
  .object({
    kind: z.literal('backtest'),
    generatedAt: isoTimestampSchema,
    dateRange: DateRangeSchema,
    dataSource: z.string().min(1),
    mt5: BacktestMt5SummarySchema,
    binary: BacktestBinarySummarySchema,
  })
  .strict();

export const ResearchHypothesisSummarySchema = z
  .object({
    id: z.string().min(1),
    name: z.string().min(1),
    trades: z.number().int().nonnegative(),
    avgR: z.number().finite().nullable(),
    ci95LowR: z.number().finite().nullable(),
    ci95HighR: z.number().finite().nullable(),
    survived: z.boolean(),
  })
  .strict();

export const ResearchPooledSummarySchema = z
  .object({
    trades: z.number().int().nonnegative(),
    avgR: z.number().finite().nullable(),
    winRatePct: z.number().finite().min(0).max(100).nullable(),
    ci95LowR: z.number().finite().nullable(),
    ci95HighR: z.number().finite().nullable(),
  })
  .strict();

export const ResearchSummarySchema = z
  .object({
    kind: z.literal('research'),
    generatedAt: isoTimestampSchema,
    dateRange: DateRangeSchema,
    dataSource: z.string().min(1),
    groups: z.array(GroupTradeCountSchema),
    pooled: ResearchPooledSummarySchema,
    hypotheses: z.array(ResearchHypothesisSummarySchema).min(1),
  })
  .strict();

export const PublishedTestResultsSchema = z
  .object({
    schemaVersion: z.literal(1),
    publishedAt: isoTimestampSchema,
    backtest: BacktestSummarySchema.nullable(),
    research: ResearchSummarySchema.nullable(),
  })
  .strict();

export type GroupTradeCount = z.infer<typeof GroupTradeCountSchema>;
export type BacktestSummary = z.infer<typeof BacktestSummarySchema>;
export type ResearchHypothesisSummary = z.infer<typeof ResearchHypothesisSummarySchema>;
export type ResearchSummary = z.infer<typeof ResearchSummarySchema>;
export type PublishedTestResults = z.infer<typeof PublishedTestResultsSchema>;
