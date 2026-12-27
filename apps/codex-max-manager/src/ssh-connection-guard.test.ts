import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const source = readFileSync(new URL("../../../assets/inject/renderer-inject/83-connection-directory.js", import.meta.url), "utf8");
const A = "remote-ssh-discovered:alpha";
const B = "remote-ssh-codex-managed:beta";
const flush = () => new Promise<void>((resolve) => setImmediate(resolve));
const host = (id: string, autoConnect = true) => ({ hostId: id, displayName: id, autoConnect });

function sshFormFixture(
  parseCommand: (raw: string) => Promise<any>,
  upsert = (_: any): any => ({ status: "failed", message: "测试停在提交边界" }),
) {
  const wb = readFileSync(new URL("../../../assets/inject/renderer-inject/46-remote-connections-page.js", import.meta.url), "utf8");
  const saved: any[] = [];
  const added: unknown[] = [];
  const ctx = new Function("document", "escapeHtml", "codexHostServices", "postJson", `${wb}
    return { state: codexPlusSshState, open: codexPlusSshOpenUpsertModal,
      input: handleCodexPlusRemoteConnectionsInput, submit: codexPlusSshSubmitUpsert,
      render: renderCodexPlusSshModal, close: closeCodexPlusRemoteConnectionsModal };
  `)(
    { querySelectorAll: () => [] }, String,
    async () => ({ sshConnections: { add: (value: unknown) => added.push(value) } }),
    async (path: string, payload: any) => {
      assert.equal(path, "/servers");
      if (payload.action === "parseCommand") {
        assert.deepEqual(Object.keys(payload).sort(), ["action", "raw"]);
        return parseCommand(payload.raw);
      }
      assert.equal(payload.action, "upsert");
      saved.push(payload);
      return upsert(payload);
    },
  );
  ctx.open(null);
  const input = (value: string, field = "raw", checked = false) => ctx.input({ value, checked, getAttribute: () => field });
  return { ...ctx, saved, input, added };
}

test("新增和编辑都能输入 SSH 密码，密码不进入 HTML、快速解析或下次编辑", async () => {
  const parsed = { alias: "alpha", hostname: "alpha.example", user: "u", port: 2222, identity: "" };
  const f = sshFormFixture(async () => ({ status: "ok", parsed }));
  const secret = "  demo<&' 密码  ";
  for (const host of [null, parsed]) {
    f.open(host);
    assert.match(f.render(), /<input type="password"[^>]*data-codex-ssh-form-field="password"/);
    assert.equal(f.state.modal.password, "");
    f.input("ssh -p 2222 u@alpha.example");
    f.input(secret, "password");
    await flush();
    assert.ok(!f.render().includes(secret));
    await f.submit();
    assert.equal(f.saved.at(-1).password, secret);
    assert.equal(f.saved.at(-1).installKey, false);
    assert.equal(f.state.modal.password, "");
    f.input(secret, "password");
    const old = f.state.modal;
    f.close();
    assert.equal(old.password, "");
    assert.equal(f.state.modal, null);
  }
});

test("只有主动勾选才用密码配置公钥，改目标后清除已填密码和指纹确认", async () => {
  const f = sshFormFixture(async () => ({}));
  f.open({alias:"alpha", hostname:"alpha.example"});
  f.input("first", "password");
  f.state.modal.trustFingerprint = "SHA256:old";
  f.input("beta.example", "hostname");
  assert.equal(f.state.modal.password, "");
  assert.ok(!f.state.modal.trustFingerprint);
  f.input("second", "password");
  f.input("", "installKey", true);
  await f.submit();
  assert.equal(f.saved[0].installKey, true);
  assert.equal(f.saved[0].password, "second");
});

test("切换目标不沿用添加公钥的授权，编辑未指定用户的主机不擅自改用 root", async () => {
  const f = sshFormFixture(async () => ({}));
  f.open({ alias: "alpha", hostname: "alpha.example", user: "" });
  assert.equal(f.state.modal.user, "");
  for (const [field, value] of [["hostname", "beta.example"], ["port", "2222"], ["user", "bob"]]) {
    f.input("", "installKey", true);
    f.input(value, field);
    assert.equal(f.state.modal.installKey, false);
  }
});

test("换密钥后需重新勾选添加公钥，指纹提示列出用户名与非标准端口", async () => {
  const f = sshFormFixture(async () => ({}), () => ({ status: "confirmHost", fingerprint: "SHA256:fixture" }));
  f.open({ alias: "alpha", hostname: "alpha.example", user: "u", port: 2222 });
  f.input("one time", "password");
  f.input("", "installKey", true);
  await f.submit();
  assert.match(f.render(), /首次连接 u@alpha\.example:2222/);
  f.input("~/.ssh/other", "identity");
  assert.equal(f.state.modal.installKey, false);
  assert.equal(f.state.modal.trustFingerprint, "SHA256:fixture");
  f.input("new", "alias");
  assert.equal(f.state.modal.password, "");
  assert.equal(f.state.modal.trustFingerprint, "");
});

test("确认指纹后才继续登录，单次密码验证通过不触发自动重连", async () => {
  const parsed = { alias: "alpha", hostname: "alpha.example", user: "u", port: 2222, identity: "" };
  for (const installKey of [false, true]) {
    const f = sshFormFixture(async () => ({ status: "ok", parsed }), (request) => {
      if (!request.trustFingerprint) return { status: "confirmHost", fingerprint: "SHA256:fixture" };
      return { status: "ok", host: { ...parsed, hostId: A, status: "online" } };
    });
    f.input("ssh -p 2222 u@alpha.example");
    f.input("one time", "password");
    f.input("", "installKey", installKey);
    await f.submit();
    assert.match(f.render(), /信任此指纹并保存/);
    assert.equal(f.saved.length, 1);
    assert.equal(f.added.length, 0);
    await f.submit();
    await flush();
    assert.equal(f.saved[1].trustFingerprint, "SHA256:fixture");
    assert.equal(f.saved[1].password, "one time");
    assert.equal(f.state.modal, null);
    assert.ok(!JSON.stringify(f.state.hosts).includes("one time"));
    assert.equal(f.added.length, installKey ? 1 : 0);
  }
});

test("勾选公钥后缺少密码不能误提交，关闭后迟到的指纹不能恢复密码", async () => {
  let complete!: (value: unknown) => void;
  const f = sshFormFixture(async () => ({}), () => new Promise(resolve => { complete = resolve; }));
  f.open({ alias: "alpha", hostname: "alpha.example" });
  f.input("", "installKey", true);
  await f.submit();
  assert.equal(f.saved.length, 0);
  assert.match(f.state.modal.error, /登录密码/);
  f.input("one time", "password");
  const pending = f.submit();
  f.close();
  f.open(null);
  complete({ status: "confirmHost", fingerprint: "SHA256:old" });
  await pending;
  assert.equal(f.state.modal.password, "");
  assert.equal(f.state.modal.trustFingerprint, "");
});

test("粘贴 SSH 命令后立即保存，提交后端解析出的账号、端口和密钥", async () => {
  const command = "ssh -i~/key -lubuntu -o Port=2222 demo.example";
  const parsed = { alias: "demo-2222", hostname: "demo.example", user: "ubuntu", port: 2222, identity: "~/key" };
  const f = sshFormFixture(async (raw) => {
    assert.equal(raw, command);
    await flush();
    return { status: "ok", parsed };
  });
  f.input(command);
  await f.submit();
  assert.deepEqual(f.saved, [{ action: "upsert", originalAlias: undefined, ...parsed, testAfterSave: true }]);
});

test("迟到的解析结果不能覆盖新命令和手动修改，解析失败时不能提交旧值", async () => {
  let finish!: (r: any) => void;
  const f = sshFormFixture(async (raw) => {
    if (raw === "old") return new Promise((resolve) => { finish = resolve; });
    if (raw === "bad") return { status: "failed", message: "端口无效" };
    return { status: "ok", parsed: { alias: "new", hostname: "new", user: "u", port: 2022, identity: "" } };
  });
  f.input("old");
  f.input("new");
  f.input("manual", "alias");
  await flush();
  finish({ status: "ok", parsed: { alias: "old", hostname: "old", user: "root", port: 22, identity: "old-key" } });
  await flush();
  assert.equal(f.state.modal.alias, "manual");
  assert.equal(f.state.modal.hostname, "new");
  f.input("bad");
  await f.submit();
  assert.equal(f.saved.length, 0);
  assert.match(f.state.modal.error, /端口无效/);
  f.input("");
  await f.submit();
  assert.equal(f.saved.length, 1);
  assert.equal(f.saved[0].alias, "manual");
});

