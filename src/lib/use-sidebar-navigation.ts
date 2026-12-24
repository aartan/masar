import * as React from "react";

const PROJECTS_KEY = "masar:sidebar-collapsed-projects";
const FOLDERS_KEY = "masar:sidebar-collapsed-folders";

type Listener = () => void;
type SetStateAction = Set<string> | ((current: Set<string>) => Set<string>);

function readSet(key: string): Set<string> {
  try {
    if (typeof window === "undefined") return new Set();
    // The desktop app launches on a random port, so localStorage does not
    // survive a restart; persisted state comes from the Electron bridge.
    const bridge = window.masarDesktop?.initialSidebarState;
    if (bridge) {
      const ids = key === PROJECTS_KEY ? bridge.collapsedProjects : bridge.collapsedFolders;
      return Array.isArray(ids)
        ? new Set(ids.filter((id): id is string => typeof id === "string"))
        : new Set();
    }
    const raw = window.localStorage.getItem(key);
    if (!raw) return new Set();
    const parsed = JSON.parse(raw) as unknown;
    return Array.isArray(parsed)
      ? new Set(parsed.filter((id): id is string => typeof id === "string"))
      : new Set();
  } catch {
    return new Set();
  }
}

function writeSet(key: string, value: Set<string>) {
  try {
    if (value.size === 0) window.localStorage.removeItem(key);
    else window.localStorage.setItem(key, JSON.stringify([...value]));
  } catch {
    /* localStorage can be unavailable in restricted contexts. */
  }
  const bridge = window.masarDesktop;
  if (bridge) {
    const patch =
      key === PROJECTS_KEY ? { collapsedProjects: [...value] } : { collapsedFolders: [...value] };
    void bridge.setSidebarState(patch).catch(() => undefined);
  }
}

const listeners = new Set<Listener>();

function subscribe(listener: Listener) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function emit() {
  listeners.forEach((listener) => listener());
}

/**
 * A persisted, shareable set of collapsed ids. The desktop sidebar and the
 * mobile navigation sheet render SidebarContent at the same time on small
 * screens, so both subscribe to the same module-level store and never drift
 * apart. Only collapsed ids are stored; anything else stays expanded.
 */
function createPersistedSet(key: string) {
  // Lazy-initialised so the module can also load without `window`.
  let value: Set<string> | null = null;

  function getSnapshot(): Set<string> {
    if (value === null) value = readSet(key);
    return value;
  }

  function update(next: Set<string>) {
    if (next === value) return;
    value = next;
    writeSet(key, next);
    emit();
  }

  function usePersistedSet() {
    const current = React.useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
    const setCurrent = React.useCallback((action: SetStateAction) => {
      update(typeof action === "function" ? action(getSnapshot()) : action);
    }, []);
    return [current, setCurrent] as const;
  }

  return { key, getSnapshot, update, usePersistedSet };
}

const collapsedProjects = createPersistedSet(PROJECTS_KEY);
const collapsedFolders = createPersistedSet(FOLDERS_KEY);

// Another tab or app window may write to the same storage; adopt its state so
// every window restores the same navigation tree.
if (typeof window !== "undefined") {
  window.addEventListener("storage", (event) => {
    const store = [collapsedProjects, collapsedFolders].find((entry) => entry.key === event.key);
    if (!store) return;
    const current = store.getSnapshot();
    const next = readSet(store.key);
    const changed = next.size !== current.size || [...next].some((id) => !current.has(id));
    if (changed) store.update(next);
  });
}

/** Collapsed project ids for the workspace navigation tree. */
export function useSidebarCollapsedProjects() {
  return collapsedProjects.usePersistedSet();
}

/** Collapsed folder ids for the workspace navigation tree. */
export function useSidebarCollapsedFolders() {
  return collapsedFolders.usePersistedSet();
}
