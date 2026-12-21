"use client";

/**
 * Equity price feed priority, enablement, and Twelve Data credential settings.
 *
 * Reads `GET /api/v1/prices/providers` via `usePriceProviders()` and writes via
 * `useUpdatePriceProviders()`. The API key input is always cleared immediately on
 * save success so plaintext secrets never remain in React or DOM state.
 *
 * Read-only for demo and guest accounts (`can_manage === false` or HTTP 403):
 * shows a read-only banner and disables editing controls, matching `SecurityManager`.
 */
import { useEffect, useId, useMemo, useRef, useState } from "react";

import { Field, TextInput } from "@/components/form/fields";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import {
  ApiError,
  type PriceProvider,
  type PriceProviderConfigRead,
  type PriceProviderUpdateItem,
} from "@/lib/api/client";
import {
  usePriceProviders,
  useUpdatePriceProviders,
} from "@/lib/queries/prices";
import { cn } from "@/lib/utils";

const MAX_API_KEY_LENGTH = 256;

const PROVIDER_META: Record<
  PriceProvider,
  { label: string; description: string }
> = {
  yahoo: {
    label: "Yahoo Finance",
    description:
      "No API key required. Covers US and Indian (NSE/BSE) equities and detects corporate-action split alerts.",
  },
  twelvedata: {
    label: "Twelve Data",
    description:
      "API-key feed providing unadjusted daily closes. Free Basic tier covers US equities/ETFs; NSE/BSE requires a paid plan.",
  },
};

