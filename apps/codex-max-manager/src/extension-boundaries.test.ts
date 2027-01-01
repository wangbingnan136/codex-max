import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const read = (name: string) => readFileSync(new URL(`../../../assets/inject/renderer-inject/${name}`, import.meta.url), "utf8");

function routes() {
  const source = read("91-extension-api.js");
  const implementation = source.slice(source.indexOf("  const codexPlusExtensionRoutes ="), source.indexOf("  function codexPlusCurrentExtensionScriptKey("));
  const calls: Array<[string, unknown]> = [];
  const call = new Function("window", "codexHostServices", implementation + "\nreturn codexPlusExtensionCall;")({
    __codexSessionDeleteBridge: async (name:string, args:unknown) => { calls.push([name,args]);return {status:"ok"}; },
  }, async () => ({
    appServerManagers:{open: async () => ({status:"ready",manager:{
      getHostId: async () => "local",
      sendRequest:async (name:string, args:unknown)=>{calls.push([name,args]);return {status:"ok"};},
    }})},
  }));
  return {call,calls};
}

test("原生插件操作必须声明，插件读取只转发固定参数",async()=>{
  const {call,calls}=routes();
  for (const route of ["/plugins/installed","/plugins/read"]) {
    await assert.rejects(call(route,{}),/清单/);
  }
  assert.equal(calls.length,0);
  await call("/plugins/installed",{method:"ignored"},{},true);
  await call("/plugins/read",{pluginName:"demo",marketplacePath:"official",method:"ignored",params:{raw:1}},{},true);
  await call("/usage/rate-limits",{method:"ignored"},{},true);
  assert.deepEqual(calls,[
    ["plugin/installed",{}],
    ["plugin/read",{pluginName:"demo",marketplacePath:"official"}],
    ["account/rateLimits/read",{}],
  ]);
  await assert.rejects(call("/plugins/read",{pluginName:""},{},true),/无效/);
});

test("拓展桥携带调用方身份，同一路由不跨拓展共享授权结果", async () => {
  const source = read("91-extension-api.js");
  const implementation = source.slice(source.indexOf("  const codexPlusExtensionRoutes ="), source.indexOf("  function codexPlusCurrentExtensionScriptKey("));
  const keys: string[] = [];
  const call = new Function("codexMaxHostBridge", implementation + "\nreturn codexPlusExtensionCall;")(
    async (_route: string, _payload: unknown, key: string) => {
      keys.push(key);
      return { status: "ok" };
    },
  );
  for (const key of ["installed:a", "installed:a", "installed:b"]) {
    await call("/backend/status", {}, {}, true, key);
  }
  assert.deepEqual(keys, ["installed:a", "installed:b"]);
});

test("第三阶段宿主不再携带四个包的运行时代码及独立菜单",()=>{
  const code=readFileSync(new URL("../../../assets/inject/renderer-inject.js", import.meta.url),"utf8");
  for(const marker of ["codexPlusTaskBoardState","codex-plus-task-sidebar","codexMaxInstalledPlugins","function exportMarkdown(", "function saveMarkdown(", "function refreshThreadIdBadges(", "codex-plus-rail-tasks"]) {
    assert.equal(code.includes(marker),false,marker);
  }
  assert.match(code,/sessionRow\.prefix/);
  assert.match(code,/projectLabel: sessionProjectLabel/);
  assert.match(code,/createdAtMs: sessionCreatedAtMs/);
  assert.match(code,/if \(disposed \|\| !editor\?\.isConnected/);
});

test("会话时间只从有效时间范围内的标识提取",()=>{
  const raw=read("92-extension-slots.js");
  const fn=raw.match(/^  function sessionCreatedAtMs\([^]*?^  \}/m)?.[0];
  assert.ok(fn);
  const get=new Function("uuidV7TimestampMs",fn+"\nreturn sessionCreatedAtMs;")((id:string)=>Number(id));
  assert.equal(get("0"),null);
  assert.equal(get("invalid"),null);
  assert.equal(get(String(Date.UTC(2050,0,1))),null);
  assert.equal(get(String(Date.UTC(2025,0,1))),Date.UTC(2025,0,1));
});
