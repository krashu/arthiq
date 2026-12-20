import { http, HttpResponse } from "msw";
import { beforeEach, describe, expect, it } from "vitest";
import { Overview } from "./overview";
import { renderWithProviders, screen, waitFor, within } from "@/tests/helpers/test-utils";
import { mockCategories, mockTransactions } from "@/tests/mocks/handlers";
import { server } from "@/tests/mocks/server";
import { buildTransaction } from "@/tests/helpers/factories";
import type { HoldingRead, PortfolioSummaryResponse } from "@/lib/api/client";

const baseHolding: HoldingRead = {
  instrument_id: 1,
  symbol: "INFY",
  name: "Infosys Ltd",
  asset_class: "indian_equity",
  currency: "INR",
  net_units: "10",
  avg_cost_native: "1500.00",
  invested_native_paise: 1500000,
  current_nav: "1500.00",
  current_value_native_paise: 1500000,
  unrealized_pnl_native_paise: 0,
  invested_inr_paise: 1500000,
  current_value_inr_paise: 1500000,
  unrealized_pnl_inr_paise: 0,
  price_pnl_inr_paise: 0,
  fx_pnl_inr_paise: 0,
  nav_staleness_days: null,
  price_source: "trade",
  price_as_of: "2026-05-01",
  pricing_mode: "manual",
  supports_price_feed: false,
  account_id: null,
};

const unvaluedHolding: HoldingRead = {
  ...baseHolding,
  instrument_id: 2,
  symbol: "NOPRICE",
  current_nav: null,
  current_value_native_paise: null,
  unrealized_pnl_native_paise: null,
  current_value_inr_paise: null,
  unrealized_pnl_inr_paise: null,
  price_pnl_inr_paise: null,
  fx_pnl_inr_paise: null,
  price_source: null,
  price_as_of: null,
};

function useHoldings(holdings: HoldingRead[]) {
  server.use(
    http.get("*/api/v1/holdings", () => HttpResponse.json({ holdings })),
  );
}

describe("Overview portfolio card", () => {
  it("counts a trade-priced holding as valued, not as unpriced", async () => {
    useHoldings([baseHolding]);
    renderWithProviders(<Overview />);

    expect(
      await screen.findByText(/1 holding · 1 at last trade price/),
    ).toBeInTheDocument();
    expect(screen.queryByText(/unpriced/)).not.toBeInTheDocument();
  });

  it("shows a holding with no price source as unpriced and left out", async () => {
    useHoldings([baseHolding, unvaluedHolding]);
    renderWithProviders(<Overview />);

    expect(
      await screen.findByText(
        /1 holding · 1 at last trade price · 1 unpriced \(left out\)/,
      ),
    ).toBeInTheDocument();
  });
});

