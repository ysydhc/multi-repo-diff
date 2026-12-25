import { useCallback, useEffect, useState } from "react";
import { Text } from "react-native";
import { useRpc, type PluginSurfaceProps } from "@getpaseo/plugin/client";
import {
  ScrollView,
  SettingsCard,
  SettingsRow,
  SettingsSection,
  SettingsSelect,
} from "@getpaseo/plugin/client/ui";
import {
  mrdGetPrefsRpc,
  mrdLangRpc,
  mrdVerModeRpc,
  type VerificationDisplayMode,
} from "../shared/rpc";
import { DEFAULT_UI_LOCALE, DEFAULT_VERIFICATION_MODE, type UiLocale } from "./i18n";

export function MultiRepoDiffSettingsScreen({ theme }: PluginSurfaceProps) {
  const getPrefsRpc = useRpc(mrdGetPrefsRpc);
  const langRpc = useRpc(mrdLangRpc);
  const verModeRpc = useRpc(mrdVerModeRpc);

  const [lang, setLang] = useState<UiLocale>(DEFAULT_UI_LOCALE);
  const [verMode, setVerMode] = useState<VerificationDisplayMode>(DEFAULT_VERIFICATION_MODE);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    let active = true;
    void getPrefsRpc({})
      .then((res) => {
        if (!active) return;
        setLang(res.lang);
        setVerMode(res.verificationMode);
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [getPrefsRpc]);

  const isZh = lang !== "en";

  const onLangChange = useCallback(
    async (next: UiLocale) => {
      setSaving(true);
      setLang(next);
      try {
        await langRpc({ lang: next });
      } finally {
        setSaving(false);
      }
    },
    [langRpc],
  );

  const onVerModeChange = useCallback(
    async (next: VerificationDisplayMode) => {
      setSaving(true);
      setVerMode(next);
      try {
        await verModeRpc({ mode: next });
      } finally {
        setSaving(false);
      }
    },
    [verModeRpc],
  );

  const mutedStyle = { color: theme.colors.foregroundMuted, fontSize: 12, lineHeight: 18 };

  return (
    <ScrollView style={{ flex: 1 }} contentContainerStyle={{ padding: 16, gap: 16 }}>
      <SettingsSection title={isZh ? "偏好设置" : "Preferences"}>
        <SettingsCard>
          <SettingsSelect
            label={isZh ? "界面语言" : "Interface Language"}
            hint={
              isZh
                ? "切换多仓审查面板与设置页显示语言（保存于本机配置）"
                : "Language for the diff panel and this settings screen"
            }
            value={lang}
            disabled={saving}
            options={[
              { label: "简体中文", value: "zh" },
              { label: "English", value: "en" },
            ]}
            onValueChange={(v) => void onLangChange(v as UiLocale)}
          />
          <SettingsSelect
            label={isZh ? "测试与设备验真显示" : "Verification Display"}
            hint={
              isZh
                ? "按需自动：仅在检测到单测/E2E/真机报告时点亮，普通仓库零噪音"
                : "Auto shows badges only when test reports or .mrd/verification.json exist"
            }
            value={verMode}
            disabled={saving}
            options={[
              { label: isZh ? "按需自动（推荐）" : "Auto (Recommended)", value: "auto" },
              { label: isZh ? "常驻门禁" : "Always Show", value: "always" },
              { label: isZh ? "隐藏关闭" : "Off", value: "off" },
            ]}
            onValueChange={(v) => void onVerModeChange(v as VerificationDisplayMode)}
          />
        </SettingsCard>
      </SettingsSection>

      <SettingsSection title={isZh ? "核心能力" : "Features"}>
        <SettingsCard>
          <SettingsRow
            label={isZh ? "多仓 / 软链 / Worktree 聚合" : "Multi-repo, Symlinks & Worktrees"}
            hint={
              isZh
                ? "自动发现两层目录内的 Git 仓库与外部关联 Worktree，realpath 去重防环，按会话或全量过滤。"
                : "Scans nested repos and linked Git worktrees with realpath deduplication and session filtering."
            }
          />
          <SettingsRow
            label={isZh ? "逐行批注 · 内联编辑 · 评论列表" : "Inline Comments & Manager"}
            hint={
              isZh
                ? "点击代码行添加单/多行批注，支持 Shift 选范围；卡片内直接编辑或删除；底部「评论列表」可集中管理并跳转文件。"
                : "Click lines (or Shift+Click) to comment, edit or delete inline, or manage all pending comments in the drawer."
            }
          />
          <SettingsRow
            label={isZh ? "智能派发 · 删除 Batch · 已发送历史" : "Smart Routing, Delete & History"}
            hint={
              isZh
                ? "优先派发到左侧锁定对话；否则按 Batch 批注文件匹配对应会话（多命中时提醒用户选择或新开）；发送成功后清空草稿并归档到历史，支持恢复与二次确认删除 Batch。"
                : "Routes to pinned chat first, else matches batch files to sessions (warns on multiple matches), clears drafts on send, and archives sent batches to history."
            }
          />
          <SettingsRow
            label={isZh ? "单文件 / 单 Hunk 原子操作" : "File & Hunk Actions"}
            hint={
              isZh
                ? "支持单栏/双栏切换、语法高亮、单文件或单 Hunk 暂存、撤回暂存与回滚，以及 SHA-256 代码漂移检测。"
                : "Unified/split view, syntax highlighting, per-file/per-hunk stage/unstage/discard, and SHA-256 drift detection."
            }
          />
        </SettingsCard>
      </SettingsSection>

      <SettingsSection title={isZh ? "快捷入口" : "Shortcuts & Entry Points"}>
        <SettingsCard>
          <SettingsRow
            label={isZh ? "键盘快捷键" : "Keyboard Shortcut"}
            hint={isZh ? "Mod + Shift + D（可在 Paseo 快捷键设置中自定义）" : "Mod + Shift + D"}
          />
          <SettingsRow
            label={isZh ? "斜杠命令" : "Slash Command"}
            hint="/diff [all | session | smart | working | staged | unstaged | head-1]"
          />
          <SettingsRow
            label={isZh ? "输入框胶囊条" : "Composer Status Pill"}
            hint={
              isZh
                ? "实时显示当前会话脏文件数与待发批注数，点击直达审查面板。"
                : "Shows live dirty file and comment counts above the composer."
            }
          />
        </SettingsCard>
      </SettingsSection>

      <SettingsSection title={isZh ? "环境与隐私" : "Requirements & Privacy"}>
        <SettingsCard>
          <SettingsRow label={isZh ? "运行环境" : "Requirements"}>
            <Text style={mutedStyle}>Git · Paseo &gt;= 0.21.1</Text>
          </SettingsRow>
          <SettingsRow
            label={isZh ? "本地数据存储" : "Local Storage"}
            hint={
              isZh
                ? "仅读取本地仓库与可选测试报告，无外部账号或密钥；草稿与历史保存在 ~/.paseo/plugin-data/multi-repo-diff。"
                : "Reads local repos and optional test reports only. Drafts and history are stored in ~/.paseo/plugin-data/multi-repo-diff."
            }
          />
        </SettingsCard>
      </SettingsSection>
    </ScrollView>
  );
}
