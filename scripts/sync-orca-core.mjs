import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const rootDir = join(dirname(fileURLToPath(import.meta.url)), "..");
const srcDir = join(rootDir, "packages", "core");
const outDir = join(rootDir, "adapters", "orca", "src", "core");

await mkdir(outDir, { recursive: true });
const entries = await readdir(srcDir);
let count = 0;

for (const name of entries) {
  if (!name.endsWith(".ts")) continue;
  const raw = await readFile(join(srcDir, name), "utf8");
  const rewritten = raw.replace(/from\s+"(\.[^"]+)\.ts"/g, 'from "$1"');
  const banner = "// AUTO-GENERATED FROM packages/core — run `npm run sync:orca` to update.\n";
  await writeFile(join(outDir, name), banner + rewritten, "utf8");
  count += 1;
}

const licenseRaw = await readFile(join(rootDir, "LICENSE"), "utf8");
await writeFile(join(rootDir, "adapters", "orca", "LICENSE"), licenseRaw, "utf8");

// Sync root `orca-plugin.json` from `adapters/orca/orca-plugin.json` (rewriting relative entry paths)
// so `orca.dev/plugins` automated GitHub root indexer works directly on the monorepo.
const adapterManifestRaw = await readFile(join(rootDir, "adapters", "orca", "orca-plugin.json"), "utf8");
const rootManifest = JSON.parse(adapterManifestRaw);
if (typeof rootManifest.main === "string" && !rootManifest.main.startsWith("adapters/orca/")) {
  rootManifest.main = `adapters/orca/${rootManifest.main.replace(/^\.\//, "")}`;
}
if (Array.isArray(rootManifest.contributes?.panels)) {
  rootManifest.contributes.panels = rootManifest.contributes.panels.map((panel) => ({
    ...panel,
    ...(typeof panel.entry === "string" && !panel.entry.startsWith("adapters/orca/")
      ? { entry: `adapters/orca/${panel.entry.replace(/^\.\//, "")}` }
      : {}),
  }));
}
await writeFile(join(rootDir, "orca-plugin.json"), JSON.stringify(rootManifest, null, 2) + "\n", "utf8");

console.log(`Synced ${count} core modules + LICENSE + root orca-plugin.json`);
