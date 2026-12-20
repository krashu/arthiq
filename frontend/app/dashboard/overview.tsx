"use client";

/**
 * Financial Overview — The 3-Tier Daily Operational Cockpit (PRD §F8 Views 1 & 4).
 *
 * Three hierarchical screen tiers designed for daily user efficiency:
 *   Tier 1 — 5-Second Daily Financial Pulse Ribbon:
 *            4 glanceable operational tiles + 3-step FTUE checklist when accounts === 0.
 *
 *   Tier 2 — Two-Column Operational Desk:
 *            Left (1.4fr): Cashflow Velocity & Activity Ledger:
 *                          - Month Inflow/Outflow/Net cashflow summary (server net_paise)
 *                          - 14-week trailing spend velocity sparkline
 *                          - Stream of 8 newest confirmed transactions (transfers distinct from uncategorized dots)
 *            Right (1fr):  Liquidity Accounts, Credit Cards, Khata Dues & Portfolio:
 *                          - Grouped bank, cash, credit cards (with YTD spend breakdown), rows linked to /expenses?account=<id>
 *                          - Friends & Khata dues (To Collect vs To Pay + Card used by friends)
 *                          - Portfolio valuation with P&L/XIRR, honest freshness state, compact RefreshPricesButton & /portfolio link
 *
 *   Tier 3 — Strategic Wealth Horizon Deck:
 *            Full-width below Tier 2: Net Worth Trajectory + Cashflow Waterfall.
 *
 * Rendered in flat, theme-aware surfaces (rounded-lg border bg-card).
 * All monetary amounts are wrapped in <Sensitive> for privacy masking.
 */
import { useId, useState, type ReactNode } from "react";
import Link from "next/link";
import { keepPreviousData, useQuery } from "@tanstack/react-query";

import {
  getOverview,
  getPortfolioSummary,
  listCategories,
  listHoldings,
  listPeriodTotals,
  listSpendByPeriod,
  listTransactions,
  type AccountBalanceRow,
  type CategoryColor,
  type CategoryRead,
  type HoldingRead,
  type PortfolioSummaryResponse,
  type TransactionRead,
} from "@/lib/api/client";
import { categoryLabel } from "@/lib/categories";
import { formatDate, formatINR, formatMonthYear, formatPercent } from "@/lib/format";
import { currentYear, periodLabel, periodParams, type Period } from "@/lib/period";
import {
  istMonthAnchor,
  istTodayDate,
  monthRange,
  parseUtcInstant,
  toIstYMD,
  trailingWeeksWindow,
} from "@/lib/dates";
import { STALENESS_WARN_DAYS } from "@/lib/investments";
import { usePriceStatus } from "@/lib/queries/prices";
import { cn } from "@/lib/utils";
import { CategoryDot } from "@/components/category-dot";
import { Sensitive, useBalanceHidden } from "@/components/balance-visibility";
import { IconExchange } from "@/components/icons";
import { RefreshPricesButton } from "@/components/refresh-prices-button";
import { MONO } from "@/components/ui/table";
import { Eyebrow } from "@/components/ui/eyebrow";
import { DailyPulseRibbon } from "@/components/dashboard/daily-pulse-ribbon";
import { FriendsDuesCard } from "@/components/dashboard/friends-dues-card";
import { MacroWealthDeck } from "@/components/dashboard/macro-wealth-deck";
import { PeriodPicker } from "@/components/dashboard/period-picker";
import { useAvailableYears } from "@/components/dashboard/use-available-years";

// Display order for the accounts panel — liquid first, then cards, then investments
const ACCOUNT_GROUPS: { type: AccountBalanceRow["type"]; label: string }[] = [
  { type: "bank", label: "Bank" },
  { type: "cash", label: "Cash" },
  { type: "credit_card", label: "Credit cards" },
  { type: "investment", label: "Investment accounts" },
];

