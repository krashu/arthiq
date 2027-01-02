import { http, HttpResponse } from "msw/http";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Overview } from "./overview";
import { renderWithProviders, screen, waitFor, within } from "@/tests/helpers/test-utils";
import { mockCategories, mockTransactions } from "@/tests/mocks/handlers";
import { server } from "@/tests/mocks/server";
import { buildTransaction } from "@/tests/helpers/factories";
import type { HoldingRead, PortfolioSummaryResponse } from "@/lib/api/client";
import { currentYear } from "@/lib/period";

beforeEach(() => {
  vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(600);
  vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(260);
});

afterEach(() => {
  vi.restoreAllMocks();
});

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
    const activity = screen.getByRole("region", { name: "Recent activity & Cashflow" });
    const aside = screen.getByRole("complementary", { name: "Accounts and holdings overview" });

    // Activity and aside share the Tier 2 two-column grid; MacroWealthDeck sits outside it.
    expect(activity.parentElement).toBe(aside.parentElement);
    expect(deck.parentElement).not.toBe(activity.parentElement);
    expect(deck.parentElement).toBe(activity.parentElement?.parentElement);
    // Un-nested sections
    expect(activity.tagName).toBe("SECTION");
    expect(activity.querySelector("section")).toBeNull();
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
      name: "Recent activity & Cashflow",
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

