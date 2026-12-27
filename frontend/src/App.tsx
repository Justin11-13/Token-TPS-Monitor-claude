import { useLayoutEffect } from "react";
import { GlassApp } from "@/glass/app";
import { useLiveUpdates } from "@/hooks/useLiveUpdates";
import { useTheme } from "@/lib/theme";

/** The app window's title bar follows this colour. */
const CHROME_COLOR = { light: "#e9eef3", dark: "#0b1016" };

export function App() {
  const { state } = useLiveUpdates();
  const { theme } = useTheme();
  useLayoutEffect(() => {
    document.querySelector('meta[name="theme-color"]')?.setAttribute("content", CHROME_COLOR[theme]);
  }, [theme]);
  return <GlassApp link={state} />;
}