export function Overview() {
  const yearsQuery = useAvailableYears();
  const [pickedYear, setPickedYear] = useState<number | null>(null);
  const year = pickedYear ?? yearsQuery.years[0] ?? currentYear();
  const period: Period = { year };

  const overviewQuery = useQuery({
    queryKey: ["dashboards", "overview", periodParams(period)],
    queryFn: () => getOverview(periodParams(period)),
    placeholderData: keepPreviousData,
  });

  // Recent activity — 8 newest confirmed transactions
  const recentQuery = useQuery({
    queryKey: ["transactions", { recent: 8 }],
    queryFn: () => listTransactions({ limit: 8 }),
  });

  // Holdings drive the Portfolio card's count, exclusion & staleness notes
  const holdingsQuery = useQuery({
    queryKey: ["holdings"],
    queryFn: listHoldings,
  });

  // Portfolio summary drives P&L and XIRR / HPR on the Portfolio card
  const portfolioSummaryQuery = useQuery({
    queryKey: ["portfolio", "summary"],
    queryFn: getPortfolioSummary,
  });

  // Shared categories cache for category dot colours
  const categoriesQuery = useQuery({
    queryKey: ["categories"],
    queryFn: () => listCategories(),
  });

  const data = overviewQuery.data;
  const accountsById = new Map<number, string>(
    (data?.accounts ?? []).map((a) => [a.account_id, a.name]),
  );

  const allCategories = categoriesQuery.data ?? [];
  const categoriesById = new Map<number, CategoryRead>(
    allCategories.map((c) => [c.id, c]),
  );

  const holdings = holdingsQuery.data?.holdings ?? [];
  // Trade-priced holdings are valued and inside the portfolio total; only a holding with
  // no price source at all (no price, or no FX rate) is left out of it.
  const tradePriced = holdingsQuery.isSuccess
    ? holdings.filter((h) => h.price_source === "trade").length
    : (portfolioSummaryQuery.data?.trade_priced_count ?? 0);
  const unvalued = holdingsQuery.isSuccess
    ? holdings.filter((h) => h.price_source == null).length
    : (portfolioSummaryQuery.data?.fx_unavailable_count ??
      data?.fx_unavailable_count ??
      0);
  const count = holdingsQuery.isSuccess
    ? holdings.length - unvalued
    : portfolioSummaryQuery.isSuccess
      ? portfolioSummaryQuery.data.holdings_count
      : null;

  return (
    <div className="flex flex-col gap-6">
      <h1 className="sr-only">Overview</h1>

      {overviewQuery.status === "error" ? (
        <p className="py-16 text-center text-[13px] text-neg">
          Couldn’t load your overview — is the API running?
        </p>
      ) : (
        <>
          {/* Tier 1: 5-Second Daily Financial Pulse Ribbon */}
          <DailyPulseRibbon overview={data} isLoading={overviewQuery.isLoading} />

          {/* Tier 2: Two-Column Operational Desk */}
          <div className="grid grid-cols-1 items-start gap-6 xl:grid-cols-[minmax(0,1fr)_minmax(340px,380px)]">
            {/* 1. Recent Activity & Cashflow Velocity (Mobile order #1, Desktop: Col 1) */}
            <RecentActivity
              rows={recentQuery.data ?? []}
              accountsById={accountsById}
              categoriesById={categoriesById}
              status={recentQuery.status}
            />

            {/* 2. Right Rail: Liquidity, Khata & Portfolio (Mobile order #2, Desktop: Col 2) */}
            <aside
              aria-label="Accounts and holdings overview"
              className="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-1"
            >
              <AccountsCard
                accounts={data?.accounts ?? []}
                ready={data !== undefined}
                period={period}
                availableYears={yearsQuery.years}
                onPeriodChange={(p) => setPickedYear(p.year)}
              />
              <div className="flex flex-col gap-4">
                <FriendsDuesCard
                  frontedCardUsagePaise={data?.fronted_card_usage_paise ?? 0}
                  periodLabel={periodLabel(period)}
                />
                <PortfolioCard
                  valuePaise={
                    portfolioSummaryQuery.data?.current_value_paise ??
                    data?.portfolio_value_paise ??
                    0
                  }
                  count={count}
                  tradePriced={tradePriced}
                  unvalued={unvalued}
                  holdings={holdings}
                  holdingsError={holdingsQuery.isError}
                  portfolioSummary={portfolioSummaryQuery.data}
                  portfolioSummaryError={portfolioSummaryQuery.isError}
                  ready={data !== undefined || portfolioSummaryQuery.isSuccess}
                />
              </div>
            </aside>
          </div>

          {/* Tier 3: Full-Width Strategic Wealth Horizon Deck */}
          <MacroWealthDeck overview={data} />
        </>
      )}
    </div>
  );
}

