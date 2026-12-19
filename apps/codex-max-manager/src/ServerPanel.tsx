// 「服务器」页：只读查看 Codex 里保存的 SSH 主机状态，按主机同步 Skill。
import { invoke } from "@tauri-apps/api/core";
import { ArrowLeft, Copy, Eye, EyeOff, RefreshCw, Server, Trash2, Upload } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { appConfirm } from "./app-dialog";
import { Button } from "./components/ui/button";
import { TopbarActions } from "./TopbarActions";
import { CxBadge, CxBanner, CxCard, CxEmpty, CxLoading, CxRow, CxSection, CxStats } from "./cx-layout";
import { Switch } from "./shared-ui";
import { t, tf } from "./i18n";
import "./ToolPages.css";

type CommandResult<T> = { status: string; message: string } & T;

type GpuStat = { utilPercent: number; memoryUsedMib: number; memoryTotalMib: number };
type RemoteStats = {
  gpus: GpuStat[];
  memoryUsedKb: number | null;
  memoryTotalKb: number | null;
  diskUsedKb: number | null;
  diskTotalKb: number | null;
};
type ServerHost = {
  hostId: string;
  alias: string;
  displayName: string;
  source: string;
  sshCommand: string;
  hidden: boolean;
  /** online / offline / needPassword / missingConfig */
  status: string;
  stats: RemoteStats | null;
  error: string;
};

type SkillRow = {
  name: string;
  /** missing / same / different */
  status: string;
  localHash: string;
  remoteHash: string | null;
};
type Comparison = { skills: SkillRow[]; remoteOnly: string[] };
type PushResult = { name: string; ok: boolean; message: string };
type RemovalItem = { label: string; path: string; pending: boolean };
type RemovalPlan = { hostId: string; alias: string; displayName: string; items: RemovalItem[] };
type RemovalResult = { hostId: string; displayName: string; ok: boolean; message: string; removed: string[] };
type SkillFilter = "all" | "missing" | "different" | "same" | "remoteOnly";

function bytes(value: number) {
  const units = ["B", "KiB", "MiB", "GiB", "TiB"];
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) { value /= 1024; unit += 1; }
  return `${value.toFixed(unit ? 1 : 0)} ${units[unit]}`;
}

function fromKb(value: number | null) {
  return value === null ? "—" : bytes(value * 1024);
}

function usage(used: number | null, total: number | null) {
  if (used === null || total === null) return "—";
  return `${fromKb(used)} / ${fromKb(total)}`;
}

function statusLabel(status: string) {
  if (status === "missingConfig") return t("缺少配置");
  if (status === "online") return t("在线");
  if (status === "needPassword") return t("需要密码");
  return t("离线");
}

function statusTone(status: string): "ok" | "warn" | "neutral" {
  if (status === "online") return "ok";
  if (status === "needPassword" || status === "missingConfig") return "warn";
  return "neutral";
}

function statsLine(stats: RemoteStats | null) {
  if (!stats) return "—";
  const gpu = stats.gpus.length
    ? stats.gpus.map((item, index) => `GPU ${index} ${item.utilPercent}% · ${bytes(item.memoryUsedMib * 1024 * 1024)} / ${bytes(item.memoryTotalMib * 1024 * 1024)}`).join("　")
    : t("无 GPU");
  return `${gpu}　·　${tf("内存 {0}", [usage(stats.memoryUsedKb, stats.memoryTotalKb)])}　·　${tf("磁盘 {0}", [usage(stats.diskUsedKb, stats.diskTotalKb)])}`;
}

function skillLabel(status: string) {
  if (status === "missing") return t("缺少");
  if (status === "different") return t("不同");
  if (status === "remoteOnly") return t("仅服务器有");
  return t("相同");
}

function skillTone(status: string): "ok" | "warn" | "neutral" {
  if (status === "same") return "ok";
  if (status === "different") return "warn";
  return "neutral";
}

