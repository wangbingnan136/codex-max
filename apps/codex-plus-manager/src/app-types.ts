// 管理器主界面（App 与各页面）共用的后端载荷与设置类型。
import type { ManagerPageSummary } from "./extension-manager-pages";
import type { CodexContextEntries } from "./context-config-text";
import type { BlockedInstall, CuratedPackage } from "./CuratedPackages";
import type { ExtensionConfigField } from "./extension-config-form";
import type { LocalSessionFilter, SessionProjectCount } from "./management-model";
import type { ThemePreference } from "./theme-mode";

export type Status = "ok" | "failed" | "not_implemented" | "not_checked" | string;

export type CommandResult<T> = T & {
  status: Status;
  message: string;
};

type PathState = {
  status: string;
  path: string | null;
};

type LaunchStatus = {
  status: string;
  message: string;
  /** 阶段；侧栏「停止 Codex」写的是 user_stopped，用来和意外退出区分。 */
  phase?: string | null;
  started_at_ms: number;
  debug_port: number | null;
  helper_port: number | null;
  codex_app: string | null;
  aumid: string | null;
};

export type RuntimeServiceState = { status: string; address: string | null; message: string };

export type OverviewResult = CommandResult<{
  codex_app: PathState;
  codex_version: string | null;
  silent_shortcut: PathState;
  management_shortcut: PathState;
  latest_launch: LaunchStatus | null;
  runtime_health: {
    codex_app: RuntimeServiceState;
    local_server: RuntimeServiceState;
    debugger: RuntimeServiceState;
    /** Codex 在运行但不是经 Codex++ 启动的（外部启动、增强脚本未挂载）；旧后端没有这个字段。 */
    codex_unattached?: boolean;
  };
  current_version: string;
  update_status: string;
  settings_path: string;
  logs_path: string;
}>;

export type BackendSettings = {
  revision?: string;
  codexAppPath: string;
  /** 自动接管官方 App（与 Rust `codex_app_auto_takeover` 对应）。 */
  codexAppAutoTakeover: boolean;
  codexAppAutoTakeoverWhenActive: string;
  codexExtraArgs: string[];
  /** 「启动前修复会话索引」（#2846）：只补投影、不改会话归属。 */
  sessionIndexRepairEnabled?: boolean;
  /** 启动时及运行期间自动检查 Codex++ 更新（#1272），默认开。 */
  updateAutoCheck?: boolean;
  /** 检查到新版本时在后台下好安装包，但不安装；点「安装」才安装。默认开。 */
  updateAutoDownload?: boolean;
  /** 更新提示里「跳过此版本」记下的版本（#1272）。 */
  updateSkippedVersion?: string;
  enhancementsEnabled: boolean;
  codexAppSessionDelete: boolean;
  codexAppSessionDeleteSkipConfirm: boolean;
  codexAppSideChatSave: boolean;
  codexAppMarkdownExport: boolean;
  codexAppUsageStatusLine: boolean;
  usageHistoryEnabled: boolean;
  codexAppProxyRequestStatus: boolean;
  codexAppThreadIdBadge: boolean;
  codexAppConversationView: boolean;
  codexAppThreadScrollRestore: boolean;
  codexAppHistoryTurnRecovery: boolean;
  codexAppNativeMenuPlacement: boolean;
  /** 启动 Codex 时透传 CODEX_APP_SERVER_FORCE_CLI=1，跳过云会话连接（#3435）。 */
  codexAppSkipCloudSession: boolean;
  codexAppCapacityAutoRetry: boolean;
  codexAppTurnRewind: boolean;
  weixinConnectEnabled: boolean;
  weixinConnectBaseUrl: string;
  weixinConnectToken: string;
  weixinConnectAccountId: string;
  weixinConnectAllowFrom: string;
  weixinConnectAllowOutboundAttachments: boolean;
  weixinConnectRouteTag: string;
  weixinConnectWorkDir: string;
  weixinConnectModel: string;
  weixinConnectReasoningEffort: string;
  weixinConnectProjectId: string;
  weixinConnectSandbox: "read-only" | "workspace-write" | "danger-full-access";
  weixinConnectCodexPath: string;
  weixinConnectLinkedUserId: string;
  weixinConnectDefaultMode: "jiajia" | "direct";
  weixinConnectPushToWeixin: boolean;
  /** 侧栏当前聚焦的工具。只影响管理器的展示，不影响 Codex 的启动配置。 */
  activeTool?: string;
};