test("删除服务器采用乐观秒响应：后台尚未返回时即关窗移出，部分失败时仅恢复失败项", async () => {
  const wbSource = readFileSync(new URL("../../../assets/inject/renderer-inject/46-remote-connections-page.js", import.meta.url), "utf8");
  const calls: Array<{ path: string; payload: any }> = [];
  let resolveDelete!: (value: any) => void;
  const doc = { querySelectorAll: () => [], activeElement: null };
  const ctx = new Function("window", "document", "postJson", "showToast", `${wbSource}
    return { state: codexPlusSshState, confirmDelete: codexPlusSshConfirmDelete };
  `)({}, doc, (path: string, payload: any) => {
    calls.push({ path, payload });
    return new Promise((r) => { resolveDelete = r; });
  }, () => {});
  ctx.state.hosts = [
    { hostId: A, alias: "alpha", displayName: "alpha", hidden: true, status: "offline" },
    { hostId: B, alias: "beta", displayName: "beta", hidden: true, status: "offline" },
  ];
  ctx.state.filter = "hidden";
  ctx.state.selectedHostId = A;
  ctx.state.selectedBatchIds = new Set([A, B]);
  ctx.state.modal = { kind: "delete", hostIds: [A, B], loading: false, busy: false, error: "", plans: [{hostId:A}, {hostId:B}], codexRunning: true };

  const pending = ctx.confirmDelete();
  // 后台请求尚未返回前，弹窗和列表条目已立刻更新。
  assert.equal(ctx.state.modal, null);
  assert.deepEqual(ctx.state.hosts, []);
  assert.equal(ctx.state.deletingIds.size, 2);

  // 模拟后台 A 成功、B 失败：只把 B 恢复回列表，不触发慢速全量 list。
  resolveDelete({
    status: "failed",
    message: "部分服务器删除失败。",
    results: [
      { hostId: A, displayName: "alpha", ok: true, message: "已安全移入废纸篓。" },
      { hostId: B, displayName: "beta", ok: false, message: "权限不足" },
    ],
  });
  await pending;

  assert.deepEqual(calls.map((c) => c.payload.action), ["delete"]);
  assert.deepEqual(calls[0].payload.confirmedPlans, [{ hostId: A }, { hostId: B }]);
  assert.deepEqual(ctx.state.hosts.map((h: any) => h.hostId), [B]);
  assert.equal(ctx.state.deletingIds.size, 0);
});

test("切换 SSH 主机重画工作台时保留外层页面和左侧主机列表的滚动位置", () => {
  const wbSource = readFileSync(new URL("../../../assets/inject/renderer-inject/46-remote-connections-page.js", import.meta.url), "utf8");
  const modalBody = { scrollTop: 240, isConnected: true };
  let currentList = { scrollTop: 180, isConnected: true };
  let currentDetail = { scrollTop: 95, isConnected: true };
  const node: any = {
    offsetHeight: 520,
    style: {},
    contains: () => false,
    closest: (sel: string) => (sel === ".codex-plus-modal-body" ? modalBody : null),
    querySelector: (sel: string) => (
      sel === ".codex-plus-ssh-host-list" ? currentList
        : sel === ".codex-plus-ssh-detail" ? currentDetail
          : null
    ),
    set innerHTML(_v: string) {
      // 模拟浏览器替换 innerHTML 后新建子节点导致 scrollTop 归零、外层被钳回顶部。
      currentList = { scrollTop: 0, isConnected: true };
      currentDetail = { scrollTop: 0, isConnected: true };
      modalBody.scrollTop = 0;
    },
  };
  const doc = {
    activeElement: null,
    querySelectorAll: (sel: string) => (sel === "[data-codex-plus-ssh-workbench]" ? [node] : []),
  };
  const ctx = new Function("window", "document", "escapeHtml", "codexPlusBackendSettings", `${wbSource}
    return { state: codexPlusSshState, refresh: refreshCodexPlusRemoteConnectionsView };
  `)({}, doc, (v: string) => String(v ?? ""), {});
  ctx.state.hosts = [{ hostId: A, alias: "alpha", displayName: "alpha", status: "offline", hidden: false, sshCommand: "ssh alpha" }];
  ctx.state.selectedHostId = A;

  ctx.refresh({ resetDetailScroll: true });

  assert.equal(modalBody.scrollTop, 240);
  assert.equal(currentList.scrollTop, 180);
  assert.equal(currentDetail.scrollTop, 0);
});

test("四步体检只展示一个顶部一键修复按钮，点击后按顺序连续修复全部问题并逐项变绿", async () => {
  const wbSource = readFileSync(new URL("../../../assets/inject/renderer-inject/46-remote-connections-page.js", import.meta.url), "utf8");
  const calls: Array<{ path: string; payload: any }> = [];
  const toasts: Array<{ msg: string; err: boolean }> = [];
  const resolvers: Array<(value: any) => void> = [];
  const doc = { querySelectorAll: () => [], activeElement: null };
  const ctx = new Function("window", "document", "escapeHtml", "postJson", "showToast", `${wbSource}
    return {
      state: codexPlusSshState,
      repairAll: codexPlusSshRepairAll,
      renderDiag: renderCodexPlusSshDiagnoseTab,
    };
  `)({}, doc, (v: string) => String(v ?? ""), (path: string, payload: any) => {
    calls.push({ path, payload });
    return new Promise((r) => { resolvers.push(r); });
  }, (msg: string, opts?: { tone?: string }) => {
    toasts.push({ msg, err: opts?.tone === "error" });
  });

  const host = { hostId: A, alias: "tencent-vps", displayName: "tencent-vps", hidden: false, status: "online" };
  ctx.state.hosts = [host];
  const stepSshOk = { id: "ssh", title: "SSH 握手与免密认证", status: "ok", summary: "免密已连通", detail: "Linux" };
  const stepCodexWarn = {
    id: "codex",
    title: "远端 Codex 服务与版本",
    status: "warn",
    summary: "版本不一致",
    detail: "路径：/home/ubuntu/.local/bin/codex",
    fixLabel: "复制对齐版本命令",
    fixCommand: "npm i -g @openai/codex@0.176.0-alpha.10",
    fixAction: "codex_align",
  };
  const stepCodexOk = { id: "codex", title: "远端 Codex 服务与版本", status: "ok", summary: "版本一致", detail: "ok" };
  const stepTunnelErr = {
    id: "tunnel",
    title: "反向代理隧道与模型网关",
    status: "error",
    summary: "远端代理端口 3425 未监听",
    detail: "未监听",
    fixLabel: "复制启动反向隧道命令",
    fixCommand: "ssh -fN -R 127.0.0.1:3425:127.0.0.1:3425 tencent-vps",
    fixAction: "tunnel_restart",
  };
  const stepTunnelOk = { id: "tunnel", title: "反向代理隧道与模型网关", status: "ok", summary: "已就绪", detail: "ok" };
  const stepModelsWarn = {
    id: "models",
    title: "模型目录一致性",
    status: "warn",
    summary: "模型目录存在差异",
    detail: "远端多出 20 个",
    fixLabel: "复制同步模型目录命令",
    fixCommand: "scp ~/.codex/magpie-models.json tencent-vps:~/.codex/magpie-models.json",
    fixAction: "models_sync",
  };
  const stepModelsOk = { id: "models", title: "模型目录一致性", status: "ok", summary: "完全一致", detail: "ok" };

  ctx.state.diagByHost.set(A, {
    loading: false,
    error: "",
    fixingAll: false,
    fixingStep: "",
    stepErrors: {},
    recentlyFixed: new Set(),
    data: {
      hostId: A,
      alias: "tencent-vps",
      latencyMs: 120,
      steps: [stepSshOk, stepCodexWarn, stepTunnelErr, stepModelsWarn],
    },
  });

  const beforeHtml = ctx.renderDiag(host);
  assert.match(beforeHtml, /data-codex-ssh-fix-all=/);
  assert.match(beforeHtml, /一键修复 \(3\)/);
  assert.doesNotMatch(beforeHtml, /data-codex-ssh-fix-action=/);
  assert.match(beforeHtml, /npm i -g @openai\/codex@0\.176\.0-alpha\.10/);
  assert.match(beforeHtml, /scp ~\/\.codex\/magpie-models\.json/);

  const pending = ctx.repairAll(A);
  // 第 1 步先修 codex
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0].payload, { action: "repairStep", hostId: A, stepId: "codex", fixAction: "codex_align" });
  const duringCodexHtml = ctx.renderDiag(host);
  assert.match(duringCodexHtml, /正在按序修复…/);
  assert.match(duringCodexHtml, /data-tone="running"/);

  resolvers.shift()!({
    status: "ok",
    fixed: true,
    message: "已修复「远端 Codex 服务与版本」",
    diagnostics: { hostId: A, alias: "tencent-vps", latencyMs: 100, steps: [stepSshOk, stepCodexOk, stepTunnelErr, stepModelsWarn] },
  });
  await new Promise((r) => setTimeout(r, 0));

  // 自动衔接第 2 步修 tunnel，同时 codex 已经变绿
  assert.equal(calls.length, 2);
  assert.deepEqual(calls[1].payload, { action: "repairStep", hostId: A, stepId: "tunnel", fixAction: "tunnel_restart" });
  assert.match(ctx.renderDiag(host), /codex-plus-ssh-diag-step is-just-fixed" data-tone="ok"/);

  // 模拟 tunnel 失败，但流程仍继续自动修第 3 步 models
  resolvers.shift()!({
    status: "ok",
    fixed: false,
    message: "本机代理端口 3425 未监听",
    diagnostics: null,
  });
  await new Promise((r) => setTimeout(r, 0));

  assert.equal(calls.length, 3);
  assert.deepEqual(calls[2].payload, { action: "repairStep", hostId: A, stepId: "models", fixAction: "models_sync" });
  resolvers.shift()!({
    status: "ok",
    fixed: true,
    message: "已修复「模型目录一致性」",
    diagnostics: { hostId: A, alias: "tencent-vps", latencyMs: 95, steps: [stepSshOk, stepCodexOk, stepTunnelErr, stepModelsOk] },
  });
  await pending;

  const afterHtml = ctx.renderDiag(host);
  assert.match(afterHtml, /本机代理端口 3425 未监听/);
  assert.match(afterHtml, /一键修复/);
  assert.equal(toasts[0]?.err, true);
  assert.match(toasts[0]?.msg || "", /已修复 2 项，另有 1 项未通过/);

  // 全部通过后顶部「一键修复」按钮自动隐藏
  ctx.state.diagByHost.set(A, {
    loading: false,
    error: "",
    fixingAll: false,
    fixingStep: "",
    stepErrors: {},
    recentlyFixed: new Set(["codex", "tunnel", "models"]),
    data: { hostId: A, alias: "tencent-vps", latencyMs: 95, steps: [stepSshOk, stepCodexOk, stepTunnelOk, stepModelsOk] },
  });
  assert.doesNotMatch(ctx.renderDiag(host), /data-codex-ssh-fix-all=/);
});