describe("Overview RecentActivity privacy masking", () => {
  beforeEach(() => {
    server.use(
      http.get("*/api/v1/dashboards/available-years", () =>
        HttpResponse.json({ years: [2026] }),
      ),
      http.get("*/api/v1/dashboards/overview", () =>
        HttpResponse.json({
          period: "2026",
          net_worth_paise: 50000000,
          portfolio_value_paise: 30000000,
          fx_unavailable_count: 0,
          income_paise: 20000000,
          expense_paise: -700000,
          net_paise: 19300000,
          accounts: [
            {
              account_id: 1,
              name: "HDFC Salary",
              type: "bank",
              currency: "INR",
              balance_paise: 20000000,
              spend_ytd_paise: null,
              gross_spend_ytd_paise: null,
              refund_ytd_paise: null,
              cashback_ytd_paise: null,
              archived: false,
            },
          ],
          gross_spend_paise: 700000,
          fronted_peer_entries_paise: 0,
          net_personal_spend_paise: 700000,
          fronted_card_usage_paise: 0,
          peer_receivables_paise: 0,
          peer_payables_paise: 0,
          excluded_income_paise: 0,
          excluded_spend_paise: 0,
          trailing_12m_avg_paise: 600000,
          monthly_baseline_paise: 600000,
        }),
      ),
      http.get("*/api/v1/transactions", () => HttpResponse.json(mockTransactions)),
      http.get("*/api/v1/holdings", () =>
        HttpResponse.json({ holdings: [], total_current_value_inr_paise: 0 }),
      ),
      http.get("*/api/v1/categories", () => HttpResponse.json(mockCategories)),
      http.get("*/api/v1/net-worth/summary", () =>
        HttpResponse.json({
          as_of: "2026-12-06",
          net_worth_paise: 50000000,
          assets_paise: 50000000,
          liabilities_paise: 0,
          delta_30d_paise: 0,
          delta_30d_pct: 0,
          delta_1y_paise: 0,
          delta_1y_pct: 0,
          breakdown: {
            bank_cash_paise: 20000000,
            indian_equity_paise: 30000000,
            indian_mf_paise: 0,
            us_equity_paise: 0,
            debt_fd_paise: 0,
            gold_paise: 0,
            peer_receivables_paise: 0,
            peer_payables_paise: 0,
          },
        }),
      ),
      http.get("*/api/v1/net-worth/timeline", () =>
        HttpResponse.json({
          range: "1Y",
          interval: "monthly",
          start_date: "2026-01-01",
          end_date: "2026-12-06",
          points: [],
        }),
      ),
      http.get("*/api/v1/imports/pending", () => HttpResponse.json([])),
      http.get("*/api/v1/dashboards/period-totals", () =>
        HttpResponse.json({ expense_paise: -700000, income_paise: 20000000 }),
      ),
      http.get("*/api/v1/dashboards/spend-by-period", () =>
        HttpResponse.json({
          bucket: "week",
          start: "2026-09-01",
          end: "2026-12-06",
          buckets: [
            { period: "2026-W48", total_paise: -300000 },
            { period: "2026-W49", total_paise: -400000 },
          ],
          label_id: null,
        }),
      ),
      http.get("*/api/v1/friends/summary", () =>
        HttpResponse.json({
          total_receivable_paise: 0,
          total_payable_paise: 0,
          net_balance_paise: 0,
          active_contacts_count: 0,
        }),
      ),
    );
  });

  it("keeps \"14w velocity\" text label unblurred while <Sparkline> blurs when hidden = true", async () => {
    renderWithProviders(<Overview />, { initialBalanceHidden: true });

    const label = await screen.findByText("14w velocity");
    const sparkline = screen.getByLabelText("Last 14 weeks of spending");

    expect(label.closest('[class*="blur-"]')).toBeNull();
    expect(sparkline.closest('[class*="blur-"]')).not.toBeNull();
  });

  it("does not blur \"14w velocity\" or <Sparkline> when hidden = false", async () => {
    renderWithProviders(<Overview />, { initialBalanceHidden: false });

    const label = await screen.findByText("14w velocity");
    const sparkline = screen.getByLabelText("Last 14 weeks of spending");

    expect(label.closest('[class*="blur-"]')).toBeNull();
    expect(sparkline.closest('[class*="blur-"]')).toBeNull();
  });
});

