// AUTO-GENERATED FROM packages/core/highlight.ts — pure client helper.
import type { DiffLine } from "../shared/rpc";

export type SyntaxKind =
  | "plain"
  | "keyword"
  | "string"
  | "comment"
  | "number"
  | "type"
  | "annotation";

export interface StyledCodeSpan {
  text: string;
  syntax: SyntaxKind;
  changed: boolean;
}

const COMMON_KEYWORDS = new Set([
  "import",
  "export",
  "from",
  "default",
  "as",
  "return",
  "const",
  "let",
  "var",
  "function",
  "async",
  "await",
  "yield",
  "if",
  "else",
  "elif",
  "for",
  "while",
  "do",
  "switch",
  "case",
  "break",
  "continue",
  "try",
  "catch",
  "finally",
  "throw",
  "throws",
  "new",
  "delete",
  "typeof",
  "instanceof",
  "in",
  "of",
  "class",
  "interface",
  "type",
  "extends",
  "implements",
  "struct",
  "enum",
  "protocol",
  "extension",
  "trait",
  "impl",
  "fn",
  "fun",
  "func",
  "val",
  "def",
  "lambda",
  "pub",
  "mut",
  "ref",
  "private",
  "public",
  "protected",
  "internal",
  "static",
  "final",
  "readonly",
  "override",
  "abstract",
  "open",
  "sealed",
  "data",
  "companion",
  "object",
  "package",
  "namespace",
  "module",
  "guard",
  "defer",
  "where",
  "when",
  "match",
  "true",
  "false",
  "null",
  "nil",
  "None",
  "True",
  "False",
  "undefined",
  "void",
  "self",
  "this",
  "super",
  "YES",
  "NO",
]);

const HASH_COMMENT_EXT_RE = /\.(?:py|sh|bash|zsh|rb|yml|yaml|toml|conf|ini|mk|cmake)$/i;
const OBJC_OR_C_EXT_RE = /\.(?:m|mm|h|c|cc|cpp|hpp|cs|swift|kt|kts|java)$/i;
const MARKUP_OR_PROSE_EXT_RE = /\.(?:md|mdx|txt|rst)$/i;

interface RawSyntaxRange {
  start: number;
  end: number;
  kind: SyntaxKind;
}

export function tokenizeSyntaxRanges(code: string, filePath?: string): RawSyntaxRange[] {
  const len = code.length;
  if (len === 0) return [];
  if (len > 1200 || (filePath && MARKUP_OR_PROSE_EXT_RE.test(filePath))) {
    return [{ start: 0, end: len, kind: "plain" }];
  }

  const hashComment = Boolean(
    filePath &&
      (HASH_COMMENT_EXT_RE.test(filePath) ||
        /(?:^|\/)(?:Podfile|Fastfile|Gemfile|Makefile|Dockerfile)$/i.test(filePath)),
  );
  const cPreproc = Boolean(filePath && OBJC_OR_C_EXT_RE.test(filePath));
  const ranges: RawSyntaxRange[] = [];

  const pushRange = (start: number, end: number, kind: SyntaxKind) => {
    if (end <= start) return;
    const prev = ranges[ranges.length - 1];
    if (prev && prev.kind === kind && prev.end === start) {
      prev.end = end;
    } else {
      ranges.push({ start, end, kind });
    }
  };

  let i = 0;
  while (i < len) {
    const ch = code[i]!;
    const next = code[i + 1];

    // Line comments (`//` or `#` for Python/Shell/YAML)
    if ((ch === "/" && next === "/") || (hashComment && ch === "#")) {
      pushRange(i, len, "comment");
      break;
    }

    // Block comments (`/* ... */`)
    if (ch === "/" && next === "*") {
      const closeIdx = code.indexOf("*/", i + 2);
      const end = closeIdx >= 0 ? closeIdx + 2 : len;
      pushRange(i, end, "comment");
      i = end;
      continue;
    }

    // C / ObjC preprocessor directives (`#import`, `#pragma`, `#if`, `#define`)
    if (cPreproc && ch === "#" && code.slice(0, i).trim() === "") {
      let j = i + 1;
      while (j < len && /[A-Za-z_]/.test(code[j]!)) j += 1;
      if (j > i + 1) {
        pushRange(i, j, "annotation");
        i = j;
        continue;
      }
    }

    // Decorators / ObjC `@interface` / `@property` / Kotlin-Java `@Annotation`
    if (ch === "@" && next && /[A-Za-z_]/.test(next)) {
      let j = i + 1;
      while (j < len && /[A-Za-z0-9_]/.test(code[j]!)) j += 1;
      pushRange(i, j, "annotation");
      i = j;
      continue;
    }

    // String literals (`"..."`, `'...'`, `` `...` ``)
    if (ch === '"' || ch === "'" || ch === "`") {
      // Avoid treating ObjC/Rust lifetime or English contraction inside identifier as string
      if (ch === "'" && i > 0 && /[A-Za-z0-9_]/.test(code[i - 1]!)) {
        pushRange(i, i + 1, "plain");
        i += 1;
        continue;
      }
      let j = i + 1;
      while (j < len) {
        if (code[j] === "\\") {
          j += 2;
          continue;
        }
        if (code[j] === ch) {
          j += 1;
          break;
        }
        j += 1;
      }
      pushRange(i, Math.min(j, len), "string");
      i = Math.min(j, len);
      continue;
    }

    // Numeric literals
    if (/[0-9]/.test(ch) && (i === 0 || !/[A-Za-z_$]/.test(code[i - 1]!))) {
      let j = i + 1;
      while (j < len && /[0-9a-fA-FxX._nL]/.test(code[j]!)) j += 1;
      pushRange(i, j, "number");
      i = j;
      continue;
    }

    // Identifiers, Keywords & PascalCase Types
    if (/[A-Za-z_$]/.test(ch)) {
      let j = i + 1;
      while (j < len && /[A-Za-z0-9_$]/.test(code[j]!)) j += 1;
      const word = code.slice(i, j);
      let kind: SyntaxKind = "plain";
      if (COMMON_KEYWORDS.has(word)) {
        kind = "keyword";
      } else if (/^[A-Z][A-Za-z0-9_]*$/.test(word) && !/^[A-Z0-9_]+$/.test(word)) {
        kind = "type";
      }
      pushRange(i, j, kind);
      i = j;
      continue;
    }

    pushRange(i, i + 1, "plain");
    i += 1;
  }

  return ranges;
}
interface WordToken {
  text: string;
  start: number;
  end: number;
}

