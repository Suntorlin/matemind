import React, { useEffect } from "react";

/**
 * Appearance follows the system (Spaces §15). There is no in-page switch.
 * Sets `.dark` on <html> from prefers-color-scheme and keeps it in sync.
 */
export function ThemeProvider({ children }: { children: React.ReactNode }) {
  useEffect(() => {
    const root = window.document.documentElement;
    const query = window.matchMedia("(prefers-color-scheme: dark)");
    const apply = () => {
      root.classList.toggle("dark", query.matches);
      root.classList.toggle("light", !query.matches);
    };
    apply();
    query.addEventListener("change", apply);
    return () => query.removeEventListener("change", apply);
  }, []);

  return <>{children}</>;
}
