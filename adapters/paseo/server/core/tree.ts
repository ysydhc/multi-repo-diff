// AUTO-GENERATED FROM packages/core — run `npm run sync:paseo` to update.
import { getUiMessages, type UiLocale } from "./i18n";
import type {
  FileVerificationSummary,
  RepoDiffFile,
  RepoVerificationSummary,
  VerificationLevel,
} from "./types";

export type SidebarTreeMode = "tree" | "status" | "flat";

export interface TreeFileLeaf {
  kind: "file";
  file: RepoDiffFile;
  baseName: string;
  commentCount: number;
  hasDrift: boolean;
  reviewStatus: "unread" | "seen" | "ignored";
  verification?: FileVerificationSummary;
}

export interface TreeFolderNode {
  kind: "folder";
  id: string;
  label: string;
  children: Array<TreeFolderNode | TreeFileLeaf>;
  fileCount: number;
  additions: number;
  deletions: number;
  commentCount: number;
}

export interface TreeGroupSection {
  id: string;
  repoKey?: string;
  title: string;
  subtitle?: string;
  badge?: string;
  repoVerification?: RepoVerificationSummary;
  fileCount: number;
  additions: number;
  deletions: number;
  commentCount: number;
  defaultCollapsed: boolean;
  nodes: Array<TreeFolderNode | TreeFileLeaf>;
}

export interface ProgressLookupItem {
  status: "unread" | "seen" | "ignored";
  fileComment?: string;
  lineComments: ReadonlyArray<{ drifted?: boolean }>;
}

interface MutableTrieFolder {
  segment: string;
  fullRelDir: string;
  subfolders: Map<string, MutableTrieFolder>;
  files: TreeFileLeaf[];
}

function materializeCompactFolder(
  repoKey: string,
  trie: MutableTrieFolder,
): TreeFolderNode {
  let current = trie;
  let mergedLabel = trie.segment;
  while (current.subfolders.size === 1 && current.files.length === 0) {
    const onlyChild = [...current.subfolders.values()][0]!;
    mergedLabel = `${mergedLabel}/${onlyChild.segment}`;
    current = onlyChild;
  }

  const folderChildren = [...current.subfolders.values()]
    .sort((a, b) => a.segment.localeCompare(b.segment))
    .map((child) => materializeCompactFolder(repoKey, child));

  const fileChildren = [...current.files].sort((a, b) =>
    a.baseName.localeCompare(b.baseName),
  );

  const children: Array<TreeFolderNode | TreeFileLeaf> = [
    ...folderChildren,
    ...fileChildren,
  ];

  let fileCount = 0;
  let additions = 0;
  let deletions = 0;
  let commentCount = 0;
  for (const ch of children) {
    if (ch.kind === "folder") {
      fileCount += ch.fileCount;
      additions += ch.additions;
      deletions += ch.deletions;
      commentCount += ch.commentCount;
    } else {
      fileCount += 1;
      additions += ch.file.additions;
      deletions += ch.file.deletions;
      commentCount += ch.commentCount;
    }
  }

  return {
    kind: "folder",
    id: `dir::${repoKey}::${current.fullRelDir}`,
    label: mergedLabel,
    children,
    fileCount,
    additions,
    deletions,
    commentCount,
  };
}

function buildFolderNodesForLeaves(
  groupKey: string,
  leaves: readonly TreeFileLeaf[],
  useFullRepoPrefix = false,
): Array<TreeFolderNode | TreeFileLeaf> {
  const rootTrie: MutableTrieFolder = {
    segment: "",
    fullRelDir: "",
    subfolders: new Map(),
    files: [],
  };

  for (const leaf of leaves) {
    const rawPath =
      useFullRepoPrefix && leaf.file.repoKey !== "."
        ? `${leaf.file.repoDisplayPath}/${leaf.file.path}`
        : leaf.file.path;
    const parts = rawPath.split("/").filter(Boolean);
    const fileName = parts.pop() ?? rawPath;
    let cursor = rootTrie;
    let accPath = "";
    for (const seg of parts) {
      accPath = accPath ? `${accPath}/${seg}` : seg;
      let next = cursor.subfolders.get(seg);
      if (!next) {
        next = {
          segment: seg,
          fullRelDir: accPath,
          subfolders: new Map(),
          files: [],
        };
        cursor.subfolders.set(seg, next);
      }
      cursor = next;
    }
    cursor.files.push({ ...leaf, baseName: fileName });
  }

  const topFolders = [...rootTrie.subfolders.values()]
    .sort((a, b) => a.segment.localeCompare(b.segment))
    .map((f) => materializeCompactFolder(groupKey, f));
  const topFiles = [...rootTrie.files].sort((a, b) =>
    a.baseName.localeCompare(b.baseName),
  );
  return [...topFolders, ...topFiles];
}