export type ToolEntry = {
  id: string;
  name: string;
  homeDir: string;
  switchable: boolean;
  active: boolean;
};

export type BuiltinExtension = {
  id: string;
  key: string;
  name: string;
  description: string;
  group?: string;
  enabled: boolean;
  replacedBy?: string | null;
  /** 启停读写的设置字段；没有时启停记在用户脚本配置里。 */
  setting?: string | null;
  params?: string[];
  restartRequired?: boolean;
  replaceable?: boolean;
};

export type UserScriptInventory = {
  enabled?: boolean;
  skip_next_start?: boolean;
  builtins?: BuiltinExtension[];
  scripts?: Array<{
    key: string;
    name: string;
    source: string;
    kind?: "script" | "package";
    package?: {
      id: string; version: string; description: string; engine: number; routes: string[]; hookEvents?: string[]; tools?: string[];
      configSchema?: ExtensionConfigField[]; config?: Record<string, unknown>; backend?: boolean;
      gatewayRequest?: number; gatewayResponse?: number; gatewayError?: number; services?: string[];
      providers?: Array<{ id: string; name: string; models: string[] }>;
      toolPipeline?: { preExecute?: number; execute?: number; postExecute?: number }; skippedAssets?: string[];
      locales?: Record<string, { title?: string | null; description?: string | null }>;
      http?: boolean; schedules?: Array<{ method: string; everyMinutes?: number | null; at?: string | null }>;
      codex?: { skills?: string[]; agents?: string[]; mcpServers?: string[]; instructions?: boolean; prompts?: string[]; resources?: string[] };
      /** 管理器面板（codexpp.json 的 manager）：可以进侧栏（nav）、顶替内置页面（replaces）、读只读数据（data）。 */
      managerPage?: ManagerPageSummary | null;
      /** 拓展自己的设置页（codexpp.json 的 settings.page），「设置」打开它而不是通用表单。 */
      settingsPage?: boolean;
      /** 顶替的内置拓展、关掉的内置网关环节、页面最早期脚本、启动前后脚本与启动参数。 */
      replaces?: string[]; gatewayReplaces?: string[]; preload?: { scripts?: number };
      launch?: { args?: string[]; before?: boolean; after?: boolean };
    } | null;
    enabled: boolean;
    status: string;
    /** 清单本身的错误，或拓展在 Codex 页面里运行时报的错（带运行状态的清单才有后者）。 */
    error: string;
    /** 只含清单本身的问题，空串表示清单没问题；管理器页面能不能用只看这一项。旧版后端没有。 */
    manifestError?: string;
    market_id?: string;
    version?: string;
    installed?: boolean;
    source_url?: string;
    homepage?: string;
  }>;
};

export type SettingsResult = CommandResult<SettingsPayload>;
export type SettingsPayload = {
  revision: string;
  settings: BackendSettings;
  settings_path: string;
  user_scripts: UserScriptInventory;
};

export type WeixinMessageFailure = {
  peerId: string;
  failedAtMs: number;
  reason: string;
};

export type WeixinConnectStatusResult = CommandResult<{
  state: string;
  message: string;
  accountId: string;
  hasToken: boolean;
  lastPeerId: string;
  lastMessageAtMs: number;
  processedMessages: number;
  failedMessages?: number;
  recentFailures?: WeixinMessageFailure[];
}>;

export type WeixinQrResult = CommandResult<{
  qrStatus: string;
  qrContent: string;
  qrSvg: string;
  accountId: string;
  linkedUserId: string;
  hasToken: boolean;
}>;

