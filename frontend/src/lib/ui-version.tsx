import { createContext, useCallback, useContext, useInsertionEffect, useMemo, useState, type ReactNode } from "react";

export type UiVersion = "glass" | "classic";

interface UiVersionCtx {
  ui: UiVersion;
  setUi: (next: UiVersion) => void;
}

const KEY = "aium.ui";
const Ctx = createContext<UiVersionCtx>({ ui: "glass", setUi: () => {} });

function readStored(): UiVersion {
  try {
    if (window.localStorage.getItem(KEY) === "classic") return "classic";
  } catch {
    /* storage unavailable */
  }
  return "glass";
}

/** Which interface is shown. Both versions read the same API, filters and cached queries. */
export function UiVersionProvider({ children }: { children: ReactNode }) {
  const [ui, setVersion] = useState<UiVersion>(readStored);
  // Before any layout effect: the components below measure themselves with this interface's fonts and spacing.
  useInsertionEffect(() => {
    document.documentElement.dataset.ui = ui;
  }, [ui]);
  const setUi = useCallback((next: UiVersion) => {
    setVersion(next);
    try {
      window.localStorage.setItem(KEY, next);
    } catch {
      /* The switch still works for this visit. */
    }
  }, []);
  const value = useMemo(() => ({ ui, setUi }), [ui, setUi]);
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useUiVersion() {
  return useContext(Ctx);
}