function GroupLabel({ children }: { children: ReactNode }) {
  return (
    <span
      className="text-[10px] font-medium uppercase text-muted-foreground"
      style={{ letterSpacing: "0.11em" }}
    >
      {children}
    </span>
  );
}

function AccountsCard({
  accounts,
  ready,
  period,
  availableYears,
  onPeriodChange,
}: {
  accounts: AccountBalanceRow[];
  ready: boolean;
  period: Period;
  availableYears: number[];
  onPeriodChange: (p: Period) => void;
}) {
  const headingId = useId();
  const year = period.year;
  return (
    <section
      aria-labelledby={headingId}
      className="rounded-lg border border-border bg-card"
    >
      <div className="flex min-h-10 flex-wrap items-center justify-between gap-x-2 gap-y-1 px-4 py-1.5">
        <Eyebrow as="h2" id={headingId}>
          Accounts
        </Eyebrow>
        <div
          className="flex items-center gap-1.5"
          title="Year applies to credit card spend only; bank, cash, and investment balances are live"
        >
          <span className="text-[10.5px] font-medium text-muted-foreground">
            CC Spend
          </span>
          <PeriodPicker
            period={period}
            availableYears={availableYears}
            onChange={onPeriodChange}
            allowMonth={false}
            align="end"
            ariaLabel="Credit card spend year"
          />
        </div>
      </div>
      {!ready ? (
        <p className="px-4 pb-4 text-[13px] text-muted-foreground">Loading…</p>
      ) : accounts.length === 0 ? (
        <p className="px-4 pb-4 text-[13px] text-muted-foreground">
          No accounts yet —{" "}
          <Link
            href="/settings/accounts"
            className="font-medium text-primary hover:underline"
          >
            add one in Settings
          </Link>
          .
        </p>
      ) : (
        <div className="pb-2">
          {ACCOUNT_GROUPS.map((g) => {
            const rows = accounts.filter((a) => a.type === g.type);
            if (rows.length === 0) return null;
            return (
              <div key={g.type}>
                <div className="flex items-baseline gap-2 px-4 pb-1 pt-2.5">
                  <GroupLabel>{g.label}</GroupLabel>
                  {g.type === "credit_card" ? (
                    <span className="text-[10px] text-muted-foreground">
                      spent in {periodLabel({ year })} · not in net worth
                    </span>
                  ) : null}
                  {g.type === "investment" ? (
                    <span className="text-[10px] text-muted-foreground">
                      not in net worth
                    </span>
                  ) : null}
                </div>
                {rows.map((a) => (
                  <AccountRow key={a.account_id} account={a} />
                ))}
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
}

function AccountRow({ account }: { account: AccountBalanceRow }) {
  const isCard = account.type === "credit_card";
  const displayPaise = isCard
    ? Math.max(0, -(account.spend_ytd_paise ?? 0))
    : Math.abs(account.balance_paise);
  const neg = !isCard && account.balance_paise < 0;

  const grossSpendPaise = isCard ? Math.abs(account.gross_spend_ytd_paise ?? 0) : 0;
  const refundPaise = isCard ? (account.refund_ytd_paise ?? 0) : 0;
  const cashbackPaise = isCard ? (account.cashback_ytd_paise ?? 0) : 0;
  const hasBreakdown =
    isCard &&
    (refundPaise > 0 ||
      cashbackPaise > 0 ||
      (grossSpendPaise > 0 && grossSpendPaise !== displayPaise));

  return (
    <Link
      href={`/expenses?account=${account.account_id}`}
      className="flex flex-col border-b border-border/30 last:border-0 px-4 py-2 transition-colors hover:bg-muted/20"
    >
      <div className="flex items-center justify-between gap-3">
        <span className="min-w-0 truncate text-[12.5px] font-medium text-foreground/90">
          {account.name}
          {account.archived ? (
            <span className="ml-1.5 text-[10.5px] font-normal text-muted-foreground">
              {" "}
              archived
            </span>
          ) : null}
        </span>
        <span
          className={cn("text-[12.5px]", neg ? "text-neg" : "text-foreground")}
          style={MONO}
        >
          <Sensitive>
            {neg ? "−" : ""}
            {formatINR(displayPaise)}
          </Sensitive>
        </span>
      </div>

      {hasBreakdown ? (
        <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-muted-foreground">
          {grossSpendPaise > 0 ? (
            <span>
              Spend: <Sensitive>{formatINR(grossSpendPaise)}</Sensitive>
            </span>
          ) : null}
          {refundPaise > 0 ? (
            <span className="text-pos">
              Refund: <Sensitive>+{formatINR(refundPaise)}</Sensitive>
            </span>
          ) : null}
          {cashbackPaise > 0 ? (
            <span className="text-pos">
              Cashback: <Sensitive>+{formatINR(cashbackPaise)}</Sensitive>
            </span>
          ) : null}
        </div>
      ) : null}
    </Link>
  );
}

function PortfolioCard({
  valuePaise,
  count,
  tradePriced,
  unvalued,
  holdings,
  holdingsError,
  portfolioSummary,
  portfolioSummaryError,
  ready,
}: {
  valuePaise: number;
  count: number | null;
  tradePriced: number;
  unvalued: number;
  holdings: HoldingRead[];
  holdingsError: boolean;
  portfolioSummary?: PortfolioSummaryResponse;
  portfolioSummaryError: boolean;
  ready: boolean;
}) {
  const headingId = useId();
  const { data: priceStatus } = usePriceStatus();
  const staleCount = holdings.filter(
    (h) =>
      h.nav_staleness_days != null &&
      h.nav_staleness_days >= STALENESS_WARN_DAYS,
  ).length;
  const latestPriceAsOf = holdings.reduce<string | null>((latest, h) => {
    if (!h.price_as_of) return latest;
    return !latest || h.price_as_of > latest ? h.price_as_of : latest;
  }, null);

  const hasMarketHoldings = holdings.some((h) => h.pricing_mode === "market");
  const hasPriceErrors =
    (priceStatus?.last_run?.error_categories?.length ?? 0) > 0 ||
    priceStatus?.last_run?.outcome === "failed";
  const todayIst = toIstYMD();

  let badgeLabel = "Status pending";
  let badgeTone = "text-muted-foreground";
  if (priceStatus?.running) {
    badgeLabel = "Updating…";
    badgeTone = "text-amber-600 dark:text-amber-400";
  } else if (holdingsError && portfolioSummaryError) {
    badgeLabel = "Unavailable";
    badgeTone = "text-neg";
  } else if (count === 0 && (portfolioSummary?.holdings_count ?? 0) === 0 && unvalued === 0) {
    badgeLabel = "No holdings";
    badgeTone = "text-muted-foreground";
  } else if (hasPriceErrors && (hasMarketHoldings || holdingsError)) {
    badgeLabel = "Sync issue";
    badgeTone = "text-amber-600 dark:text-amber-400";
  } else if (unvalued > 0) {
    badgeLabel = `${unvalued} unpriced`;
    badgeTone = "text-amber-600 dark:text-amber-400";
  } else if (staleCount > 0) {
    badgeLabel = `${staleCount} stale`;
    badgeTone = "text-amber-600 dark:text-amber-400";
  } else if (count != null && count > 0 && tradePriced === count) {
    badgeLabel = "At trade price";
    badgeTone = "text-amber-600 dark:text-amber-400";
  } else if (priceStatus?.last_run?.finished_at) {
    const syncIstDate = toIstYMD(
      parseUtcInstant(priceStatus.last_run.finished_at),
    );
    badgeLabel =
      syncIstDate === todayIst
        ? "Synced today"
        : `Synced ${formatDate(syncIstDate)}`;
    badgeTone = "text-emerald-600 dark:text-emerald-400";
  } else if (latestPriceAsOf) {
    badgeLabel = `As of ${formatDate(latestPriceAsOf)}`;
    badgeTone = "text-muted-foreground";
  } else if (priceStatus?.mode === "off") {
    badgeLabel = "Manual pricing";
    badgeTone = "text-muted-foreground";
  }

  const pReady = portfolioSummary !== undefined;
  const invested = portfolioSummary?.invested_paise ?? 0;
  const pnl = portfolioSummary?.unrealized_pnl_paise ?? 0;
  const allUnpriced = pReady && valuePaise === 0 && invested > 0;
  const pnlPct = pReady && invested > 0 && !allUnpriced ? pnl / invested : null;
  const pnlSign = pnl > 0 ? "+" : pnl < 0 ? "−" : "";
  const pnlColor =
    pnl > 0 ? "text-pos" : pnl < 0 ? "text-neg" : "text-foreground";

  const rate =
    portfolioSummary?.rate ??
    portfolioSummary?.xirr ??
    portfolioSummary?.hpr ??
    null;
  const returnType =
    portfolioSummary?.return_type ??
    (portfolioSummary?.xirr != null ? "xirr" : null);
  const rateLabel = returnType === "hpr" ? "HPR" : "XIRR";
  const rateSign =
    rate == null ? "" : rate > 0 ? "+" : rate < 0 ? "−" : "";
  const rateColor =
    rate == null
      ? "text-muted-foreground"
      : rate > 0
        ? "text-pos"
        : rate < 0
          ? "text-neg"
          : "text-foreground";

  return (
    <section
      aria-labelledby={headingId}
      className="rounded-lg border border-border bg-card"
    >
      <div className="flex min-h-10 flex-wrap items-center justify-between gap-x-2 gap-y-1 px-4 py-1.5">
        <Eyebrow as="h2" id={headingId}>
          Portfolio
        </Eyebrow>
        <div className="flex items-center gap-2">
          <span className={cn("text-[10.5px] font-medium", badgeTone)}>
            {badgeLabel}
          </span>
          <RefreshPricesButton compact />
        </div>
      </div>
      <div className="px-4 pb-4">
        <div
          className="text-[20px] font-semibold leading-none tracking-[-0.02em] text-foreground"
          style={MONO}
        >
          {ready ? (
            <Sensitive>{formatINR(valuePaise)}</Sensitive>
          ) : (
            <span className="text-muted-foreground">—</span>
          )}
        </div>

        {portfolioSummaryError ? (
          <p className="mt-2 text-[11.5px] text-neg">
            Couldn’t load P&amp;L and returns.
          </p>
        ) : pReady && (invested > 0 || pnl !== 0 || rate != null) ? (
          <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11.5px]">
            <span className="text-muted-foreground">
              P&amp;L{" "}
              <span className={cn("font-medium", pnlColor)} style={MONO}>
                {allUnpriced ? (
                  "—"
                ) : (
                  <Sensitive>
                    {pnlSign}
                    {formatINR(Math.abs(pnl))}
                  </Sensitive>
                )}
              </span>
              {pnlPct != null ? (
                <span className={cn("ml-1", pnlColor)}>
                  ({pnlSign}
                  {formatPercent(Math.abs(pnlPct))})
                </span>
              ) : null}
            </span>
            <span className="text-muted-foreground">
              {rateLabel}{" "}
              <span
                className={cn("font-medium tabular-nums", rateColor)}
                title={
                  returnType === "hpr"
                    ? `Absolute return over ${portfolioSummary.duration_days ?? "—"}d (holding < 1y)`
                    : "Annualized XIRR on current holdings"
                }
              >
                {rate == null
                  ? "—"
                  : `${rateSign}${formatPercent(Math.abs(rate))}`}
              </span>
            </span>
          </div>
        ) : null}

        {holdingsError ? (
          <p className="mt-2 text-[11.5px] text-neg">
            Couldn’t load holdings breakdown.
          </p>
        ) : (
          <p className="mt-2 text-[11.5px] text-muted-foreground">
            {count !== null
              ? `${count} holding${count === 1 ? "" : "s"}`
              : "Current value"}
            {tradePriced > 0 ? ` · ${tradePriced} at last trade price` : ""}
            {unvalued > 0 ? ` · ${unvalued} unpriced (left out)` : ""}
          </p>
        )}

        <Link
          href="/portfolio"
          className="mt-3 inline-flex items-center gap-1 text-[12px] font-medium text-primary hover:underline"
        >
          <span>View portfolio dashboard</span>
          <span aria-hidden="true">→</span>
        </Link>
      </div>
    </section>
  );
}

function Sparkline({ data, className }: { data: number[]; className?: string }) {
  const w = 72;
  const h = 22;
  const n = data.length;
  if (n === 0)
    return <svg width={w} height={h} aria-label="Last 14 weeks of spending" className={className} />;

  const gap = 1;
  const barW = (w - gap * (n - 1)) / n;
  const max = Math.max(1, ...data);

  return (
    <svg width={w} height={h} aria-label="Last 14 weeks of spending" className={className}>
      {data.map((v, i) => {
        const bh = Math.max(2, (v / max) * (h - 2));
        const x = i * (barW + gap);
        const y = h - bh;
        const isLast = i === n - 1;
        return (
          <rect
            key={i}
            x={x}
            y={y}
            width={barW}
            height={bh}
            rx={0.5}
            className={isLast ? "fill-primary" : "fill-muted-foreground"}
            opacity={isLast ? 1 : 0.55}
          />
        );
      })}
    </svg>
  );
}

function RecentActivity({
  rows,
  accountsById,
  categoriesById,
  status,
}: {
  rows: TransactionRead[];
  accountsById: Map<number, string>;
  categoriesById: Map<number, CategoryRead>;
  status: "pending" | "error" | "success";
}) {
  const headingId = useId();
  const now = new Date();
  const istToday = istTodayDate(now);
  const istAnchor = istMonthAnchor(now);
  const weekly = trailingWeeksWindow(istToday, 13);
  const { hidden } = useBalanceHidden();

  // 14-week trailing spend velocity
  const weeklyQuery = useQuery({
    queryKey: ["dashboards", "spend-by-period", { bucket: "week", ...weekly }],
    queryFn: () => listSpendByPeriod({ bucket: "week", ...weekly }),
  });
  const sparkData = (weeklyQuery.data?.buckets ?? []).map((b) =>
    Math.max(0, -b.total_paise),
  );

  // Current IST month cashflow
  const { date_from: monthStart, date_to: monthEnd } = monthRange(istAnchor);
  const monthTotalsQ = useQuery({
    queryKey: [
      "dashboards",
      "period-totals",
      { start: monthStart, end: monthEnd },
    ],
    queryFn: () => listPeriodTotals({ start: monthStart, end: monthEnd }),
  });

  const rawExpense = monthTotalsQ.data?.expense_paise ?? 0;
  const monthIncome = monthTotalsQ.data?.income_paise ?? 0;
  const netCashflow =
    monthTotalsQ.data?.net_paise ?? monthIncome + rawExpense;

  return (
    <section
      aria-labelledby={headingId}
      className="rounded-lg border border-border bg-card"
    >
      {/* Header with Title, Sparkline and View All */}
      <div className="flex min-h-11 flex-wrap items-center justify-between gap-2 border-b border-border/40 px-4 py-2">
        <Eyebrow as="h2" id={headingId}>
          Recent activity &amp; Cashflow
        </Eyebrow>
        <div className="flex items-center gap-3">
          {weeklyQuery.isError ? (
            <span className="hidden text-[10px] text-neg sm:inline">
              14w velocity unavailable
            </span>
          ) : (
            <div
              className="hidden sm:flex items-center gap-1.5"
              title="14-week spending velocity"
            >
              <span className="text-[10px] text-muted-foreground">14w velocity</span>
              <Sparkline
                data={sparkData}
                className={cn(hidden && "select-none blur-[3px]") || undefined}
              />
            </div>
          )}
          <Link
            href="/expenses"
            className="text-[12px] font-medium text-primary hover:underline"
          >
            View all <span aria-hidden="true">→</span>
          </Link>
        </div>
      </div>

      {/* Cashflow Velocity Bar */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border/30 bg-muted/20 px-4 py-2 text-[11.5px]">
        {monthTotalsQ.isError ? (
          <span className="text-neg">
            Couldn’t load {formatMonthYear(istAnchor)} cashflow.
          </span>
        ) : monthTotalsQ.isPending ? (
          <span className="text-muted-foreground">
            {formatMonthYear(istAnchor)}: Loading cashflow…
          </span>
        ) : (
          <>
            <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1">
              <span className="text-muted-foreground">
                {formatMonthYear(istAnchor)}:
              </span>
              <span className="whitespace-nowrap text-pos">
                Inflow{" "}
                <Sensitive>
                  {monthIncome >= 0 ? "+" : "−"}
                  {formatINR(Math.abs(monthIncome))}
                </Sensitive>
              </span>
              <span aria-hidden="true" className="text-muted-foreground">
                ·
              </span>
              <span
                className={cn(
                  "whitespace-nowrap",
                  rawExpense > 0 ? "text-pos" : "text-foreground",
                )}
              >
                Outflow{" "}
                <Sensitive>
                  {rawExpense > 0 ? "+" : "−"}
                  {formatINR(Math.abs(rawExpense))}
                </Sensitive>
              </span>
            </div>
            <div className="whitespace-nowrap">
              <span className="text-muted-foreground">Net </span>
              <span
                className={cn(
                  "font-semibold",
                  netCashflow >= 0 ? "text-pos" : "text-neg",
                )}
              >
                <Sensitive>
                  {netCashflow >= 0 ? "+" : "−"}
                  {formatINR(Math.abs(netCashflow))}
                </Sensitive>
              </span>
            </div>
          </>
        )}
      </div>

      {/* Transactions List */}
      {status === "pending" ? (
        <p className="px-4 py-6 text-[13px] text-muted-foreground">Loading transactions…</p>
      ) : status === "error" ? (
        <p className="px-4 py-6 text-[13px] text-neg">
          Couldn’t load recent activity.
        </p>
      ) : rows.length === 0 ? (
        <p className="px-4 py-6 text-[13px] text-muted-foreground">
          Nothing yet —{" "}
          <Link
            href="/imports/statements"
            className="font-medium text-primary hover:underline"
          >
            import a statement
          </Link>{" "}
          or{" "}
          <Link
            href="/expenses?add=1"
            className="font-medium text-primary hover:underline"
          >
            add a transaction
          </Link>
          .
        </p>
      ) : (
        <div className="divide-y divide-border/40">
          {rows.map((t) => {
            const catName = categoryLabel(
              t.category_id,
              categoriesById,
              t.category_name,
              t.category_parent_name,
            );
            const catColor =
              t.category_id != null
                ? (categoriesById.get(t.category_id)?.display_color ?? null)
                : null;
            return (
              <ActivityRow
                key={t.id}
                txn={t}
                accountName={accountsById.get(t.account_id) ?? "—"}
                categoryName={catName}
                categoryColor={catColor}
              />
            );
          })}
        </div>
      )}

      {/* Footer Quick Action */}
      <div className="flex items-center justify-between border-t border-border/40 bg-muted/10 px-4 py-2 text-[11px]">
        <Link
          href="/expenses?add=1"
          className="font-medium text-primary hover:underline"
        >
          + Add transaction
        </Link>
        <span className="text-muted-foreground">
          Showing {rows.length} newest confirmed
        </span>
      </div>
    </section>
  );
}

function ActivityRow({
  txn,
  accountName,
  categoryName,
  categoryColor,
}: {
  txn: TransactionRead;
  accountName: string;
  categoryName: string;
  categoryColor: CategoryColor | null;
}) {
  const isCredit = txn.amount_paise > 0;
  const isTransfer = txn.transaction_type === "transfer";
  const merchant = txn.merchant_raw?.trim() || "—";
  return (
    <div className="flex items-center gap-2 px-4 py-2 transition-colors hover:bg-muted/15 sm:gap-3">
      <span
        className="w-[50px] shrink-0 text-[11.5px] leading-tight tabular-nums text-muted-foreground sm:w-[74px] sm:whitespace-nowrap"
        style={{ fontVariantNumeric: "tabular-nums lining-nums" }}
      >
        {formatDate(txn.date)}
      </span>
      <span className="flex w-3 shrink-0 items-center justify-center">
        {isTransfer ? (
          <span
            role="img"
            aria-label="Transfer"
            title="Transfer"
            className="inline-flex items-center justify-center text-muted-foreground"
          >
            <IconExchange className="size-3" />
          </span>
        ) : (
          <span
            role="img"
            aria-label={categoryName}
            title={categoryName}
            className="inline-flex items-center justify-center"
          >
            <CategoryDot categoryId={txn.category_id} color={categoryColor} />
          </span>
        )}
      </span>
      <div className="flex min-w-0 flex-1 flex-col sm:flex-row sm:items-center sm:justify-between sm:gap-3">
        <span
          className="min-w-0 truncate text-[12.5px] text-foreground/90"
          title={merchant === "—" ? undefined : merchant}
        >
          {merchant}
        </span>
        <span
          className="truncate text-[11px] text-muted-foreground sm:max-w-[130px] sm:shrink-0 sm:text-right sm:text-[11.5px]"
          title={accountName}
        >
          {accountName}
        </span>
      </div>
      <span
        className={cn(
          "min-w-[76px] shrink-0 text-right text-[12.5px] font-medium sm:w-[95px]",
          isCredit ? "text-pos" : "text-foreground",
        )}
        style={MONO}
      >
        <Sensitive>
          {isCredit ? "+" : ""}
          {formatINR(Math.abs(txn.amount_paise))}
        </Sensitive>
      </span>
    </div>
  );
}