export function ServerPanel() {
  const [hosts, setHosts] = useState<ServerHost[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [showHidden, setShowHidden] = useState(false);
  const [copied, setCopied] = useState<string | null>(null);
  const [syncHost, setSyncHost] = useState<ServerHost | null>(null);
  const [selectedHosts, setSelectedHosts] = useState<string[]>([]);
  const [removing, setRemoving] = useState(false);
  const [removalNotice, setRemovalNotice] = useState<{ ok: boolean; message: string; results: RemovalResult[] } | null>(null);
  const inFlight = useRef(false);
  const mounted = useRef(true);

  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  async function load() {
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    setError("");
    try {
      const response = await invoke<CommandResult<{ hosts?: ServerHost[] }>>("load_server_panel");
      if (response.status !== "ok") throw new Error(t(response.message));
      if (mounted.current) setHosts(response.hosts ?? []);
    } catch (cause) {
      if (mounted.current) setError(String(cause));
    } finally {
      inFlight.current = false;
      if (mounted.current) setBusy(false);
    }
  }

  // 只在页面打开时查询一次；之后只有点「刷新」才再连服务器，没有后台轮询。
  useEffect(() => {
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function toggleHidden(host: ServerHost) {
    const hidden = !host.hidden;
    try {
      const response = await invoke<CommandResult<Record<string, never>>>("set_server_hidden", { hostId: host.hostId, hidden });
      if (response.status !== "ok") throw new Error(t(response.message));
      if (mounted.current) setHosts((current) => current?.map((item) => item.hostId === host.hostId ? { ...item, hidden } : item) ?? current);
    } catch (cause) {
      if (mounted.current) setError(String(cause));
    }
  }

  function copyCommand(host: ServerHost) {
    void navigator.clipboard?.writeText(host.sshCommand).then(() => {
      if (!mounted.current) return;
      setCopied(host.hostId);
      window.setTimeout(() => { if (mounted.current) setCopied((current) => current === host.hostId ? null : current); }, 1500);
    }).catch(() => undefined);
  }

  async function removeHosts(hostIds: string[]) {
    if (removing || hostIds.length === 0) return;
    setError("");
    try {
      const preview = await invoke<CommandResult<{ hosts?: RemovalPlan[]; codexRunning?: boolean }>>("preview_server_removal", { hostIds });
      if (preview.status !== "ok") throw new Error(t(preview.message));
      const plans = preview.hosts ?? [];
      if (plans.length !== hostIds.length || plans.some((plan, i) => plan.hostId !== hostIds[i])) {
        throw new Error(t("清理清单不完整，请重试"));
      }
      const detail = plans.map((plan) => {
        const heading = `「${plan.displayName || plan.alias || plan.hostId}」${plan.alias && plan.alias !== plan.displayName ? `（${plan.alias}）` : ""}`;
        return [heading, ...plan.items.map((item) => `  · ${item.label}：${item.path}`)].join("\n");
      }).join("\n\n");
      const pending = plans.some((plan) => plan.items.some((item) => item.pending));
      const accepted = await appConfirm(tf(
        "清除 {0} 台服务器的连接记录及对应的 SSH 配置，保留密钥、项目和会话。\n\n{1}{2}",
        [plans.length, detail, pending ? "\n\n" + t("请完全退出 Codex，下次通过 codex-max 启动时清除连接记录。") : ""],
      ), { title: t("确认删除服务器"), confirmText: t("删除"), danger: true });
      if (!accepted) return;
      setRemoving(true);
      const response = await invoke<CommandResult<{ results?: RemovalResult[] }>>("delete_servers", { hostIds, confirmedPlans: plans });
      if (mounted.current) {
        setRemovalNotice({ ok: response.status === "ok", message: t(response.message), results: response.results ?? [] });
        setSelectedHosts((current) => current.filter((id) => !hostIds.includes(id)));
      }
      await load();
    } catch (cause) {
      if (mounted.current) setError(String(cause));
    } finally {
      if (mounted.current) setRemoving(false);
    }
  }

  if (syncHost) {
    return <SkillSyncPanel host={syncHost} onBack={() => setSyncHost(null)} />;
  }

  const all = hosts ?? [];
  const hiddenCount = all.filter((host) => host.hidden).length;
  const shown = all.filter((host) => showHidden || !host.hidden);
  const count = (status: string) => all.filter((host) => host.status === status).length;
  const offlineHosts = shown.filter((host) => host.status === "offline");

  return (
    <div className="tp-page cx-page" aria-busy={busy || removing}>
      <TopbarActions>
        <button
          className="cx-secondary"
          disabled={removing || offlineHosts.length === 0}
          onClick={() => setSelectedHosts((current) => [...new Set([...current, ...offlineHosts.map((host) => host.hostId)])])}
          type="button"
        >
          {t("选中所有离线的")}
        </button>
        <button className="cx-secondary" disabled={removing || selectedHosts.length === 0} onClick={() => void removeHosts(selectedHosts)} type="button">
          <Trash2 />{removing ? t("正在删除…") : tf("删除所选（{0}）", [selectedHosts.length])}
        </button>
        <button className="cx-secondary" disabled={busy} onClick={() => void load()} type="button">
          <RefreshCw className={busy ? "animate-spin" : ""} />
          {busy ? t("正在查询…") : t("刷新")}
        </button>
      </TopbarActions>

      <CxStats items={[
        { label: t("主机"), value: all.length || "—", hint: hiddenCount ? tf("已隐藏 {0} 台", [hiddenCount]) : undefined },
        { label: t("在线"), value: count("online"), tone: "ok" },
        { label: t("离线"), value: count("offline") },
        { label: t("缺少配置"), value: count("missingConfig") },
        { label: t("需要密码"), value: count("needPassword"), tone: count("needPassword") ? "warn" : undefined },
      ]} />

      {error ? <div role="alert"><CxBanner title={error} tone="warn" /></div> : null}
      {removalNotice ? (
        <CxBanner
          detail={removalNotice.results.map((result) => `${result.displayName}：${result.message}`).join("\n") || undefined}
          title={removalNotice.message}
          tone={removalNotice.ok ? "ok" : "warn"}
        />
      ) : null}

      <CxSection
        aside={<>
          <span>{t("显示已隐藏")}</span>
          <Switch label={t("显示已隐藏")} on={showHidden} onToggle={() => setShowHidden((value) => !value)} />
        </>}
        count={shown.length}
        title={t("SSH 主机")}
      >
        <CxCard>
          {!hosts ? <CxLoading label={busy ? t("正在查询服务器状态…") : t("读取中…")} rows={6} /> : null}
          {hosts && shown.length === 0 ? <CxEmpty title={showHidden ? t("没有找到 SSH 主机") : t("没有可显示的主机")} detail={hiddenCount && !showHidden ? tf("有 {0} 台已隐藏，打开「显示已隐藏」查看。", [hiddenCount]) : t("先在 Codex 里添加远程 SSH 连接。")} /> : null}
          {hosts ? shown.map((host) => (
            <CxRow
              badges={<>
                <CxBadge tone={statusTone(host.status)}>{statusLabel(host.status)}</CxBadge>
                {host.hidden ? <CxBadge>{t("已隐藏")}</CxBadge> : null}
              </>}
              detail={host.status === "online" ? statsLine(host.stats) : (host.error || statusLabel(host.status))}
              icon={<Server />}
              key={host.hostId}
              title={host.displayName || host.alias || host.hostId}
              tooltip={host.sshCommand}
            >
              <input
                aria-label={tf("选择 {0}", [host.displayName || host.alias || host.hostId])}
                checked={selectedHosts.includes(host.hostId)}
                className="tp-check"
                disabled={removing}
                onChange={(event) => {
                  const checked = event.currentTarget.checked;
                  setSelectedHosts((current) => checked
                    ? [...new Set([...current, host.hostId])]
                    : current.filter((id) => id !== host.hostId));
                }}
                type="checkbox"
              />
              <Button aria-label={tf("复制 {0} 的 ssh 命令", [host.displayName || host.alias])} onClick={() => copyCommand(host)} size="sm" title={host.sshCommand} variant="ghost">
                <Copy />{copied === host.hostId ? t("已复制") : t("复制")}
              </Button>
              <Button onClick={() => void toggleHidden(host)} size="sm" variant="ghost">
                {host.hidden ? <Eye /> : <EyeOff />}{host.hidden ? t("显示") : t("隐藏")}
              </Button>
              <Button disabled={host.status === "missingConfig"} onClick={() => setSyncHost(host)} size="sm" variant="ghost">
                <Upload />{t("同步 Skill")}
              </Button>
              <Button aria-label={tf("删除 {0}", [host.displayName || host.alias || host.hostId])} disabled={removing} onClick={() => void removeHosts([host.hostId])} size="sm" variant="ghost">
                <Trash2 />{t("删除")}
              </Button>
            </CxRow>
          )) : null}
        </CxCard>
      </CxSection>
      <p className="tp-foot">{t("清单包含 Codex 记录和本机 SSH 配置。缺少配置的主机跳过探测。清除前会备份到废纸篓。")}</p>
    </div>
  );
}

function SkillSyncPanel({ host, onBack }: { host: ServerHost; onBack: () => void }) {
  const [comparison, setComparison] = useState<Comparison | null>(null);
  const [compareBusy, setCompareBusy] = useState(false);
  const [pushBusy, setPushBusy] = useState(false);
  const [error, setError] = useState("");
  const [selected, setSelected] = useState<string[]>([]);
  const [filter, setFilter] = useState<SkillFilter>("all");
  const [notice, setNotice] = useState<{ ok: boolean; message: string; results: PushResult[] } | null>(null);
  const inFlight = useRef(false);
  const mounted = useRef(true);

  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  async function compare() {
    if (inFlight.current) return;
    inFlight.current = true;
    setCompareBusy(true);
    setError("");
    try {
      const response = await invoke<CommandResult<Comparison>>("compare_server_skills", { hostId: host.hostId });
      if (response.status !== "ok") throw new Error(t(response.message));
      if (mounted.current) {
        setComparison({ skills: response.skills ?? [], remoteOnly: response.remoteOnly ?? [] });
      }
    } catch (cause) {
      if (mounted.current) setError(String(cause));
    } finally {
      inFlight.current = false;
      if (mounted.current) setCompareBusy(false);
    }
  }

  useEffect(() => {
    void compare();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [host.hostId]);

  const localRows = comparison?.skills ?? [];
  const rows: SkillRow[] = [
    ...localRows,
    ...(comparison?.remoteOnly ?? []).map((name) => ({ name, status: "remoteOnly", localHash: "", remoteHash: null })),
  ];
  const filteredRows = filter === "all" ? rows : rows.filter((row) => row.status === filter);
  const selectable = localRows.filter((row) => row.status !== "same");
  const missing = localRows.filter((row) => row.status === "missing");
  const count = (status: string) => rows.filter((row) => row.status === status).length;

  async function push() {
    if (pushBusy || selected.length === 0) return;
    const names = selected.filter((name) => selectable.some((row) => row.name === name));
    if (names.length === 0) return;
    setError("");
    const accepted = await appConfirm(tf(
      "将把 {0} 个 Skill 推送到「{1}」，覆盖服务器上同名的 Skill 目录。\n\n未选中的 Skill 不会被改动。",
      [names.length, host.displayName || host.alias],
    ), { title: t("确认同步 Skill"), confirmText: t("推送") });
    if (!accepted) return;
    setPushBusy(true);
    try {
      const response = await invoke<CommandResult<{ results?: PushResult[] }>>("sync_server_skills", { hostId: host.hostId, names });
      if (mounted.current) {
        setNotice({
          ok: response.status === "ok",
          message: t(response.message),
          results: response.results ?? [],
        });
        if (response.status === "ok") setSelected([]);
      }
      if (response.status === "ok") await compare();
    } catch (cause) {
      if (mounted.current) setError(String(cause));
    } finally {
      if (mounted.current) setPushBusy(false);
    }
  }

  return (
    <div className="tp-page cx-page" aria-busy={compareBusy || pushBusy}>
      <TopbarActions>
        <button className="cx-secondary" onClick={onBack} type="button">
          <ArrowLeft />{t("返回服务器")}
        </button>
        <button className="cx-secondary" disabled={compareBusy || pushBusy} onClick={() => void compare()} type="button">
          <RefreshCw className={compareBusy ? "animate-spin" : ""} />
          {t("重新比对")}
        </button>
        <button className="cx-primary" disabled={pushBusy || selected.length === 0} onClick={() => void push()} type="button">
          <Upload />{pushBusy ? t("正在推送…") : t("推送所选")}
        </button>
      </TopbarActions>

      <CxStats items={[
        { label: t("本机 Skill"), value: comparison ? localRows.length : "—" },
        { label: t("仅服务器有"), value: comparison ? count("remoteOnly") : "—" },
        { label: t("缺少"), value: comparison ? missing.length : "—", tone: missing.length ? "warn" : undefined },
        { label: t("不同"), value: comparison ? count("different") : "—" },
        { label: t("已选择"), value: selected.length },
      ]} />

      {error ? <div role="alert"><CxBanner title={error} tone="warn" /></div> : null}
      {notice ? (
        <CxBanner
          detail={notice.results.filter((result) => !result.ok).map((result) => `${result.name}：${result.message}`).join("\n") || undefined}
          title={notice.message}
          tone={notice.ok ? "ok" : "warn"}
        />
      ) : null}

      <CxSection
        aside={<>
          <span>{t("同步到")} {host.displayName || host.alias}</span>
          <label className="tp-filter">
            <span>{t("筛选")}</span>
            <select
              aria-label={t("筛选 Skill")}
              className="tp-select"
              onChange={(event) => setFilter(event.currentTarget.value as SkillFilter)}
              value={filter}
            >
              <option value="all">{tf("全部（{0}）", [rows.length])}</option>
              <option value="missing">{tf("缺少（{0}）", [count("missing")])}</option>
              <option value="different">{tf("不同（{0}）", [count("different")])}</option>
              <option value="same">{tf("相同（{0}）", [count("same")])}</option>
              <option value="remoteOnly">{tf("仅服务器有（{0}）", [count("remoteOnly")])}</option>
            </select>
          </label>
          <button className="cx-secondary" disabled={compareBusy || pushBusy || missing.length === 0} onClick={() => setSelected(missing.map((row) => row.name))} type="button">
            {t("选中所有缺少的")}
          </button>
        </>}
        count={filteredRows.length}
        title={t("Skill")}
      >
        <CxCard>
          {!comparison ? <CxLoading label={compareBusy ? t("正在比对 Skill…") : t("读取中…")} rows={6} /> : null}
          {comparison && rows.length === 0 ? <CxEmpty title={t("本机没有可同步的 Skill")} detail={t("~/.codex/skills 里除 .system 外没有内容。")} /> : null}
          {comparison && rows.length > 0 && filteredRows.length === 0 ? <CxEmpty title={t("没有符合筛选的 Skill")} detail={t("换一个筛选条件。")} /> : null}
          {comparison ? filteredRows.map((row) => (
            <CxRow
              badges={<CxBadge tone={skillTone(row.status)}>{skillLabel(row.status)}</CxBadge>}
              detail={row.status === "missing" ? t("服务器上没有这个 Skill") : row.status === "same" ? t("内容一致，无需推送") : row.status === "remoteOnly" ? t("只存在于服务器上，不会被改动") : t("服务器上已有同名 Skill，内容不同")}
              key={row.name}
              muted={row.status === "same" || row.status === "remoteOnly"}
              title={row.name}
            >
              {row.status === "remoteOnly" ? null : (
                <input
                  aria-label={tf("选择 {0}", [row.name])}
                  checked={selected.includes(row.name)}
                  className="tp-check"
                  disabled={row.status === "same" || pushBusy}
                  onChange={(event) => {
                    const checked = event.currentTarget.checked;
                    setSelected((current) => checked
                      ? [...new Set([...current, row.name])]
                      : current.filter((name) => name !== row.name));
                  }}
                  type="checkbox"
                />
              )}
            </CxRow>
          )) : null}
        </CxCard>
      </CxSection>

      {notice && notice.results.length > 0 ? (
        <details className="tp-details" open={!notice.ok}>
          <summary>{t("每个 Skill 的结果")}</summary>
          <ul>{notice.results.map((result) => <li key={result.name}>{result.name}：{result.ok ? t("已推送") : result.message}</li>)}</ul>
        </details>
      ) : null}
      <p className="tp-foot">{t("只替换勾选的 Skill 目录；服务器上未勾选的内容不会被删除。远端目录是 ${CODEX_HOME:-$HOME/.codex}/skills。")}</p>
    </div>
  );
}
