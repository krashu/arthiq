"use client";

/**
 * Tier 1: 5-Second Daily Financial Pulse Ribbon (PRD §F8 View 1 & Daily Operational Cockpit).
 *
 * Sits directly above the fold providing instant situational awareness:
 * 1. Total Net Worth (authoritative scalar, honest freshness state, 30d/1y deltas, asset/Khata breakdown)
 * 2. Liquid Working Capital (Bank + Cash incl. overdrafts, baseline-derived runway, top accounts)
 * 3. Month Spend Pacing (current IST month spend vs. monthly_baseline_paise pacing, links to /spending)
 * 4. Action & Attention Hub (pending statement reviews, Khata dues, unpriced/null-NAV holdings,
 *    uncategorized transactions, + Add transaction, Import statement CTA)
 * + 3-step FTUE onboarding checklist when `accounts.length === 0`.
 */

import { Fragment } from "react";
import Link from "next/link";
import { useQuery } from "@tanstack/react-query";

import { Sensitive } from "@/components/balance-visibility";
import { Eyebrow } from "@/components/ui/eyebrow";
import { MONO } from "@/components/ui/table";
import {
  getNetWorthSummary,
  listHoldings,
  listPendingImports,
  listPeriodTotals,
  listTransactions,
  type OverviewResponse,
} from "@/lib/api/client";
import {
  daysInCalendarMonth,
  istDateParts,
  istMonthAnchor,
  monthRange,
  toIstYMD,
} from "@/lib/dates";
import { compactINR, formatDate, formatINR, formatMonthYear } from "@/lib/format";
import { STALENESS_WARN_DAYS } from "@/lib/investments";
import { usePriceStatus } from "@/lib/queries/prices";
import { cn } from "@/lib/utils";

interface DailyPulseRibbonProps {
  overview?: OverviewResponse;
  isLoading?: boolean;
}