export type LocalSession = {
  id: string;
  title: string;
  cwd: string;
  modelProvider: string;
  archived: boolean;
  updatedAtMs: number | null;
  rolloutPath: string;
  dbPath: string;
};

export type LocalSessionsResult = CommandResult<{
  dbPath: string;
  dbPaths: string[];
  sessions: LocalSession[];
  offset: number;
  limit: number;
  hasMore: boolean;
  /** 筛选后的会话总数。 */
  totalCount: number;
  /** 筛选结果里每个项目的会话数（不受分页影响）。 */
  projects: SessionProjectCount[];
  /** 这一页对应的搜索词和归档筛选。 */
  query: string;
  archived: boolean | null;
}>;

export type LiveContextEntriesResult = CommandResult<{
  entries: CodexContextEntries;
}>;

export type TaskProgress = {
  active: boolean;
  percent: number;
  message: string;
  indeterminate?: boolean;
  failed?: boolean;
};

export type LogsResult = CommandResult<{
  path: string;
  text: string;
  lines: number;
  truncated: boolean;
  fileSize: number;
}>;

export type DiagnosticsResult = CommandResult<{
  report: string;
}>;

export type WatcherResult = CommandResult<{
  enabled: boolean;
  disabled_flag: string;
  start_minimized: boolean;
  start_codex: boolean;
  start_codex_on_open: boolean;
}>;

// 与 Rust 侧 `auto_takeover::AutoTakeoverPayload`（rename_all = "camelCase"）逐字段对齐。
// 少一个字段的表现是「状态行永远空白」，所以两边要一起改。
export type AutoTakeoverResult = CommandResult<{
  state: string;
  enabled: boolean;
  platformSupported: boolean;
  activePolicy: string;
  lastTakeoverAtMs?: number | null;
  lastReason?: string | null;
  lastError?: string | null;
  actualDebugPort?: number | null;
  appRunning?: boolean | null;
  sessionOwned: boolean;
  sessionStatus?: string | null;
  restartsLastHour: number;
  restartsTotal: number;
  pausedInstance?: string | null;
  running: boolean;
}>;

export type UpdateResult = CommandResult<{
  currentVersion: string;
  latestVersion?: string | null;
  releaseSummary?: string;
  assetName?: string | null;
  assetUrl?: string | null;
  updateAvailable?: boolean;
  /** 安装包已经在后台下好（「有可用更新时自动下载」），点「安装」直接安装。 */
  downloaded?: boolean;
  installedPath?: string;
  progress?: number;
}>;

/** 后台下载更新的状态：只下载、不安装。 */
export type UpdateDownloadState = { version: string; state: "downloading" | "ready" | "failed"; percent: number | null; message?: string };

export type ScriptMarketItem = {
  id: string;
  name: string;
  description: string;
  version: string;
  author: string;
  tags: string[];
  homepage: string;
  script_url: string;
  /// 可选图标地址，清单多数条目没有。
  icon?: string;
  /// 该脚本最近更新时间（ISO），清单逐条提供；老清单没有时为空（#2781）。
  updatedAt?: string;
  installed: boolean;
  installedVersion: string;
  updateAvailable: boolean;
};

export type ScriptMarketResult = CommandResult<{
  market: {
    status: string;
    message: string;
    indexUrl: string;
    updatedAt: string;
    scripts: ScriptMarketItem[];
    /** 精选拓展包（含官方），锁定到审核过的提交。老版本后端没有这个字段。 */
    packages?: CuratedPackage[];
    blockedInstalled?: BlockedInstall[];
  };
  user_scripts: UserScriptInventory;
}>;
export type Theme = "dark" | "light";

export type AutoSaveOutcome = { status: "saved" } | { status: "invalid" | "failed"; message: string };

