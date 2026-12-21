import { afterEach, describe, expect, it, vi } from "vitest";
import { http, HttpResponse } from "msw/http";

import { server } from "@/tests/mocks/server";
import { buildTransaction } from "@/tests/helpers/factories";
import { renderWithProviders, screen, waitFor, within } from "@/tests/helpers/test-utils";
import type { HoldingRead } from "@/lib/api/client";
import { DailyPulseRibbon } from "../daily-pulse-ribbon";
import { MacroWealthDeck } from "../macro-wealth-deck";

describe("DailyPulseRibbon & MacroWealthDeck (frontend/components/dashboard)", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  const mockSummary = {
    as_of: "2026-11-22",
    net_worth_paise: 160374514, // ₹16,03,745.14
    assets_paise: 160574514,
    liabilities_paise: 200000,
    delta_30d_paise: 4200000,
    delta_30d_pct: 2.7,
    delta_1y_paise: 21000000,
    delta_1y_pct: 15.1,
    breakdown: {
      bank_cash_paise: 42300000,
      indian_equity_paise: 35000000,
      indian_mf_paise: 45000000,
      us_equity_paise: 18000000,
      debt_fd_paise: 19574514,
      gold_paise: 500000,
      peer_receivables_paise: 450000,
      peer_payables_paise: 200000,
    },
  };

  const mockOverview = {
    period: "2026",
    net_worth_paise: 160374514,
    portfolio_value_paise: 117574514,
    fx_unavailable_count: 0,
    income_paise: 15000000,
    expense_paise: -6543200,
    net_paise: 8456800,
    accounts: [
      {
        account_id: 1,
        name: "HDFC Salary",
        type: "bank" as const,
        currency: "INR" as const,
        balance_paise: 38500000,
        spend_ytd_paise: null,
        gross_spend_ytd_paise: null,
        refund_ytd_paise: null,
        cashback_ytd_paise: null,
        archived: false,
      },
      {
        account_id: 2,
        name: "Cash Wallet",
        type: "cash" as const,
        currency: "INR" as const,
        balance_paise: 3800000,
        spend_ytd_paise: null,
        gross_spend_ytd_paise: null,
        refund_ytd_paise: null,
        cashback_ytd_paise: null,
        archived: false,
      },
    ],
    gross_spend_paise: 6543200,
    fronted_peer_entries_paise: 0,
    net_personal_spend_paise: 6543200,
    fronted_card_usage_paise: 0,
    peer_receivables_paise: 450000,
    peer_payables_paise: 200000,
    excluded_income_paise: 0,
    excluded_spend_paise: 0,
    trailing_12m_avg_paise: 6000000,
    monthly_baseline_paise: 6200000,
  };

  it("renders all 4 glanceable tiles with honest freshness, baseline pacing, Khata Debt / Bank + Cash copy, and un-gated Pay", async () => {
    server.use(
      http.get("*/api/v1/net-worth/summary", () => HttpResponse.json(mockSummary)),
      http.get("*/api/v1/imports/pending", () =>
        HttpResponse.json([{ batch_id: 1, pending_count: 3 }]),
      ),
      http.get("*/api/v1/dashboards/period-totals", () =>
        HttpResponse.json({
          start: "2026-12-01",
          end: "2026-12-31",
          expense_paise: -6543200,
          income_paise: 15000000,
          net_paise: 8456800,
          excluded_income_paise: 0,
          excluded_spend_paise: 0,
        }),
      ),
    );

    renderWithProviders(<DailyPulseRibbon overview={mockOverview} />, {
      initialBalanceHidden: false,
    });

    // Tile 1: Net Worth + honest freshness badge + Khata Debt copy
    expect(await screen.findByText("Total Net Worth")).toBeInTheDocument();
    expect(await screen.findByText("₹16,03,745.14")).toBeInTheDocument();
    expect(screen.getByText("+2.7% (30d)")).toBeInTheDocument();
    expect(screen.queryByText("Live")).not.toBeInTheDocument();
    expect(await screen.findByText(/As of 22 Nov/)).toBeInTheDocument();
    expect(screen.getByText(/Khata Debt/)).toBeInTheDocument();

    // Tile 2: Working Capital + Bank + Cash copy
    expect(screen.getByText("Working Capital")).toBeInTheDocument();
    expect(screen.getByText("₹4,23,000.00")).toBeInTheDocument();
    expect(screen.getByText("Bank + Cash")).toBeInTheDocument();
    expect(screen.queryByText("Safe to spend")).not.toBeInTheDocument();
    expect(screen.getByText("2 Bank + Cash accounts")).toBeInTheDocument();

    // Tile 3: Spend pacing against monthly_baseline_paise and linked to /spending
    const spendLink = screen.getByRole("link", { name: /Spend ·/i });
    expect(spendLink).toHaveAttribute("href", "/spending");
    expect(spendLink).toHaveTextContent("₹65,432.00");
    expect(spendLink).toHaveTextContent("106% of ₹62k baseline");
    expect(spendLink).not.toHaveTextContent(/Projected ~/i);

    // Tile 4: Actions & Attention (Pay rendered even when Collect and pending imports are present)
    expect(screen.getByText("Actions & Attention")).toBeInTheDocument();
    expect(await screen.findByText("3 imports to review")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /Collect ₹4\.5k/i })).toHaveAttribute("href", "/friends");
    expect(screen.getByRole("link", { name: /Pay ₹2k/i })).toHaveAttribute("href", "/friends");
    expect(screen.getByRole("link", { name: "+ Add transaction" })).toHaveAttribute(
      "href",
      "/expenses?add=1",
    );
    expect(screen.getByRole("link", { name: "Import statement" })).toHaveAttribute(
      "href",
      "/imports/statements",
    );
  });

  it("uses IST business date for Spend month pacing and period-totals bounds", async () => {
    // 2026-04-30 20:00:00 UTC is 2026-05-01 01:30:00 IST
    vi.useFakeTimers({
      now: new Date("2026-04-30T20:00:00Z"),
      shouldAdvanceTime: true,
    });

    const requestedBounds: { start: string | null; end: string | null }[] = [];
    server.use(
      http.get("*/api/v1/net-worth/summary", () => HttpResponse.json(mockSummary)),
      http.get("*/api/v1/dashboards/period-totals", ({ request }) => {
        const url = new URL(request.url);
        requestedBounds.push({
          start: url.searchParams.get("start"),
          end: url.searchParams.get("end"),
        });
        return HttpResponse.json({
          start: "2026-05-01",
          end: "2026-05-31",
          expense_paise: -1500000,
          income_paise: 0,
          net_paise: -1500000,
          excluded_income_paise: 0,
          excluded_spend_paise: 0,
        });
      }),
    );

    renderWithProviders(<DailyPulseRibbon overview={mockOverview} />, {
      initialBalanceHidden: false,
    });

    expect(await screen.findByText("Spend · May 2026")).toBeInTheDocument();
    expect(screen.getByText(/Day 1 of 31/)).toBeInTheDocument();
    expect(requestedBounds).toContainEqual({
      start: "2026-05-01",
      end: "2026-05-31",
    });
  });

  it("includes overdrawn bank balances in liquidPaise and shows '—' runway when baseline spend is 0", async () => {
    server.use(
      http.get("*/api/v1/net-worth/summary", () => HttpResponse.json(mockSummary)),
    );

    const overdrawnOverview = {
      ...mockOverview,
      monthly_baseline_paise: 0,
      accounts: [
        {
          account_id: 1,
          name: "HDFC Salary",
          type: "bank" as const,
          currency: "INR" as const,
          balance_paise: 10000000, // +₹1,00,000
          spend_ytd_paise: null,
          gross_spend_ytd_paise: null,
          refund_ytd_paise: null,
          cashback_ytd_paise: null,
          archived: false,
        },
        {
          account_id: 2,
          name: "Overdrawn Checking",
          type: "bank" as const,
          currency: "INR" as const,
          balance_paise: -4000000, // -₹40,000
          spend_ytd_paise: null,
          gross_spend_ytd_paise: null,
          refund_ytd_paise: null,
          cashback_ytd_paise: null,
          archived: false,
        },
      ],
    };

    renderWithProviders(<DailyPulseRibbon overview={overdrawnOverview} />, {
      initialBalanceHidden: false,
    });

    const wcHeading = await screen.findByText("Working Capital");
    const wcTile = wcHeading.closest("div.rounded-lg") as HTMLElement;
    // ₹1,00,000 - ₹40,000 = ₹60,000.00
    expect(within(wcTile).getByText("₹60,000.00")).toBeInTheDocument();
    expect(wcTile).toHaveTextContent("— Runway");
    expect(wcTile).toHaveTextContent("Overdrawn -₹40k");
    expect(screen.getByRole("link", { name: /Spend ·/i })).toHaveTextContent(
      "No baseline yet",
    );
  });

  it("surfaces Loading breakdown… while net-worth/summary is pending and waits for overview before All caught up", async () => {
    let releaseSummary!: () => void;
    const summaryGate = new Promise<void>((resolve) => {
      releaseSummary = resolve;
    });
    server.use(
      http.get("*/api/v1/net-worth/summary", async () => {
        await summaryGate;
        return HttpResponse.json(mockSummary);
      }),
    );

    renderWithProviders(<DailyPulseRibbon isLoading />, {
      initialBalanceHidden: false,
    });

    expect(await screen.findByText("Loading breakdown…")).toBeInTheDocument();
    expect(screen.queryByText(/Assets ₹0/)).not.toBeInTheDocument();
    expect(
      screen.queryByText("All caught up · zero pending items"),
    ).not.toBeInTheDocument();

    releaseSummary();
    expect(await screen.findByText(/Khata Debt/)).toBeInTheDocument();
  });

  it("surfaces nullNav holdings independently when fx_unavailable_count is 0 and ignores transfers in uncategorized count", async () => {
    const nullNavHolding: HoldingRead = {
      instrument_id: 7,
      symbol: "AAPL",
      name: "Apple Inc",
      asset_class: "us_equity",
      currency: "USD",
      net_units: "5",
      avg_cost_native: "200.00",
      invested_native_paise: 100000,
      current_nav: null,
      current_value_native_paise: null,
      unrealized_pnl_native_paise: null,
      invested_inr_paise: 8500000,
      current_value_inr_paise: null,
      unrealized_pnl_inr_paise: null,
      price_pnl_inr_paise: null,
      fx_pnl_inr_paise: null,
      nav_staleness_days: null,
      price_source: null,
      price_as_of: null,
      pricing_mode: "market",
      supports_price_feed: true,
      account_id: null,
    };

    server.use(
      http.get("*/api/v1/net-worth/summary", () => HttpResponse.json(mockSummary)),
      http.get("*/api/v1/holdings", () =>
        HttpResponse.json({ holdings: [nullNavHolding] }),
      ),
      http.get("*/api/v1/transactions", () =>
        HttpResponse.json([
          buildTransaction({ id: 10, transaction_type: "spend", category_id: null }),
          buildTransaction({ id: 11, transaction_type: "spend", category_id: null }),
          buildTransaction({ id: 12, transaction_type: "transfer", category_id: null }),
          buildTransaction({ id: 13, transaction_type: "spend", category_id: 1 }),
        ]),
      ),
    );

    renderWithProviders(
      <DailyPulseRibbon overview={{ ...mockOverview, fx_unavailable_count: 0 }} />,
      { initialBalanceHidden: false },
    );

    expect(await screen.findByText("1 unpriced")).toBeInTheDocument();
    expect(await screen.findByText(/Excludes 1 unpriced/)).toBeInTheDocument();
    expect(
      screen.getByRole("link", { name: /1 holding missing NAV\/FX/i }),
    ).toHaveAttribute("href", "/holdings");
    expect(
      await screen.findByRole("link", { name: /2 uncategorized txns/i }),
    ).toHaveAttribute("href", "/expenses");
  });

  it("surfaces fx_unavailable_count from overview when holdings list is empty", async () => {
    server.use(
      http.get("*/api/v1/net-worth/summary", () => HttpResponse.json(mockSummary)),
      http.get("*/api/v1/holdings", () => HttpResponse.json({ holdings: [] })),
    );

    renderWithProviders(
      <DailyPulseRibbon overview={{ ...mockOverview, fx_unavailable_count: 2 }} />,
      { initialBalanceHidden: false },
    );

    expect(await screen.findByText("2 unpriced")).toBeInTheDocument();
    expect(await screen.findByText(/Excludes 2 unpriced/)).toBeInTheDocument();
    expect(
      screen.getByRole("link", { name: /2 holdings missing NAV\/FX/i }),
    ).toHaveAttribute("href", "/holdings");
  });

  it("gates Check prices on market-priced holdings and handles 500-row scan cap honestly", async () => {
    const cappedSpends = Array.from({ length: 500 }, (_, i) =>
      buildTransaction({ id: i + 1, transaction_type: "spend", category_id: 1 }),
    );
    server.use(
      http.get("*/api/v1/net-worth/summary", () => HttpResponse.json(mockSummary)),
      http.get("*/api/v1/holdings", () => HttpResponse.json({ holdings: [] })),
      http.get("*/api/v1/prices/status", () =>
        HttpResponse.json({
          mode: "auto",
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
      http.get("*/api/v1/transactions", () => HttpResponse.json(cappedSpends)),
    );

    renderWithProviders(
      <DailyPulseRibbon
        overview={{
          ...mockOverview,
          peer_receivables_paise: 0,
          peer_payables_paise: 0,
        }}
      />,
      { initialBalanceHidden: false },
    );

    expect(
      await screen.findByRole("link", { name: /0 uncategorized in last 500 spends/i }),
    ).toHaveAttribute("href", "/expenses");
    expect(
      screen.queryByText("All caught up · zero pending items"),
    ).not.toBeInTheDocument();
    expect(screen.queryByText("Check prices")).not.toBeInTheDocument();
    expect(screen.getByText(/As of 22 Nov/)).toBeInTheDocument();
  });

  it("renders a 3-step FTUE checklist when accounts.length === 0", async () => {
    server.use(
      http.get("*/api/v1/net-worth/summary", () => HttpResponse.json(mockSummary)),
    );

    renderWithProviders(
      <DailyPulseRibbon overview={{ ...mockOverview, accounts: [] }} />,
      { initialBalanceHidden: false },
    );

    const checklist = await screen.findByRole("region", {
      name: "Getting started checklist",
    });
    expect(within(checklist).getByRole("link", { name: /Add an account/i })).toHaveAttribute(
      "href",
      "/settings/accounts",
    );
    expect(
      within(checklist).getByRole("link", { name: /Import a statement/i }),
    ).toHaveAttribute("href", "/imports/statements");
    expect(
      within(checklist).getByRole("link", { name: /Add investments/i }),
    ).toHaveAttribute("href", "/investments");
  });

  it("handles isError explicitly across summary, pending, monthTotals, holdings, and uncategorized queries", async () => {
    server.use(
      http.get("*/api/v1/net-worth/summary", () =>
        HttpResponse.json({ detail: "boom" }, { status: 500 }),
      ),
      http.get("*/api/v1/imports/pending", () =>
        HttpResponse.json({ detail: "boom" }, { status: 500 }),
      ),
      http.get("*/api/v1/dashboards/period-totals", () =>
        HttpResponse.json({ detail: "boom" }, { status: 500 }),
      ),
      http.get("*/api/v1/holdings", () =>
        HttpResponse.json({ detail: "boom" }, { status: 500 }),
      ),
      http.get("*/api/v1/transactions", () =>
        HttpResponse.json({ detail: "boom" }, { status: 500 }),
      ),
    );

    renderWithProviders(
      <DailyPulseRibbon
        overview={{
          ...mockOverview,
          peer_receivables_paise: 0,
          peer_payables_paise: 0,
        }}
      />,
      { initialBalanceHidden: false },
    );

    expect(await screen.findByText("Summary unavailable")).toBeInTheDocument();
    expect(screen.getByText("30d / 1y deltas unavailable")).toBeInTheDocument();
    expect(
      screen.getByText("Asset & Khata breakdown unavailable"),
    ).toBeInTheDocument();
    expect(screen.queryByText(/Assets ₹0/)).not.toBeInTheDocument();

    expect(await screen.findByText("Couldn’t load month spend")).toBeInTheDocument();
    expect(await screen.findByText("Couldn’t check pending imports")).toBeInTheDocument();
    expect(await screen.findByText("Couldn’t check holding prices")).toBeInTheDocument();
    expect(await screen.findByText("Couldn’t check uncategorized txns")).toBeInTheDocument();
    expect(
      screen.queryByText("All caught up · zero pending items"),
    ).not.toBeInTheDocument();
  });

  it("renders MacroWealthDeck with segmented tabs and embedded visualizers", async () => {
    server.use(
      http.get("*/api/v1/net-worth/summary", () => HttpResponse.json(mockSummary)),
      http.get("*/api/v1/net-worth/timeline", () =>
        HttpResponse.json({
          range: "1Y",
          interval: "monthly",
          start_date: "2025-11-01",
          end_date: "2026-11-22",
          points: [],
        }),
      ),
    );

    renderWithProviders(<MacroWealthDeck overview={mockOverview} />, {
      initialBalanceHidden: false,
    });

    expect(screen.getByRole("tab", { name: /Net Worth Trajectory/i })).toBeInTheDocument();
    expect(screen.getByRole("tab", { name: /Cashflow Waterfall/i })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /portfolio analytics/i })).toHaveAttribute(
      "href",
      "/portfolio",
    );
  });

  it("masks Working Capital account snippet balances via <Sensitive> when hidden = true", async () => {
    server.use(
      http.get("*/api/v1/net-worth/summary", () => HttpResponse.json(mockSummary)),
      http.get("*/api/v1/imports/pending", () => HttpResponse.json([])),
      http.get("*/api/v1/dashboards/period-totals", () =>
        HttpResponse.json({
          start: "2026-12-01",
          end: "2026-12-31",
          expense_paise: -6543200,
          income_paise: 15000000,
          net_paise: 8456800,
          excluded_income_paise: 0,
          excluded_spend_paise: 0,
        }),
      ),
    );

    renderWithProviders(<DailyPulseRibbon overview={mockOverview} />, {
      initialBalanceHidden: true,
    });

    const wcHeading = await screen.findByText("Working Capital");
    const wcTile = wcHeading.closest("div.rounded-lg") as HTMLElement;
    expect(wcTile).toHaveTextContent("HDFC");
    expect(wcTile).toHaveTextContent("Cash");
    expect(wcTile).not.toHaveTextContent(/₹/);
    expect(wcTile).not.toHaveTextContent("₹3.9L");
    expect(wcTile).not.toHaveTextContent("₹38k");
    expect(wcTile).not.toHaveTextContent("₹4,23,000.00");
  });

  it("sorts Working Capital account snippets by balance descending and displays top 2", async () => {
    server.use(
      http.get("*/api/v1/net-worth/summary", () => HttpResponse.json(mockSummary)),
      http.get("*/api/v1/imports/pending", () => HttpResponse.json([])),
      http.get("*/api/v1/dashboards/period-totals", () =>
        HttpResponse.json({
          start: "2026-12-01",
          end: "2026-12-31",
          expense_paise: -6543200,
          income_paise: 15000000,
          net_paise: 8456800,
          excluded_income_paise: 0,
          excluded_spend_paise: 0,
        }),
      ),
    );

    const unsortedOverview = {
      ...mockOverview,
      accounts: [
        {
          account_id: 2,
          name: "Cash Wallet",
          type: "cash" as const,
          currency: "INR" as const,
          balance_paise: 3800000, // ₹38k (smallest)
          spend_ytd_paise: null,
          gross_spend_ytd_paise: null,
          refund_ytd_paise: null,
          cashback_ytd_paise: null,
          archived: false,
        },
        {
          account_id: 3,
          name: "Axis Savings",
          type: "bank" as const,
          currency: "INR" as const,
          balance_paise: 12000000, // ₹1.2L (second)
          spend_ytd_paise: null,
          gross_spend_ytd_paise: null,
          refund_ytd_paise: null,
          cashback_ytd_paise: null,
          archived: false,
        },
        {
          account_id: 1,
          name: "HDFC Salary",
          type: "bank" as const,
          currency: "INR" as const,
          balance_paise: 38500000, // ₹3.9L (largest)
          spend_ytd_paise: null,
          gross_spend_ytd_paise: null,
          refund_ytd_paise: null,
          cashback_ytd_paise: null,
          archived: false,
        },
      ],
    };

    renderWithProviders(<DailyPulseRibbon overview={unsortedOverview} />, {
      initialBalanceHidden: false,
    });

    const wcHeading = await screen.findByText("Working Capital");
    const wcTile = wcHeading.closest("div.rounded-lg") as HTMLElement;
    const text = wcTile.textContent ?? "";
    expect(text).toContain("HDFC ₹3.9L");
    expect(text).toContain("Axis ₹1.2L");
    expect(text).not.toContain("Cash ₹38k");
    expect(text.indexOf("HDFC ₹3.9L")).toBeLessThan(text.indexOf("Axis ₹1.2L"));
  });

  it("exposes spend progressbar semantics for over-baseline pacing and no-baseline month-elapsed fallback", async () => {
    server.use(
      http.get("*/api/v1/net-worth/summary", () => HttpResponse.json(mockSummary)),
      http.get("*/api/v1/dashboards/period-totals", () =>
        HttpResponse.json({
          start: "2026-12-01",
          end: "2026-12-31",
          expense_paise: -9300000, // 150% of 62k baseline
          income_paise: 15000000,
          net_paise: 5700000,
          excluded_income_paise: 0,
          excluded_spend_paise: 0,
        }),
      ),
    );

    const { rerender } = renderWithProviders(
      <DailyPulseRibbon overview={mockOverview} />,
      { initialBalanceHidden: false },
    );

    const overBar = await screen.findByRole("progressbar", {
      name: "Monthly spend vs baseline",
    });
    await waitFor(() => {
      expect(overBar).toHaveAttribute("aria-valuenow", "100");
    });
    expect(overBar).toHaveAttribute("aria-valuemin", "0");
    expect(overBar).toHaveAttribute("aria-valuemax", "100");
    expect(overBar.getAttribute("aria-valuetext")).toContain("150% of monthly baseline");

    rerender(<DailyPulseRibbon overview={{ ...mockOverview, monthly_baseline_paise: 0 }} />);

    const elapsedBar = await screen.findByRole("progressbar", {
      name: "Month elapsed",
    });
    expect(elapsedBar.getAttribute("aria-valuetext")).toMatch(/^\d+% of month elapsed$/);
  });
});
