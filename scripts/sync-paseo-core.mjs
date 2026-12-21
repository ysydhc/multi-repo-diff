import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const rootDir = join(dirname(fileURLToPath(import.meta.url)), "..");
const srcDir = join(rootDir, "packages", "core");
const outDir = join(rootDir, "adapters", "paseo", "server", "core");
const clientOutDir = join(rootDir, "adapters", "paseo", "client");

await mkdir(outDir, { recursive: true });
const entries = await readdir(srcDir);

for (const name of entries) {
  if (!name.endsWith(".ts")) continue;
  const raw = await readFile(join(srcDir, name), "utf8");
  const rewritten = raw.replace(/from\s+"(\.[^"]+)\.ts"/g, 'from "$1"');
  const banner = "// AUTO-GENERATED FROM packages/core — run `npm run sync:paseo` to update.\n";
  await writeFile(join(outDir, name), banner + rewritten, "utf8");
}

// Also sync pure zero-Node `i18n.ts` and `tree.ts` into Paseo client/
const i18nRaw = await readFile(join(srcDir, "i18n.ts"), "utf8");
const clientI18n =
  "// AUTO-GENERATED FROM packages/core/i18n.ts — pure client helper.\n" +
  i18nRaw.replace(/from\s+"\.\/types\.ts"/g, 'from "../shared/rpc"');
await writeFile(join(clientOutDir, "i18n.ts"), clientI18n, "utf8");

const treeRaw = await readFile(join(srcDir, "tree.ts"), "utf8");
const clientTree =
  "// AUTO-GENERATED FROM packages/core/tree.ts — pure client helper.\n" +
  treeRaw
    .replace(/from\s+"\.\/types\.ts"/g, 'from "../shared/rpc"')
    .replace(/from\s+"\.\/i18n\.ts"/g, 'from "./i18n"');
await writeFile(join(clientOutDir, "tree.ts"), clientTree, "utf8");

const highlightRaw = await readFile(join(srcDir, "highlight.ts"), "utf8");
const clientHighlight =
  "// AUTO-GENERATED FROM packages/core/highlight.ts — pure client helper.\n" +
  highlightRaw.replace(/from\s+"\.\/types\.ts"/g, 'from "../shared/rpc"');
await writeFile(join(clientOutDir, "highlight.ts"), clientHighlight, "utf8");

const licenseRaw = await readFile(join(rootDir, "LICENSE"), "utf8");
await writeFile(join(rootDir, "adapters", "paseo", "LICENSE"), licenseRaw, "utf8");

console.log(`Synced ${entries.filter((n) => n.endsWith(".ts")).length} core modules + client/{i18n,tree,highlight}.ts + LICENSE`);