describe("Overview Phase 5 regression suite: loaded, FTUE empty, partial-error, masked, and year-picker isolation", () => {
  const fullSummary = {
    as_of: "2026-12-20",
    net_worth_paise: 50000000,
    assets_paise: 52000000,
    liabilities_paise: 2000000,
    delta_30d_paise: 1500000,
    delta_30d_pct: 3.1,
    delta_1y_paise: 8000000,
    delta_1y_pct: 19.0,
    breakdown: {
      bank_cash_paise: 20000000,
      indian_equity_paise: 30000000,
      indian_mf_paise: 0,
      us_equity_paise: 0,
      debt_fd_paise: 0,
      gold_paise: 0,
      peer_receivables_paise: 2000000,
      peer_payables_paise: 2000000,
    },
  };

  const fullTimeline = {
    range: "1Y",
    interval: "monthly",
    start_date: "2026-01-01",
    end_date: "2026-12-20",
    points: [
      {
        date: "2026-11-01",
        net_worth_paise: 48500000,
        assets_paise: 50500000,
        liabilities_paise: 2000000,
        bank_cash_paise: 19000000,
        indian_equity_paise: 29500000,
        indian_mf_paise: 0,
        us_equity_paise: 0,
        debt_fd_paise: 0,
        gold_paise: 0,
        peer_receivables_paise: 2000000,
        peer_payables_paise: 2000000,
      },
      {
        date: "2026-12-20",
        net_worth_paise: 50000000,
        assets_paise: 52000000,
        liabilities_paise: 2000000,
        bank_cash_paise: 20000000,
        indian_equity_paise: 30000000,
        indian_mf_paise: 0,
        us_equity_paise: 0,
        debt_fd_paise: 0,
        gold_paise: 0,
        peer_receivables_paise: 2000000,
        peer_payables_paise: 2000000,
      },
    ],
  };

  const makeOverview = (year: string, ccSpendPaise: number, withAccounts = true) => ({
    period: year,
    net_worth_paise: withAccounts ? 50000000 : 0,
    portfolio_value_paise: withAccounts ? 30000000 : 0,
    fx_unavailable_count: 0,
    income_paise: withAccounts ? 20000000 : 0,
    expense_paise: withAccounts ? -700000 : 0,
    net_paise: withAccounts ? 19300000 : 0,
    accounts: withAccounts
      ? [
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
            name: "ICICI Amazon Pay CC",
            type: "credit_card" as const,
            currency: "INR" as const,
            balance_paise: 0,
            spend_ytd_paise: ccSpendPaise,
            gross_spend_ytd_paise: ccSpendPaise,
            refund_ytd_paise: 0,
            cashback_ytd_paise: 0,
            archived: false,
          },
        ]
      : [],
    gross_spend_paise: withAccounts ? 700000 : 0,
    fronted_peer_entries_paise: 0,
    net_personal_spend_paise: withAccounts ? 700000 : 0,
    fronted_card_usage_paise: 0,
    peer_receivables_paise: withAccounts ? 2000000 : 0,
    peer_payables_paise: withAccounts ? 2000000 : 0,
    excluded_income_paise: 0,
    excluded_spend_paise: 0,
    trailing_12m_avg_paise: withAccounts ? 600000 : 0,
    monthly_baseline_paise: withAccounts ? 600000 : 0,
  });

  it("renders loaded state with responsive layout, aria-labelledby sections, Tier 3 h2, progressbar, and accessible ActivityRow category dots", async () => {
    server.use(
      http.get("*/api/v1/dashboards/available-years", () =>
        HttpResponse.json({ years: [2026, 2025] }),
      ),
      http.get("*/api/v1/dashboards/overview", () =>
        HttpResponse.json(makeOverview("2026", -1500000)),
      ),
      http.get("*/api/v1/net-worth/summary", () => HttpResponse.json(fullSummary)),
      http.get("*/api/v1/net-worth/timeline", () => HttpResponse.json(fullTimeline)),
      http.get("*/api/v1/categories", () => HttpResponse.json(mockCategories)),
      http.get("*/api/v1/transactions", () =>
        HttpResponse.json([
          buildTransaction({
            id: 101,
            account_id: 2,
            merchant_raw: "SWIGGY ORDER",
            transaction_type: "spend",
            category_id: 1,
            category_name: "Food & Dining",
            amount_paise: -45000,
          }),
          buildTransaction({
            id: 102,
            account_id: 1,
            merchant_raw: "LOCAL KIRANA",
            transaction_type: "spend",
            category_id: null,
            category_name: null,
            amount_paise: -12000,
          }),
          buildTransaction({
            id: 103,
            account_id: 1,
            merchant_raw: "CC PAYMENT",
            transaction_type: "transfer",
            category_id: null,
            category_name: null,
            amount_paise: -500000,
          }),
        ]),
      ),
      http.get("*/api/v1/friends/summary", () =>
        HttpResponse.json({
          total_receivable_paise: 2000000,
          total_payable_paise: 2000000,
          net_balance_paise: 0,
          active_contacts_count: 2,
        }),
      ),
    );

    renderWithProviders(<Overview />, { initialBalanceHidden: false });

    // Persistent h1 & Tier 3 h2
    expect(screen.getByRole("heading", { level: 1, name: "Overview" })).toBeInTheDocument();
    expect(
      await screen.findByRole("heading", { level: 2, name: "Macro Wealth Horizon" }),
    ).toBeInTheDocument();

    // DailyPulseRibbon uses xl:grid-cols-4 (not lg:grid-cols-4) and role="progressbar"
    const pulseRegion = screen.getByRole("region", { name: "Daily Financial Pulse" });
    expect(pulseRegion.className).toContain("xl:grid-cols-4");
    expect(pulseRegion.className).not.toContain("lg:grid-cols-4");

    const progressbar = within(pulseRegion).getByRole("progressbar");
    expect(progressbar).toHaveAttribute("aria-valuemin", "0");
    expect(progressbar).toHaveAttribute("aria-valuemax", "100");
    expect(progressbar).toHaveAttribute("aria-valuenow");

    // All sections use aria-labelledby / aria-label cleanly without nested sections
    const recentRegion = screen.getByRole("region", { name: "Recent activity & Cashflow" });
    expect(recentRegion.querySelector("section")).toBeNull();
    expect(screen.getByRole("region", { name: "Accounts" })).toBeInTheDocument();
    expect(
      await screen.findByRole("region", { name: "Friends & Khata Dues" }),
    ).toBeInTheDocument();
    expect(screen.getByRole("region", { name: "Portfolio" })).toBeInTheDocument();

    // Accounts PeriodPicker has explicit group aria-label
    expect(screen.getByRole("group", { name: "Credit card spend year" })).toBeInTheDocument();

    // ActivityRow category dots & transfer indicator carry accessible names and visible account names
    expect(await screen.findByRole("img", { name: "Food & Dining" })).toBeInTheDocument();
    expect(screen.getByRole("img", { name: "Uncategorized" })).toBeInTheDocument();
    expect(screen.getByRole("img", { name: "Transfer" })).toBeInTheDocument();
    const rowAccount = within(recentRegion).getByText("ICICI Amazon Pay CC");
    expect(rowAccount.className).not.toContain("hidden");

    // NetWorthCard keeps Liabilities unbroken via whitespace-nowrap
    const summaryLine = await screen.findByText(/Liquid Assets/);
    const liabilitiesSpan = within(summaryLine).getByText(/Liabilities/).closest("span");
    expect(liabilitiesSpan?.className).toContain("whitespace-nowrap");

    // MacroWealthDeck emojis are aria-hidden
    const deck = screen.getByRole("region", { name: "Macro Wealth Horizon" });
    expect(within(deck).getByText("📈")).toHaveAttribute("aria-hidden", "true");
    expect(within(deck).getByText("🌊")).toHaveAttribute("aria-hidden", "true");
  });

  it("renders FTUE empty state when accounts, transactions, holdings, and dues are empty", async () => {
    server.use(
      http.get("*/api/v1/dashboards/overview", () =>
        HttpResponse.json(makeOverview("2026", 0, false)),
      ),
      http.get("*/api/v1/transactions", () => HttpResponse.json([])),
      http.get("*/api/v1/holdings", () => HttpResponse.json({ holdings: [] })),
      http.get("*/api/v1/friends/summary", () =>
        HttpResponse.json({
          total_receivable_paise: 0,
          total_payable_paise: 0,
          net_balance_paise: 0,
          active_contacts_count: 0,
        }),
      ),
    );

    renderWithProviders(<Overview />, { initialBalanceHidden: false });

    expect(screen.getByRole("heading", { level: 1, name: "Overview" })).toBeInTheDocument();
    const checklist = await screen.findByRole("region", {
      name: "Getting started checklist",
    });
    expect(within(checklist).getByRole("link", { name: /Add an account/i })).toHaveAttribute(
      "href",
      "/settings/accounts",
    );
    expect(within(checklist).getByRole("link", { name: /Import a statement/i })).toHaveAttribute(
      "href",
      "/imports/statements",
    );
    expect(within(checklist).getByRole("link", { name: /Add investments/i })).toHaveAttribute(
      "href",
      "/investments",
    );

    expect(screen.getByRole("link", { name: "add one in Settings" })).toHaveAttribute(
      "href",
      "/settings/accounts",
    );
    expect(screen.getByRole("link", { name: "import a statement" })).toHaveAttribute(
      "href",
      "/imports/statements",
    );
    expect(screen.queryByRole("region", { name: "Friends & Khata Dues" })).not.toBeInTheDocument();
    expect(screen.getByText("No holdings")).toBeInTheDocument();
  });

  it("preserves persistent h1 on overview failure and isolates partial query failures", async () => {
    server.use(
      http.get("*/api/v1/dashboards/overview", () =>
        HttpResponse.json({ detail: "boom" }, { status: 500 }),
      ),
    );

    const { unmount } = renderWithProviders(<Overview />, {
      initialBalanceHidden: false,
    });

    expect(
      await screen.findByText("Couldn’t load your overview — is the API running?"),
    ).toBeInTheDocument();
    expect(screen.getByRole("heading", { level: 1, name: "Overview" })).toBeInTheDocument();
    unmount();

    // Partial failure: overview + net-worth/summary succeed while secondary widgets fail
    server.use(
      http.get("*/api/v1/dashboards/overview", () =>
        HttpResponse.json(makeOverview("2026", -1500000)),
      ),
      http.get("*/api/v1/net-worth/summary", () => HttpResponse.json(fullSummary)),
      http.get("*/api/v1/net-worth/timeline", () =>
        HttpResponse.json({ detail: "boom" }, { status: 500 }),
      ),
      http.get("*/api/v1/friends/summary", () =>
        HttpResponse.json({ detail: "boom" }, { status: 500 }),
      ),
      http.get("*/api/v1/transactions", () =>
        HttpResponse.json({ detail: "boom" }, { status: 500 }),
      ),
    );

    renderWithProviders(<Overview />, { initialBalanceHidden: false });

    expect(await screen.findByText("HDFC Salary")).toBeInTheDocument();
    expect(await screen.findByText("Couldn’t load Friends & Khata dues.")).toBeInTheDocument();
    expect(await screen.findByText("Unable to compute net worth timeline.")).toBeInTheDocument();
    expect(await screen.findByText("Couldn’t load recent activity.")).toBeInTheDocument();
  });

  it("masks all monetary figures and blurs charts across all tiers when hidden = true", async () => {
    server.use(
      http.get("*/api/v1/dashboards/overview", () =>
        HttpResponse.json(makeOverview("2026", -1500000)),
      ),
      http.get("*/api/v1/dashboards/period-totals", () =>
        HttpResponse.json({
          start: "2026-12-01",
          end: "2026-12-31",
          income_paise: 1000000,
          expense_paise: -450000,
          net_paise: 550000,
          excluded_income_paise: 0,
          excluded_spend_paise: 0,
        }),
      ),
      http.get("*/api/v1/dashboards/spend-by-period", () =>
        HttpResponse.json({
          bucket: "week",
          start: "2026-09-14",
          end: "2026-12-20",
          buckets: [{ period: "2026-W50", total_paise: -300000 }],
          label_id: null,
        }),
      ),
      http.get("*/api/v1/portfolio/summary", () =>
        HttpResponse.json({
          current_value_paise: 30000000,
          invested_paise: 25000000,
          unrealized_pnl_paise: 5000000,
          price_pnl_paise: 5000000,
          fx_pnl_paise: 0,
          xirr: 0.145,
          rate: 0.145,
          return_type: "xirr",
          hpr: 0.145,
          duration_days: 400,
          holdings_count: 1,
          trade_priced_count: 0,
          fx_unavailable_count: 0,
          allocations: [{ asset_class: "indian_equity", value_paise: 30000000 }],
          holding_xirr: [],
        }),
      ),
      http.get("*/api/v1/net-worth/summary", () => HttpResponse.json(fullSummary)),
      http.get("*/api/v1/net-worth/timeline", () => HttpResponse.json(fullTimeline)),
      http.get("*/api/v1/transactions", () => HttpResponse.json(mockTransactions)),
      http.get("*/api/v1/friends/summary", () =>
        HttpResponse.json({
          total_receivable_paise: 2000000,
          total_payable_paise: 1000000,
          net_balance_paise: 1000000,
          active_contacts_count: 1,
        }),
      ),
      http.get("*/api/v1/dashboards/cashflow-waterfall", () =>
        HttpResponse.json({
          year: 2026,
          year_type: "calendar",
          start_date: "2026-01-01",
          end_date: "2026-12-31",
          gross_income_paise: 10000000,
          excluded_income_paise: 0,
          total_living_expenses_paise: -4000000,
          excluded_spend_paise: 0,
          expense_categories: [],
          peer_net_paise: 0,
          investment_transfers_paise: 0,
          net_liquid_surplus_paise: 6000000,
          steps: [
            {
              step_index: 1,
              label: "Gross Income",
              amount_paise: 10000000,
              cumulative_paise: 10000000,
              kind: "income",
              display_color: "#10b981",
            },
          ],
        }),
      ),
    );

    const { container, user } = renderWithProviders(<Overview />, {
      initialBalanceHidden: true,
    });

    // Wait for all asynchronous tiers/cards to settle before asserting zero currency leaks.
    expect(await screen.findByText("HDFC Salary")).toBeInTheDocument();
    expect(
      await screen.findByRole("region", { name: "Friends & Khata Dues" }),
    ).toBeInTheDocument();
    expect(await screen.findByText(/Liquid Assets/)).toBeInTheDocument();
    expect(await screen.findByText(/Inflow/)).toBeInTheDocument();
    expect(await screen.findByText("XIRR")).toBeInTheDocument();

    expect(screen.getAllByText("••••").length).toBeGreaterThanOrEqual(10);
    expect(screen.queryByText(/₹/)).not.toBeInTheDocument();
    expect(screen.getByText("14w velocity").closest('[class*="blur-"]')).toBeNull();
    expect(
      screen.getByLabelText("Last 14 weeks of spending").closest('[class*="blur-"]'),
    ).not.toBeNull();
    const chartContainer = container.querySelector('[data-slot="chart"]');
    expect(chartContainer?.className).toContain("blur-sm");
    expect(chartContainer?.className).toContain("pointer-events-none");

    // Verify Cashflow Waterfall tab also masks its summary strip and blurs its chart.
    await user.click(screen.getByRole("tab", { name: /Cashflow Waterfall/i }));
    expect(await screen.findByText("Income:")).toBeInTheDocument();
    await waitFor(() => {
      const waterfallChart = container.querySelector('[data-slot="chart"]');
      expect(waterfallChart).toBeInTheDocument();
      expect(waterfallChart?.className).toContain("blur-sm");
      expect(waterfallChart?.className).toContain("pointer-events-none");
    });
    expect(screen.queryByText(/₹/)).not.toBeInTheDocument();
  });

  it("isolates AccountsCard year picker from month cashflow, net worth, and Tier 3 waterfall year", async () => {
    const thisYear = currentYear();
    const prevYear = thisYear - 1;
    const thisYearStr = String(thisYear);
    const prevYearStr = String(prevYear);

    const overviewYears: string[] = [];
    const waterfallYears: string[] = [];
    let periodTotalsCalls = 0;
    let netWorthSummaryCalls = 0;
    let netWorthTimelineCalls = 0;

    server.use(
      http.get("*/api/v1/dashboards/available-years", () =>
        HttpResponse.json({ years: [thisYear, prevYear] }),
      ),
      http.get("*/api/v1/dashboards/overview", ({ request }) => {
        const yr = new URL(request.url).searchParams.get("year") ?? thisYearStr;
        overviewYears.push(yr);
        return HttpResponse.json(
          makeOverview(yr, yr === prevYearStr ? -950000 : -1500000),
        );
      }),
      http.get("*/api/v1/dashboards/period-totals", () => {
        periodTotalsCalls += 1;
        return HttpResponse.json({
          start: `${thisYearStr}-12-01`,
          end: `${thisYearStr}-12-31`,
          income_paise: 100000,
          expense_paise: -50000,
          net_paise: 50000,
          excluded_income_paise: 0,
          excluded_spend_paise: 0,
        });
      }),
      http.get("*/api/v1/dashboards/cashflow-waterfall", ({ request }) => {
        const yr = new URL(request.url).searchParams.get("year") ?? thisYearStr;
        waterfallYears.push(yr);
        return HttpResponse.json({
          year: Number(yr),
          year_type: "calendar",
          start_date: `${yr}-01-01`,
          end_date: `${yr}-12-31`,
          gross_income_paise: yr === prevYearStr ? 8000000 : 10000000,
          excluded_income_paise: 0,
          total_living_expenses_paise: -4000000,
          excluded_spend_paise: 0,
          expense_categories: [],
          peer_net_paise: 0,
          investment_transfers_paise: 0,
          net_liquid_surplus_paise: yr === prevYearStr ? 4000000 : 6000000,
          steps: [
            {
              step_index: 1,
              label: "Gross Income",
              amount_paise: yr === prevYearStr ? 8000000 : 10000000,
              cumulative_paise: yr === prevYearStr ? 8000000 : 10000000,
              kind: "income",
              display_color: "#10b981",
            },
          ],
        });
      }),
      http.get("*/api/v1/net-worth/summary", () => {
        netWorthSummaryCalls += 1;
        return HttpResponse.json(fullSummary);
      }),
      http.get("*/api/v1/net-worth/timeline", () => {
        netWorthTimelineCalls += 1;
        return HttpResponse.json(fullTimeline);
      }),
    );

    const { user } = renderWithProviders(<Overview />, {
      initialBalanceHidden: false,
    });

    expect(await screen.findByText("₹15,000.00")).toBeInTheDocument();
    expect(await screen.findByText(/Liquid Assets/)).toBeInTheDocument();
    const initialPeriodCalls = periodTotalsCalls;
    const initialNwSummaryCalls = netWorthSummaryCalls;
    const initialNwTimelineCalls = netWorthTimelineCalls;

    // 1. Change AccountsCard CC Spend year to previous year
    const accountsPicker = screen.getByRole("group", {
      name: "Credit card spend year",
    });
    await user.click(within(accountsPicker).getByRole("button", { name: thisYearStr }));
    await user.click(await screen.findByRole("menuitem", { name: prevYearStr }));

    expect(await screen.findByText("₹9,500.00")).toBeInTheDocument();
    expect(overviewYears).toEqual([thisYearStr, prevYearStr]);
    // Bank balance, current-month period-totals, and Net Worth remain untouched
    const accountsRegion = screen.getByRole("region", { name: "Accounts" });
    expect(within(accountsRegion).getByText("₹2,00,000.00")).toBeInTheDocument();
    expect(periodTotalsCalls).toBe(initialPeriodCalls);
    expect(netWorthSummaryCalls).toBe(initialNwSummaryCalls);
    expect(netWorthTimelineCalls).toBe(initialNwTimelineCalls);

    // 2. Switch Tier 3 to Cashflow Waterfall — it stays isolated at thisYear initially
    await user.click(screen.getByRole("tab", { name: /Cashflow Waterfall/i }));
    expect(await screen.findByText("₹1,00,000.00")).toBeInTheDocument();
    expect(waterfallYears).toContain(thisYearStr);

    // 3. Change Waterfall year picker to prevYear — updates waterfall without refetching overview
    const waterfallPicker = screen.getByRole("group", {
      name: "Cashflow waterfall year",
    });
    await user.click(within(waterfallPicker).getByRole("button", { name: thisYearStr }));
    await user.click(await screen.findByRole("menuitem", { name: prevYearStr }));

    expect(await screen.findByText("₹80,000.00")).toBeInTheDocument();
    expect(waterfallYears).toEqual([thisYearStr, prevYearStr]);
    expect(overviewYears).toEqual([thisYearStr, prevYearStr]);
  });
});