test("SSH 主机连上且尚无远程项目时自动创建默认远程项目；已有项目或用户手动删过时不重复创建", async () => {
  const { createProvisioner, forgetHosts } = new Function("window", `${source}
    return {
      createProvisioner: createCodexSshRemoteProjectProvisioner,
      forgetHosts: forgetCodexSshAutoProjectHosts,
    };
  `)({});

  const store = new Map<string, string>();
  const storage = {
    getItem: (k: string) => (store.has(k) ? store.get(k)! : null),
    setItem: (k: string, v: string) => { store.set(k, v); },
  };
  let remoteProjects: any[] = [
    { id: "existing-b", hostId: B, remotePath: "/workspace", label: "已有项目B" },
  ];
  const writes: any[][] = [];
  const created: any[] = [];
  let seq = 0;

  const provisioner = createProvisioner({
    readRemoteProjects: async () => ({ value: [...remoteProjects] }),
    writeRemoteProjects: async (next: any[]) => {
      writes.push(next);
      remoteProjects = next;
      return { success: true };
    },
    readHomeDirectory: async (id: string) => (
      id === A ? { homeDirectory: "/home/ubuntu/" } : Promise.reject(new Error("offline"))
    ),
    storage,
    randomId: () => `uuid-${++seq}`,
    onCreated: (entry: any) => created.push(entry),
  });

  // 1. 主机 A 连上但尚无远程项目：读取远端家目录并自动建出一条原生远程项目。
  const entryA = await provisioner.ensure(A, "tencent-vps");
  assert.deepEqual(entryA, {
    id: "uuid-1",
    hostId: A,
    remotePath: "/home/ubuntu",
    label: "tencent-vps",
  });
  assert.equal(writes.length, 1);
  assert.equal(remoteProjects.length, 2);
  assert.equal(remoteProjects[0].hostId, A);
  assert.equal(created.length, 1);

  // 2. 主机 B 已有远程项目：不重复创建。
  assert.equal(await provisioner.ensure(B, "beta"), null);
  assert.equal(writes.length, 1);

  // 3. 用户手动删掉了自动创建的 A 项目：重连时不反复复活。
  remoteProjects = remoteProjects.filter((p) => p.hostId !== A);
  assert.equal(await provisioner.ensure(A, "tencent-vps"), null);
  assert.equal(writes.length, 1);

  // 4. 删除服务器本身后清理记忆，再重连时允许重新自动补建（且家目录取不到时回落 /root）。
  forgetHosts([A], storage);
  const C = "remote-ssh-discovered:new-gpu";
  const entryC = await provisioner.ensure(C, "");
  assert.deepEqual(entryC, {
    id: "uuid-2",
    hostId: C,
    remotePath: "/root",
    label: "new-gpu",
  });
  assert.equal(writes.length, 2);

  // 5. 读取 remote-projects 失败时绝不覆盖已有项目。
  const failProvisioner = createProvisioner({
    readRemoteProjects: async () => { throw new Error("rpc broken"); },
    writeRemoteProjects: async () => { throw new Error("must not write"); },
    storage,
  });
  assert.equal(await failProvisioner.ensure("remote-ssh-discovered:safe", "safe"), null);
});

test("第 4 步模型同步传入本机实时 model/list、校验远端空闲后重载并刷新桌面端模型缓存", async () => {
  const wbSource = readFileSync(new URL("../../../assets/inject/renderer-inject/46-remote-connections-page.js", import.meta.url), "utf8");
  const calls: Array<{ path: string; payload: any }> = [];
  const toggles: Array<{ hostId: string; autoConnect: boolean }> = [];
  const invalidated: any[] = [];
  let remoteModelsNow = [
    { id: "auto/gpt-6.2-sol", model: "auto/gpt-6.2-sol", displayName: "Sol", hidden: false },
    { id: "stale/removed-model", model: "stale/removed-model", displayName: "Old", hidden: false },
  ];
  const localModelsNow = [
    { id: "auto/gpt-6.2-sol", model: "auto/gpt-6.2-sol", displayName: "Sol", hidden: false },
    { id: "auto/new-added-model", model: "auto/new-added-model", displayName: "New", hidden: false },
  ];
  const fakeServices = {
    remoteConnections: {
      getState: async () => ({ state: "connected" }),
      setAutoConnect: async (req: { hostId: string; autoConnect: boolean }) => {
        toggles.push(req);
        // 模拟重连后远端 app-server 加载到新目录
        if (req.autoConnect) remoteModelsNow = [...localModelsNow];
        return { remoteConnections: [{ hostId: req.hostId, autoConnect: req.autoConnect }] };
      },
    },
    appServerManagers: {
      open: (id: string) => Promise.resolve({
        status: "ready",
        manager: {
          sendRequest: async (method: string) => {
            if (method === "model/list") {
              return { data: id === "local" ? localModelsNow : remoteModelsNow };
            }
            if (method === "thread/loaded/list") return { data: [] };
            return {};
          },
        },
      }),
    },
  };
  const fakeQueryClient = {
    getQueryCache: () => ({
      getAll: () => [
        { queryKey: ["models", "list", A, "no-auth", 100] },
        { queryKey: ["models", "list", "local", "no-auth", 100] },
      ],
    }),
    invalidateQueries: (opts: any) => { invalidated.push(opts.queryKey); },
  };
  const doc = { querySelectorAll: () => [], activeElement: null };
  const ctx = new Function("window", "document", "escapeHtml", "postJson", "showToast", "codexHostServices", "findCodexQueryClient", `const codexMaxConnections = {snapshot: () => window.connections};\n${wbSource}
    return {
      state: codexPlusSshState,
      runDiag: codexPlusSshRunDiagnose,
      repairAll: codexPlusSshRepairAll,
    };
  `)(
    { connections: { ready: true, hosts: { [A]: { autoConnect: true, state: "connected", displayName: "tencent-vps" } } } },
    doc,
    (v: string) => String(v ?? ""),
    async (path: string, payload: any) => {
      calls.push({ path, payload });
      if (payload.action === "diagnose") {
        const same = payload.liveRemoteModels?.length === payload.liveLocalModels?.length
          && payload.liveRemoteModels?.every((m: any) => payload.liveLocalModels.some((l: any) => l.id === m.id));
        return {
          status: "ok",
          diagnostics: {
            hostId: A,
            alias: "tencent-vps",
            latencyMs: 50,
            steps: [{
              id: "models",
              title: "模型目录一致性",
              status: same ? "ok" : "warn",
              summary: same ? "一致" : "不一致",
              detail: "",
              ...(same ? {} : { fixAction: "models_sync", fixCommand: "scp ..." }),
            }],
          },
        };
      }
      if (payload.action === "repairStep") {
        return {
          status: "ok",
          fixed: true,
          needsDesktopReconnect: true,
          message: "已同步",
          diagnostics: {
            hostId: A,
            alias: "tencent-vps",
            latencyMs: 50,
            steps: [{ id: "models", title: "模型目录一致性", status: "ok", summary: "一致", detail: "" }],
          },
        };
      }
      return { status: "ok" };
    },
    () => {},
    async () => fakeServices,
    () => fakeQueryClient,
  );

  ctx.state.hosts = [{ hostId: A, alias: "tencent-vps", displayName: "tencent-vps", status: "online", hidden: false }];
  await ctx.runDiag(A);
  assert.equal(calls[0].payload.action, "diagnose");
  assert.deepEqual(calls[0].payload.liveLocalModels.map((m: any) => m.id), ["auto/gpt-6.2-sol", "auto/new-added-model"]);
  assert.deepEqual(calls[0].payload.liveRemoteModels.map((m: any) => m.id), ["auto/gpt-6.2-sol", "stale/removed-model"]);
  assert.equal(ctx.state.diagByHost.get(A).data.steps[0].status, "warn");

  await ctx.repairAll(A);
  const repairCall = calls.find((c) => c.payload.action === "repairStep");
  assert.equal(repairCall?.payload.remoteIdle, true);
  assert.deepEqual(repairCall?.payload.liveLocalModels.map((m: any) => m.id), ["auto/gpt-6.2-sol", "auto/new-added-model"]);
  assert.deepEqual(toggles, [{ hostId: A, autoConnect: false }, { hostId: A, autoConnect: true }]);
  assert.ok(invalidated.some((k) => k[2] === A));
  assert.equal(ctx.state.diagByHost.get(A).data.steps[0].status, "ok");
});

