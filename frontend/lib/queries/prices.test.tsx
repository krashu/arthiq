import { QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook, waitFor } from "@testing-library/react";
import { http, HttpResponse } from "msw/http";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { PriceProvidersRead, PriceStatus } from "@/lib/api/client";
import {
  PRICE_PROVIDERS_KEY,
  PRICE_STATUS_KEY,
  PRICE_STATUS_POLL_MS,
  usePriceProviders,
  usePriceStatus,
  useUpdatePriceProviders,
} from "@/lib/queries/prices";
import { createTestQueryClient } from "@/tests/helpers/test-utils";
import { mockPriceProviders, mockPriceStatus } from "@/tests/mocks/handlers";
import { server } from "@/tests/mocks/server";

const running: PriceStatus = { ...mockPriceStatus, running: true };

/** Serve `sequence` in order, repeating the last entry; returns the GET count. */
function serveStatuses(sequence: PriceStatus[]) {
  const calls = { n: 0 };
  server.use(
    http.get("*/api/v1/prices/status", () => {
      const next = sequence[Math.min(calls.n, sequence.length - 1)];
      calls.n += 1;
      return HttpResponse.json(next);
    }),
  );
  return calls;
}

function setup() {
  const qc = createTestQueryClient();
  const spy = vi.spyOn(qc, "invalidateQueries");
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={qc}>{children}</QueryClientProvider>
  );
  const hook = renderHook(() => usePriceStatus(), { wrapper });
  const holdingsInvalidations = () =>
    spy.mock.calls.filter(([f]) => JSON.stringify(f?.queryKey) === '["holdings"]').length;
  return { ...hook, spy, holdingsInvalidations };
}

