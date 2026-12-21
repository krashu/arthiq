/**
 * /settings/prices — configure equity price feed priority, enabled providers,
 * and per-user Twelve Data credentials (Multi-Provider Price Feeds). Interactive
 * controls live in the `PriceProvidersManager` client island; global chrome comes
 * from `AppShell` in app/layout.tsx.
 */
import { PageHeader } from "@/components/shell/page-header";
import { PriceProvidersManager } from "./price-providers-manager";

export default function PriceFeedsSettingsPage() {
  return (
    <div className="mx-auto max-w-[1240px] px-4 pb-10 sm:px-6 lg:px-10">
      <PageHeader
        title="Price feeds"
        description="Configure equity price feed priority, enable fallback sources, and manage your Twelve Data API key."
      />
      <div className="flex flex-col gap-5">
        <PriceProvidersManager />
      </div>
    </div>
  );
}
