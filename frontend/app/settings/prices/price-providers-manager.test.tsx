import { http, HttpResponse } from "msw/http";
import { describe, expect, it, vi } from "vitest";

import type {
  PriceProvidersRead,
  PriceProvidersUpdate,
} from "@/lib/api/client";
import {
  PRICE_PROVIDERS_KEY,
  PRICE_STATUS_KEY,
} from "@/lib/queries/prices";
import {
  createTestQueryClient,
  renderWithProviders,
  screen,
  waitFor,
  within,
} from "@/tests/helpers/test-utils";
import { mockPriceProviders } from "@/tests/mocks/handlers";
import { server } from "@/tests/mocks/server";

import { PriceProvidersManager } from "./price-providers-manager";

function buildProviders(
  over: Partial<PriceProvidersRead> = {},
): PriceProvidersRead {
  return {
    ...structuredClone(mockPriceProviders),
    ...over,
  };
}

/** Stateful MSW helper mirroring backend PUT -> GET persistence for tests. */
function serveProviders(initial: PriceProvidersRead) {
  let current = structuredClone(initial);
  const putPayloads: PriceProvidersUpdate[] = [];
  let getCount = 0;

  server.use(
    http.get("*/api/v1/prices/providers", () => {
      getCount += 1;
      return HttpResponse.json(current);
    }),
    http.put("*/api/v1/prices/providers", async ({ request }) => {
      const body = (await request.json()) as PriceProvidersUpdate;
      putPayloads.push(body);
      const nextProviders = body.providers.map((item, index) => {
        const prev = current.providers.find((p) => p.provider === item.provider);
        const isTd = item.provider === "twelvedata";
        const cleared = Boolean(item.clear_api_key);
        const supplied = item.api_key?.trim() || null;
        const hasKey =
          isTd && !cleared && (supplied !== null || Boolean(prev?.has_api_key));
        const hint =
          isTd && !cleared
            ? supplied
              ? supplied.length <= 4
                ? "****"
                : `****${supplied.slice(-4)}`
              : (prev?.api_key_hint ?? null)
            : null;
        return {
          provider: item.provider,
          priority: index,
          enabled: item.enabled ?? true,
          has_api_key: hasKey,
          api_key_hint: hint,
          has_system_key: prev?.has_system_key ?? false,
          needs_reentry: isTd ? false : Boolean(prev?.needs_reentry),
        };
      });
      current = { can_manage: current.can_manage, providers: nextProviders };
      return HttpResponse.json(current);
    }),
  );

  return {
    putPayloads,
    getCount: () => getCount,
    getCurrent: () => current,
  };
}

function yahooRegion() {
  return screen.getByRole("region", { name: "Yahoo Finance" });
}

function twelveDataRegion() {
  return screen.getByRole("region", { name: "Twelve Data" });
}