export function isFileVerificationComplete(v?: FileVerificationSummary): boolean {
  if (!v) return false;
  const unitOk = v.unitStatus === "pass" || v.unitStatus === "na";
  const devOk = v.deviceStatus === "pass" || v.deviceStatus === "na";
  return unitOk && devOk;
}

/** Recompute per-repo verification summaries scoped strictly to the currently visible session files. */
export function computeScopedRepoVerifications(
  scopedFiles: readonly RepoDiffFile[],
  baseRepoVerifications?: Record<string, RepoVerificationSummary | undefined>,
): Record<string, RepoVerificationSummary> {
  const byRepo = new Map<string, RepoDiffFile[]>();
  for (const f of scopedFiles) {
    const list = byRepo.get(f.repoKey) ?? [];
    list.push(f);
    byRepo.set(f.repoKey, list);
  }
  const out: Record<string, RepoVerificationSummary> = {};
  for (const [repoKey, rFiles] of byRepo) {
    const base = baseRepoVerifications?.[repoKey];
    const deviceApplicable =
      base?.deviceApplicable ?? rFiles.some((f) => f.verification?.deviceStatus !== "na");

    const aggregate = (
      pick: (v: FileVerificationSummary) => VerificationLevel,
      applicable: boolean,
    ): VerificationLevel => {
      if (!applicable) return "na";
      if (rFiles.length === 0) return "unverified";
      const statuses = rFiles.map((f) =>
        f.verification ? pick(f.verification) : ("unverified" as VerificationLevel),
      );
      if (statuses.every((s) => s === "na")) return "na";
      if (statuses.includes("fail")) return "fail";
      if (statuses.includes("stale")) return "stale";
      if (statuses.every((s) => s === "pass" || s === "na")) return "pass";
      if (statuses.some((s) => s === "pass" || s === "partial")) return "partial";
      return "unverified";
    };

    const unitPcts = rFiles
      .map((f) => f.verification?.unitPct)
      .filter((n): n is number => typeof n === "number");
    const devPcts = rFiles
      .map((f) => f.verification?.devicePct)
      .filter((n): n is number => typeof n === "number");
    const simPcts = rFiles
      .map((f) => f.verification?.simPct)
      .filter((n): n is number => typeof n === "number");

    out[repoKey] = {
      repoKey,
      deviceApplicable,
      ...(base?.deviceKind ? { deviceKind: base.deviceKind } : {}),
      ...(base?.hasAnyEvidence !== undefined ? { hasAnyEvidence: base.hasAnyEvidence } : {}),
      unitStatus: aggregate((v) => v.unitStatus, true),
      deviceStatus: aggregate((v) => v.deviceStatus, deviceApplicable),
      unitPct:
        unitPcts.length > 0
          ? Math.round((unitPcts.reduce((a, b) => a + b, 0) / unitPcts.length) * 10) / 10
          : null,
      devicePct:
        devPcts.length > 0
          ? Math.round((devPcts.reduce((a, b) => a + b, 0) / devPcts.length) * 10) / 10
          : null,
      ...(simPcts.length > 0
        ? {
            simPct:
              Math.round((simPcts.reduce((a, b) => a + b, 0) / simPcts.length) * 10) / 10,
          }
        : {}),
      ...(base?.note ? { note: base.note } : {}),
    };
  }
  return out;
}