function reconnectFixture(setAutoConnect: (request: { hostId: string; autoConnect: boolean }) => Promise<unknown>) {
  const wb = readFileSync(new URL("../../../assets/inject/renderer-inject/46-remote-connections-page.js", import.meta.url), "utf8");
  const services = {
    remoteConnections: { setAutoConnect, getState: async () => ({ state: "connected" }) },
    appServerManagers: { open: async () => ({
      status: "ready",
      manager: { sendRequest: async () => ({ data: [{ id: "current" }] }) },
    }) },
  };
  const ctx = new Function("document", "codexHostServices", "setTimeout", "clearTimeout",
    wb + "\nreturn { state: codexPlusSshState, refresh: codexPlusSshRefreshRemoteAfterModelSync };",
  )({ querySelectorAll: () => [] }, async () => services,
    (fn: () => void, ms: number) => ms <= 900 ? (fn(), 0) : setTimeout(fn, ms), clearTimeout);
  ctx.state.hosts = [host(A)];
  ctx.state.nativeHosts.set(A, host(A));
  const refresh = () => ctx.refresh(A, [], { connected: true, autoConnect: true, idle: true }, true);
  return { state: ctx.state, refresh, retryLogin: (autoConnect: boolean) => ctx.refresh(A, [], { connected: false, autoConnect, idle: null, loginRequired: true }, true) };
}

test("SSH 重新开启自动连接短暂失败后只补试一次，恢复后仍读取远端确认", async () => {
  const toggles: boolean[] = [];
  const f = reconnectFixture(async ({ hostId, autoConnect }) => {
    toggles.push(autoConnect);
    if (toggles.length === 2) throw new Error("reconnect failed");
    return { remoteConnections: [host(hostId, autoConnect)] };
  });
  const models = await f.refresh();
  assert.deepEqual(toggles, [false, true, true]);
  assert.equal(models?.[0]?.id, "current");
  assert.equal(f.state.autoConnectPending.size, 0);
});

test("SSH 自动连接持续失败、主机被移除或手动切换中，停止重试并释放占用", async () => {
  for (const mode of ["failed", "removed", "manual", "pauseFailed", "stillOff"]) {
    const toggles: boolean[] = [];
    const f = reconnectFixture(async ({ autoConnect }) => {
      toggles.push(autoConnect);
      if (mode === "pauseFailed") throw new Error("pause failed");
      if (mode === "stillOff") return { remoteConnections: [host(A, false)] };
      if (mode === "removed" && autoConnect) f.state.hosts = [];
      if (autoConnect) throw new Error("reconnect failed");
    });
    if (mode === "manual") f.state.autoConnectPending.add(A);
    assert.equal(await f.refresh(), null, mode);
    const expected = mode === "manual" ? [] : mode === "pauseFailed" ? [false]
      : mode === "removed" ? [false, true] : [false, true, true];
    assert.deepEqual(toggles, expected, mode);
    assert.equal(f.state.autoConnectPending.has(A), mode === "manual", mode);
  }
});

test("模型同步不提交残页、不打断对话、不把磁盘中间结果当成远端复核成功", async () => {
  const source = readFileSync(new URL("../../../assets/inject/renderer-inject/46-remote-connections-page.js", import.meta.url), "utf8");
  let localPage: (cursor?: string) => unknown;
  let loaded: any = { data: [] };
  let autoConnect = true, needsDesktopReconnect = true;
  let writes = 0, toggles = 0, releases = 0, checks = 0;
  const services = {
    remoteConnections: {
      getState: async () => ({ state: "connected" }),
      setAutoConnect: async () => { toggles++; },
    },
    appServerManagers: { open: async (id: string) => ({
      status: "ready",
      manager: {
        [Symbol.dispose]: () => { releases++; },
        sendRequest: async (method: string, params: any) => {
          if (method === "thread/loaded/list") return loaded;
          if (method === "thread/read") return { thread: { status: { type: "active" } } };
          return id === "local" ? localPage(params.cursor) : { data: [{ id: "one" }] };
        },
      },
    }) },
  };
  const ctx = new Function("window", "document", "codexHostServices", "postJson", "showToast", "native", `
    const codexMaxConnections = { snapshot: native };
    ${source}
    return { state: codexPlusSshState, read: codexPlusSshReadLiveModels, repair: codexPlusSshRepairAll };
  `)({}, { querySelectorAll: () => [] }, async () => services, async (_path: string, payload: any) => {
    if (payload.action === "diagnose") { checks++; return { status: "failed", message: "复核失败" }; }
    writes++;
    return { status: "ok", fixed: true, needsDesktopReconnect, diagnostics: { steps: [{ id: "models", status: "ok" }] } };
  }, () => {}, () => ({ ready: true, hosts: { [A]: { autoConnect } } }));
  const repair = async () => {
    ctx.state.hosts = [host(A)];
    ctx.state.diagByHost.set(A, { data: { steps: [{ id: "models", status: "warn", fixAction: "models_sync" }] } });
    await ctx.repair(A);
    const result = ctx.state.diagByHost.get(A);
    assert.equal(result.recentlyFixed.has("models"), false);
    assert.equal(result.data.steps[0].status, "warn");
    return result.stepErrors.models;
  };
  for (const last of [null, {}, { data: [{}] }, { data: [], nextCursor: "loop" }]) {
    localPage = cursor => cursor ? last : { data: [{ id: "one" }], nextCursor: "loop" };
    assert.equal(await ctx.read("local"), null);
    assert.match(await repair(), /完整/);
  }
  let pages = 0;
  localPage = () => ({ data: [{ id: "one" }], nextCursor: String(++pages) });
  assert.match(await repair(), /完整/);
  assert.equal(pages, 10);
  assert.equal(releases, 14, "成功打开的 manager 在失败时也必须释放");
  localPage = cursor => cursor ? { data: [{ id: "one" }, { id: "two" }] } : { data: [{ id: "one" }], nextCursor: "next" };
  assert.deepEqual((await ctx.read("local")).map((m: any) => m.id), ["one", "two"]);
  loaded = { data: ["busy"] };
  assert.match(await repair(), /正在运行/);
  assert.equal(writes, 0);
  loaded = { data: [], nextCursor: "another thread" };
  assert.match(await repair(), /手动重连/);
  loaded = { data: [] };
  autoConnect = false;
  assert.match(await repair(), /手动重连/);
  needsDesktopReconnect = false;
  assert.match(await repair(), /复核失败/);
  assert.equal(checks, 1);
  assert.equal(toggles, 0);
  localPage = () => { ctx.state.hosts = []; return { data: [{ id: "one" }] }; };
  await repair();
  assert.equal(writes, 3, "等待本机列表时移除主机，不再提交修复");
});