describe("PriceProvidersManager (/settings/prices)", () => {
  it("shows loading state while pending, error state on failed fetch, and recovers on Retry", async () => {
    let attempts = 0;
    server.use(
      http.get("*/api/v1/prices/providers", () => {
        attempts += 1;
        if (attempts === 1) {
          return HttpResponse.json({ detail: "server down" }, { status: 500 });
        }
        return HttpResponse.json(buildProviders());
      }),
    );

    const { user } = renderWithProviders(<PriceProvidersManager />);
    expect(screen.getByText("Loading…")).toBeInTheDocument();
    const alert = await screen.findByText("server down");
    expect(alert).toHaveAttribute("role", "alert");

    await user.click(screen.getByRole("button", { name: "Retry" }));
    expect(
      await screen.findByRole("region", { name: "Twelve Data" }),
    ).toBeInTheDocument();
    expect(attempts).toBe(2);
  });

  it("renders primary/fallback order and explains tier coverage & split metadata differences", async () => {
    serveProviders(
      buildProviders({
        providers: [
          {
            provider: "twelvedata",
            priority: 0,
            enabled: true,
            has_api_key: true,
            api_key_hint: "****1234",
            has_system_key: false,
            needs_reentry: false,
          },
          {
            provider: "yahoo",
            priority: 1,
            enabled: true,
            has_api_key: false,
            api_key_hint: null,
            has_system_key: false,
            needs_reentry: false,
          },
        ],
      }),
    );

    renderWithProviders(<PriceProvidersManager />);
    await screen.findByRole("region", { name: "Twelve Data" });

    const regions = screen.getAllByRole("region");
    expect(regions.map((r) => r.getAttribute("aria-label"))).toEqual([
      "Twelve Data",
      "Yahoo Finance",
    ]);

    expect(within(twelveDataRegion()).getByText("Primary")).toBeInTheDocument();
    expect(within(yahooRegion()).getByText("Priority 2")).toBeInTheDocument();

    expect(
      within(twelveDataRegion()).getByRole("button", { name: /Move up/i }),
    ).toBeDisabled();
    expect(
      within(yahooRegion()).getByRole("button", { name: /Move down/i }),
    ).toBeDisabled();

    // User-facing notes: Basic tier (US vs NSE/BSE paid plan) + Yahoo splits vs TD unadjusted closes.
    expect(screen.getByText(/Indian equities skip Twelve Data cleanly/i)).toBeInTheDocument();
    expect(screen.getByText(/NSE\/BSE Indian equities require a paid/i)).toBeInTheDocument();
    expect(screen.getByText(/Yahoo Finance detects stock split events/i)).toBeInTheDocument();
    expect(
      screen.getByText(/Twelve Data provides unadjusted daily closes without split metadata/i),
    ).toBeInTheDocument();
  });

  it("supports Make primary and Move up / Move down reordering and saves the updated order", async () => {
    const spy = serveProviders(
      buildProviders({
        providers: [
          {
            provider: "yahoo",
            priority: 0,
            enabled: true,
            has_api_key: false,
            api_key_hint: null,
            has_system_key: false,
            needs_reentry: false,
          },
          {
            provider: "twelvedata",
            priority: 1,
            enabled: true,
            has_api_key: true,
            api_key_hint: "****abcd",
            has_system_key: false,
            needs_reentry: false,
          },
        ],
      }),
    );

    const { user } = renderWithProviders(<PriceProvidersManager />);
    await screen.findByRole("region", { name: "Yahoo Finance" });

    // Switch primary via "Make primary" on Twelve Data.
    await user.click(
      within(twelveDataRegion()).getByRole("button", { name: /Make primary/i }),
    );
    expect(
      screen.getAllByRole("region").map((r) => r.getAttribute("aria-label")),
    ).toEqual(["Twelve Data", "Yahoo Finance"]);
    expect(within(twelveDataRegion()).getByText("Primary")).toBeInTheDocument();

    // Move Yahoo Finance back up using "Move up".
    await user.click(
      within(yahooRegion()).getByRole("button", { name: /Move up/i }),
    );
    expect(
      screen.getAllByRole("region").map((r) => r.getAttribute("aria-label")),
    ).toEqual(["Yahoo Finance", "Twelve Data"]);

    // Move Yahoo Finance back down using "Move down".
    await user.click(
      within(yahooRegion()).getByRole("button", { name: /Move down/i }),
    );
    expect(
      screen.getAllByRole("region").map((r) => r.getAttribute("aria-label")),
    ).toEqual(["Twelve Data", "Yahoo Finance"]);

    await user.click(screen.getByRole("button", { name: "Save settings" }));

    await waitFor(() => expect(spy.putPayloads).toHaveLength(1));
    expect(spy.putPayloads[0]).toEqual({
      providers: [
        { provider: "twelvedata", enabled: true },
        { provider: "yahoo", enabled: true },
      ],
    });
    expect(await screen.findByText("Price feed settings saved.")).toBeInTheDocument();
  });

  it("blocks disabling the last enabled provider client-side with clear feedback", async () => {
    const spy = serveProviders(buildProviders());
    const { user } = renderWithProviders(<PriceProvidersManager />);
    await screen.findByRole("region", { name: "Yahoo Finance" });

    const yahooSwitch = screen.getByRole("switch", {
      name: "Enable Yahoo Finance",
    });
    expect(yahooSwitch).toHaveAttribute("aria-checked", "true");

    await user.click(yahooSwitch);

    expect(yahooSwitch).toHaveAttribute("aria-checked", "true");
    expect(
      screen.getByText("At least one price provider must remain enabled."),
    ).toBeInTheDocument();
    expect(spy.putPayloads).toHaveLength(0);
  });

  it("blocks enabling Twelve Data when neither a saved/entered key nor system key exists, and allows enabling once a key is entered", async () => {
    const spy = serveProviders(buildProviders());
    const { user } = renderWithProviders(<PriceProvidersManager />);
    await screen.findByRole("region", { name: "Twelve Data" });

    const tdSwitch = screen.getByRole("switch", {
      name: "Enable Twelve Data",
    });
    expect(tdSwitch).toHaveAttribute("aria-checked", "false");

    await user.click(tdSwitch);

    expect(tdSwitch).toHaveAttribute("aria-checked", "false");
    expect(
      screen.getByText(/Twelve Data requires a personal API key or configured system key/i),
    ).toBeInTheDocument();
    expect(spy.putPayloads).toHaveLength(0);

    // Enter a key, enable Twelve Data, and save -> clears input state immediately.
    const keyInput = screen.getByLabelText("Twelve Data API key");
    await user.type(keyInput, "td-live-secret-9988");
    await user.click(tdSwitch);
    expect(tdSwitch).toHaveAttribute("aria-checked", "true");

    await user.click(screen.getByRole("button", { name: "Save settings" }));

    await waitFor(() => expect(spy.putPayloads).toHaveLength(1));
    expect(spy.putPayloads[0]).toEqual({
      providers: [
        { provider: "yahoo", enabled: true },
        {
          provider: "twelvedata",
          enabled: true,
          api_key: "td-live-secret-9988",
        },
      ],
    });
    await waitFor(() => expect(keyInput).toHaveValue(""));
    expect(await screen.findByText("Saved: ****9988")).toBeInTheDocument();
  });

  it("preserves an existing saved key on blank save and clears key via explicit Clear saved key action", async () => {
    const spy = serveProviders(
      buildProviders({
        providers: [
          {
            provider: "yahoo",
            priority: 0,
            enabled: true,
            has_api_key: false,
            api_key_hint: null,
            has_system_key: false,
            needs_reentry: false,
          },
          {
            provider: "twelvedata",
            priority: 1,
            enabled: true,
            has_api_key: true,
            api_key_hint: "****abcd",
            has_system_key: false,
            needs_reentry: false,
          },
        ],
      }),
    );

    const { user } = renderWithProviders(<PriceProvidersManager />);
    await screen.findByText("Saved: ****abcd");

    // 1) Make Twelve Data primary with blank input -> omits api_key & clear_api_key, keeps ****abcd.
    await user.click(
      within(twelveDataRegion()).getByRole("button", { name: /Make primary/i }),
    );
    await user.click(screen.getByRole("button", { name: "Save settings" }));

    await waitFor(() => expect(spy.putPayloads).toHaveLength(1));
    expect(spy.putPayloads[0]).toEqual({
      providers: [
        { provider: "twelvedata", enabled: true },
        { provider: "yahoo", enabled: true },
      ],
    });
    expect(await screen.findByText("Saved: ****abcd")).toBeInTheDocument();

    // 2) Clear saved key while Twelve Data stays enabled without system key -> blocked client-side.
    await user.click(screen.getByRole("button", { name: "Clear saved key" }));
    expect(
      screen.getByText("Saved key will be cleared when you save."),
    ).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Save settings" }));
    expect(
      screen.getByText(/Twelve Data cannot be enabled without a saved or entered API key/i),
    ).toBeInTheDocument();
    expect(spy.putPayloads).toHaveLength(1);

    // Undo and re-clear cleanly, then disable Twelve Data and save -> sends clear_api_key: true.
    await user.click(screen.getByRole("button", { name: "Undo clear" }));
    expect(screen.getByText("Saved: ****abcd")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Clear saved key" }));
    await user.click(
      screen.getByRole("switch", { name: "Enable Twelve Data" }),
    );
    await user.click(screen.getByRole("button", { name: "Save settings" }));

    await waitFor(() => expect(spy.putPayloads).toHaveLength(2));
    expect(spy.putPayloads[1]).toEqual({
      providers: [
        { provider: "twelvedata", enabled: false, clear_api_key: true },
        { provider: "yahoo", enabled: true },
      ],
    });
    await waitFor(() =>
      expect(screen.queryByText("Saved: ****abcd")).not.toBeInTheDocument(),
    );
  });

  it("displays needs_reentry warning when decryption failed and allows replacing the key", async () => {
    const spy = serveProviders(
      buildProviders({
        providers: [
          {
            provider: "twelvedata",
            priority: 0,
            enabled: true,
            has_api_key: false,
            api_key_hint: null,
            has_system_key: false,
            needs_reentry: true,
          },
          {
            provider: "yahoo",
            priority: 1,
            enabled: true,
            has_api_key: false,
            api_key_hint: null,
            has_system_key: false,
            needs_reentry: false,
          },
        ],
      }),
    );

    const { user } = renderWithProviders(<PriceProvidersManager />);
    expect(
      await screen.findByText(/could not be decrypted and requires re-entry/i),
    ).toBeInTheDocument();

    // Trying to save with Twelve Data enabled and no replacement key is blocked client-side.
    await user.click(screen.getByRole("button", { name: "Save settings" }));
    expect(
      screen.getByText(/Twelve Data cannot be enabled without/i),
    ).toBeInTheDocument();
    expect(spy.putPayloads).toHaveLength(0);

    // Providing replacement key saves cleanly and clears warning + input.
    const keyInput = screen.getByLabelText("Twelve Data API key");
    await user.type(keyInput, "td-rotated-new-5678");
    await user.click(screen.getByRole("button", { name: "Save settings" }));

    await waitFor(() => expect(spy.putPayloads).toHaveLength(1));
    expect(spy.putPayloads[0]).toEqual({
      providers: [
        {
          provider: "twelvedata",
          enabled: true,
          api_key: "td-rotated-new-5678",
        },
        { provider: "yahoo", enabled: true },
      ],
    });
    await waitFor(() => expect(keyInput).toHaveValue(""));
    expect(await screen.findByText("Saved: ****5678")).toBeInTheDocument();
    expect(
      screen.queryByText(/could not be decrypted and requires re-entry/i),
    ).not.toBeInTheDocument();
  });

  it("shows the .env system key indicator and lets Twelve Data be enabled without a personal key", async () => {
    const spy = serveProviders(
      buildProviders({
        providers: [
          {
            provider: "yahoo",
            priority: 0,
            enabled: true,
            has_api_key: false,
            api_key_hint: null,
            has_system_key: false,
            needs_reentry: false,
          },
          {
            provider: "twelvedata",
            priority: 1,
            enabled: false,
            has_api_key: false,
            api_key_hint: null,
            has_system_key: true,
            needs_reentry: false,
          },
        ],
      }),
    );

    const { user } = renderWithProviders(<PriceProvidersManager />);
    expect(await screen.findByText("System key (.env)")).toBeInTheDocument();
    expect(
      screen.getByText(/Server \.env system key is available/i),
    ).toBeInTheDocument();

    const tdSwitch = screen.getByRole("switch", {
      name: "Enable Twelve Data",
    });
    await user.click(tdSwitch);
    expect(tdSwitch).toHaveAttribute("aria-checked", "true");

    await user.click(screen.getByRole("button", { name: "Save settings" }));

    await waitFor(() => expect(spy.putPayloads).toHaveLength(1));
    expect(spy.putPayloads[0]).toEqual({
      providers: [
        { provider: "yahoo", enabled: true },
        { provider: "twelvedata", enabled: true },
      ],
    });
  });

  it("renders a guest/demo read-only banner and disables all edit controls when can_manage is false", async () => {
    serveProviders(
      buildProviders({
        can_manage: false,
        providers: [
          {
            provider: "yahoo",
            priority: 0,
            enabled: true,
            has_api_key: false,
            api_key_hint: null,
            has_system_key: true,
            needs_reentry: false,
          },
          {
            provider: "twelvedata",
            priority: 1,
            enabled: true,
            has_api_key: false,
            api_key_hint: null,
            has_system_key: true,
            needs_reentry: false,
          },
        ],
      }),
    );

    renderWithProviders(<PriceProvidersManager />);

    expect(
      await screen.findByText(
        /Demo and guest accounts are read-only and can’t change price feed priority or API keys\./i,
      ),
    ).toBeInTheDocument();

    expect(
      screen.getByRole("switch", { name: "Enable Yahoo Finance" }),
    ).toBeDisabled();
    expect(
      screen.getByRole("switch", { name: "Enable Twelve Data" }),
    ).toBeDisabled();
    expect(
      within(twelveDataRegion()).getByRole("button", { name: /Make primary/i }),
    ).toBeDisabled();
    expect(screen.getByLabelText("Twelve Data API key")).toBeDisabled();
    expect(screen.getByRole("button", { name: "Save settings" })).toBeDisabled();
  });

  it("protects against 403 responses by showing the error and switching to read-only", async () => {
    server.use(
      http.get("*/api/v1/prices/providers", () =>
        HttpResponse.json(buildProviders()),
      ),
      http.put("*/api/v1/prices/providers", () =>
        HttpResponse.json(
          { detail: "demo and guest accounts cannot manage price providers" },
          { status: 403 },
        ),
      ),
    );

    const { user } = renderWithProviders(<PriceProvidersManager />);
    const keyInput = await screen.findByLabelText("Twelve Data API key");
    await user.type(keyInput, "td-key-1234");
    await user.click(screen.getByRole("button", { name: "Save settings" }));

    expect(
      await screen.findByText(
        "demo and guest accounts cannot manage price providers",
      ),
    ).toBeInTheDocument();
    expect(
      screen.getByText(/Demo and guest accounts are read-only/i),
    ).toBeInTheDocument();
    expect(keyInput).toHaveValue("");
    expect(keyInput).toBeDisabled();
    expect(screen.getByRole("button", { name: "Save settings" })).toBeDisabled();
  });

  it("invalidates provider settings, price status, and price-valued caches upon save", async () => {
    serveProviders(
      buildProviders({
        providers: [
          {
            provider: "yahoo",
            priority: 0,
            enabled: true,
            has_api_key: false,
            api_key_hint: null,
            has_system_key: false,
            needs_reentry: false,
          },
          {
            provider: "twelvedata",
            priority: 1,
            enabled: false,
            has_api_key: false,
            api_key_hint: null,
            has_system_key: true,
            needs_reentry: false,
          },
        ],
      }),
    );

    const queryClient = createTestQueryClient();
    const { user } = renderWithProviders(<PriceProvidersManager />, {
      queryClient,
    });
    const spy = vi.spyOn(queryClient, "invalidateQueries");

    await screen.findByRole("region", { name: "Yahoo Finance" });
    await user.click(
      screen.getByRole("switch", { name: "Enable Twelve Data" }),
    );
    await user.click(screen.getByRole("button", { name: "Save settings" }));

    await waitFor(() =>
      expect(spy).toHaveBeenCalledWith({ queryKey: PRICE_PROVIDERS_KEY }),
    );
    expect(spy).toHaveBeenCalledWith({ queryKey: PRICE_STATUS_KEY });
    for (const key of [
      "holdings",
      "portfolio",
      "dashboards",
      "net-worth",
      "rebalancing",
      "instruments",
    ]) {
      expect(spy).toHaveBeenCalledWith({ queryKey: [key] });
    }
  });

  it("blocks needs_reentry + has_system_key until cleared or replaced, and unblocks after Clear saved key", async () => {
    const spy = serveProviders(
      buildProviders({
        providers: [
          {
            provider: "twelvedata",
            priority: 0,
            enabled: true,
            has_api_key: false,
            api_key_hint: null,
            has_system_key: true,
            needs_reentry: true,
          },
          {
            provider: "yahoo",
            priority: 1,
            enabled: true,
            has_api_key: false,
            api_key_hint: null,
            has_system_key: false,
            needs_reentry: false,
          },
        ],
      }),
    );

    const { user } = renderWithProviders(<PriceProvidersManager />);
    await screen.findByText(/could not be decrypted and requires re-entry/i);

    await user.click(screen.getByRole("button", { name: "Save settings" }));
    expect(
      screen.getByText(/Enter a new key or click Clear saved key before saving/i),
    ).toBeInTheDocument();
    expect(spy.putPayloads).toHaveLength(0);

    await user.click(screen.getByRole("button", { name: "Clear saved key" }));
    await user.click(screen.getByRole("button", { name: "Save settings" }));

    await waitFor(() => expect(spy.putPayloads).toHaveLength(1));
    expect(spy.putPayloads[0]).toEqual({
      providers: [
        { provider: "twelvedata", enabled: true, clear_api_key: true },
        { provider: "yahoo", enabled: true },
      ],
    });
    expect(await screen.findByText("Price feed settings saved.")).toBeInTheDocument();
  });

  it("validates oversized api_key > 256 chars, handles whitespace-only input, and renders server 422 inline", async () => {
    const spy = serveProviders(
      buildProviders({
        providers: [
          {
            provider: "yahoo",
            priority: 0,
            enabled: true,
            has_api_key: false,
            api_key_hint: null,
            has_system_key: false,
            needs_reentry: false,
          },
          {
            provider: "twelvedata",
            priority: 1,
            enabled: false,
            has_api_key: true,
            api_key_hint: "****abcd",
            has_system_key: false,
            needs_reentry: false,
          },
        ],
      }),
    );

    const { user } = renderWithProviders(<PriceProvidersManager />);
    const keyInput = await screen.findByLabelText("Twelve Data API key");
    expect(keyInput).toHaveAttribute("aria-describedby");
    expect(keyInput).toHaveAttribute("aria-invalid", "false");

    // Whitespace-only input omits api_key and preserves saved ****abcd.
    await user.type(keyInput, "   ");
    await user.click(screen.getByRole("switch", { name: "Enable Twelve Data" }));
    await user.click(screen.getByRole("button", { name: "Save settings" }));

    await waitFor(() => expect(spy.putPayloads).toHaveLength(1));
    expect(spy.putPayloads[0]).toEqual({
      providers: [
        { provider: "yahoo", enabled: true },
        { provider: "twelvedata", enabled: true },
      ],
    });
    expect(await screen.findByText("Saved: ****abcd")).toBeInTheDocument();

    // Oversized > 256 chars is blocked client-side and sets aria-invalid.
    await user.type(keyInput, "k".repeat(257));
    await user.click(screen.getByRole("button", { name: "Save settings" }));
    expect(
      screen.getByText("API key must be 256 characters or fewer."),
    ).toBeInTheDocument();
    expect(keyInput).toHaveAttribute("aria-invalid", "true");
    expect(spy.putPayloads).toHaveLength(1);

    // Server 422 displays ApiError.detail inside role="alert".
    server.use(
      http.put("*/api/v1/prices/providers", () =>
        HttpResponse.json(
          { detail: "server rejected configuration" },
          { status: 422 },
        ),
      ),
    );
    await user.clear(keyInput);
    await user.click(screen.getByRole("button", { name: "Save settings" }));
    const alert = await screen.findByText("server rejected configuration");
    expect(alert).toHaveAttribute("role", "alert");
  });

  it("retains keyboard focus on the moved provider when Make primary unmounts the Make primary button", async () => {
    serveProviders(buildProviders());

    const { user } = renderWithProviders(<PriceProvidersManager />);
    await screen.findByRole("region", { name: "Twelve Data" });

    const makePrimaryBtn = within(twelveDataRegion()).getByRole("button", {
      name: /Make primary/i,
    });
    makePrimaryBtn.focus();
    expect(document.activeElement).toBe(makePrimaryBtn);

    await user.keyboard("{Enter}");

    const moveDownBtn = within(twelveDataRegion()).getByRole("button", {
      name: /Move down/i,
    });
    await waitFor(() => expect(document.activeElement).toBe(moveDownBtn));
    expect(document.activeElement).not.toBe(document.body);
  });

  it("retains keyboard focus on an enabled sibling button when Move up or Move down hits an edge", async () => {
    serveProviders(buildProviders());

    const { user } = renderWithProviders(<PriceProvidersManager />);
    await screen.findByRole("region", { name: "Twelve Data" });

    // Move up from index 1 -> 0 disables Move up, so focus moves to Move down.
    const moveUpBtn = within(twelveDataRegion()).getByRole("button", {
      name: /Move up/i,
    });
    moveUpBtn.focus();
    expect(document.activeElement).toBe(moveUpBtn);
    await user.keyboard("{Enter}");

    const moveDownAfterUp = within(twelveDataRegion()).getByRole("button", {
      name: /Move down/i,
    });
    await waitFor(() => expect(document.activeElement).toBe(moveDownAfterUp));
    expect(moveDownAfterUp).toBeEnabled();

    // Move down from index 0 -> last slot disables Move down, so focus moves to Move up.
    await user.keyboard("{Enter}");
    const moveUpAfterDown = within(twelveDataRegion()).getByRole("button", {
      name: /Move up/i,
    });
    await waitFor(() => expect(document.activeElement).toBe(moveUpAfterDown));
    expect(moveUpAfterDown).toBeEnabled();
  });
});