describe("Overview Tier 3 layout and AccountsCard PeriodPicker scoping", () => {
  const makeOverviewPayload = (year: string, ccSpendPaise: number) => ({
    period: year,
    net_worth_paise: 50000000,
    portfolio_value_paise: 30000000,
    fx_unavailable_count: 0,
    income_paise: 20000000,
    expense_paise: -700000,
    net_paise: 19300000,
    accounts: [
      {
        account_id: 1,
        name: "HDFC Salary",
        type: "bank" as const,
        currency: "INR" as const,
        balance_paise: 20000000,
        spend_ytd_paise: null,
        gross_spend_ytd_paise: null,
        refund_ytd_paise: null,
        cashback_ytd_paise: null,
        archived: false,
      },
      {
        account_id: 2,
        name: "Axis Magnus CC",
        type: "credit_card" as const,
        currency: "INR" as const,
        balance_paise: 0,
        spend_ytd_paise: ccSpendPaise,
        gross_spend_ytd_paise: ccSpendPaise,
        refund_ytd_paise: 0,
        cashback_ytd_paise: 0,
        archived: false,
      },
    ],
    gross_spend_paise: 700000,
    fronted_peer_entries_paise: 0,
    net_personal_spend_paise: 700000,
    fronted_card_usage_paise: 0,
    peer_receivables_paise: 0,
    peer_payables_paise: 0,
    excluded_income_paise: 0,
    excluded_spend_paise: 0,
    trailing_12m_avg_paise: 600000,
    monthly_baseline_paise: 600000,
  });

  beforeEach(() => {
    server.use(
      http.get("*/api/v1/dashboards/available-years", () =>
        HttpResponse.json({ years: [2026, 2025] }),
      ),
      http.get("*/api/v1/transactions", () => HttpResponse.json(mockTransactions)),
      http.get("*/api/v1/holdings", () =>
        HttpResponse.json({ holdings: [], total_current_value_inr_paise: 0 }),
      ),
      http.get("*/api/v1/categories", () => HttpResponse.json(mockCategories)),
      http.get("*/api/v1/net-worth/summary", () =>
        HttpResponse.json({
          as_of: "2026-12-06",
          net_worth_paise: 50000000,
          assets_paise: 50000000,
          liabilities_paise: 0,
          delta_30d_paise: 0,
          delta_30d_pct: 0,
          delta_1y_paise: 0,
          delta_1y_pct: 0,
          breakdown: {
            bank_cash_paise: 20000000,
            indian_equity_paise: 30000000,
            indian_mf_paise: 0,
            us_equity_paise: 0,
            debt_fd_paise: 0,
            gold_paise: 0,
            peer_receivables_paise: 0,
            peer_payables_paise: 0,
          },
        }),
      ),
      http.get("*/api/v1/net-worth/timeline", () =>
        HttpResponse.json({
          range: "1Y",
          interval: "monthly",
          start_date: "2026-01-01",
          end_date: "2026-12-06",
          points: [],
        }),
      ),
      http.get("*/api/v1/imports/pending", () => HttpResponse.json([])),
      http.get("*/api/v1/dashboards/period-totals", () =>
        HttpResponse.json({ expense_paise: -700000, income_paise: 20000000 }),
      ),
      http.get("*/api/v1/dashboards/spend-by-period", () =>
        HttpResponse.json({
          bucket: "week",
          start: "2026-09-01",
          end: "2026-12-06",
          buckets: [{ period: "2026-W49", total_paise: -400000 }],
          label_id: null,
        }),
      ),
      http.get("*/api/v1/friends/summary", () =>
        HttpResponse.json({
          total_receivable_paise: 0,
          total_payable_paise: 0,
          net_balance_paise: 0,
          active_contacts_count: 0,
        }),
      ),
    );
  });

  it("places MacroWealthDeck full-width below the Tier 2 two-column grid", async () => {
    server.use(
      http.get("*/api/v1/dashboards/overview", () =>
        HttpResponse.json(makeOverviewPayload("2026", -1500000)),
      ),
    );

    renderWithProviders(<Overview />, { initialBalanceHidden: false });

    const deck = await screen.findByRole("region", { name: "Macro Wealth Horizon" });
    const activity = screen.getByRole("region", { name: "Recent Activity and Cashflow" });
    const aside = screen.getByRole("complementary", { name: "Accounts and holdings overview" });

    // Activity and aside share the Tier 2 two-column grid; MacroWealthDeck sits outside it.
    expect(activity.parentElement).toBe(aside.parentElement);
    expect(deck.parentElement).not.toBe(activity.parentElement);
    expect(deck.parentElement).toBe(activity.parentElement?.parentElement);
  });

  it("scopes AccountsCard PeriodPicker to CC Spend with align='end' and keeps previous data on year change", async () => {
    let release2025!: () => void;
    const gate2025 = new Promise<void>((resolve) => {
      release2025 = resolve;
    });

    server.use(
      http.get("*/api/v1/dashboards/overview", async ({ request }) => {
        const year = new URL(request.url).searchParams.get("year") ?? "2026";
        if (year === "2025") {
          await gate2025;
          return HttpResponse.json(makeOverviewPayload("2025", -950000));
        }
        return HttpResponse.json(makeOverviewPayload("2026", -1500000));
      }),
    );

    const { user } = renderWithProviders(<Overview />, {
      initialBalanceHidden: false,
    });

    expect(await screen.findByText("HDFC Salary")).toBeInTheDocument();
    expect(screen.getByText("CC Spend")).toBeInTheDocument();
    expect(screen.getByText("₹15,000.00")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "2026" }));
    const menu = await screen.findByRole("menu");
    expect(menu).toHaveAttribute("data-align", "end");

    await user.click(screen.getByRole("menuitem", { name: "2025" }));

    // placeholderData: keepPreviousData prevents flashing "Loading…" while 2025 is in flight
    expect(screen.getByText("HDFC Salary")).toBeInTheDocument();
    expect(screen.queryByText("Loading…")).not.toBeInTheDocument();

    release2025();
    await waitFor(() => {
      expect(screen.getByText("₹9,500.00")).toBeInTheDocument();
    });
  });
});