function directoryFixture(pending = false) {
  const releases: string[] = [];
  let catalog: Function = () => {}, state: Function = () => {};
  let subscriptions = 0, finish!: Function;
  const ticket = (name: string) => ({ [Symbol.dispose]: () => releases.push(name) });
  const services = {
    remoteConnections: {
      catalog: { subscribe(fn: Function) {
        subscriptions++; catalog = fn; fn({ssh:[host(A),host("local")]});
        if (pending) return new Promise(resolve => {finish=()=>resolve(ticket("catalog"));});
        return ticket("catalog");
      } },
      getState: async () => ({state:"disconnected"}),
    },
    appServerLifecycle: {subscribeConnectionState(fn: Function) { subscriptions++; state=fn; return ticket("state"); }},
  };
  const props = new Function("window","codexHostServices","codexPlusBackendSettingsLoaded","codexPlusBackendSettings",
    source+"\nreturn {directory:codexMaxConnections,access:connectionAccess};")({}, async()=>services, true,{});
  return {...props, services, releases, catalog:(s:any)=>catalog(s), state:(s:string)=>state(A,{state:s}),
    finish:()=>finish(), count:()=>subscriptions};
}

test("两个连接消费者复用一组原生订阅，移除最后一个后才释放，晚到事件不复活", async()=>{
  const f=directoryFixture();
  const views:any[]=[];
  const first=f.directory.subscribe((v:any)=>views.push(v));
  const second=f.directory.subscribe(()=>{});
  await flush();
  assert.equal(f.count(),2);
  assert.deepEqual(Object.keys(f.directory.snapshot().hosts),[A]);
  const view=f.directory.snapshot(); view.hosts[A].displayName="changed";
  assert.equal(f.directory.snapshot().hosts[A].displayName,A);
  first(); first();
  assert.deepEqual(f.releases,[]);
  const seen=views.length;
  f.state("connected");
  assert.equal(views.length,seen);
  assert.equal(f.directory.snapshot().hosts[A].state,"connected");
  second();
  assert.deepEqual(f.releases.sort(),["catalog","state"]);
  f.state("error"); f.catalog({ssh:[host(B)]});
  assert.deepEqual(f.directory.snapshot().hosts,{});
  assert.equal(f.directory.snapshot().ready,false);
});

test("取消还在等待的连接订阅，迟到的资源立即归还",async()=>{
  const f=directoryFixture(true);
  const off=f.directory.subscribe(()=>{});
  await flush(); off(); f.finish(); await flush();
  assert.deepEqual(f.releases,["catalog"]);
  assert.equal(f.count(),1);
});

test("筛选器只读权限不能暂停主机、写项目或修改失败次数",async()=>{
  const f=directoryFixture();
  const read=f.access({permissions:{routes:["/connections/catalog"]}},(f:Function)=>f,()=>false);
  const off=read.subscribe(()=>{}); await flush();
  await assert.rejects(read.pause(A),/权限/);
  assert.throws(()=>read.ensureProject(A),/权限/);
  assert.throws(()=>read.reportFailures({}),/权限/);
  off();
  await assert.rejects(read.state(A),/订阅已结束/);
});

test("已清除的 SSH 即使原生目录重新推送也不复活，保留其他主机与配置别名", async () => {
  const f = directoryFixture();
  const updates: any[] = [];
  const off = f.directory.subscribe((s:any) => updates.push(s));
  await flush();
  f.directory.setSaved([host(A),host(B)]);
  assert.equal(f.directory.snapshot().hosts[A].autoConnect, true);
  assert.equal(f.directory.snapshot().hosts[B].localOnly, true);
  f.directory.forget([A]);
  f.catalog({ssh:[host(A),host(B)]});
  assert.deepEqual(Object.keys(f.directory.snapshot().hosts), [B]);
  assert.deepEqual(Object.keys(updates.at(-1).hosts), [B]);
  off();
});

test("清理预览失败、缺项或迟到不能授权删除，深度清理必须重新预览", async () => {
  const wb = readFileSync(new URL("../../../assets/inject/renderer-inject/46-remote-connections-page.js", import.meta.url), "utf8");
  const pending: any[] = [];
  const ctx = new Function("document", "postJson", wb + "\nreturn {state:codexPlusSshState,open:codexPlusSshOpenDeleteModal,confirm:codexPlusSshConfirmDelete};")(
    {querySelectorAll:()=>[]}, (_:string,payload:any) => new Promise(resolve => pending.push({resolve,payload})));
  const first = ctx.open([A]);
  const second = ctx.open([B], true);
  pending[0].resolve({status:"ok",hosts:[{hostId:A}]});
  await first;
  assert.equal(ctx.state.modal.loading, true);
  assert.equal(pending[0].payload.fullCleanup, false);
  assert.equal(pending[1].payload.fullCleanup, true);
  pending[1].resolve({status:"ok",hosts:[]});
  await second;
  assert.ok(ctx.state.modal.error);
  await ctx.confirm();
  assert.equal(pending.length, 2);
});

test("批量只选当前搜索内缺少配置的记录，不能误选离线主机或上一次勾选的主机", () => {
  const wb = readFileSync(new URL("../../../assets/inject/renderer-inject/46-remote-connections-page.js", import.meta.url), "utf8");
  const {state,click} = new Function("document", wb + "\nreturn {state:codexPlusSshState,click:handleCodexPlusRemoteConnectionsClick};")({querySelectorAll:()=>[]});
  state.hosts = [
    {hostId:A,alias:"alpha",status:"offline"},
    {hostId:B,alias:"alpha-old",status:"missingConfig"},
    {hostId:"third",alias:"gamma",status:"missingConfig"},
  ];
  state.search = "alpha";
  state.selectedBatchIds.add(A);
  click({closest:(selector:string)=>selector==="[data-codex-ssh-batch-select-missing]"});
  assert.deepEqual([...state.selectedBatchIds], [B]);
});

test("单台和批量重测合并重复主机，删除后同名重建不接收旧探测结果", async () => {
  const wb = readFileSync(new URL("../../../assets/inject/renderer-inject/46-remote-connections-page.js", import.meta.url), "utf8");
  const requests: Array<{ ids: string[]; finish: (result: unknown) => void }> = [];
  const saved: string[] = [];
  const post = (_path: string, payload: { hostIds: string[] }) =>
    new Promise(resolve => requests.push({ ids: payload.hostIds, finish: resolve }));
  const directory = { setSaved: (hosts: { hostId: string }[]) => saved.push(...hosts.map(h => h.hostId)) };
  const ctx = new Function("document", "postJson", "codexMaxConnections", `${wb}
    return { state: codexPlusSshState, probe: codexPlusSshProbeIds,
      remove: codexPlusSshApplyRemovedIds, upsert: codexPlusSshMergeUpsertedHost };
  `)({ querySelectorAll: () => [] }, post, directory);
  ctx.state.hosts = [host(A), host(B)];
  const first = ctx.probe([A]);
  const batch = ctx.probe([A, B, B]);
  const repeated = ctx.probe([B]);
  assert.deepEqual(requests.map(r => r.ids), [[A], [B]]);
  await repeated;
  ctx.remove(new Set([A]));
  ctx.upsert({ ...host(A), displayName: "新主机" });
  const fresh = ctx.probe([A]);
  requests[0].finish({ status: "ok", hosts: [{ ...host(A), displayName: "旧主机" }] });
  await first;
  assert.equal(ctx.state.hosts[0].displayName, "新主机");
  assert.equal(ctx.state.probingIds.has(A), true);
  assert.deepEqual(saved, []);
  requests[1].finish({ status: "ok", hosts: [host(B)] });
  await batch;
  requests[2].finish({ status: "ok", hosts: [{ ...host(A), status: "online" }] });
  await fresh;
  assert.deepEqual(saved, [B, A]);
  assert.equal(ctx.state.probingIds.size, 0);
  assert.equal(ctx.state.hosts[0].status, "online");

  const partial = ctx.probe([A, B]);
  requests[3].finish({ status: "ok", hosts: [host(B)] });
  await partial;
  assert.match(ctx.state.error, /未返回探测结果/);
  assert.equal(ctx.state.probingIds.size, 0);
  assert.equal(ctx.state.hosts[0].status, "online");
});