export function buildSidebarSections(input: {
  files: readonly RepoDiffFile[];
  progress: Record<string, ProgressLookupItem | undefined>;
  repoVerifications?: Record<string, RepoVerificationSummary | undefined>;
  mode: SidebarTreeMode;
  lang?: UiLocale;
  searchQuery?: string;
  hideViewed?: boolean;
  onlyUnverified?: boolean;
}): {
  sections: TreeGroupSection[];
  orderedVisibleKeys: string[];
  totalFilteredCount: number;
} {
  const t = getUiMessages(input.lang ?? "en");
  const q = (input.searchQuery ?? "").trim().toLowerCase();

  const enrichedLeaves: TreeFileLeaf[] = [];
  for (const file of input.files) {
    const fp = input.progress[file.pathKey];
    const reviewStatus = fp?.status ?? "unread";
    if (input.hideViewed && (reviewStatus === "seen" || reviewStatus === "ignored")) {
      continue;
    }
    if (input.onlyUnverified && isFileVerificationComplete(file.verification)) {
      continue;
    }
    if (q) {
      const hay = `${file.repoDisplayPath}/${file.path}`.toLowerCase();
      if (!hay.includes(q)) continue;
    }
    const commentCount =
      (fp?.lineComments.length ?? 0) + (fp?.fileComment?.trim() ? 1 : 0);
    const hasDrift = fp?.lineComments.some((c) => Boolean(c.drifted)) ?? false;
    const baseName = file.path.split("/").pop() ?? file.path;
    enrichedLeaves.push({
      kind: "file",
      file,
      baseName,
      commentCount,
      hasDrift,
      reviewStatus,
      ...(file.verification ? { verification: file.verification } : {}),
    });
  }

  const sections: TreeGroupSection[] = [];
  const totalCount = enrichedLeaves.length;

  if (input.mode === "status") {
    const buckets: Array<{
      id: string;
      title: string;
      match: (f: RepoDiffFile) => boolean;
      collapseWhenLarge: boolean;
    }> = [
      {
        id: "status::modified",
        title: t.statusModified,
        match: (f) => f.status === "modified" || f.status === "renamed",
        collapseWhenLarge: false,
      },
      {
        id: "status::added",
        title: t.statusAdded,
        match: (f) => f.status === "added" || (f.staged && f.status !== "modified" && f.status !== "deleted"),
        collapseWhenLarge: false,
      },
      {
        id: "status::deleted",
        title: t.statusDeleted,
        match: (f) => f.status === "deleted",
        collapseWhenLarge: false,
      },
      {
        id: "status::untracked",
        title: t.statusUntracked,
        match: (f) =>
          f.status === "untracked" || f.status === "binary" || f.status === "too_large",
        collapseWhenLarge: true,
      },
    ];

    for (const b of buckets) {
      const matched = enrichedLeaves.filter((l) => b.match(l.file));
      if (matched.length === 0) continue;
      const nodes = buildFolderNodesForLeaves(b.id, matched, true);
      sections.push({
        id: b.id,
        title: b.title,
        fileCount: matched.length,
        additions: matched.reduce((s, x) => s + x.file.additions, 0),
        deletions: matched.reduce((s, x) => s + x.file.deletions, 0),
        commentCount: matched.reduce((s, x) => s + x.commentCount, 0),
        defaultCollapsed: !q && b.collapseWhenLarge && matched.length > 30 && sections.length > 0,
        nodes,
      });
    }
  } else {
    // Group by Repository first (for both "tree" and "flat")
    const byRepo = new Map<string, TreeFileLeaf[]>();
    for (const leaf of enrichedLeaves) {
      const list = byRepo.get(leaf.file.repoKey) ?? [];
      list.push(leaf);
      byRepo.set(leaf.file.repoKey, list);
    }

    const sortedRepoKeys = [...byRepo.keys()].sort((a, b) => a.localeCompare(b));
    sortedRepoKeys.forEach((repoKey, idx) => {
      const groupLeaves = byRepo.get(repoKey)!;
      const sample = groupLeaves[0]!.file;
      const badge = sample.isWorktree
        ? t.badgeWorktree
        : sample.isSymlink
          ? t.badgeSymlink
          : undefined;
      const nodes: Array<TreeFolderNode | TreeFileLeaf> =
        input.mode === "tree"
          ? buildFolderNodesForLeaves(repoKey, groupLeaves, false)
          : groupLeaves.map((l) => ({ ...l, baseName: l.file.path }));

      const repoVer = input.repoVerifications?.[repoKey];
      sections.push({
        id: `repo::${repoKey}`,
        repoKey,
        title:
          repoKey === "."
            ? sample.repoDisplayPath || t.workspaceRootLabel
            : sample.repoDisplayPath,
        subtitle: sample.branch,
        ...(badge ? { badge } : {}),
        ...(repoVer ? { repoVerification: repoVer } : {}),
        fileCount: groupLeaves.length,
        additions: groupLeaves.reduce((s, x) => s + x.file.additions, 0),
        deletions: groupLeaves.reduce((s, x) => s + x.file.deletions, 0),
        commentCount: groupLeaves.reduce((s, x) => s + x.commentCount, 0),
        defaultCollapsed: !q && totalCount > 40 && idx > 0 && groupLeaves.length > 15,
        nodes,
      });
    });
  }

  // Collect ordered visible file keys matching tree traversal order (for J/K navigation)
  const orderedVisibleKeys: string[] = [];
  const walkCollect = (nodes: ReadonlyArray<TreeFolderNode | TreeFileLeaf>) => {
    for (const n of nodes) {
      if (n.kind === "folder") walkCollect(n.children);
      else orderedVisibleKeys.push(n.file.pathKey);
    }
  };
  for (const sec of sections) {
    walkCollect(sec.nodes);
  }

  return {
    sections,
    orderedVisibleKeys,
    totalFilteredCount: enrichedLeaves.length,
  };
}
