/**
 * Sets <html data-theme> before the first paint, so a dark-mode visitor never sees a light flash. Preference in
 * localStorage "vp-theme": "light" | "dark" | "system" (default). Inline: the CSP allows inline scripts.
 */
export const THEME_KEY = "vp-theme";

const SCRIPT = `(function(){try{var p=localStorage.getItem("${THEME_KEY}");var d=p==="dark"||((p===null||p==="system")&&window.matchMedia("(prefers-color-scheme: dark)").matches);document.documentElement.dataset.theme=d?"dark":"light";}catch(e){document.documentElement.dataset.theme="light";}})();`;

export function ThemeScript() {
  return <script dangerouslySetInnerHTML={{ __html: SCRIPT }} />;
}