test("探测结果同步给侧栏，原生连接状态仍供守护使用", async () => {
  const f=directoryFixture();
  const off=f.directory.subscribe(()=>{});
  await flush();
  f.directory.setSaved([{hostId:A,status:"online"},{hostId:B,status:"missingConfig"}]);
  const {hosts}=f.directory.snapshot();
  assert.equal(hosts[A].probeStatus,"online");
  assert.equal(hosts[A].state,"disconnected");
  assert.equal(hosts[B].probeStatus,"missingConfig");
  f.directory.setSaved([{hostId:A,status:"offline"}],false);
  assert.equal(f.directory.snapshot().hosts[B].probeStatus,"missingConfig");
  off();
});

test("connections.connect 校验权限，只唤醒已开启自动连接且未连接的主机", async () => {
  const calls: any[] = [];
  let liveState = "disconnected";
  let catalogFn: Function = () => {};
  const ticket = () => ({ [Symbol.dispose]: () => {} });
  const services = {
    remoteConnections: {
      catalog: { subscribe(fn: Function) { catalogFn = fn; fn({ ssh: [host(A, true), host(B, false)] }); return ticket(); } },
      getState: async () => ({ state: liveState }),
      setAutoConnect: async (req: any) => { calls.push(req); return { remoteConnections: [host(req.hostId, req.autoConnect)] }; },
    },
    appServerLifecycle: { subscribeConnectionState() { return ticket(); } },
  };
  const { access } = new Function("window", "codexHostServices", "codexPlusBackendSettingsLoaded", "codexPlusBackendSettings",
    source + "\nreturn { access: connectionAccess };")({}, async () => services, true, {});

  const readonly = access({ permissions: { routes: ["/connections/catalog"] } }, (fn: Function) => fn, () => false);
  const offRead = readonly.subscribe(() => {});
  await flush();
  await assert.rejects(readonly.connect(A), /权限/);
  offRead();

  const full = access({ permissions: { routes: ["/connections/catalog", "/connections/connect"] } }, (fn: Function) => fn, () => false);
  const off = full.subscribe(() => {});
  await flush();
  // 手动主机绝不被唤醒
  assert.equal(await full.connect(B), false);
  // 已经连通的主机不重复拨号
  liveState = "connected";
  assert.equal(await full.connect(A), false);
  // 已开启自动连接且未连接时，触发一次 setAutoConnect(true) 唤醒
  liveState = "disconnected";
  assert.equal(await full.connect(A), true);
  assert.deepEqual(calls, [{ hostId: A, autoConnect: true }]);
  liveState = "";
  assert.equal(await full.connect(A), false, "状态缺失时不能主动连接");
  liveState = "disconnected";
  const late = full.connect(A);
  // 若目录已关闭自动连接，不再唤醒
  catalogFn({ ssh: [host(A, false), host(B, false)] });
  assert.equal(await late, false);
  assert.equal(await full.connect(A), false);
  catalogFn({ ssh: [host(A), host(B, false)] });
  const pending = full.connect(A);
  off();
  assert.equal(await pending, false, "取消订阅后丢弃迟到的状态回复");
  assert.equal(calls.length, 1);
});

test("左栏右键弹出快捷菜单，原地重命名同步清理旧 Codex 记录且不产生重复条目", async () => {
  const wb = readFileSync(new URL("../../../assets/inject/renderer-inject/46-remote-connections-page.js", import.meta.url), "utf8");
  const added: any[] = [];
  const removed: any[] = [];
  const serverCalls: any[] = [];
  const dirRenamed: any[] = [];
  const services = {
    sshConnections: {
      add: async (req: any) => { added.push(req); return { hostId: `remote-ssh-discovered:${req.sshAlias}` }; },
      remove: async (req: any) => { removed.push(req); return true; },
    },
  };
  const directory = {
    snapshot: () => ({ ready: true, hosts: { [A]: { autoConnect: true, state: "connected", displayName: "alpha" } } }),
    rename: (oldId: string, item: any) => dirRenamed.push({ oldId, nextId: item?.hostId }),
  };
  const ctx = new Function("window", "document", "escapeHtml", "codexHostServices", "codexMaxConnections", "postJson", "showToast", `${wb}
    return {
      state: codexPlusSshState,
      onContextMenu: handleCodexPlusRemoteConnectionsContextMenu,
      onKeyDown: handleCodexPlusRemoteConnectionsKeyDown,
      onInput: handleCodexPlusRemoteConnectionsInput,
      onClick: handleCodexPlusRemoteConnectionsClick,
      renderMenu: renderCodexPlusSshContextMenu,
      renderModal: renderCodexPlusSshModal,
      submitRename: codexPlusSshSubmitRename,
      openEdit: codexPlusSshOpenUpsertModal,
      submitUpsert: codexPlusSshSubmitUpsert,
    };
  `)(
    { innerWidth: 1200, innerHeight: 800 },
    { querySelectorAll: () => [], querySelector: () => null },
    String,
    async () => services,
    directory,
    async (_path: string, payload: any) => {
      serverCalls.push(payload);
      if (payload.action === "rename") {
        return {
          status: "ok",
          host: { hostId: "remote-ssh-discovered:alpha-renamed", alias: "alpha-renamed", displayName: "alpha-renamed", inSshConfig: true, inCodexState: true, status: "online", sshCommand: "ssh alpha-renamed" },
          renamedFrom: { hostId: A, alias: "alpha", inCodexState: true },
        };
      }
      if (payload.action === "upsert") {
        return {
          status: "ok",
          host: { hostId: "remote-ssh-discovered:alpha-v2", alias: "alpha-v2", displayName: "alpha-v2", inSshConfig: true, inCodexState: true, status: "online", sshCommand: "ssh alpha-v2" },
          renamedFrom: { hostId: "remote-ssh-discovered:alpha-renamed", alias: "alpha-renamed", inCodexState: true },
        };
      }
      return { status: "ok" };
    },
    () => {},
  );

  ctx.state.hosts = [
    { hostId: A, alias: "alpha", displayName: "alpha", inSshConfig: true, inCodexState: true, status: "online", sshCommand: "ssh alpha", stats: { gpus: [] } },
    { hostId: B, alias: "beta", displayName: "beta", inSshConfig: true, inCodexState: false, status: "offline", sshCommand: "ssh beta" },
  ];
  ctx.state.diagByHost.set(A, { data: { steps: [] } });
  ctx.state.selectedBatchIds.add(A);

  // 1. 右键左栏主机项打开快捷菜单，支持 Escape 关闭
  let prevented = false;
  assert.equal(ctx.onContextMenu(
    { clientX: 120, clientY: 220, preventDefault: () => { prevented = true; }, stopPropagation: () => {} },
    { closest: (sel: string) => sel === "[data-codex-ssh-select-host]" ? { getAttribute: () => A } : null },
  ), true);
  assert.equal(prevented, true);
  assert.equal(ctx.state.contextMenu?.hostId, A);
  const menuHtml = ctx.renderMenu();
  assert.match(menuHtml, /重命名/);
  assert.match(menuHtml, /安全删除/);
  assert.equal(ctx.onKeyDown({ key: "Escape", preventDefault: () => {}, stopPropagation: () => {} }), true);
  assert.equal(ctx.state.contextMenu, null);

  // 2. 通过右键菜单点「重命名」原地改名，不复制记录，且保留原状态与缓存
  ctx.onContextMenu({ clientX: 50, clientY: 50 }, { closest: (sel: string) => sel === "[data-codex-ssh-select-host]" ? { getAttribute: () => A } : null });
  ctx.onClick({ closest: (sel: string) => sel === "[data-codex-ssh-ctx-action]" ? { getAttribute: (k: string) => k === "data-codex-ssh-ctx-action" ? "rename" : A } : null });
  assert.equal(ctx.state.modal?.kind, "rename");
  assert.match(ctx.renderModal(), /重命名服务器/);
  ctx.onInput({ matches: (sel: string) => sel === "[data-codex-ssh-rename-input]", value: "alpha-renamed" });
  await ctx.submitRename();
  assert.deepEqual(ctx.state.hosts.map((h: any) => h.hostId), ["remote-ssh-discovered:alpha-renamed", B]);
  assert.equal(ctx.state.selectedHostId, "remote-ssh-discovered:alpha-renamed");
  assert.equal(ctx.state.diagByHost.has("remote-ssh-discovered:alpha-renamed"), true);
  assert.equal(ctx.state.diagByHost.has(A), false);
  assert.equal(ctx.state.selectedBatchIds.has("remote-ssh-discovered:alpha-renamed"), true);
  assert.deepEqual(added[0], { sshAlias: "alpha-renamed", displayName: "alpha-renamed", autoConnect: true, waitForMetadata: true });
  assert.deepEqual(removed[0], { hostId: A, sshAlias: "alpha" });
  assert.deepEqual(dirRenamed[0], { oldId: A, nextId: "remote-ssh-discovered:alpha-renamed" });

  // 3. 通过「编辑」改别名也同样原地替换并清理旧记录
  ctx.openEdit({ hostId: "remote-ssh-discovered:alpha-renamed", alias: "alpha-renamed", hostname: "1.2.3.4", user: "root", port: 22 });
  ctx.state.modal.alias = "alpha-v2";
  await ctx.submitUpsert();
  await flush();
  assert.deepEqual(ctx.state.hosts.map((h: any) => h.hostId), ["remote-ssh-discovered:alpha-v2", B]);
  assert.equal(removed[1]?.hostId, "remote-ssh-discovered:alpha-renamed");
});