describe("Overview Phase 4 portfolio P&L/XIRR, links, transfer icon, and error handling", () => {
  const richSummary: PortfolioSummaryResponse = {
    current_value_paise: 10350000,
    invested_paise: 8970000,
    unrealized_pnl_paise: 1380000,
    price_pnl_paise: 1110000,
    fx_pnl_paise: 270000,
    xirr: 0.182,
    rate: 0.182,
    return_type: "xirr",
    hpr: 0.182,
    duration_days: 420,
    holdings_count: 1,
    trade_priced_count: 0,
    fx_unavailable_count: 0,
    allocations: [{ asset_class: "indian_equity", value_paise: 10350000 }],
    holding_xirr: [],
  };

  it("wires PortfolioSummary P&L/XIRR, honest freshness state, compact RefreshPricesButton, AccountRow links, transfer indicator, and net_paise", async () => {
    const pricedHolding: HoldingRead = {
      ...baseHolding,
      price_source: "market",
      nav_staleness_days: 0,
    };

    server.use(
      http.get("*/api/v1/holdings", () =>
        HttpResponse.json({ holdings: [pricedHolding] }),
      ),
      http.get("*/api/v1/portfolio/summary", () =>
        HttpResponse.json(richSummary),
      ),
      http.get("*/api/v1/dashboards/overview", () =>
        HttpResponse.json({
          period: "2026",
          net_worth_paise: 50000000,
          portfolio_value_paise: 10350000,
          fx_unavailable_count: 0,
          income_paise: 20000000,
          expense_paise: -700000,
          net_paise: 19300000,
          accounts: [
            {
              account_id: 42,
              name: "HDFC Checking",
              type: "bank",
              currency: "INR",
              balance_paise: 20000000,
              spend_ytd_paise: null,
              gross_spend_ytd_paise: null,
              refund_ytd_paise: null,
              cashback_ytd_paise: null,
              archived: false,
            },
          ],
          gross_spend_paise: 700000,
          fronted_peer_entries_paise: 0,
          net_personal_spend_paise: 700000,
          fronted_card_usage_paise: 250000,
          peer_receivables_paise: 0,
          peer_payables_paise: 0,
          excluded_income_paise: 0,
          excluded_spend_paise: 0,
          trailing_12m_avg_paise: 600000,
          monthly_baseline_paise: 600000,
        }),
      ),
      http.get("*/api/v1/dashboards/period-totals", () =>
        HttpResponse.json({
          start: "2026-12-01",
          end: "2026-12-31",
          income_paise: 100000,
          expense_paise: 50000, // net-refund month
          net_paise: 150000,
          excluded_income_paise: 0,
          excluded_spend_paise: 0,
        }),
      ),
      http.get("*/api/v1/transactions", () =>
        HttpResponse.json([
          buildTransaction({
            id: 99,
            account_id: 42,
            merchant_raw: "CC BILL TRANSFER",
            transaction_type: "transfer",
            category_id: null,
            amount_paise: -500000,
          }),
          mockTransactions[0],
        ]),
      ),
    );

    renderWithProviders(<Overview />, { initialBalanceHidden: false });

    // PortfolioCard P&L, XIRR, honest badge, compact RefreshPricesButton
    expect(await screen.findByText("₹1,03,500.00")).toBeInTheDocument();
    expect(screen.getByText("+₹13,800.00")).toBeInTheDocument();
    expect(screen.getByText("(+15.4%)")).toBeInTheDocument();
    expect(screen.getByText("+18.2%")).toBeInTheDocument();
    expect(screen.queryByText(/AMFI NAV Live/i)).not.toBeInTheDocument();
    expect(screen.getByText(/Synced 24 Jun/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Refresh prices" })).toBeInTheDocument();

    // AccountRow links to /expenses?account=42
    expect(screen.getByRole("link", { name: /HDFC Checking/i })).toHaveAttribute(
      "href",
      "/expenses?account=42",
    );

    // FriendsDuesCard surfaces fronted_card_usage_paise
    expect(screen.getByText("Card used by friends · 2026")).toBeInTheDocument();
    expect(screen.getByText("₹2,500.00")).toBeInTheDocument();

    // RecentActivity uses net_paise (+₹1,500.00) and distinguishes transfer rows
    expect(screen.getByText("+₹1,500.00")).toBeInTheDocument();
    expect(screen.getByLabelText("Transfer")).toBeInTheDocument();

    // + Add transaction links to /expenses?add=1
    const addLinks = screen.getAllByRole("link", { name: "+ Add transaction" });
    expect(addLinks.length).toBeGreaterThanOrEqual(2);
    for (const link of addLinks) {
      expect(link).toHaveAttribute("href", "/expenses?add=1");
    }
  });

  it("renders Link CTAs for AccountsCard and RecentActivity empty states and explicit errors on partial failures", async () => {
    server.use(
      http.get("*/api/v1/transactions", () => HttpResponse.json([])),
      http.get("*/api/v1/dashboards/period-totals", () =>
        HttpResponse.json({ detail: "boom" }, { status: 500 }),
      ),
      http.get("*/api/v1/holdings", () =>
        HttpResponse.json({ detail: "boom" }, { status: 500 }),
      ),
      http.get("*/api/v1/portfolio/summary", () =>
        HttpResponse.json({ detail: "boom" }, { status: 500 }),
      ),
    );

    renderWithProviders(<Overview />, { initialBalanceHidden: false });

    expect(
      await screen.findByRole("link", { name: "add one in Settings" }),
    ).toHaveAttribute("href", "/settings/accounts");

    const recentSection = screen.getByRole("region", {
      name: "Recent Activity and Cashflow",
    });
    expect(
      within(recentSection).getByRole("link", { name: "import a statement" }),
    ).toHaveAttribute("href", "/imports/statements");
    expect(
      within(recentSection).getByRole("link", { name: "add a transaction" }),
    ).toHaveAttribute("href", "/expenses?add=1");
    expect(
      within(recentSection).getByText(/Couldn’t load .* cashflow/),
    ).toBeInTheDocument();

    expect(
      await screen.findByText("Couldn’t load holdings breakdown."),
    ).toBeInTheDocument();
    expect(
      screen.getByText("Couldn’t load P&L and returns."),
    ).toBeInTheDocument();
  });

  it("shows HPR for <1y portfolio, hides compact RefreshPricesButton when mode=off, shows No holdings on global sync errors, and renders recent/velocity error states", async () => {
    const hprSummary: PortfolioSummaryResponse = {
      ...richSummary,
      xirr: null,
      rate: 0.084,
      return_type: "hpr",
      hpr: 0.084,
      duration_days: 120,
      holdings_count: 0,
      allocations: [],
    };

    server.use(
      http.get("*/api/v1/holdings", () => HttpResponse.json({ holdings: [] })),
      http.get("*/api/v1/portfolio/summary", () => HttpResponse.json(hprSummary)),
      http.get("*/api/v1/prices/status", () =>
        HttpResponse.json({
          mode: "off",
          running: false,
          next_slot_at: null,
          refresh_available_at: null,
          last_run: {
            trigger: "boot",
            started_at: "2026-06-24T06:00:01",
            finished_at: "2026-06-24T06:00:09",
            outcome: "failed",
            keys_due: 1,
            keys_fetched: 0,
            rows_written: 0,
            error_categories: ["network"],
          },
          instruments: [],
        }),
      ),
      http.get("*/api/v1/transactions", () =>
        HttpResponse.json({ detail: "boom" }, { status: 500 }),
      ),
      http.get("*/api/v1/dashboards/spend-by-period", () =>
        HttpResponse.json({ detail: "boom" }, { status: 500 }),
      ),
    );

    renderWithProviders(<Overview />, { initialBalanceHidden: false });

    expect(await screen.findByText("HPR")).toBeInTheDocument();
    const rateEl = screen.getByText("+8.4%");
    expect(rateEl).toHaveAttribute(
      "title",
      "Absolute return over 120d (holding < 1y)",
    );
    expect(screen.getByText("No holdings")).toBeInTheDocument();
    expect(screen.queryByText("Sync issue")).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Refresh prices" }),
    ).not.toBeInTheDocument();

    expect(
      await screen.findByText("Couldn’t load recent activity."),
    ).toBeInTheDocument();
    expect(screen.getByText("14w velocity unavailable")).toBeInTheDocument();
  });
});
