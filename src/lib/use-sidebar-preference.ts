import * as React from "react";

const STORAGE_KEY = "masar:sidebar";

export type SidebarMode = "expanded" | "collapsed";

function readMode(): SidebarMode {
  if (typeof window === "undefined") return "expanded";
  // The desktop app launches on a random port, so localStorage does not
  // survive a restart; the persisted rail mode comes from the Electron bridge.
  const rail = window.masarDesktop?.initialSidebarState?.railCollapsed;
  if (rail === true) return "collapsed";
  if (rail === false) return "expanded";
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (raw === "collapsed" || raw === "expanded") return raw;
    if (raw) {
      // Legacy value written while the sidebar had a third "hidden" state.
      const parsed = JSON.parse(raw) as { mode?: unknown } | null;
      if (parsed?.mode === "collapsed") return "collapsed";
    }
    return "expanded";
  } catch {
    return "expanded";
  }
}

export function useSidebarPreference() {
  const [mode, setMode] = React.useState<SidebarMode>(readMode);

  React.useEffect(() => {
    try {
      window.localStorage.setItem(STORAGE_KEY, mode);
    } catch {
      /* localStorage can be unavailable in restricted contexts. */
    }
    const bridge = window.masarDesktop;
    if (bridge) {
      void bridge.setSidebarState({ railCollapsed: mode === "collapsed" }).catch(() => undefined);
    }
  }, [mode]);

  const toggleCollapsed = React.useCallback(() => {
    setMode((current) => (current === "expanded" ? "collapsed" : "expanded"));
  }, []);

  return {
    collapsed: mode === "collapsed",
    toggleCollapsed,
  };
}
