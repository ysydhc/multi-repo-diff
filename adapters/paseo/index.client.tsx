import type { PluginClientContext, PluginWorkspaceLayout } from "@getpaseo/plugin/client";
import { z } from "zod";
import { MultiRepoDiffPanel } from "./client/panel";
import { createMultiRepoDiffPillComponent } from "./client/pill";
import { MultiRepoDiffSettingsScreen } from "./client/settings-screen";

export const mrdPanelParamsSchema = z.object({
  scope: z.enum(["smart", "working", "unstaged", "staged", "head-1"]).optional(),
  sessionMode: z.enum(["session", "all"]).optional(),
  agentId: z.string().optional(),
  pathKey: z.string().optional(),
});

export type MrdPanelParams = z.output<typeof mrdPanelParamsSchema>;

function parseDiffSlashArgs(
  rawArgs?: string,
  agentId?: string,
): Record<string, string | undefined> {
  const params: Record<string, string | undefined> = {};
  if (agentId) params.agentId = agentId;
  if (rawArgs && rawArgs.trim()) {
    const tokens = rawArgs.trim().toLowerCase().split(/\s+/);
    for (const tok of tokens) {
      if (tok === "all") {
        params.sessionMode = "all";
      } else if (tok === "session" || tok === "current") {
        params.sessionMode = "session";
      } else if (
        tok === "smart" ||
        tok === "working" ||
        tok === "unstaged" ||
        tok === "staged" ||
        tok === "head-1"
      ) {
        params.scope = tok;
      }
    }
  }
  return params;
}

function openMultiRepoDiffInLayout(
  workspaceLayout: PluginWorkspaceLayout | undefined,
  rawArgs?: string,
  agentId?: string,
  fallbackOpenPanel?: (panelId: string) => void,
) {
  const params = parseDiffSlashArgs(rawArgs, agentId);
  const hasParams = Object.keys(params).length > 0;
  if (workspaceLayout && typeof workspaceLayout.open === "function") {
    try {
      workspaceLayout.open(
        {
          panelId: "multi-repo-diff",
          ...(hasParams ? { params } : {}),
        },
        { placement: { type: "explorer" } },
      );
      workspaceLayout.explorer?.show?.();
      return;
    } catch {
      workspaceLayout.open({
        panelId: "multi-repo-diff",
        ...(hasParams ? { params } : {}),
      });
      return;
    }
  }
  fallbackOpenPanel?.("multi-repo-diff");
}

export default function contribute(client: PluginClientContext) {
  const cleanups: Array<() => void> = [];

  cleanups.push(
    client.addWorkspacePanel({
      id: "multi-repo-diff",
      title: "Multi-Repo Diff",
      icon: "GitPullRequestArrow",
      locations: ["workspace", "explorer"],
      minWidth: 640,
      params: mrdPanelParamsSchema,
      identity: () => "workspace-diff",
      Component: MultiRepoDiffPanel,
    }),
  );

  if (typeof client.addSettingsScreen === "function") {
    cleanups.push(
      client.addSettingsScreen({
        id: "multi-repo-diff-settings",
        title: "Multi-Repo Diff",
        icon: "GitPullRequestArrow",
        Component: MultiRepoDiffSettingsScreen,
      }),
    );
    cleanups.push(
      client.addCommandCenterItem({
        id: "multi-repo-diff-settings",
        title: "Multi-Repo Diff Settings & Guide",
        icon: "Settings",
        keywords: ["diff", "review", "settings", "guide", "multi-repo", "多仓", "设置", "说明"],
        context: "global",
        onSelect({ openSettings }) {
          openSettings("multi-repo-diff-settings");
        },
      }),
    );
  }

  if (typeof client.addAction === "function") {
    cleanups.push(
      client.addAction({
        id: "open",
        title: "Open Multi-Repo Diff Review",
        icon: "GitPullRequestArrow",
        context: "workspace",
        run(ctx) {
          openMultiRepoDiffInLayout(ctx.workspaceLayout, undefined, undefined, ctx.openPanel);
        },
      }),
    );

    if (typeof client.addKeybinding === "function") {
      cleanups.push(
        client.addKeybinding({
          action: "open",
          combo: "Mod+Shift+D",
        }),
      );
    }

    cleanups.push(
      client.addCommandCenterItem({
        id: "open-multi-repo-diff",
        action: "open",
        keywords: ["diff", "review", "git", "worktree", "multi-repo", "多仓", "代码审查"],
      }),
    );
  } else {
    cleanups.push(
      client.addCommandCenterItem({
        id: "open-multi-repo-diff",
        title: "Open Multi-Repo Diff Review",
        icon: "GitPullRequestArrow",
        keywords: ["diff", "review", "git", "worktree", "多仓", "代码审查"],
        context: "workspace",
        onSelect(ctx) {
          openMultiRepoDiffInLayout(ctx.workspaceLayout, undefined, undefined, ctx.openPanel);
        },
      }),
    );
  }

  if (typeof client.addSlashCommand === "function") {
    cleanups.push(
      client.addSlashCommand({
        name: "diff",
        description: "打开多仓代码审查面板（可选参数：all / session / smart / working / staged / unstaged / head-1）",
        argumentHint: "[all | smart | working | staged]",
        context: "agent",
        onSubmit(ctx) {
          openMultiRepoDiffInLayout(
            ctx.workspaceLayout,
            ctx.args,
            ctx.agent.id,
            ctx.openPanel,
          );
        },
      }),
    );
  }

  if (typeof client.addComposerPillItem === "function") {
    const PillComponent = createMultiRepoDiffPillComponent(openMultiRepoDiffInLayout);
    cleanups.push(
      client.addComposerPillItem({
        id: "multi-repo-diff-pill",
        title: "Multi-Repo Diff",
        Component: PillComponent,
      }),
    );
  }

  return () => {
    for (let i = cleanups.length - 1; i >= 0; i -= 1) {
      cleanups[i]!();
    }
  };
}
