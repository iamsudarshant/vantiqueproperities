/**
 * Page transitions (2026-12-27): a template remounts on every route change (unlike the layout), so each new page
 * fades in (globals.css .vp-page-enter; off with prefers-reduced-motion). Filter changes on the explorer use
 * history.replaceState and do not remount.
 */
export default function Template({ children }: { children: React.ReactNode }) {
  return <div className="vp-page-enter">{children}</div>;
}