export type Actions = {
  refreshCurrent: () => Promise<void>;
  launch: () => Promise<boolean>;
  restart: () => Promise<boolean>;
  stopCodex: () => Promise<boolean>;
  repairShortcuts: () => Promise<void>;
  checkUpdate: () => Promise<void>;
  performUpdate: () => Promise<void>;
  saveSettings: () => Promise<void>;
  saveSettingsValue: (settings: BackendSettings, silent?: boolean) => Promise<BackendSettings | null>;
  autoSaveSettings: (settings: BackendSettings) => Promise<AutoSaveOutcome>;
  /// 乐观写入表单（不落盘）：拖拽排序松手时先让列表立即重排，落位动画才连贯。
  previewSettingsForm: (settings: BackendSettings) => void;
  refreshSettings: (silent?: boolean) => Promise<BackendSettings | null>;
  resetSettings: () => Promise<void>;
  exportSettings: () => Promise<void>;
  importSettings: () => Promise<void>;
  chooseSettingsPath: () => Promise<void>;
  resetSettingsPath: () => Promise<void>;
  chooseCodexAppPath: (mode: "folder" | "file") => Promise<void>;
  clearCodexAppPath: () => Promise<void>;
  saveManualCodexAppPath: () => Promise<void>;
  refreshLiveContextEntries: () => Promise<LiveContextEntriesResult | null>;
  refreshScriptMarket: (silent?: boolean, preserveRuntime?: boolean, force?: boolean) => Promise<void>;
  refreshUserScriptInventory: () => Promise<SettingsResult | null>;
  reloadUserScripts: () => Promise<void>;
  installMarketScript: (id: string) => Promise<void>;
  setUserScriptsEnabled: (enabled: boolean) => Promise<void>;
  setUserScriptsSkipNextStart: (skip: boolean) => Promise<void>;
  setUserScriptEnabled: (key: string, enabled: boolean) => Promise<void>;
  setExtensionConfig: (key: string, values: Record<string, unknown>, options?: { silent?: boolean; merge?: boolean }) => Promise<boolean>;
  /** 拓展面板里的 codexPlusManager.navigate(target)：跳得过去返回 true。 */
  navigateFromExtension: (target: string) => boolean;
  showExtensionNotice: (title: string, message: string) => void;
  deleteUserScript: (key: string) => Promise<void>;
  refreshLocalSessions: (silent?: boolean, offset?: number, filter?: LocalSessionFilter) => Promise<LocalSessionsResult | null>;
  // 返回是否真正执行（用户取消时为 false），调用方据此决定是否清空选择。
  openExternalUrl: (url: string) => Promise<void>;
  /** 「Codex 插件」页本机配置：直接改 live config.toml 的 [plugins.*]。tomlBody 为 null 表示删除。 */
  applyContextEntry: (kind: "plugin", id: string, tomlBody: string | null) => Promise<boolean>;
  refreshLogs: () => Promise<void>;
  clearLogs: () => Promise<void>;
  refreshDiagnostics: () => Promise<void>;
  showMessage: (title: string, message: string, status?: Status) => Promise<void>;
  copyLogs: () => Promise<void>;
  copyDiagnostics: () => Promise<void>;
  goLogs: () => Promise<void>;
  setWatcherEnabled: (enabled: boolean) => Promise<void>;
  setWatcherStartMinimized: (minimized: boolean) => Promise<void>;
  setWatcherStartCodex: (startCodex: boolean) => Promise<void>;
  setWatcherStartCodexOnOpen: (enabled: boolean) => Promise<void>;
  setAutoTakeover: (enabled: boolean) => Promise<void>;
  refreshAutoTakeover: () => Promise<void>;
  takeOverNow: () => Promise<void>;
  pauseAutoTakeover: () => Promise<void>;
  toggleTheme: () => void;
  setThemePreference: (preference: ThemePreference) => void;
  checkHealth: () => Promise<void>;
};

/**
 * 右下角的提示卡：左侧状态色条 + 图标，按成功 / 警告 / 失败 / 信息分色。
 * 鼠标停在卡片上时暂停倒计时；失败提示停留更久，并可一键复制详情。
 */
export type NoticeAction = { label: string; run: () => void };
export type NoticeState = { title: string; message: string; status?: Status; action?: NoticeAction };

