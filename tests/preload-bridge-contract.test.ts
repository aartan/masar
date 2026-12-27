import { readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

/**
 * Contract test between the preload bridge, the Electron main process, and the
 * renderer-facing type. The files are parsed as text because the real preload
 * cannot be imported in a Node test (it calls `electron` APIs at module load).
 */

const repoRoot = join(__dirname, "..");

const preloadSource = readFileSync(join(repoRoot, "desktop/src/preload.ts"), "utf8");
const bridgeSource = readFileSync(join(repoRoot, "src/lib/desktop-bridge.ts"), "utf8");
const mainSource = readFileSync(join(repoRoot, "desktop/src/main.ts"), "utf8");

function exposedKeys(source: string): Set<string> {
  const block = source.match(/exposeInMainWorld\("masarDesktop", \{([\s\S]*?)\n\}\);/);
  if (!block || block[1] === undefined) {
    throw new Error("Could not find exposeInMainWorld block in preload.ts");
  }
  return new Set(
    [...block[1].matchAll(/^ {2}([a-zA-Z0-9_]+)[:,]/gm)].map((match) => match[1] as string),
  );
}

function interfaceKeys(source: string): Set<string> {
  const block = source.match(/export interface MasarDesktopBridge \{([\s\S]*?)\n\}/);
  if (!block || block[1] === undefined) {
    throw new Error("Could not find MasarDesktopBridge interface");
  }
  return new Set(
    [...block[1].matchAll(/^ {2}([a-zA-Z0-9_]+)[:(]/gm)].map((match) => match[1] as string),
  );
}

function channels(source: string, pattern: RegExp): Set<string> {
  return new Set([...source.matchAll(pattern)].map((match) => match[1] as string));
}

describe("preload bridge contract", () => {
  it("exposes exactly the keys declared on MasarDesktopBridge", () => {
    const exposed = exposedKeys(preloadSource);
    const declared = interfaceKeys(bridgeSource);

    const missingInPreload = [...declared].filter((key) => !exposed.has(key));
    const missingInType = [...exposed].filter((key) => !declared.has(key));

    expect(missingInPreload).toEqual([]);
    expect(missingInType).toEqual([]);
  });

  it("registers every invoked channel in the main process", () => {
    const used = new Set<string>([
      ...channels(preloadSource, /invoke(?:<[^>]*>)?\("masar:([a-z-]+)"/g),
      ...channels(preloadSource, /sendSync\("masar:([a-z-]+)"/g),
    ]);
    const registered = channels(mainSource, /ipcMain\.(?:handle|on)\("masar:([a-z-]+)"/g);

    const unregistered = [...used].filter((channel) => !registered.has(channel));
    expect(unregistered).toEqual([]);
  });

  it("has a sender for every channel the preload listens on", () => {
    const listened = channels(preloadSource, /ipcRenderer\.on\("masar:([a-z-]+)"/g);
    const sent = channels(mainSource, /(?:mainWindow\.)?webContents\.send\("masar:([a-z-]+)"/g);

    const unsent = [...listened].filter((channel) => !sent.has(channel));
    expect(unsent).toEqual([]);
  });
});