function splitWordTokens(text: string): WordToken[] {
  const out: WordToken[] = [];
  const re = /[A-Za-z0-9_$]+|\s+|[^\sA-Za-z0-9_$]/g;
  for (const m of text.matchAll(re)) {
    const tok = m[0]!;
    const idx = m.index ?? 0;
    out.push({ text: tok, start: idx, end: idx + tok.length });
  }
  return out;
}

function mergeCharIntervals(raw: ReadonlyArray<[number, number]>): Array<[number, number]> {
  if (raw.length === 0) return [];
  const out: Array<[number, number]> = [];
  for (const [s, e] of raw) {
    if (e <= s) continue;
    const prev = out[out.length - 1];
    if (prev && prev[1] >= s) {
      prev[1] = Math.max(prev[1], e);
    } else {
      out.push([s, e]);
    }
  }
  return out;
}

export function computeIntraLineChangedIntervals(
  oldText: string,
  newText: string,
): {
  oldIntervals: Array<[number, number]>;
  newIntervals: Array<[number, number]>;
} | null {
  if (!oldText || !newText || oldText === newText) return null;
  if (oldText.length > 800 || newText.length > 800) return null;

  const a = splitWordTokens(oldText);
  const b = splitWordTokens(newText);
  if (a.length === 0 || b.length === 0) return null;

  let p = 0;
  const minLen = Math.min(a.length, b.length);
  while (p < minLen && a[p]!.text === b[p]!.text) {
    p += 1;
  }

  let aEnd = a.length;
  let bEnd = b.length;
  while (aEnd > p && bEnd > p && a[aEnd - 1]!.text === b[bEnd - 1]!.text) {
    aEnd -= 1;
    bEnd -= 1;
  }

  const midA = a.slice(p, aEnd);
  const midB = b.slice(p, bEnd);
  const oldIntervals: Array<[number, number]> = [];
  const newIntervals: Array<[number, number]> = [];
  let matchedNonSpaceChars = 0;

  for (let i = 0; i < p; i += 1) {
    matchedNonSpaceChars += a[i]!.text.replace(/\s+/g, "").length;
  }
  for (let i = aEnd; i < a.length; i += 1) {
    matchedNonSpaceChars += a[i]!.text.replace(/\s+/g, "").length;
  }

  if (midA.length * midB.length <= 2600) {
    const rows = midA.length;
    const cols = midB.length;
    const dp = new Uint16Array((rows + 1) * (cols + 1));
    const stride = cols + 1;
    for (let i = rows - 1; i >= 0; i -= 1) {
      for (let j = cols - 1; j >= 0; j -= 1) {
        if (midA[i]!.text === midB[j]!.text) {
          dp[i * stride + j] = (dp[(i + 1) * stride + (j + 1)] ?? 0) + 1;
        } else {
          const down = dp[(i + 1) * stride + j] ?? 0;
          const right = dp[i * stride + (j + 1)] ?? 0;
          dp[i * stride + j] = down >= right ? down : right;
        }
      }
    }
    let i = 0;
    let j = 0;
    while (i < rows && j < cols) {
      if (midA[i]!.text === midB[j]!.text) {
        matchedNonSpaceChars += midA[i]!.text.replace(/\s+/g, "").length;
        i += 1;
        j += 1;
      } else if ((dp[(i + 1) * stride + j] ?? 0) >= (dp[i * stride + (j + 1)] ?? 0)) {
        oldIntervals.push([midA[i]!.start, midA[i]!.end]);
        i += 1;
      } else {
        newIntervals.push([midB[j]!.start, midB[j]!.end]);
        j += 1;
      }
    }
    while (i < rows) {
      oldIntervals.push([midA[i]!.start, midA[i]!.end]);
      i += 1;
    }
    while (j < cols) {
      newIntervals.push([midB[j]!.start, midB[j]!.end]);
      j += 1;
    }
  } else {
    if (midA.length > 0) {
      oldIntervals.push([midA[0]!.start, midA[midA.length - 1]!.end]);
    }
    if (midB.length > 0) {
      newIntervals.push([midB[0]!.start, midB[midB.length - 1]!.end]);
    }
  }

  const totalNonSpace =
    oldText.replace(/\s+/g, "").length + newText.replace(/\s+/g, "").length;
  if (totalNonSpace > 0) {
    const similarity = (2 * matchedNonSpaceChars) / totalNonSpace;
    if (similarity < 0.24 && matchedNonSpaceChars < 4) {
      return null;
    }
  }

  return {
    oldIntervals: mergeCharIntervals(oldIntervals),
    newIntervals: mergeCharIntervals(newIntervals),
  };
}