export function PriceProvidersManager() {
  const providersQuery = usePriceProviders();
  const saveMutation = useUpdatePriceProviders();

  const [draftOrder, setDraftOrder] = useState<PriceProvider[] | null>(null);
  const [draftEnabled, setDraftEnabled] = useState<Partial<
    Record<PriceProvider, boolean>
  > | null>(null);
  const [tdApiKeyInput, setTdApiKeyInput] = useState("");
  const [clearSavedKey, setClearSavedKey] = useState(false);
  const [validationError, setValidationError] = useState<string | null>(null);
  const [savedNotice, setSavedNotice] = useState(false);
  const [forbiddenTriggered, setForbiddenTriggered] = useState(false);

  const tdKeyHelpId = useId();
  const tdReentryAlertId = useId();
  const moveUpRefs = useRef<
    Partial<Record<PriceProvider, HTMLButtonElement | null>>
  >({});
  const moveDownRefs = useRef<
    Partial<Record<PriceProvider, HTMLButtonElement | null>>
  >({});
  const pendingFocusRef = useRef<{
    provider: PriceProvider;
    target: "up" | "down";
  } | null>(null);

  const serverProviders = useMemo(
    () =>
      [...(providersQuery.data?.providers ?? [])].sort(
        (a, b) => a.priority - b.priority,
      ),
    [providersQuery.data?.providers],
  );

  const serverByProvider = useMemo(
    () => new Map(serverProviders.map((p) => [p.provider, p])),
    [serverProviders],
  );

  const activeOrder = useMemo<PriceProvider[]>(() => {
    if (!draftOrder) return serverProviders.map((p) => p.provider);
    const valid = draftOrder.filter((p) => serverByProvider.has(p));
    for (const p of serverProviders) {
      if (!valid.includes(p.provider)) valid.push(p.provider);
    }
    return valid;
  }, [draftOrder, serverProviders, serverByProvider]);

  const orderedProviders = useMemo<PriceProviderConfigRead[]>(
    () =>
      activeOrder
        .map((provider, index) => {
          const base = serverByProvider.get(provider);
          if (!base) return null;
          return {
            ...base,
            priority: index,
            enabled: draftEnabled?.[provider] ?? base.enabled,
          };
        })
        .filter((item): item is PriceProviderConfigRead => item !== null),
    [activeOrder, serverByProvider, draftEnabled],
  );

  const tdServerConfig = serverByProvider.get("twelvedata");
  const trimmedKey = tdApiKeyInput.trim();
  const tdHasSavedKey = Boolean(tdServerConfig?.has_api_key) && !clearSavedKey;
  const tdHasSystemKey = Boolean(tdServerConfig?.has_system_key);
  const tdHasAnyKey = trimmedKey.length > 0 || tdHasSavedKey || tdHasSystemKey;
  const tdNeedsReentry =
    Boolean(tdServerConfig?.needs_reentry) &&
    !clearSavedKey &&
    trimmedKey.length === 0;

  useEffect(() => {
    const pending = pendingFocusRef.current;
    if (!pending) return;
    pendingFocusRef.current = null;
    const refs = pending.target === "up" ? moveUpRefs : moveDownRefs;
    const button = refs.current[pending.provider];
    if (button && !button.disabled) {
      button.focus();
      return;
    }
    const fallbackRefs = pending.target === "up" ? moveDownRefs : moveUpRefs;
    const fallback = fallbackRefs.current[pending.provider];
    if (fallback && !fallback.disabled) {
      fallback.focus();
    }
  }, [activeOrder]);

  const canManage =
    Boolean(providersQuery.data?.can_manage) && !forbiddenTriggered;

  function clearFeedback() {
    setValidationError(null);
    setSavedNotice(false);
    if (saveMutation.isError) saveMutation.reset();
  }

  function handleMove(index: number, delta: -1 | 1) {
    if (!canManage || saveMutation.isPending) return;
    const target = index + delta;
    if (target < 0 || target >= activeOrder.length) return;
    const provider = activeOrder[index];
    const next = [...activeOrder];
    [next[index], next[target]] = [next[target], next[index]];
    pendingFocusRef.current = {
      provider,
      target:
        delta === -1
          ? target === 0
            ? "down"
            : "up"
          : target === next.length - 1
            ? "up"
            : "down",
    };
    setDraftOrder(next);
    clearFeedback();
  }

  function handleMakePrimary(provider: PriceProvider) {
    if (!canManage || saveMutation.isPending) return;
    if (activeOrder[0] === provider) return;
    pendingFocusRef.current = { provider, target: "down" };
    setDraftOrder([provider, ...activeOrder.filter((p) => p !== provider)]);
    clearFeedback();
  }

  function handleToggleEnabled(provider: PriceProvider) {
    if (!canManage || saveMutation.isPending) return;
    const current = orderedProviders.find((p) => p.provider === provider);
    if (!current) return;

    if (current.enabled) {
      const enabledCount = orderedProviders.filter((p) => p.enabled).length;
      if (enabledCount <= 1) {
        setValidationError("At least one price provider must remain enabled.");
        setSavedNotice(false);
        return;
      }
    } else if (provider === "twelvedata") {
      if (!tdHasAnyKey) {
        setValidationError(
          "Twelve Data requires a personal API key or configured system key (.env) before it can be enabled.",
        );
        setSavedNotice(false);
        return;
      }
      if (tdNeedsReentry) {
        setValidationError(
          "Your saved Twelve Data API key could not be decrypted. Enter a new key or click Clear saved key before enabling Twelve Data.",
        );
        setSavedNotice(false);
        return;
      }
    }

    setDraftEnabled((prev) => ({
      ...prev,
      [provider]: !current.enabled,
    }));
    clearFeedback();
  }

  function handleClearSavedKey() {
    if (!canManage || saveMutation.isPending) return;
    setClearSavedKey(true);
    setTdApiKeyInput("");
    clearFeedback();
  }

  function handleUndoClearKey() {
    if (!canManage || saveMutation.isPending) return;
    setClearSavedKey(false);
    clearFeedback();
  }

  function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!canManage || saveMutation.isPending) return;

    if (!orderedProviders.some((p) => p.enabled)) {
      setValidationError("At least one price provider must remain enabled.");
      setSavedNotice(false);
      return;
    }

    const tdItem = orderedProviders.find((p) => p.provider === "twelvedata");
    if (tdItem?.enabled) {
      if (!tdHasAnyKey) {
        setValidationError(
          "Twelve Data cannot be enabled without a saved or entered API key (or a configured system key).",
        );
        setSavedNotice(false);
        return;
      }
      if (tdNeedsReentry) {
        setValidationError(
          "Your saved Twelve Data API key could not be decrypted. Enter a new key or click Clear saved key before saving with Twelve Data enabled.",
        );
        setSavedNotice(false);
        return;
      }
    }

    if (trimmedKey.length > MAX_API_KEY_LENGTH) {
      setValidationError(
        `API key must be ${MAX_API_KEY_LENGTH} characters or fewer.`,
      );
      setSavedNotice(false);
      return;
    }

    const providersPayload: PriceProviderUpdateItem[] = orderedProviders.map(
      (item) => {
        if (item.provider === "twelvedata") {
          const update: PriceProviderUpdateItem = {
            provider: "twelvedata",
            enabled: item.enabled,
          };
          if (clearSavedKey) {
            update.clear_api_key = true;
          } else if (trimmedKey.length > 0) {
            update.api_key = trimmedKey;
          }
          return update;
        }
        return {
          provider: item.provider,
          enabled: item.enabled,
        };
      },
    );

    setValidationError(null);
    setSavedNotice(false);
    saveMutation.mutate(
      { providers: providersPayload },
      {
        onSuccess: () => {
          setTdApiKeyInput("");
          setClearSavedKey(false);
          setDraftOrder(null);
          setDraftEnabled(null);
          setValidationError(null);
          setSavedNotice(true);
          saveMutation.reset();
        },
        onError: (err) => {
          if (err instanceof ApiError && err.status === 403) {
            setForbiddenTriggered(true);
            setTdApiKeyInput("");
          }
          setValidationError(
            err instanceof ApiError
              ? err.detail
              : "Couldn’t save price feed settings — try again.",
          );
          saveMutation.reset();
        },
      },
    );
  }

  if (providersQuery.isPending) {
    return (
      <Card className="max-w-2xl">
        <CardHeader>
          <CardTitle>Equity price feeds</CardTitle>
        </CardHeader>
        <CardContent>
          <p className="py-4 text-[13px] text-muted-foreground">Loading…</p>
        </CardContent>
      </Card>
    );
  }

  if (providersQuery.isError) {
    return (
      <Card className="max-w-2xl">
        <CardHeader>
          <CardTitle>Equity price feeds</CardTitle>
        </CardHeader>
        <CardContent className="flex flex-col items-start gap-3">
          <p role="alert" className="text-[13px] text-neg">
            {providersQuery.error instanceof ApiError
              ? providersQuery.error.detail
              : "Couldn’t load price feed settings — try again."}
          </p>
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={providersQuery.isFetching}
            onClick={() => void providersQuery.refetch()}
          >
            {providersQuery.isFetching ? "Retrying…" : "Retry"}
          </Button>
        </CardContent>
      </Card>
    );
  }

  const readOnly = !canManage;

  return (
    <div className="flex max-w-2xl flex-col gap-5">
      <Card>
        <CardHeader>
          <CardTitle>Equity price providers</CardTitle>
          <CardDescription>
            Providers are queried in priority order. If the primary feed fails or
            skips an exchange, sync falls back to the next enabled provider.
          </CardDescription>
        </CardHeader>

        <CardContent>
          <form onSubmit={handleSubmit} className="flex flex-col gap-4">
            {readOnly ? (
              <div
                role="status"
                className="rounded-md border border-border bg-muted/50 px-3 py-2 text-[12.5px] text-muted-foreground"
              >
                Demo and guest accounts are read-only and can’t change price
                feed priority or API keys.
              </div>
            ) : null}

            <div className="flex flex-col gap-3">
              {orderedProviders.map((item, index) => {
                const meta = PROVIDER_META[item.provider];
                const isPrimary = index === 0;
                const isLast = index === orderedProviders.length - 1;
                const isTwelveData = item.provider === "twelvedata";

                return (
                  <section
                    key={item.provider}
                    aria-label={meta.label}
                    className="flex flex-col gap-3 rounded-lg border border-border bg-background/60 p-3.5"
                  >
                    <div className="flex flex-wrap items-start justify-between gap-3">
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <h3 className="text-[13.5px] font-medium text-foreground">
                            {meta.label}
                          </h3>
                          {isPrimary ? (
                            <Badge variant="secondary">Primary</Badge>
                          ) : (
                            <Badge variant="outline">
                              Priority {index + 1}
                            </Badge>
                          )}
                          {isTwelveData &&
                          item.has_api_key &&
                          item.api_key_hint &&
                          !clearSavedKey ? (
                            <Badge variant="default">
                              Saved: {item.api_key_hint}
                            </Badge>
                          ) : null}
                          {isTwelveData && item.has_system_key ? (
                            <Badge variant="outline">System key (.env)</Badge>
                          ) : null}
                        </div>
                        <p className="mt-1 text-[12px] text-muted-foreground">
                          {meta.description}
                        </p>
                      </div>

                      <div className="flex shrink-0 items-center gap-1.5">
                        {!isPrimary ? (
                          <Button
                            type="button"
                            variant="outline"
                            size="xs"
                            disabled={readOnly || saveMutation.isPending}
                            onClick={() => handleMakePrimary(item.provider)}
                          >
                            Make primary{" "}
                            <span className="sr-only">{meta.label}</span>
                          </Button>
                        ) : null}
                        <Button
                          ref={(el) => {
                            moveUpRefs.current[item.provider] = el;
                          }}
                          type="button"
                          variant="outline"
                          size="xs"
                          disabled={
                            readOnly || saveMutation.isPending || isPrimary
                          }
                          onClick={() => handleMove(index, -1)}
                        >
                          Move up <span className="sr-only">{meta.label}</span>
                        </Button>
                        <Button
                          ref={(el) => {
                            moveDownRefs.current[item.provider] = el;
                          }}
                          type="button"
                          variant="outline"
                          size="xs"
                          disabled={readOnly || saveMutation.isPending || isLast}
                          onClick={() => handleMove(index, 1)}
                        >
                          Move down{" "}
                          <span className="sr-only">{meta.label}</span>
                        </Button>

                        <div className="ml-1 flex items-center gap-2">
                          <button
                            type="button"
                            role="switch"
                            aria-checked={item.enabled}
                            aria-label={`Enable ${meta.label}`}
                            disabled={readOnly || saveMutation.isPending}
                            onClick={() => handleToggleEnabled(item.provider)}
                            className={cn(
                              "relative inline-flex h-5 w-9 shrink-0 items-center rounded-full border transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50",
                              item.enabled
                                ? "border-primary bg-primary"
                                : "border-border bg-muted",
                            )}
                          >
                            <span
                              aria-hidden="true"
                              className={cn(
                                "pointer-events-none block size-3.5 rounded-full bg-background shadow-xs transition-transform",
                                item.enabled
                                  ? "translate-x-4"
                                  : "translate-x-0.5",
                              )}
                            />
                          </button>
                          <span className="w-13 text-[11.5px] text-muted-foreground">
                            {item.enabled ? "Enabled" : "Disabled"}
                          </span>
                        </div>
                      </div>
                    </div>

                    {isTwelveData ? (
                      <div className="flex flex-col gap-3 border-t border-border/70 pt-3">
                        {item.needs_reentry ? (
                          <div
                            id={tdReentryAlertId}
                            role="alert"
                            className="rounded-md border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-[12px] text-amber-800 dark:text-amber-300"
                          >
                            Your saved Twelve Data API key could not be
                            decrypted and requires re-entry. Enter a new key
                            below or clear the saved key.
                          </div>
                        ) : null}

                        <div className="flex flex-col gap-2">
                          <Field label="Twelve Data API key">
                            <TextInput
                              type="password"
                              value={tdApiKeyInput}
                              onChange={(v) => {
                                setTdApiKeyInput(v);
                                if (v.trim().length > 0 && clearSavedKey) {
                                  setClearSavedKey(false);
                                }
                                clearFeedback();
                              }}
                              autoComplete="off"
                              aria-describedby={
                                item.needs_reentry
                                  ? `${tdReentryAlertId} ${tdKeyHelpId}`
                                  : tdKeyHelpId
                              }
                              aria-invalid={
                                Boolean(validationError) || saveMutation.isError
                              }
                              placeholder={
                                item.has_api_key && !clearSavedKey
                                  ? "Leave blank to keep saved key"
                                  : "Enter Twelve Data API key"
                              }
                              disabled={readOnly || saveMutation.isPending}
                            />
                          </Field>

                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <p
                              id={tdKeyHelpId}
                              className="text-[11.5px] text-muted-foreground"
                            >
                              {clearSavedKey
                                ? "Saved key will be cleared when you save."
                                : item.needs_reentry
                                  ? item.has_system_key
                                    ? "Enter a new personal key to replace your unreadable saved key, or click Clear saved key to fall back to the .env system key."
                                    : "Enter a new personal key to replace your unreadable saved key, or click Clear saved key."
                                  : item.has_api_key
                                    ? item.has_system_key
                                      ? "Leave blank on save to keep your saved personal key (overrides the .env system key)."
                                      : "Leave blank on save to keep your saved API key, or enter a new key to replace it."
                                    : item.has_system_key
                                      ? "Server .env system key is available. Enter a personal key to override it."
                                      : "Add a personal API key or configure TWELVE_DATA_API_KEY in .env to enable Twelve Data."}
                            </p>

                            {clearSavedKey ? (
                              <Button
                                type="button"
                                variant="ghost"
                                size="xs"
                                disabled={readOnly || saveMutation.isPending}
                                onClick={handleUndoClearKey}
                              >
                                Undo clear
                              </Button>
                            ) : item.has_api_key || item.needs_reentry ? (
                              <Button
                                type="button"
                                variant="outline"
                                size="xs"
                                disabled={readOnly || saveMutation.isPending}
                                onClick={handleClearSavedKey}
                              >
                                Clear saved key
                              </Button>
                            ) : null}
                          </div>
                        </div>
                      </div>
                    ) : null}
                  </section>
                );
              })}
            </div>

            {validationError ? (
              <p role="alert" className="text-[12px] text-neg">
                {validationError}
              </p>
            ) : saveMutation.isError ? (
              <p role="alert" className="text-[12px] text-neg">
                {saveMutation.error instanceof ApiError
                  ? saveMutation.error.detail
                  : "Couldn’t save price feed settings — try again."}
              </p>
            ) : savedNotice ? (
              <p role="status" className="text-[12px] text-pos">
                Price feed settings saved.
              </p>
            ) : null}

            <div>
              <Button
                type="submit"
                disabled={readOnly || saveMutation.isPending}
                className="h-9 gap-1.5 px-3.5 text-[12.5px] font-medium"
              >
                {saveMutation.isPending ? "Saving…" : "Save settings"}
              </Button>
            </div>
          </form>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="text-[14px]">Feed coverage & splits</CardTitle>
        </CardHeader>
        <CardContent className="flex flex-col gap-2 text-[12.5px] text-muted-foreground">
          <p>
            <span className="font-medium text-foreground">
              Tier coverage:
            </span>{" "}
            Twelve Data’s free Basic tier covers US equities and ETFs, while
            NSE/BSE Indian equities require a paid Twelve Data plan. On the free
            tier, Indian equities skip Twelve Data cleanly and fall back to
            Yahoo Finance when enabled.
          </p>
          <p>
            <span className="font-medium text-foreground">
              Corporate-action splits:
            </span>{" "}
            Yahoo Finance detects stock split events for bonus and split alerts.
            Twelve Data provides unadjusted daily closes without split metadata.
          </p>
        </CardContent>
      </Card>
    </div>
  );
}