describe("usePriceStatus (lib/queries/prices.ts)", () => {
  beforeEach(() => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("invalidates the price queries once when running goes true to false", async () => {
    const calls = serveStatuses([running, running, mockPriceStatus]);
    const { result, spy, holdingsInvalidations } = setup();

    await waitFor(() => expect(result.current.data?.running).toBe(true));
    expect(holdingsInvalidations()).toBe(0);

    await vi.advanceTimersByTimeAsync(PRICE_STATUS_POLL_MS);
    await waitFor(() => expect(calls.n).toBe(2));
    expect(holdingsInvalidations()).toBe(0);

    await vi.advanceTimersByTimeAsync(PRICE_STATUS_POLL_MS);
    await waitFor(() => expect(result.current.data?.running).toBe(false));
    expect(holdingsInvalidations()).toBe(1);
    for (const key of ["portfolio", "dashboards", "net-worth", "rebalancing", "instruments"]) {
      expect(spy).toHaveBeenCalledWith({ queryKey: [key] });
    }

    // Idle again: no more polling, no second invalidation.
    await vi.advanceTimersByTimeAsync(PRICE_STATUS_POLL_MS * 3);
    expect(calls.n).toBe(3);
    expect(holdingsInvalidations()).toBe(1);
  });

  it("reads once and never polls or invalidates while idle", async () => {
    const calls = serveStatuses([mockPriceStatus]);
    const { result, holdingsInvalidations } = setup();

    await waitFor(() => expect(result.current.data?.mode).toBe("auto"));
    await vi.advanceTimersByTimeAsync(PRICE_STATUS_POLL_MS * 3);

    expect(calls.n).toBe(1);
    expect(holdingsInvalidations()).toBe(0);
  });
});

describe("usePriceProviders & useUpdatePriceProviders (lib/queries/prices.ts)", () => {
  it("fetches GET /prices/providers under PRICE_PROVIDERS_KEY", async () => {
    const qc = createTestQueryClient();
    const wrapper = ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={qc}>{children}</QueryClientProvider>
    );
    const { result } = renderHook(() => usePriceProviders(), { wrapper });

    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(result.current.data).toEqual(mockPriceProviders);
    expect(qc.getQueryData(PRICE_PROVIDERS_KEY)).toEqual(mockPriceProviders);
  });

  it("puts /prices/providers, updates cache, and invalidates providers, status, and price-valued caches", async () => {
    const updated: PriceProvidersRead = {
      can_manage: true,
      providers: [
        {
          provider: "twelvedata",
          priority: 0,
          enabled: true,
          has_api_key: true,
          api_key_hint: "****abcd",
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
    };
    let capturedBody: unknown = null;
    server.use(
      http.put("*/api/v1/prices/providers", async ({ request }) => {
        capturedBody = await request.json();
        return HttpResponse.json(updated);
      }),
    );

    const qc = createTestQueryClient();
    const spy = vi.spyOn(qc, "invalidateQueries");
    const wrapper = ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={qc}>{children}</QueryClientProvider>
    );
    const { result } = renderHook(() => useUpdatePriceProviders(), { wrapper });

    await act(async () => {
      await result.current.mutateAsync({
        providers: [
          { provider: "twelvedata", enabled: true, api_key: "td-key-abcd" },
          { provider: "yahoo", enabled: true },
        ],
      });
    });

    expect(capturedBody).toEqual({
      providers: [
        { provider: "twelvedata", enabled: true, api_key: "td-key-abcd" },
        { provider: "yahoo", enabled: true },
      ],
    });
    expect(qc.getQueryData(PRICE_PROVIDERS_KEY)).toEqual(updated);
    expect(spy).toHaveBeenCalledWith({ queryKey: PRICE_PROVIDERS_KEY });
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

  it("cancels in-flight GET /prices/providers on save so a slow stale GET cannot overwrite saved PUT data", async () => {
    const stalePayload: PriceProvidersRead = {
      ...mockPriceProviders,
      providers: mockPriceProviders.providers.map((p) => ({
        ...p,
        enabled: p.provider === "yahoo",
      })),
    };
    const savedPayload: PriceProvidersRead = {
      can_manage: true,
      providers: [
        {
          provider: "twelvedata",
          priority: 0,
          enabled: true,
          has_api_key: true,
          api_key_hint: "****9999",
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
    };

    let releaseSlowGet!: () => void;
    let getAttempt = 0;
    let firstGetAborted = false;
    server.use(
      http.get("*/api/v1/prices/providers", ({ request }) => {
        getAttempt += 1;
        if (getAttempt === 1) {
          request.signal.addEventListener("abort", () => {
            firstGetAborted = true;
          });
          return new Promise<Response>((resolve) => {
            releaseSlowGet = () => resolve(HttpResponse.json(stalePayload));
          });
        }
        return HttpResponse.json(savedPayload);
      }),
      http.put("*/api/v1/prices/providers", () => HttpResponse.json(savedPayload)),
    );

    const qc = createTestQueryClient();
    const cancelSpy = vi.spyOn(qc, "cancelQueries");
    const wrapper = ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={qc}>{children}</QueryClientProvider>
    );

    const { result } = renderHook(
      () => ({
        query: usePriceProviders(),
        mutate: useUpdatePriceProviders(),
      }),
      { wrapper },
    );

    await waitFor(() => expect(getAttempt).toBe(1));

    await act(async () => {
      await result.current.mutate.mutateAsync({
        providers: [
          { provider: "twelvedata", enabled: true, api_key: "td-live-9999" },
          { provider: "yahoo", enabled: true },
        ],
      });
    });

    expect(cancelSpy).toHaveBeenCalledWith({ queryKey: PRICE_PROVIDERS_KEY });
    expect(firstGetAborted).toBe(true);
    expect(qc.getQueryData(PRICE_PROVIDERS_KEY)).toEqual(savedPayload);

    // Even if the cancelled initial GET resolves late, saved data stays intact.
    await act(async () => {
      releaseSlowGet();
      await Promise.resolve();
    });
    expect(qc.getQueryData(PRICE_PROVIDERS_KEY)).toEqual(savedPayload);
  });
});
