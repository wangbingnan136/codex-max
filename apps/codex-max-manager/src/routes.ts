// 管理器的路由表：页面 id、侧栏分组、按模式过滤、页面标题与说明。
import {
  GitBranch,
  LifeBuoy,
  House,
  FileCode2,
  Smartphone,
  ScanLine,
  Server,
  Settings,
  Store,
  Trash2,
  AppWindow,
  type LucideIcon,
} from "lucide-react";
import { agentTabGroups, agentTarget } from "./page-groups";
import type { RouteAlias } from "./route-aliases";
import { t } from "@/i18n";

/** 左侧 Agent 切换栏的工具标识。后端 `list_tools` 返回同名字符串。 */
export type ToolId = string;

export type Route = "home" | "weixin" | "enhance" | "userScripts" | "pluginMarket" | "agentCache" | "agentCollaboration" | "servers" | "remoteControl" | "settings" | "agentSettings" | "extension";
/** 进来的路由可以是旧 id（见 route-aliases.ts），由 `navigate` 换成现在的页面。 */
export type RouteTarget = Route | RouteAlias;
export const isKnownRoute = (target: string): target is Route => routes.some((item) => item.id === target);

/**
 * 导航项归属。
 *
 * - `"codex"`：这一页只属于 Codex。
 * - `tools`：共享页面的可见 Agent；保留 `tool` 供原有顶栏行为使用。
 * - 不写 `tool` / `tools`：与工具无关的应用级页面（设置、关于），任何工具下都显示。
 *
 */
export const routes: Array<{ id: Route; label: string; icon: LucideIcon; tool?: string; tools?: readonly string[] }> = [
  // 首页：整个程序的落脚页，放 Codex 的运行状态与快捷入口。
  { id: "home", get label() { return t("首页"); }, icon: House },
  { id: "weixin", get label() { return t("微信连接"); }, icon: ScanLine, tool: "codex" },
  // 启动急救：增强总开关、本地拓展总开关、下次启动跳过拓展都在这一页。
  { id: "enhance", get label() { return t("启动急救"); }, icon: LifeBuoy, tool: "codex" },
  // Codex 的「万物皆拓展」：codex-max 拓展，在 Codex 的页签里。
  { id: "userScripts", get label() { return t("万物皆拓展"); }, icon: FileCode2, tool: "codex" },
  // Codex 官方插件目录（和 codex-max 自己的「万物皆拓展」是两回事）。
  { id: "pluginMarket", get label() { return t("Codex 插件"); }, icon: Store, tool: "codex" },
  // 缓存清理覆盖多个 AI 应用，属于应用级页面，在各工具下均可访问。
  { id: "agentCache", get label() { return t("AI Agent 缓存清理"); }, icon: Trash2 },
  // 跨客户端协作属于应用级能力，各工具下共用同一组任务。
  { id: "agentCollaboration", get label() { return t("Agent 协作"); }, icon: GitBranch },
  // 服务器面板：只读查看 Codex 保存的 SSH 主机状态，并把本机 Skill 同步过去。
  { id: "servers", get label() { return t("服务器"); }, icon: Server },
  // 远程控制：在浏览器或手机上操控 Codex 的会话。和「微信连接」同是「在手机上用 Codex」，挂在侧栏 Codex 下面、紧跟微信连接。
  { id: "remoteControl", get label() { return t("远程控制"); }, icon: Smartphone, tool: "codex" },
  // 和侧栏底部齿轮同名；页面标题按选中的分类显示（通用、配置文件…）。
  { id: "settings", get label() { return t("设置"); }, icon: Settings },
  // Agent 专属设置：目前只有 Codex 有专属选项（启动参数等）。
  { id: "agentSettings", get label() { return t("Codex 设置"); }, icon: Settings, tool: "codex" },
  // 拓展贡献的管理器页面（codexpp.json 的 manager.nav）：侧栏入口按拓展列出，这里只是它们共用的路由。
  { id: "extension", get label() { return t("拓展页面"); }, icon: AppWindow },
];

/**
 * Agent 的页面分组：侧栏只列 Agent，点开后它的全部页面都在内容区顶部的页签里，分组之间用细线隔开。
 * 每个页面仍按 `routes` 里的 `tool` 归属过滤；只有一个页面的 Agent 不显示页签。
 */
export const navigationSections: Array<{ id: string; routes: Route[] }> = [
  // Codex 的启动 / 重启并挂载在侧栏 Codex 行的播放键上；供应商由外部工具管理，codex-max 不再配置。
  { id: "enhance", routes: ["userScripts", "pluginMarket", "weixin", "remoteControl", "enhance"] },
  // Codex 设置（含安装维护）在齿轮的设置模式里，不再占 Agent 的页签。
];
export const routeTool = (routeId: Route) => routes.find((candidate) => candidate.id === routeId)?.tool;
/** 某个 Agent 能看到的全部页面，按页签顺序。 */
export const agentRoutes = (toolId: ToolId) => agentTabGroups(navigationSections, routeTool, toolId).flatMap((entry) => entry.routes);
/** 每个 Agent 上次打开的页面：在侧栏点 Agent 时回到那里。 */
export const lastAgentRoute = new Map<string, Route>();

/**
 * 与具体 Agent 无关的应用级页面：工具、关于、整体设置。打开它们时侧栏里没有 Agent 处于选中态。
 */
export const globalNavigationRoutes: Route[] = ["home", "extension", "agentCollaboration", "agentCache", "servers", "settings"];
/** 每个 Agent 在侧栏里的落脚页：点 Agent 名字先到这里。 */
export const agentHomeRoute: Record<string, Route> = {
  codex: "userScripts",
};
/** 管理器里只剩 Codex：设置里还存着旧版的 Claude Code / Claude Desktop / Grok 时回到 Codex。 */
export const visibleActiveTool = (_toolId: string | null | undefined) => "codex";
export const agentEntryRoute = (toolId: ToolId) => agentTarget(agentRoutes(toolId), lastAgentRoute.get(toolId), agentHomeRoute[toolId] ?? "userScripts");

/** 进入设置模式的路由：侧栏切成设置目录。 */
export const settingsModeRoutes = new Set<Route>(["settings", "agentSettings", "agentCache", "agentCollaboration", "servers"]);
export function routeTitle(route: Route) {
  return routes.find((item) => item.id === route)?.label ?? t("首页");
}

/** 页面副标题。 */
export function routeSubtitle(route: Route) {
  const subtitles: Record<Route, string> = {
    home: t("Codex 的运行状态与快捷入口"),
    weixin: t("通过个人微信连接本机 Codex 会话"),
    enhance: t("Codex 打不开或显示异常时用：增强总开关与本地拓展"),
    userScripts: t("codex-max 拓展：内置和自己做的拓展"),
    pluginMarket: t("Codex 官方插件目录：检索插件，按需下载并安装到 Codex"),
    agentCache: t("扫描 Codex、Claude 与 codex-max 的已知缓存目录，由你选择清理项目。"),
    agentCollaboration: t("连接 Codex、DeepSeek Harness、Claude Code 与 Google Antigravity，派发任务并查看结果。"),
    servers: t("查看 Codex 里的 SSH 服务器状态，并把本机 Skill 同步过去。"),
    remoteControl: t("在浏览器里查看和操控 Codex 桌面的会话：发消息、停止、审批命令、回答提问"),
    settings: t("主题、配置文件、版本更新与日志诊断，不随 Agent 变化"),
    agentSettings: t("当前 Agent 的专属设置"),
    extension: t("由拓展提供的页面"),
  };
  return subtitles[route];
}