export function sliceSyntaxWithChangedIntervals(
  code: string,
  syntaxRanges: readonly RawSyntaxRange[],
  changedIntervals: ReadonlyArray<[number, number]>,
): StyledCodeSpan[] {
  if (code.length === 0) return [];
  if (changedIntervals.length === 0) {
    return syntaxRanges.map((r) => ({
      text: code.slice(r.start, r.end),
      syntax: r.kind,
      changed: false,
    }));
  }

  const points = new Set<number>([0, code.length]);
  for (const r of syntaxRanges) {
    points.add(r.start);
    points.add(r.end);
  }
  for (const [cs, ce] of changedIntervals) {
    points.add(Math.max(0, Math.min(code.length, cs)));
    points.add(Math.max(0, Math.min(code.length, ce)));
  }
  const sorted = [...points].sort((a, b) => a - b);

  const out: StyledCodeSpan[] = [];
  let sIdx = 0;
  let cIdx = 0;

  for (let k = 0; k < sorted.length - 1; k += 1) {
    const segStart = sorted[k]!;
    const segEnd = sorted[k + 1]!;
    if (segEnd <= segStart) continue;

    while (sIdx < syntaxRanges.length && syntaxRanges[sIdx]!.end <= segStart) {
      sIdx += 1;
    }
    const syntax: SyntaxKind =
      sIdx < syntaxRanges.length && syntaxRanges[sIdx]!.start <= segStart
        ? syntaxRanges[sIdx]!.kind
        : "plain";

    while (cIdx < changedIntervals.length && changedIntervals[cIdx]![1] <= segStart) {
      cIdx += 1;
    }
    const changed =
      cIdx < changedIntervals.length &&
      changedIntervals[cIdx]![0] <= segStart &&
      changedIntervals[cIdx]![1] >= segEnd;

    const prev = out[out.length - 1];
    const segText = code.slice(segStart, segEnd);
    if (prev && prev.syntax === syntax && prev.changed === changed) {
      prev.text += segText;
    } else {
      out.push({ text: segText, syntax, changed });
    }
  }
  return out;
}

export function buildHunkHighlightedSpans(
  lines: readonly DiffLine[],
  filePath?: string,
): StyledCodeSpan[][] {
  const changedByLineIdx = new Map<number, Array<[number, number]>>();

  let i = 0;
  while (i < lines.length) {
    if (lines[i]!.type !== "del") {
      i += 1;
      continue;
    }
    const delIndices: number[] = [];
    while (i < lines.length && lines[i]!.type === "del") {
      delIndices.push(i);
      i += 1;
    }
    const addIndices: number[] = [];
    while (i < lines.length && lines[i]!.type === "add") {
      addIndices.push(i);
      i += 1;
    }
    if (delIndices.length > 0 && addIndices.length > 0) {
      const pairCount = Math.min(delIndices.length, addIndices.length);
      for (let p = 0; p < pairCount; p += 1) {
        const dIdx = delIndices[p]!;
        const aIdx = addIndices[p]!;
        const diff = computeIntraLineChangedIntervals(
          lines[dIdx]!.content,
          lines[aIdx]!.content,
        );
        if (diff) {
          if (diff.oldIntervals.length > 0) changedByLineIdx.set(dIdx, diff.oldIntervals);
          if (diff.newIntervals.length > 0) changedByLineIdx.set(aIdx, diff.newIntervals);
        }
      }
    }
  }

  return lines.map((ln, idx) => {
    const syntax = tokenizeSyntaxRanges(ln.content, filePath);
    const changed = changedByLineIdx.get(idx) ?? [];
    return sliceSyntaxWithChangedIntervals(ln.content, syntax, changed);
  });
}
