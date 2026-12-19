import { app, Menu } from "electron";

/**
 * Install a minimal, platform-appropriate application menu.
 *
 *   - Windows/Linux: no menu at all. The in-window menu bar disappears, and
 *     Chromium still provides the standard editing, reload and zoom shortcuts
 *     (Ctrl+C/V/X/Z/A, Ctrl+R, Ctrl+0/=/-) natively.
 *   - macOS: the system menu bar cannot be hidden, so install only the
 *     standard role items. This keeps the system shortcuts working
 *     (Cmd+Q/W/M/H and Cmd+C/V/X/Z/A) without any Masar-specific menus.
 *
 * Workspace actions (Account, Sync Now, Import Local Workspace) live in the
 * app UI: the sidebar account menu and the Account page.
 */
export function installAppMenu(): void {
  if (process.platform !== "darwin") {
    Menu.setApplicationMenu(null);
    return;
  }

  Menu.setApplicationMenu(
    Menu.buildFromTemplate([
      {
        label: app.name,
        submenu: [
          { role: "about" },
          { type: "separator" },
          { role: "services" },
          { type: "separator" },
          { role: "hide" },
          { role: "hideOthers" },
          { role: "unhide" },
          { type: "separator" },
          { role: "quit" },
        ],
      },
      { label: "File", submenu: [{ role: "close" }] },
      {
        label: "Edit",
        submenu: [
          { role: "undo" },
          { role: "redo" },
          { type: "separator" },
          { role: "cut" },
          { role: "copy" },
          { role: "paste" },
          { role: "selectAll" },
        ],
      },
      {
        label: "Window",
        submenu: [
          { role: "minimize" },
          { role: "zoom" },
          { type: "separator" },
          { role: "front" },
        ],
      },
    ]),
  );
}
