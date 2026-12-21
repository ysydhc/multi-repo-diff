import { useEffect, useRef, useState } from "react";
import {
  useAgent,
  useRpc,
  useWorkspace,
  useWorkspaceLayout,
  type PluginComposerPillItemProps,
  type PluginWorkspaceLayout,
} from "@getpaseo/plugin/client";
import { ComposerPill } from "@getpaseo/plugin/client/ui";
import { mrdScanRpc } from "../shared/rpc";
import { DEFAULT_UI_LOCALE, getUiMessages, normalizeUiLocale, type UiLocale } from "./i18n";

export function createMultiRepoDiffPillComponent(
  openDiff: (
    workspaceLayout: PluginWorkspaceLayout | undefined,
    rawArgs?: string,
    agentId?: string,
  ) => void,
) {
  return function MultiRepoDiffComposerPill({
    workspaceId,
    agentId,
  }: PluginComposerPillItemProps) {
    const workspace = useWorkspace(
      workspaceId,
      ({ directory, status, indicator, diffStat }) => ({
        directory,
        status,
        indicator,
        diffAdd: diffStat?.additions ?? -1,
        diffDel: diffStat?.deletions ?? -1,
      }),
      (a, b) =>
        a?.directory === b?.directory &&
        a?.status === b?.status &&
        a?.indicator === b?.indicator &&
        a?.diffAdd === b?.diffAdd &&
        a?.diffDel === b?.diffDel,
    );
    const agent = useAgent(
      agentId,
      ({ status, lastActivityAt }) => ({ status, lastActivityAt }),
      (a, b) => a?.status === b?.status && a?.lastActivityAt === b?.lastActivityAt,
    );
    const wsLayout = useWorkspaceLayout(workspaceId);
    const scanRpc = useRpc(mrdScanRpc);
    const scanRpcRef = useRef(scanRpc);
    scanRpcRef.current = scanRpc;

    const cwd = workspace?.directory ?? null;
    const [counts, setCounts] = useState<{
      sessionCount: number;
      totalCount: number;
      draftCount: number;
      lang: UiLocale;
    } | null>(null);
    const seqRef = useRef(0);

    useEffect(() => {
      if (!cwd) return;
      const seq = ++seqRef.current;
      void scanRpcRef
        .current({
          cwd,
          workspaceId,
          scope: "smart",
          sessionId: agentId,
          forceRefresh: false,
        })
        .then((res) => {
          if (seq !== seqRef.current) return;
          setCounts({
            sessionCount: res.sessionFileCount ?? 0,
            totalCount: res.files.length,
            draftCount: res.draftCount,
            lang: res.lang ? normalizeUiLocale(res.lang) : DEFAULT_UI_LOCALE,
          });
        })
        .catch(() => {
          // ignore transient background scan failure
        });
    }, [agentId, cwd, workspaceId]);

    const prevTurnRef = useRef<{
      cwd: string;
      wsStatus?: string;
      wsIndicator?: string;
      agStatus?: string;
      diffAdd: number;
      diffDel: number;
    } | null>(null);

    useEffect(() => {
      if (!cwd || !workspace) return;
      const cur = {
        cwd,
        wsStatus: workspace.status,
        wsIndicator: workspace.indicator,
        agStatus: agent?.status,
        diffAdd: workspace.diffAdd,
        diffDel: workspace.diffDel,
      };
      const prev = prevTurnRef.current;
      prevTurnRef.current = cur;
      if (!prev || prev.cwd !== cwd) return;

      const finished =
        (prev.agStatus === "running" && cur.agStatus !== "running") ||
        (prev.wsStatus === "running" && cur.wsStatus !== "running") ||
        (prev.wsIndicator === "running" && cur.wsIndicator !== "running") ||
        prev.diffAdd !== cur.diffAdd ||
        prev.diffDel !== cur.diffDel;
      if (!finished) return;

      const timer = setTimeout(() => {
        const seq = ++seqRef.current;
        void scanRpcRef
          .current({
            cwd,
            workspaceId,
            scope: "smart",
            sessionId: agentId,
            forceRefresh: true,
          })
          .then((res) => {
            if (seq !== seqRef.current) return;
            setCounts({
              sessionCount: res.sessionFileCount ?? 0,
              totalCount: res.files.length,
              draftCount: res.draftCount,
              lang: res.lang ? normalizeUiLocale(res.lang) : DEFAULT_UI_LOCALE,
            });
          })
          .catch(() => {
            // ignore
          });
      }, 450);
      return () => clearTimeout(timer);
    }, [agent?.status, agentId, cwd, workspace, workspaceId]);

    if (
      !counts ||
      (counts.sessionCount === 0 && counts.totalCount === 0 && counts.draftCount === 0)
    ) {
      return null;
    }

    const t = getUiMessages(counts.lang);
    const hasSessionChanges = counts.sessionCount > 0;
    const label = hasSessionChanges
      ? t.composerPillSession(counts.sessionCount, counts.draftCount)
      : t.composerPillWorkspace(counts.totalCount, counts.draftCount);

    return (
      <ComposerPill
        icon="GitPullRequestArrow"
        label={label}
        title={t.appTitle}
        onPress={() =>
          openDiff(wsLayout, hasSessionChanges ? "session" : "all", agentId)
        }
      />
    );
  };
}
