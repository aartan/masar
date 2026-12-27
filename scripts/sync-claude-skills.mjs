#!/usr/bin/env node
/**
 * Link the repo's canonical skill store (`.agents/skills/`) into Claude Code's
 * project skill directory (`.claude/skills/`) so the same skills serve both
 * agents without duplicate copies in version control.
 *
 * - POSIX (macOS/Linux): creates symlinks.
 * - Windows: copies (junctions require admin rights).
 *
 * Usage:
 *   node scripts/sync-claude-skills.mjs          # create links
 *   node scripts/sync-claude-skills.mjs --remove # remove all links/copies
 */

import { existsSync, lstatSync, readdirSync, rmSync } from "node:fs";
import { cp, mkdir, symlink } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const sourceDir = join(repoRoot, ".agents", "skills");
const targetDir = join(repoRoot, ".claude", "skills");
const remove = process.argv.includes("--remove");

if (!existsSync(sourceDir)) {
  console.error(`[sync-claude-skills] Missing ${sourceDir}`);
  process.exit(1);
}

const entries = readdirSync(sourceDir, { withFileTypes: true })
  .filter((entry) => entry.isDirectory())
  .map((entry) => entry.name);

await mkdir(targetDir, { recursive: true });

let changed = 0;
for (const name of entries) {
  const linkPath = join(targetDir, name);
  const exists = existsSync(linkPath);

  if (remove) {
    if (exists) {
      rmSync(linkPath, { recursive: true, force: true });
      changed += 1;
    }
    continue;
  }

  if (exists) {
    const isLink = process.platform !== "win32" && lstatSync(linkPath).isSymbolicLink();
    if (isLink) continue; // already linked
    console.warn(`[sync-claude-skills] Skipping ${name}: target exists but is not a link`);
    continue;
  }

  if (process.platform === "win32") {
    await cp(join(sourceDir, name), linkPath, { recursive: true });
  } else {
    await symlink(join(sourceDir, name), linkPath, "dir");
  }
  changed += 1;
}

console.log(
  remove
    ? `[sync-claude-skills] Removed ${changed} Claude Code skill link(s) from ${targetDir}`
    : `[sync-claude-skills] Linked ${changed} skill(s) into ${targetDir}`,
);
