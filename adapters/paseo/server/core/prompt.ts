// AUTO-GENERATED FROM packages/core — run `npm run sync:paseo` to update.
import { parsePathKey } from "./paths";
import type {
  DraftLineComment,
  RepoDiffFile,
  WorkspaceReviewDrafts,
} from "./types";

function formatLineRange(c: DraftLineComment): string {
  const range = c.startLine === c.endLine ? `L${c.startLine}` : `L${c.startLine}-L${c.endLine}`;
  return c.side === "old" ? `${range} (removed line in base)` : range;
}

export interface FormatReviewPromptInput {
  drafts: WorkspaceReviewDrafts;
  liveFiles: readonly RepoDiffFile[];
  includeViewedSummary?: boolean;
}

export function formatMultiRepoReviewPrompt(input: FormatReviewPromptInput): {
  prompt: string;
  actionableCount: number;
  driftedCount: number;
} {
  const fileMetaMap = new Map<string, RepoDiffFile>();
  for (const f of input.liveFiles) {
    fileMetaMap.set(f.pathKey, f);
  }

  interface RepoBucket {
    repoKey: string;
    repoLabel: string;
    branch: string;
    items: string[];
  }

  const buckets = new Map<string, RepoBucket>();
  const viewedPaths: string[] = [];
  const ignoredPaths: string[] = [];
  let actionableCount = 0;
  let driftedCount = 0;

  const ensureBucket = (pathKey: string): { bucket: RepoBucket; fileRelPath: string; liveHash?: string } => {
    const meta = fileMetaMap.get(pathKey);
    const parsed = parsePathKey(pathKey) ?? { repoKey: ".", path: pathKey };
    const repoKey = meta?.repoKey ?? parsed.repoKey;
    const repoLabel = meta?.repoDisplayPath ?? (repoKey === "." ? "root" : repoKey);
    const branch = meta?.branch ?? "";
    let bucket = buckets.get(repoKey);
    if (!bucket) {
      bucket = { repoKey, repoLabel, branch, items: [] };
      buckets.set(repoKey, bucket);
    }
    return { bucket, fileRelPath: meta?.path ?? parsed.path, liveHash: meta?.fileHash };
  };

  const sortedPathKeys = Object.keys(input.drafts.files).sort();
  for (const pathKey of sortedPathKeys) {
    const prog = input.drafts.files[pathKey]!;
    const { bucket, fileRelPath, liveHash } = ensureBucket(pathKey);
    const fullDisplay = bucket.repoKey === "." ? fileRelPath : `${bucket.repoLabel}/${fileRelPath}`;

    if (prog.status === "seen") viewedPaths.push(fullDisplay);
    if (prog.status === "ignored") ignoredPaths.push(fullDisplay);
    if (prog.status === "ignored") continue;

    const fileNote = prog.fileComment?.trim();
    if (fileNote) {
      actionableCount += 1;
      bucket.items.push(
        `${actionableCount}. **\`${fileRelPath}\` (file-level)**\n   > ${fileNote.replaceAll("\n", "\n   > ")}`,
      );
    }

    const sortedComments = [...prog.lineComments].sort((a, b) => a.startLine - b.startLine);
    for (const lc of sortedComments) {
      const body = lc.body.trim();
      if (!body) continue;
      actionableCount += 1;
      const drifted = Boolean(lc.fileHashAtCreation && liveHash && lc.fileHashAtCreation !== liveHash);
      if (drifted) driftedCount += 1;

      const driftTag = drifted
        ? " *(file changed after comment; locate via snippet below)*"
        : "";
      const snippetBlock = lc.codeSnippet?.trim()
        ? `\n   \`\`\`\n   ${lc.codeSnippet.trimEnd().replaceAll("\n", "\n   ")}\n   \`\`\``
        : "";
      bucket.items.push(
        `${actionableCount}. **\`${fileRelPath}\` (${formatLineRange(lc)})**${driftTag}${snippetBlock}\n   > ${body.replaceAll("\n", "\n   > ")}`,
      );
    }
  }

  const sections: string[] = [
    "Please address the following inline code review comments carefully while keeping unrelated logic intact:",
  ];

  const general = input.drafts.generalComment.trim();
  if (general) {
    sections.push(`## Overall Review Note\n${general}`);
  }

  const nonEmptyBuckets = [...buckets.values()].filter((b) => b.items.length > 0);
  const multiRepoMode = buckets.size > 1 || nonEmptyBuckets.some((b) => b.repoKey !== ".");

  for (const bucket of nonEmptyBuckets) {
    const header = multiRepoMode
      ? `## Repository: \`${bucket.repoLabel}\`${bucket.branch ? ` (branch: \`${bucket.branch}\`)` : ""}`
      : `## Inline Comments${bucket.branch ? ` (branch: \`${bucket.branch}\`)` : ""}`;
    sections.push(`${header}\n\n${bucket.items.join("\n\n")}`);
  }

  if (input.includeViewedSummary) {
    if (viewedPaths.length > 0) {
      sections.push(`## Reviewed & Approved Files\n${viewedPaths.map((p) => `- \`${p}\``).join("\n")}`);
    }
    if (ignoredPaths.length > 0) {
      sections.push(`## Skipped Files\n${ignoredPaths.map((p) => `- \`${p}\``).join("\n")}`);
    }
  }

  const totalEffective = actionableCount + (general ? 1 : 0);
  return {
    prompt: totalEffective > 0 ? sections.join("\n\n") : "",
    actionableCount: totalEffective,
    driftedCount,
  };
}
