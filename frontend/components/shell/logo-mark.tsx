import { cn } from "@/lib/utils";

/**
 * Brand mark — a filled brand-color rounded-square badge with the Arthiq
 * "A" glyph reversed out. Shared by the top bar and the auth (login/register)
 * pages. Auto-themes via the `--primary` / `--primary-foreground` token pair
 * (light: indigo bg + near-white glyph; dark: light-indigo bg + dark glyph), so
 * no `dark:` overrides are needed.
 */
export function LogoMark({ className }: { className?: string }) {
  return (
    <span
      aria-hidden
      className={cn(
        "grid size-7 shrink-0 place-items-center rounded-[7px] bg-primary text-primary-foreground",
        className,
      )}
    >
      <svg
        width="17"
        height="17"
        viewBox="0 0 20 20"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.9"
        strokeLinecap="round"
        strokeLinejoin="round"
      >
        <path d="M5.5 14.8 10 5.2l4.5 9.6" />
        <path d="M7 11.6h6" />
      </svg>
    </span>
  );
}
