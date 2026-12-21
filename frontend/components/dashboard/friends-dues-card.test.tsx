import { describe, expect, it } from "vitest";
import { http, HttpResponse } from "msw/http";

import { server } from "@/tests/mocks/server";
import { renderWithProviders, screen } from "@/tests/helpers/test-utils";
import { FriendsDuesCard } from "./friends-dues-card";

describe("FriendsDuesCard (components/dashboard/friends-dues-card.tsx)", () => {
  it("auto-collapses (returns null) when there are zero dues and zero card usage", async () => {
    server.use(
      http.get("*/api/v1/friends/summary", () =>
        HttpResponse.json({
          total_receivable_paise: 0,
          total_payable_paise: 0,
          net_balance_paise: 0,
          active_contacts_count: 2,
        }),
      ),
    );

    const { container } = renderWithProviders(<FriendsDuesCard />);

    // Should return null (empty container)
    expect(container.firstChild).toBeNull();
  });

  it("renders To Collect and To Pay metrics without Net Personal Spend when active dues exist", async () => {
    server.use(
      http.get("*/api/v1/friends/summary", () =>
        HttpResponse.json({
          total_receivable_paise: 1250000, // ₹12,500
          total_payable_paise: 210000, // ₹2,100
          net_balance_paise: 1040000,
          active_contacts_count: 3,
        }),
      ),
    );

    renderWithProviders(<FriendsDuesCard />, { initialBalanceHidden: false });

    expect(await screen.findByText("Friends & Khata Dues")).toBeInTheDocument();
    expect(screen.getByText("To Collect")).toBeInTheDocument();
    expect(screen.getByText("₹12,500.00")).toBeInTheDocument();
    expect(screen.getByText("To Pay")).toBeInTheDocument();
    expect(screen.getByText("₹2,100.00")).toBeInTheDocument();
    expect(screen.queryByText("Net Personal Spend")).not.toBeInTheDocument();
    expect(screen.queryByText(/Card used by friends/)).not.toBeInTheDocument();
  });

  it("surfaces fronted_card_usage_paise when > 0 alongside dues", async () => {
    server.use(
      http.get("*/api/v1/friends/summary", () =>
        HttpResponse.json({
          total_receivable_paise: 500000,
          total_payable_paise: 0,
          net_balance_paise: 500000,
          active_contacts_count: 1,
        }),
      ),
    );

    renderWithProviders(
      <FriendsDuesCard frontedCardUsagePaise={350000} periodLabel="2026" />,
      { initialBalanceHidden: false },
    );

    expect(await screen.findByText("Card used by friends · 2026")).toBeInTheDocument();
    expect(screen.getByText("₹3,500.00")).toBeInTheDocument();
  });

  it("renders fronted_card_usage_paise even when net dues are 0", async () => {
    server.use(
      http.get("*/api/v1/friends/summary", () =>
        HttpResponse.json({
          total_receivable_paise: 0,
          total_payable_paise: 0,
          net_balance_paise: 0,
          active_contacts_count: 1,
        }),
      ),
    );

    renderWithProviders(
      <FriendsDuesCard frontedCardUsagePaise={750000} />,
      { initialBalanceHidden: false },
    );

    expect(await screen.findByText("Friends & Khata Dues")).toBeInTheDocument();
    expect(screen.getByText("Card used by friends")).toBeInTheDocument();
    expect(screen.getByText("₹7,500.00")).toBeInTheDocument();
    expect(screen.queryByText("To Collect")).not.toBeInTheDocument();
  });

  it("masks fronted_card_usage_paise when balance visibility is hidden", async () => {
    server.use(
      http.get("*/api/v1/friends/summary", () =>
        HttpResponse.json({
          total_receivable_paise: 0,
          total_payable_paise: 0,
          net_balance_paise: 0,
          active_contacts_count: 1,
        }),
      ),
    );

    renderWithProviders(
      <FriendsDuesCard frontedCardUsagePaise={750000} />,
      { initialBalanceHidden: true },
    );

    expect(await screen.findByText("Card used by friends")).toBeInTheDocument();
    expect(screen.queryByText("₹7,500.00")).not.toBeInTheDocument();
    expect(screen.getByText("••••")).toBeInTheDocument();
  });

  it("surfaces error state explicitly when friends summary fails", async () => {
    server.use(
      http.get("*/api/v1/friends/summary", () =>
        HttpResponse.json({ detail: "boom" }, { status: 500 }),
      ),
    );

    renderWithProviders(<FriendsDuesCard />);

    expect(
      await screen.findByText(/Couldn’t load Friends & Khata dues/),
    ).toBeInTheDocument();
  });
});
