import { describe, expect, it } from "vitest";

import { NAV_GROUPS, activeHref } from "./nav-config";

describe("nav-config (components/shell/nav-config.ts)", () => {
  it("includes an enabled Price feeds destination in the Settings group", () => {
    const settings = NAV_GROUPS.find((g) => g.label === "Settings");
    expect(settings).toBeDefined();
    const priceFeeds = settings?.items.find((i) => i.href === "/settings/prices");
    expect(priceFeeds).toMatchObject({
      href: "/settings/prices",
      label: "Price feeds",
    });
    expect(priceFeeds?.disabled).not.toBe(true);
    expect(typeof priceFeeds?.icon).toBe("function");
  });

  it("resolves activeHref for /settings/prices and nested sub-paths", () => {
    expect(activeHref("/settings/prices")).toBe("/settings/prices");
    expect(activeHref("/settings/prices/advanced")).toBe("/settings/prices");
    expect(activeHref("/settings/drive")).toBeNull();
  });
});