export function DailyPulseRibbon({ overview, isLoading }: DailyPulseRibbonProps) {
  const now = new Date();
  const ist = istDateParts(now);
  const currentDay = ist.day;
  const daysInMonth = daysInCalendarMonth(ist.year, ist.month);
  const pctElapsed = Math.min(
    100,
    Math.max(1, Math.round((currentDay / daysInMonth) * 100)),
  );
  const monthAnchor = istMonthAnchor(now);
  const todayIstYmd = toIstYMD(now);

  // 1. Net Worth Summary (for 30d/1y deltas and asset/Khata breakdown)
  const summaryQuery = useQuery({
    queryKey: ["net-worth", "summary"],
    queryFn: () => getNetWorthSummary(),
  });
  const summary = summaryQuery.data;

  // 2. Pending Imports (for Action Hub)
  const pendingQuery = useQuery({
    queryKey: ["imports", "pending"],
    queryFn: listPendingImports,
  });
  const totalPending = (pendingQuery.data ?? []).reduce(
    (n, b) => n + b.pending_count,
    0,
  );

  // 3. Current IST Month Spending (for Month Spend Pacing)
  const { date_from: monthStart, date_to: monthEnd } = monthRange(monthAnchor);
  const monthTotalsQuery = useQuery({
    queryKey: ["dashboards", "period-totals", { start: monthStart, end: monthEnd }],
    queryFn: () => listPeriodTotals({ start: monthStart, end: monthEnd }),
  });

  // 4. Holdings & Price status (for nullNav / staleness / honest freshness)
  const holdingsQuery = useQuery({
    queryKey: ["holdings"],
    queryFn: listHoldings,
  });
  const holdings = holdingsQuery.data?.holdings ?? [];
  const nullNavCount = holdings.filter(
    (h) => h.current_nav == null || h.price_source == null,
  ).length;
  const staleHoldingsCount = holdings.filter(
    (h) =>
      h.nav_staleness_days != null &&
      h.nav_staleness_days >= STALENESS_WARN_DAYS,
  ).length;

  const { data: priceStatus } = usePriceStatus();

  // 5. Uncategorized confirmed spend count (for Action Hub triage)
  const uncategorizedQuery = useQuery({
    queryKey: ["transactions", { triage: "uncategorized" }],
    queryFn: () => listTransactions({ transaction_type: ["spend"], limit: 500 }),
  });
  const uncategorizedSpendRows = uncategorizedQuery.data ?? [];
  const spendScanCapped = uncategorizedSpendRows.length >= 500;
  const uncategorizedCount = uncategorizedSpendRows.filter(
    (t) => t.transaction_type === "spend" && t.category_id == null,
  ).length;

  const rawExpensePaise = monthTotalsQuery.data?.expense_paise ?? 0;
  const monthSpendPaise = Math.max(0, -rawExpensePaise);
  const baselinePaise = overview?.monthly_baseline_paise ?? 0;

  // Month Spend Pacing vs. monthly_baseline_paise
  const pctOfBaseline =
    baselinePaise > 0 ? Math.round((monthSpendPaise / baselinePaise) * 100) : null;
  const expectedToDatePaise =
    baselinePaise > 0 ? (baselinePaise * currentDay) / daysInMonth : 0;
  const overBaseline = baselinePaise > 0 && monthSpendPaise > baselinePaise;
  const aheadOfPace =
    baselinePaise > 0 &&
    !overBaseline &&
    monthSpendPaise > expectedToDatePaise * 1.1;
  const paceLabel = overBaseline
    ? "Over baseline"
    : aheadOfPace
      ? "Ahead of pace"
      : "On pace";

  // Derive Liquid Cash (Bank + Cash accounts, including overdrawn negative balances)
  const accounts = overview?.accounts ?? [];
  const liquidAccounts = accounts.filter(
    (a) =>
      (a.type === "bank" || a.type === "cash") &&
      (!a.archived || a.balance_paise !== 0),
  );
  const liquidPaise = liquidAccounts.reduce((sum, a) => sum + a.balance_paise, 0);

  // Runway buffer in months from monthly_baseline_paise; "—" when baseline spend is 0
  const runwayLabel =
    baselinePaise > 0
      ? `${Math.max(0, liquidPaise / baselinePaise).toFixed(1)} Mo`
      : "—";

  // Top 2 non-zero liquid accounts by balance descending
  const topLiquidAccounts = [...liquidAccounts]
    .filter((a) => a.balance_paise !== 0)
    .sort((a, b) => b.balance_paise - a.balance_paise)
    .slice(0, 2);

  // Net worth values
  const netWorthPaise = summary?.net_worth_paise ?? overview?.net_worth_paise ?? 0;
  const assetsPaise = summary?.assets_paise ?? 0;
  const liabilitiesPaise = summary?.liabilities_paise ?? 0;
  const summaryPeerPayables = summary?.breakdown?.peer_payables_paise ?? 0;
  const summaryBankCash = summary?.breakdown?.bank_cash_paise ?? 0;

  // Valuation honesty counts
  const fxUnavailableCount = overview?.fx_unavailable_count ?? 0;
  const unpricedCount = Math.max(fxUnavailableCount, nullNavCount);

  // Peer receivables and payables
  const peerReceivables = overview?.peer_receivables_paise ?? 0;
  const peerPayables = overview?.peer_payables_paise ?? 0;

  const delta30dPct = summary?.delta_30d_pct;
  const delta1yPct = summary?.delta_1y_pct;

  // Honest freshness badge for Tile 1 (replaces hardcoded "Live")
  const hasMarketHoldings = holdings.some((h) => h.pricing_mode === "market");
  const hasPriceErrors =
    (priceStatus?.last_run?.error_categories?.length ?? 0) > 0 ||
    priceStatus?.last_run?.outcome === "failed";
  let freshnessText = "Loading…";
  let freshnessTone =
    "bg-muted text-muted-foreground";
  if (summaryQuery.isError) {
    freshnessText = "Summary unavailable";
    freshnessTone = "bg-rose-500/10 text-rose-700 dark:text-rose-300";
  } else if (priceStatus?.running) {
    freshnessText = "Updating prices…";
    freshnessTone = "bg-amber-500/10 text-amber-700 dark:text-amber-300";
  } else if (unpricedCount > 0) {
    freshnessText = `${unpricedCount} unpriced`;
    freshnessTone = "bg-amber-500/10 text-amber-700 dark:text-amber-300";
  } else if ((hasMarketHoldings && hasPriceErrors) || staleHoldingsCount > 0) {
    freshnessText = staleHoldingsCount > 0 ? "Stale prices" : "Check prices";
    freshnessTone = "bg-amber-500/10 text-amber-700 dark:text-amber-300";
  } else if (summary?.as_of) {
    freshnessText =
      summary.as_of === todayIstYmd
        ? "As of today"
        : `As of ${formatDate(summary.as_of)}`;
    freshnessTone = "bg-muted text-muted-foreground";
  }

  // FTUE 3-step checklist when settled overview has 0 accounts
  const showFtue = overview !== undefined && accounts.length === 0;
  const hasTransactions =
    uncategorizedSpendRows.length > 0 || totalPending > 0;
  const hasHoldings = holdings.length > 0;

  const hasTriageItems =
    totalPending > 0 ||
    peerReceivables > 0 ||
    peerPayables > 0 ||
    unpricedCount > 0 ||
    uncategorizedCount > 0 ||
    spendScanCapped;
  const hasTriageErrors =
    pendingQuery.isError || holdingsQuery.isError || uncategorizedQuery.isError;
  const triageSettled =
    overview !== undefined &&
    !pendingQuery.isPending &&
    !holdingsQuery.isPending &&
    !uncategorizedQuery.isPending;

  return (
    <div className="flex flex-col gap-3">
      {showFtue ? (
        <section
          aria-label="Getting started checklist"
          className="rounded-lg border border-primary/30 bg-primary/5 p-3.5"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <Eyebrow as="h2">Get started · 3-step setup</Eyebrow>
              <p className="mt-0.5 text-[12px] text-muted-foreground">
                Set up your accounts to unlock cashflow pacing, balances, and holdings tracking.
              </p>
            </div>
          </div>
          <ol className="mt-3 grid grid-cols-1 gap-2 sm:grid-cols-3">
            <li>
              <Link
                href="/settings/accounts"
                className="flex items-center justify-between gap-2 rounded-md border border-border bg-card px-3 py-2 text-[12px] font-medium text-foreground transition-colors hover:border-primary/50 hover:bg-muted/30"
              >
                <span className="flex items-center gap-2">
                  <span className="grid size-5 shrink-0 place-items-center rounded-full bg-primary/15 text-[11px] font-semibold text-primary">
                    1
                  </span>
                  <span>Add an account</span>
                </span>
                <span aria-hidden="true" className="text-[11px] text-primary">
                  →
                </span>
              </Link>
            </li>
            <li>
              <Link
                href="/imports/statements"
                className="flex items-center justify-between gap-2 rounded-md border border-border bg-card px-3 py-2 text-[12px] font-medium text-foreground transition-colors hover:border-primary/50 hover:bg-muted/30"
              >
                <span className="flex items-center gap-2">
                  <span
                    className={cn(
                      "grid size-5 shrink-0 place-items-center rounded-full text-[11px] font-semibold",
                      hasTransactions
                        ? "bg-emerald-500/15 text-emerald-600 dark:text-emerald-400"
                        : "bg-muted text-muted-foreground",
                    )}
                  >
                    {hasTransactions ? "✓" : "2"}
                  </span>
                  <span>Import a statement</span>
                </span>
                <span aria-hidden="true" className="text-[11px] text-muted-foreground">
                  →
                </span>
              </Link>
            </li>
            <li>
              <Link
                href="/investments"
                className="flex items-center justify-between gap-2 rounded-md border border-border bg-card px-3 py-2 text-[12px] font-medium text-foreground transition-colors hover:border-primary/50 hover:bg-muted/30"
              >
                <span className="flex items-center gap-2">
                  <span
                    className={cn(
                      "grid size-5 shrink-0 place-items-center rounded-full text-[11px] font-semibold",
                      hasHoldings
                        ? "bg-emerald-500/15 text-emerald-600 dark:text-emerald-400"
                        : "bg-muted text-muted-foreground",
                    )}
                  >
                    {hasHoldings ? "✓" : "3"}
                  </span>
                  <span>Add investments</span>
                </span>
                <span aria-hidden="true" className="text-[11px] text-muted-foreground">
                  →
                </span>
              </Link>
            </li>
          </ol>
        </section>
      ) : null}

      <section
        aria-label="Daily Financial Pulse"
        className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-4"
      >
        {/* ── Tile 1: Total Net Worth ── */}
        <div className="flex flex-col justify-between rounded-lg border border-border bg-card p-3.5 shadow-xs transition-shadow hover:shadow-sm">
          <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1">
            <Eyebrow as="h2">Total Net Worth</Eyebrow>
            <span
              className={cn(
                "inline-flex items-center gap-1.5 rounded-full px-2 py-0.5 text-[10.5px] font-medium",
                freshnessTone,
              )}
              title={
                unpricedCount > 0
                  ? `${unpricedCount} holding${unpricedCount === 1 ? "" : "s"} excluded due to missing NAV or FX rate`
                  : undefined
              }
            >
              {priceStatus?.running ? (
                <span
                  aria-hidden="true"
                  className="h-1.5 w-1.5 rounded-full bg-amber-500 animate-pulse"
                />
              ) : null}
              {freshnessText}
            </span>
          </div>

          <div className="my-2">
            <div
              className="text-[22px] font-semibold tracking-[-0.02em] text-foreground"
              style={MONO}
            >
              {isLoading && !overview ? (
                <span className="text-muted-foreground">—</span>
              ) : (
                <Sensitive>
                  {netWorthPaise < 0 ? "−" : ""}
                  {formatINR(Math.abs(netWorthPaise))}
                </Sensitive>
              )}
            </div>
            <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px]">
              {summaryQuery.isError ? (
                <span className="text-neg">30d / 1y deltas unavailable</span>
              ) : (
                <>
                  {delta30dPct != null ? (
                    <span
                      className={cn(
                        "font-medium",
                        delta30dPct >= 0 ? "text-pos" : "text-neg",
                      )}
                    >
                      {delta30dPct >= 0 ? "+" : ""}
                      {delta30dPct.toFixed(1)}% (30d)
                    </span>
                  ) : null}
                  {delta1yPct != null ? (
                    <span className="text-muted-foreground">
                      1y: {delta1yPct >= 0 ? "+" : ""}
                      {delta1yPct.toFixed(1)}%
                    </span>
                  ) : null}
                </>
              )}
            </div>
          </div>

          <div className="border-t border-border/40 pt-2 text-[10.5px] text-muted-foreground">
            {summaryQuery.isError ? (
              <span className="text-neg">Asset &amp; Khata breakdown unavailable</span>
            ) : summaryQuery.isPending || !summary ? (
              <span>Loading breakdown…</span>
            ) : (
              <>
                Assets <Sensitive>{compactINR(assetsPaise)}</Sensitive>
                {liabilitiesPaise > 0 ? (
                  <>
                    {" "}·{" "}
                    {summaryPeerPayables === 0 && summaryBankCash < 0
                      ? "Overdraft"
                      : summaryBankCash < 0 && summaryPeerPayables > 0
                        ? "Overdraft + Khata Debt"
                        : "Khata Debt"}{" "}
                    <Sensitive>{compactINR(liabilitiesPaise)}</Sensitive>
                  </>
                ) : (
                  " · No Khata Debt"
                )}
                {unpricedCount > 0 ? (
                  <span className="text-amber-600 dark:text-amber-400">
                    {" "}· Excludes {unpricedCount} unpriced
                  </span>
                ) : null}
              </>
            )}
          </div>
        </div>

        {/* ── Tile 2: Liquid Working Capital (Bank + Cash) ── */}
        <div className="flex flex-col justify-between rounded-lg border border-border bg-card p-3.5 shadow-xs transition-shadow hover:shadow-sm">
          <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1">
            <Eyebrow as="h2">Working Capital</Eyebrow>
            <span className="text-[10.5px] font-medium text-cyan-600 dark:text-cyan-400">
              Bank + Cash
            </span>
          </div>

          <div className="my-2">
            <div
              className={cn(
                "text-[22px] font-semibold tracking-[-0.02em]",
                liquidPaise < 0
                  ? "text-neg"
                  : "text-cyan-600 dark:text-cyan-400",
              )}
              style={MONO}
            >
              {isLoading && !overview ? (
                <span className="text-muted-foreground">—</span>
              ) : (
                <Sensitive>
                  {liquidPaise < 0 ? "−" : ""}
                  {formatINR(Math.abs(liquidPaise))}
                </Sensitive>
              )}
            </div>
            <div className="mt-1 text-[11px] text-muted-foreground">
              <span className="font-medium text-foreground">{runwayLabel}</span>{" "}
              Runway
              {topLiquidAccounts.map((a) => (
                <Fragment key={a.account_id}>
                  {" · "}
                  {a.name.split(" ")[0]}{" "}
                  <Sensitive>{compactINR(a.balance_paise)}</Sensitive>
                </Fragment>
              ))}
            </div>
          </div>

          <div className="border-t border-border/40 pt-2 text-[10.5px] text-muted-foreground">
            {liquidAccounts.length} Bank + Cash account
            {liquidAccounts.length === 1 ? "" : "s"}
          </div>
        </div>

        {/* ── Tile 3: Month Spend Pacing Intelligence ── */}
        <Link
          href="/spending"
          className="group flex flex-col justify-between rounded-lg border border-border bg-card p-3.5 shadow-xs transition-all hover:border-primary/40 hover:shadow-sm"
        >
          <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1">
            <Eyebrow as="h2">Spend · {formatMonthYear(monthAnchor)}</Eyebrow>
            <span className="text-[10.5px] font-medium text-muted-foreground group-hover:text-primary">
              Day {currentDay} of {daysInMonth} <span aria-hidden="true">↗</span>
            </span>
          </div>

          <div className="my-2">
            <div
              className="text-[22px] font-semibold tracking-[-0.02em] text-foreground"
              style={MONO}
            >
              {monthTotalsQuery.isLoading ? (
                <span className="text-muted-foreground">—</span>
              ) : monthTotalsQuery.isError ? (
                <span className="text-neg">—</span>
              ) : (
                <Sensitive>{formatINR(monthSpendPaise)}</Sensitive>
              )}
            </div>
            <div className="mt-1 text-[11px] text-muted-foreground">
              {monthTotalsQuery.isError ? (
                <span className="text-neg">Couldn’t load month spend</span>
              ) : pctOfBaseline !== null ? (
                <>
                  {pctOfBaseline}% of{" "}
                  <Sensitive>{compactINR(baselinePaise)}</Sensitive> baseline ·{" "}
                  <span
                    className={cn(
                      overBaseline
                        ? "font-medium text-neg"
                        : aheadOfPace
                          ? "font-medium text-amber-600 dark:text-amber-400"
                          : "",
                    )}
                  >
                    {paceLabel}
                  </span>
                </>
              ) : (
                <>{pctElapsed}% elapsed · No baseline yet</>
              )}
            </div>
          </div>

          <div className="border-t border-border/40 pt-2">
            <div
              role="progressbar"
              aria-label={
                pctOfBaseline !== null
                  ? "Monthly spend vs baseline"
                  : "Month elapsed"
              }
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={
                pctOfBaseline !== null
                  ? Math.min(100, Math.max(0, pctOfBaseline))
                  : pctElapsed
              }
              aria-valuetext={
                pctOfBaseline !== null
                  ? `${pctOfBaseline}% of monthly baseline (${pctElapsed}% of month elapsed)`
                  : `${pctElapsed}% of month elapsed`
              }
              title={
                pctOfBaseline !== null
                  ? `${pctOfBaseline}% of monthly baseline (${pctElapsed}% of month elapsed)`
                  : `${pctElapsed}% of month elapsed`
              }
              className="relative h-1.5 w-full overflow-hidden rounded-full bg-muted"
            >
              <div
                className={cn(
                  "h-full rounded-full transition-all duration-300",
                  overBaseline
                    ? "bg-neg"
                    : aheadOfPace
                      ? "bg-amber-500"
                      : "bg-primary/70",
                )}
                style={{
                  width: `${
                    pctOfBaseline !== null
                      ? Math.min(100, pctOfBaseline)
                      : pctElapsed
                  }%`,
                }}
              />
              {pctOfBaseline !== null ? (
                <span
                  aria-hidden="true"
                  className="absolute top-0 bottom-0 w-0.5 bg-foreground/40"
                  style={{ left: `${pctElapsed}%` }}
                />
              ) : null}
            </div>
          </div>
        </Link>

        {/* ── Tile 4: Action & Attention Hub ── */}
        <div className="flex flex-col justify-between rounded-lg border border-border bg-card p-3.5 shadow-xs transition-shadow hover:shadow-sm">
          <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1">
            <Eyebrow as="h2">Actions &amp; Attention</Eyebrow>
            <span className="text-[10.5px] text-muted-foreground">Triage</span>
          </div>

          <div className="my-2 flex flex-col gap-1.5">
            {pendingQuery.isError ? (
              <div className="rounded-md border border-rose-500/30 bg-rose-500/10 px-2 py-1 text-[11px] text-neg">
                Couldn’t check pending imports
              </div>
            ) : totalPending > 0 ? (
              <Link
                href="/imports/review"
                className="group flex items-center justify-between rounded-md border border-amber-500/30 bg-amber-500/10 px-2 py-1 text-[11.5px] font-medium text-amber-700 transition-colors hover:bg-amber-500/20 dark:text-amber-300"
              >
                <span className="flex items-center gap-1.5">
                  <span
                    aria-hidden="true"
                    className="h-1.5 w-1.5 rounded-full bg-amber-500 animate-pulse"
                  />
                  {totalPending} import{totalPending === 1 ? "" : "s"} to review
                </span>
                <span
                  aria-hidden="true"
                  className="text-[11px] opacity-70 transition-transform group-hover:translate-x-0.5"
                >
                  ↗
                </span>
              </Link>
            ) : null}

            {peerReceivables > 0 ? (
              <Link
                href="/friends"
                className="group flex items-center justify-between rounded-md border border-emerald-500/30 bg-emerald-500/10 px-2 py-1 text-[11.5px] font-medium text-emerald-700 transition-colors hover:bg-emerald-500/20 dark:text-emerald-300"
              >
                <span className="flex items-center gap-1.5">
                  <span
                    aria-hidden="true"
                    className="h-1.5 w-1.5 rounded-full bg-emerald-500"
                  />
                  Collect <Sensitive>{compactINR(peerReceivables)}</Sensitive>
                </span>
                <span
                  aria-hidden="true"
                  className="text-[11px] opacity-70 transition-transform group-hover:translate-x-0.5"
                >
                  ↗
                </span>
              </Link>
            ) : null}

            {peerPayables > 0 ? (
              <Link
                href="/friends"
                className="group flex items-center justify-between rounded-md border border-rose-500/30 bg-rose-500/10 px-2 py-1 text-[11.5px] font-medium text-rose-700 transition-colors hover:bg-rose-500/20 dark:text-rose-300"
              >
                <span className="flex items-center gap-1.5">
                  <span
                    aria-hidden="true"
                    className="h-1.5 w-1.5 rounded-full bg-rose-500"
                  />
                  Pay <Sensitive>{compactINR(peerPayables)}</Sensitive>
                </span>
                <span
                  aria-hidden="true"
                  className="text-[11px] opacity-70 transition-transform group-hover:translate-x-0.5"
                >
                  ↗
                </span>
              </Link>
            ) : null}

            {holdingsQuery.isError ? (
              <div className="rounded-md border border-rose-500/30 bg-rose-500/10 px-2 py-1 text-[11px] text-neg">
                Couldn’t check holding prices
              </div>
            ) : unpricedCount > 0 ? (
              <Link
                href="/holdings"
                className="group flex items-center justify-between rounded-md border border-amber-500/30 bg-amber-500/10 px-2 py-1 text-[11.5px] font-medium text-amber-700 transition-colors hover:bg-amber-500/20 dark:text-amber-300"
              >
                <span className="flex items-center gap-1.5">
                  <span
                    aria-hidden="true"
                    className="h-1.5 w-1.5 rounded-full bg-amber-500"
                  />
                  {unpricedCount} holding{unpricedCount === 1 ? "" : "s"} missing
                  NAV/FX
                </span>
                <span
                  aria-hidden="true"
                  className="text-[11px] opacity-70 transition-transform group-hover:translate-x-0.5"
                >
                  ↗
                </span>
              </Link>
            ) : null}

            {uncategorizedQuery.isError ? (
              <div className="rounded-md border border-rose-500/30 bg-rose-500/10 px-2 py-1 text-[11px] text-neg">
                Couldn’t check uncategorized txns
              </div>
            ) : uncategorizedCount > 0 ? (
              <Link
                href="/expenses"
                title={
                  spendScanCapped
                    ? "Based on the 500 most recent spend transactions; older rows may also need categories"
                    : undefined
                }
                className="group flex items-center justify-between rounded-md border border-border bg-muted/40 px-2 py-1 text-[11.5px] font-medium text-foreground transition-colors hover:bg-muted"
              >
                <span className="flex items-center gap-1.5">
                  <span
                    aria-hidden="true"
                    className="h-1.5 w-1.5 rounded-full bg-muted-foreground"
                  />
                  {uncategorizedCount}
                  {spendScanCapped ? "+" : ""} uncategorized txn
                  {uncategorizedCount === 1 && !spendScanCapped ? "" : "s"}
                </span>
                <span
                  aria-hidden="true"
                  className="text-[11px] opacity-70 transition-transform group-hover:translate-x-0.5"
                >
                  ↗
                </span>
              </Link>
            ) : spendScanCapped ? (
              <Link
                href="/expenses"
                title="Only the 500 most recent spend transactions were checked"
                className="group flex items-center justify-between rounded-md border border-border bg-muted/40 px-2 py-1 text-[11.5px] font-medium text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
              >
                <span>0 uncategorized in last 500 spends</span>
                <span
                  aria-hidden="true"
                  className="text-[11px] opacity-70 transition-transform group-hover:translate-x-0.5"
                >
                  ↗
                </span>
              </Link>
            ) : null}

            {!hasTriageItems && !hasTriageErrors && triageSettled ? (
              <div className="flex items-center gap-1.5 py-1 text-[11.5px] text-muted-foreground">
                <span
                  aria-hidden="true"
                  className="h-1.5 w-1.5 rounded-full bg-emerald-500"
                />
                All caught up · zero pending items
              </div>
            ) : null}
          </div>

          <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1 border-t border-border/40 pt-2 text-[10.5px]">
            <Link
              href="/expenses?add=1"
              className="font-medium text-primary hover:underline"
            >
              + Add transaction
            </Link>
            <Link
              href="/imports/statements"
              className="font-medium text-muted-foreground hover:text-foreground hover:underline"
            >
              Import statement
            </Link>
          </div>
        </div>
      </section>
    </div>
  );
}
