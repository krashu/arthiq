"use client";

/**
 * Friends & Dues Summary Card for Main Dashboard (PRD §F3b, §F8, ADR-0017).
 *
 * Designed for actionable financial clarity:
 * 1. Shows actionable pending dues ("To Collect" receivables / "To Pay" payables).
 * 2. Surfaces `fronted_card_usage_paise` when > 0 ("Card used by friends", ADR-0017 Rule 7).
 * 3. ZERO-STATE AUTO-COLLAPSE: If there are no outstanding dues and no fronted card usage
 *    (and no error), this component returns null so it never clutters the executive overview.
 *
 * All financial amounts are wrapped with <Sensitive>.
 */

import { useId } from "react";
import Link from "next/link";
import { useQuery } from "@tanstack/react-query";

import { getPeerSummary } from "@/lib/api/client";
import { formatINR } from "@/lib/format";
import { Sensitive } from "@/components/balance-visibility";
import { Eyebrow } from "@/components/ui/eyebrow";
import { MONO } from "@/components/ui/table";
import { IconChevronRight, IconUsers } from "@/components/icons";

export interface FriendsDuesCardProps {
  frontedCardUsagePaise?: number;
  periodLabel?: string;
}

export function FriendsDuesCard({
  frontedCardUsagePaise,
  periodLabel,
}: FriendsDuesCardProps = {}) {
  const headingId = useId();
  const summaryQuery = useQuery({
    queryKey: ["friends", "summary"],
    queryFn: getPeerSummary,
  });

  const summary = summaryQuery.data;
  const receivablePaise = summary?.total_receivable_paise ?? 0;
  const payablePaise = summary?.total_payable_paise ?? 0;
  const cardUsagePaise = frontedCardUsagePaise ?? 0;

  const hasDues = receivablePaise > 0 || payablePaise > 0;
  const hasCardUsage = cardUsagePaise > 0;

  // Zero-State Auto-Collapse: If no pending dues or fronted card usage exist
  // (and the query did not fail), do not occupy dashboard space.
  if (!summaryQuery.isError && !hasDues && !hasCardUsage) {
    return null;
  }

  return (
    <section
      aria-labelledby={headingId}
      className="rounded-lg border border-border bg-card"
    >
      <div className="flex min-h-10 flex-wrap items-center justify-between gap-x-2 gap-y-1 border-b border-border/40 px-3.5 py-2 sm:px-4">
        <div className="flex min-w-0 items-center gap-2">
          <IconUsers className="size-3.5 shrink-0 text-muted-foreground" />
          <Eyebrow as="h2" id={headingId}>
            Friends &amp; Khata Dues
          </Eyebrow>
        </div>
        <Link
          href="/friends"
          className="flex shrink-0 items-center gap-1 text-[11px] font-medium text-muted-foreground transition-colors hover:text-foreground"
        >
          <span>Friends &amp; splits</span>
          <IconChevronRight className="size-3" />
        </Link>
      </div>

      <div className="p-3 sm:p-3.5">
        {summaryQuery.isError ? (
          <p className="text-[12.5px] text-neg">
            Couldn’t load Friends &amp; Khata dues.
          </p>
        ) : null}

        {hasDues ? (
          <div className="grid grid-cols-1 gap-2.5 min-[360px]:grid-cols-2 sm:gap-3">
            {/* Tile 1: To Collect (Receivable) */}
            <div className="flex min-w-0 flex-col justify-between rounded-md border border-border/50 bg-background/50 p-2.5 sm:p-3">
              <div>
                <span className="text-[10px] font-medium uppercase tracking-wider text-emerald-600 dark:text-emerald-400">
                  To Collect
                </span>
                <div
                  className="mt-1.5 text-[15px] font-semibold leading-none tracking-[-0.02em] text-emerald-600 dark:text-emerald-400 sm:text-[17px]"
                  style={MONO}
                >
                  <Sensitive>{formatINR(receivablePaise)}</Sensitive>
                </div>
              </div>
              <p className="mt-1.5 text-[10.5px] leading-tight text-muted-foreground">
                {receivablePaise > 0
                  ? "Total friends owe you across active contacts."
                  : "No outstanding money owed to you."}
              </p>
            </div>

            {/* Tile 2: To Pay (Payable) */}
            <div className="flex min-w-0 flex-col justify-between rounded-md border border-border/50 bg-background/50 p-2.5 sm:p-3">
              <div>
                <span className="text-[10px] font-medium uppercase tracking-wider text-rose-600 dark:text-rose-400">
                  To Pay
                </span>
                <div
                  className="mt-1.5 text-[15px] font-semibold leading-none tracking-[-0.02em] text-rose-600 dark:text-rose-400 sm:text-[17px]"
                  style={MONO}
                >
                  <Sensitive>{formatINR(payablePaise)}</Sensitive>
                </div>
              </div>
              <p className="mt-1.5 text-[10.5px] leading-tight text-muted-foreground">
                {payablePaise > 0
                  ? "Total you owe friends across active contacts."
                  : "You are fully settled up with friends."}
              </p>
            </div>
          </div>
        ) : null}

        {hasCardUsage ? (
          <div
            className={
              hasDues || summaryQuery.isError
                ? "mt-3 flex flex-wrap items-center justify-between gap-x-2 gap-y-1 rounded-md border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-[11.5px]"
                : "flex flex-wrap items-center justify-between gap-x-2 gap-y-1 rounded-md border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-[11.5px]"
            }
          >
            <span className="font-medium text-amber-800 dark:text-amber-300">
              Card used by friends{periodLabel ? ` · ${periodLabel}` : ""}
            </span>
            <span
              className="font-semibold text-amber-800 dark:text-amber-300"
              style={MONO}
            >
              <Sensitive>{formatINR(cardUsagePaise)}</Sensitive>
            </span>
          </div>
        ) : null}
      </div>
    </section>
  );
}
