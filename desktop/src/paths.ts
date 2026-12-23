import { app } from "electron";
import { mkdirSync } from "node:fs";
import path from "node:path";

import { syncMirrorFileName } from "./premium/local-data";

function userDataDir(): string {
  return app.getPath("userData");
}

function resolveResource(...segments: string[]): string {
  const base = app.isPackaged ? process.resourcesPath : path.join(process.cwd(), "desktop");
  return path.join(base, ...segments);
}

export function userDataDirectory(): string {
  return userDataDir();
}

export function databaseUrl(): string {
  return `file:${path.join(userDataDir(), "masar.db")}`;
}

/** Automatic pre-restore recovery snapshots and downloaded cloud snapshots. */
export function recoveryDirectory(): string {
  return path.join(userDataDir(), "recovery");
}

// Mirror files are deleted with their account, but the directory can still
// contain other accounts' mirrors.
export function syncDirectory(): string {
  const directory = path.join(userDataDir(), "sync");
  mkdirSync(directory, { recursive: true });
  return directory;
}

// Each premium account gets its own mirror file so its cloud workspace never
// shares tables with the local workspace or another account.
export function syncDatabaseUrl(remoteUserId: string): string {
  return `file:${path.join(syncDirectory(), syncMirrorFileName(remoteUserId))}`;
}

/** Bundled local API, migrator, migrations and renderer. */
export function runtimeDir(): string {
  return resolveResource("runtime");
}

export function rendererDir(): string {
  return path.join(runtimeDir(), "renderer");
}

export function migrationsDir(): string {
  return path.join(runtimeDir(), "migrations");
}

export function serverEntry(): string {
  return path.join(runtimeDir(), "server.js");
}

export function migrateEntry(): string {
  return path.join(runtimeDir(), "migrate.js");
}

export function logFile(): string {
  return path.join(app.getPath("logs"), "masar.log");
}