test("添加/编辑和重命名表单固定展示，点击空白遮罩或误按 Esc 不会关闭，只有点按钮才关闭", () => {
  const wb = readFileSync(new URL("../../../assets/inject/renderer-inject/46-remote-connections-page.js", import.meta.url), "utf8");
  const ctx = new Function("document", "escapeHtml", `${wb}
    return {
      state: codexPlusSshState,
      openUpsert: codexPlusSshOpenUpsertModal,
      openRename: codexPlusSshOpenRenameModal,
      renderModal: renderCodexPlusSshModal,
      onClick: handleCodexPlusRemoteConnectionsClick,
      onKeyDown: handleCodexPlusRemoteConnectionsKeyDown,
    };
  `)({ querySelectorAll: () => [], querySelector: () => null }, String);

  const backdropTarget = {
    matches: (sel: string) => sel === "[data-codex-plus-ssh-modal]",
    closest: () => null,
  };
  const closeBtnTarget = {
    matches: () => false,
    closest: (sel: string) => sel === "[data-codex-ssh-modal-close]" ? {} : null,
  };

  for (const open of [
    () => ctx.openUpsert(null),
    () => ctx.openRename({ hostId: A, alias: "alpha", displayName: "alpha", inSshConfig: true }),
  ]) {
    open();
    const html = ctx.renderModal();
    assert.doesNotMatch(html, /data-codex-ssh-modal-close-backdrop/);
    assert.equal(ctx.onClick(backdropTarget), true);
    assert.notEqual(ctx.state.modal, null);
    assert.equal(ctx.onKeyDown({ key: "Escape" }), false);
    assert.notEqual(ctx.state.modal, null);
    assert.equal(ctx.onClick(closeBtnTarget), true);
    assert.equal(ctx.state.modal, null);
  }
});

test("改名和编辑在添加回执缺失、异常或指向其他主机时保留旧连接，不提前报成功", async () => {
  const wb = readFileSync(new URL("../../../assets/inject/renderer-inject/46-remote-connections-page.js", import.meta.url), "utf8");
  const next = "remote-ssh-discovered:gamma";
  for (const edit of [false, true]) {
    for (const outcome of ["throw", "no-service", "no-add", "empty", "failed", "wrong", "queue-error", "queued"]) {
      const actions: string[] = [], messages: string[] = [];
      const services = async () => {
        if (outcome === "no-service") throw Error("unavailable");
        return { sshConnections: {
          add: outcome === "no-add" ? undefined : async () => {
            if (outcome === "throw") throw Error("offline");
            if (outcome === "empty") return;
            if (outcome === "failed") return false;
            return { hostId: outcome === "wrong" ? B : next };
          },
          remove: async () => { actions.push("remove"); return false; },
        } };
      };
      const request = async (_: string, body: any) => {
        actions.push(body.action);
        if (body.action === "finalizeRename") {
          assert.equal(body.newHostId, next);
          return { status: outcome === "queued" ? "ok" : "failed" };
        }
        return { status: "ok", host: { hostId: next, alias: "gamma", inSshConfig: true },
          renamedFrom: { hostId: A, alias: "alpha", inCodexState: true } };
      };
      const ctx = new Function("document", "codexHostServices", "postJson", "showToast", wb +
        "\nreturn { s:codexPlusSshState, rename:codexPlusSshOpenRenameModal, edit:codexPlusSshOpenUpsertModal, submit:codexPlusSshSubmitRename, save:codexPlusSshSubmitUpsert };")(
          { querySelectorAll: () => [], querySelector: () => null }, services, request,
          (msg: string) => messages.push(msg));
      const old = { hostId: A, alias: "alpha", hostname: "alpha.test", inSshConfig: true, inCodexState: true };
      ctx.s.hosts = [old];
      ctx.s.nativeHosts.set(A, { autoConnect: true });
      ctx.s.diagByHost.set(A, { data: {} });
      if (edit) { ctx.edit(old); ctx.s.modal.alias = "gamma"; await ctx.save(); }
      else { ctx.rename(old); ctx.s.modal.newAlias = "gamma"; await ctx.submit(); }
      const confirmed = outcome === "queued" || outcome === "queue-error";
      assert.deepEqual(actions, [edit ? "upsert" : "rename", ...(confirmed ? ["remove", "finalizeRename"] : [])], outcome);
      const kept = outcome !== "queued";
      assert.equal(ctx.s.nativeHosts.has(A), kept);
      assert.equal(ctx.s.diagByHost.has(A), kept);
      assert.equal(ctx.s.removedIds.has(A), !kept);
      assert.equal(ctx.s.hosts.some((h: any) => h.hostId === A), kept);
      assert.equal(ctx.s.hosts.filter((h: any) => h.hostId === next).length, 1);
      assert.equal(messages.length, 1);
      assert.match(messages[0], kept ? /旧记录/ : /已更新|已重命名/);
    }
  }
});

test("改名后的旧目录和旧探测不能复活主机，明确重新添加才解除屏蔽", async () => {
  const f = directoryFixture();
  const off = f.directory.subscribe(() => {});
  await flush();
  f.directory.rename(A, host(B));
  f.catalog({ ssh: [host(A)] });
  f.directory.setSaved([host(A)], false);
  f.state("disconnected");
  assert.deepEqual(Object.keys(f.directory.snapshot().hosts), [B]);
  assert.throws(() => f.directory.services(A), /失效/);
  f.directory.remember(host(A));
  f.catalog({ ssh: [host(A, false), host(B)] });
  assert.equal(f.directory.snapshot().hosts[A].autoConnect, false);
  assert.equal(f.directory.snapshot().hosts[A].localOnly, undefined);
  off();
});

test("启动重连在目录短暂消失、并行请求和同窗口重注入后仍只拨号一次", async () => {
  const calls: any[] = [];
  let catalog!: Function;
  const ticket = () => ({ [Symbol.dispose]() {} });
  const services = {
    remoteConnections: {
      catalog: { subscribe(fn: Function) { catalog = fn; fn({ ssh: [host(A)] }); return ticket(); } },
      getState: async () => ({ state: "disconnected" }),
      setAutoConnect: async (req: any) => { calls.push(req); return true; },
    },
    appServerLifecycle: { subscribeConnectionState: ticket },
  };
  const boot = async (win: object) => {
    const access = new Function("window", "codexHostServices", "codexPlusBackendSettingsLoaded", "codexPlusBackendSettings",
      source + "\nreturn connectionAccess;")(win, async () => services, true, {});
    const ctx = access({ permissions: { routes: ["/connections/catalog", "/connections/connect"] } },
      (fn: Function) => fn, () => false);
    const off = ctx.subscribe(() => {});
    await flush();
    return { ctx, off };
  };
  const win = {};
  const first = await boot(win);
  assert.deepEqual(await Promise.all([first.ctx.connect(A), first.ctx.connect(A)]), [true, false]);
  catalog({ ssh: [] });
  catalog({ ssh: [host(A)] });
  await flush();
  assert.equal(await first.ctx.connect(A), false);
  first.off();
  const second = await boot(win);
  assert.equal(await second.ctx.connect(A), false);
  second.off();
  assert.deepEqual(calls, [{ hostId: A, autoConnect: true }]);
  const next = await boot({});
  assert.equal(await next.ctx.connect(A), true);
  next.off();
  assert.equal(calls.length, 2);
});

