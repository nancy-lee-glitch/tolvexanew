# Stage K3 Longer-Horizon Binary Research Report (Dukascopy 2005–2025)

Generated: 2026-12-16T14:40:42.593Z
Pre-registered parameter hash (SHA-256): fa581868f1d308a1684c7d940ce9b82cb1a5c56ca58f5e95fbcaeb54b040a1bf
Dataset available: NO (place Dukascopy M5/M15/H1 CSVs in data/dukascopy-csv/ and run npm run data:duka-csv)
Time splits: Learning 2005-01-01..2018-12-31 | Validation 2019-01-01..2022-12-31 | LOCKED 2023-01-01..2025-12-31
Break-even benchmark (at 85% payout): 54.05% (with 95% Wilson CI strictly above 54.05% and Bonferroni p < 0.00833)

Market information, not financial advice. No result is guaranteed. Past behaviour does not predict the next trade.

## Horizon Summary

| Horizon | Data TF | Status | Sample (n) | Historical Rate | 95% Wilson CI | Break-even | Summary |
|---|---|---|---:|---:|---|---:|---|
| 5m | M5 | **NOT YET TESTED** | 0 | Untested | N/A | 54.05% | Not yet tested — treat as information only |
| 10m | M5 | **NOT YET TESTED** | 0 | Untested | N/A | 54.05% | Not yet tested — treat as information only |
| 15m | M15 | **NOT YET TESTED** | 0 | Untested | N/A | 54.05% | Not yet tested — treat as information only |
| 30m | M15 | **NOT YET TESTED** | 0 | Untested | N/A | 54.05% | Not yet tested — treat as information only |
| 60m | H1 | **NOT YET TESTED** | 0 | Untested | N/A | 54.05% | Not yet tested — treat as information only |

## Pre-Registered Hypotheses (6 Max)

| ID | Horizon | Data TF | Strategy | Learning (2005–2018) | Validation (2019–2022) | Locked (2023–2025) | Verdict | Notes |
|---|---|---|---|---|---|---|---|---|
| L1 | 60m | H1 | H4+H1 EMA trend continuation (60m) | Untested | Untested | Untested | **NOT YET TESTED** | Required historical bar data not yet imported for this hypothesis. |
| L2 | 60m | H1 | D1+H4+H1 pullback to EMA21 (60m) | Untested | Untested | Untested | **NOT YET TESTED** | Required historical bar data not yet imported for this hypothesis. |
| L3 | 30m | M15 | London/NY overlap M15 trend (30m) | Untested | Untested | Untested | **NOT YET TESTED** | Required historical bar data not yet imported for this hypothesis. |
| L4 | 15m | M15 | M15 momentum with H1+H4 alignment (15m) | Untested | Untested | Untested | **NOT YET TESTED** | Required historical bar data not yet imported for this hypothesis. |
| L5 | 10m | M5 | M5 EMA+RSI with M15+H1 trend (10m) | Untested | Untested | Untested | **NOT YET TESTED** | Required historical bar data not yet imported for this hypothesis. |
| L6 | 5m | M5 | M5 pullback to EMA21 with M15+H1 trend (5m) | Untested | Untested | Untested | **NOT YET TESTED** | Required historical bar data not yet imported for this hypothesis. |
