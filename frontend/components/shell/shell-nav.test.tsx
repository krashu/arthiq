import { describe, expect, it, vi } from "vitest";
import { AuthProvider } from "@/components/auth/auth-provider";
import { renderWithProviders, screen, within } from "@/tests/helpers/test-utils";
import { Sidebar } from "./sidebar";
import { TopBar } from "./top-bar";

vi.mock("next/navigation", () => ({
  usePathname: () => "/dashboard",
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
}));

describe("Shell navigation accessibility and mobile search trigger", () => {
  it("renders a labeled Sidebar navigation landmark, labeled nav groups, and marks the active route with aria-current='page'", () => {
    renderWithProviders(<Sidebar />);

    const aside = screen.getByRole("complementary", { name: "Sidebar" });
    expect(aside).toBeInTheDocument();

    const nav = screen.getByRole("navigation", { name: "Primary navigation" });
    expect(nav).toBeInTheDocument();

    for (const label of ["Overview", "Spending", "Investments", "Data", "Settings"]) {
      expect(within(nav).getByRole("group", { name: label })).toBeInTheDocument();
    }

    const activeLink = screen.getByRole("link", { name: "Overview" });
    expect(activeLink).toHaveAttribute("aria-current", "page");

    const expensesLink = screen.getByRole("link", { name: "Expenses" });
    expect(expensesLink).not.toHaveAttribute("aria-current");

    const settingsGroup = within(nav).getByRole("group", { name: "Settings" });
    expect(
      within(settingsGroup).getByRole("link", { name: "Price feeds" }),
    ).toHaveAttribute("href", "/settings/prices");
  });

  it("renders a mobile search trigger in TopBar that opens the CommandPalette", async () => {
    const { user } = renderWithProviders(
      <AuthProvider>
        <TopBar />
      </AuthProvider>,
    );

    const mobileSearchBtn = screen.getByRole("button", {
      name: "Search pages, accounts, categories",
    });
    expect(mobileSearchBtn).toBeInTheDocument();
    expect(mobileSearchBtn.className).toContain("md:hidden");

    await user.click(mobileSearchBtn);
    expect(await screen.findByRole("dialog")).toBeInTheDocument();
    const searchInput = screen.getByRole("textbox", { name: "Search" });
    expect(searchInput).toBeInTheDocument();

    await user.type(searchInput, "Price feeds");
    expect(
      await screen.findByRole("button", { name: /Price feeds/i }),
    ).toBeInTheDocument();
  });

  it("renders active destinations in MobileNav dropdown and omits disabled routes", async () => {
    const { user } = renderWithProviders(
      <AuthProvider>
        <TopBar />
      </AuthProvider>,
    );

    const navBtn = screen.getByRole("button", { name: "Open navigation menu" });
    expect(navBtn.className).toContain("md:hidden");
    await user.click(navBtn);

    const menu = await screen.findByRole("menu");
    expect(within(menu).getByRole("menuitem", { name: "Overview" })).toHaveAttribute(
      "href",
      "/dashboard",
    );
    expect(within(menu).getByRole("menuitem", { name: "Expenses" })).toHaveAttribute(
      "href",
      "/expenses",
    );
    expect(within(menu).getByRole("menuitem", { name: "Portfolio" })).toHaveAttribute(
      "href",
      "/portfolio",
    );
    expect(within(menu).getByRole("menuitem", { name: "Price feeds" })).toHaveAttribute(
      "href",
      "/settings/prices",
    );
    expect(within(menu).queryByRole("menuitem", { name: "Reports" })).not.toBeInTheDocument();
    expect(within(menu).queryByRole("menuitem", { name: "Drive sync" })).not.toBeInTheDocument();
  });
});