test("模型同步复查共用 20 秒，状态卡住、主机切换或删除后停止查询", async () => {
  const wb = readFileSync(new URL("../../../assets/inject/renderer-inject/46-remote-connections-page.js", import.meta.url), "utf8");
  for (const mode of ["timeout", "offline", "switch", "delete", "pagination"]) {
    let now = 0, reads = 0, pages = 0;
    const timed = (fn: Function, ms: number) => setImmediate(() => { now += ms; fn(); });
    const services = {
      remoteConnections: {
        setAutoConnect: async (req: any) => ({ remoteConnections: [req] }),
        getState: async () => {
          reads++;
          if (mode === "timeout") return new Promise(() => {});
          if (mode === "switch") ctx.state.selectedHostId = B;
          if (mode === "delete") ctx.state.hosts = [];
          return { state: mode === "pagination" ? "connected" : "disconnected" };
        },
      },
      appServerManagers: { open: async () => ({ status: "ready", manager: {
        sendRequest: async () => {
          pages++;
          if (pages === 4) return new Promise(() => {});
          now += 5000;
          return { data: [{ id: String(pages) }], nextCursor: String(pages) };
        },
      } }) },
    };
    const ctx = new Function("document", "codexHostServices", "setTimeout", "clearTimeout", "performance",
      wb + "\nreturn {state:codexPlusSshState,refresh:codexPlusSshRefreshRemoteAfterModelSync};")(
      { querySelectorAll: () => [] }, async () => services, timed, clearImmediate, { now: () => now });
    ctx.state.hosts = [host(A),host(B)];
    ctx.state.selectedHostId = A;
    ctx.state.nativeHosts.set(A, host(A));
    const result = await ctx.refresh(A, [], { idle: true, autoConnect: true }, true);
    assert.equal(result, null);
    assert.equal(ctx.state.autoConnectPending.size, 0);
    assert.ok(now <= 20000, mode + " elapsed " + now);
    if (mode === "timeout") assert.equal(reads, 6);
    if (mode === "switch" || mode === "delete") assert.equal(reads, 1);
    if (mode === "pagination") assert.equal(pages, 4);
    if (mode === "offline") assert.ok(reads > 30);
  }
});

test("原生 login-required 错误会透传到连接目录、概览与体检页，并在模型同步后自动重连确认", async () => {
  const dirSource = readFileSync(new URL("../../../assets/inject/renderer-inject/83-connection-directory.js", import.meta.url), "utf8");
  const wbSource = readFileSync(new URL("../../../assets/inject/renderer-inject/46-remote-connections-page.js", import.meta.url), "utf8");
  let pushState: Function = () => {};
  let pushCatalog: Function = () => {};
  let nativeState: any = { state: "error", error: { code: "login-required" } };
  const toggles: boolean[] = [];
  const repairPayloads: any[] = [];
  const services = {
    remoteConnections: {
      catalog: {
        subscribe(fn: Function) {
          pushCatalog = fn;
          fn({ ssh: [host(A, true)] });
          return { [Symbol.dispose]() {} };
        },
      },
      getState: async () => nativeState,
      setAutoConnect: async (req: any) => {
        toggles.push(req.autoConnect);
        if (req.autoConnect) nativeState = { state: "connected", error: null };
        return { remoteConnections: [host(req.hostId, req.autoConnect)] };
      },
    },
    appServerLifecycle: {
      subscribeConnectionState(fn: Function) {
        pushState = fn;
        return { [Symbol.dispose]() {} };
      },
    },
    appServerManagers: {
      open: async () => ({
        status: "ready",
        manager: {
          [Symbol.dispose]() {},
          sendRequest: async () => ({ data: [{ id: "group/kimi-k3.2-flash" }] }),
        },
      }),
    },
  };
  const win: any = {};
  const ctx = new Function("window", "document", "escapeHtml", "codexHostServices", "postJson", "showToast", "setTimeout", "clearTimeout",
    "codexPlusBackendSettingsLoaded", "codexPlusBackendSettings",
    `${dirSource}\n${wbSource}\nreturn { dir: codexMaxConnections, state: codexPlusSshState, renderAll: renderCodexPlusRemoteConnectionsWorkbenchInner, renderDiag: renderCodexPlusSshDiagnoseTab, repair: codexPlusSshRepairAll };`,
  )(
    win,
    { querySelectorAll: () => [], activeElement: null },
    (v: string) => String(v ?? ""),
    async () => services,
    async (_path: string, payload: any) => {
      if (payload.action === "repairStep") {
        repairPayloads.push(payload);
        return {
          status: "ok",
          fixed: true,
          needsDesktopReconnect: true,
          diagnostics: { steps: [{ id: "models", status: "ok", summary: "ok", detail: "ok" }] },
        };
      }
      if (payload.action === "diagnose") {
        return {
          status: "ok",
          diagnostics: { steps: [{ id: "models", status: "ok", summary: "已一致", detail: "ok" }] },
        };
      }
      return { status: "ok" };
    },
    () => {},
    (fn: () => void, ms: number) => ms <= 900 ? (fn(), 0) : setTimeout(fn, ms),
    clearTimeout,
    true,
    {},
  );

  const off = ctx.dir.subscribe(() => {});
  await flush();
  assert.equal(ctx.dir.snapshot().hosts[A].state, "error");
  assert.equal(ctx.dir.snapshot().hosts[A].errorCode, "login-required");

  // 目录刷新不丢 errorCode
  pushCatalog({ ssh: [host(A, true)] });
  assert.equal(ctx.dir.snapshot().hosts[A].errorCode, "login-required");

  // 概览页与体检页即使 SSH 在线且 4 步已绿，也必须明确展示 login-required
  const colabHost = { hostId: A, alias: "colabt4", displayName: "colabt4", hidden: false, status: "online", sshCommand: "ssh colabt4" };
  ctx.state.hosts = [colabHost];
  ctx.state.selectedHostId = A;
  ctx.state.diagByHost.set(A, {
    loading: false,
    error: "",
    fixingAll: false,
    fixingStep: "",
    stepErrors: {},
    recentlyFixed: new Set(),
    data: { steps: [{ id: "models", status: "warn", summary: "缺少供应商", detail: "missing", fixAction: "models_sync" }] },
  });
  const overviewHtml = ctx.renderAll();
  assert.match(overviewHtml, /需要登录/);
  assert.match(overviewHtml, /data-codex-ssh-native-error="true"/);
  assert.match(ctx.renderDiag(colabHost), /login-required/);

  // 登录失败不能证明远端空闲，只允许重试本机连接，不允许重启远端服务
  await ctx.repair(A);
  assert.equal(repairPayloads.length, 1);
  assert.equal("remoteIdle" in repairPayloads[0], false);
  assert.deepEqual(toggles, [false, true]);
  assert.equal(ctx.state.diagByHost.get(A).data.steps[0].status, "ok");

  // 连上后 errorCode 应清空
  pushState(A, { state: "connected", error: null });
  assert.equal(ctx.dir.snapshot().hosts[A].errorCode, null);
  off();
});

test("同一台主机旧错误补查不会覆盖新一轮连接，目录刷新也不会丢掉当前补查", async () => {
  const f = directoryFixture();
  const off = f.directory.subscribe(() => {});
  await flush();
  const pending: Function[] = [];
  f.services.remoteConnections.getState = () => new Promise(resolve => pending.push(resolve));
  f.state("error");
  await flush();
  f.state("connecting");
  f.state("error");
  await flush();
  assert.equal(pending.length, 2);
  pending[0]({ state: "error", error: { code: "login-required" } });
  await flush();
  assert.equal(f.directory.snapshot().hosts[A].errorCode, null);
  f.catalog({ ssh: [host(A)] });
  pending[1]({ state: "error", error: { code: "connection-failed", message: "private-error" } });
  await flush();
  assert.equal(f.directory.snapshot().hosts[A].errorCode, "connection-failed");
  assert.ok(!JSON.stringify(f.directory.snapshot()).includes("private-error"));
  off();
});

test("登录失败同步期间已恢复连接或用户已暂停，不再反复切换开关", async () => {
  const toggles: boolean[] = [];
  const f = reconnectFixture(async ({ autoConnect }) => { toggles.push(autoConnect); });
  assert.equal((await f.retryLogin(true))?.[0]?.id, "current");
  assert.equal(await f.retryLogin(false), null);
  assert.deepEqual(toggles, []);
});
