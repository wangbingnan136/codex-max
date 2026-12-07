import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import vm from "node:vm";

const folder = path.resolve(import.meta.dirname, "../../../assets/inject/renderer-inject");
const source = ["49-usage-dashboard.js", "49-plugin-panel.js"].map(name => readFileSync(path.join(folder, name), "utf8")).join("\n");
const api = vm.runInNewContext(`${source}\n({summary:codexMaxUsageSummary, plugins:codexMaxInstalledPlugins, requests:codexMaxUsageRequests})`);
const usage = (inputTokens: number, cachedInputTokens: number, outputTokens: number, cachedKnown = true) => ({ inputTokens, cachedInputTokens, outputTokens, cachedKnown });
const row = (provider: string, model: string, tokens = usage(1000, 600, 200)) => ({ provider, model, recordCount: 1, usage: tokens });

test("daily, model and provider layers never double count; cached input is included in input", () => {
  const breakdowns = [row("a", "model"), row("b", "model")];
  const result = api.summary([{ date: "2026-12-07", usage: usage(2000, 1200, 400), models: breakdowns, breakdowns }]);
  assert.equal(result.input + result.output, 2400);
  assert.equal(result.records, 2);
  assert.equal(result.models.length, 2);
  assert.equal(result.days[0].cached, 1200);
  assert.equal(result.days[0].cacheKnown, true);
  assert.equal(result.days[0].items.length, 2);
  assert.equal(api.summary([{date:"2026-12-07",breakdowns}],"a","model").input,1000);
  const unknownDay = api.summary([{ date: "2026-12-07", breakdowns: [row("b", "model", usage(2000, 500, 300, false))] }]);
  assert.equal(unknownDay.days[0].cached, 0);
  assert.equal(unknownDay.days[0].cacheKnown, false);
});

test("pricing is scoped to provider/model, unknown rates and cache remain unpriced", () => {
  const a = JSON.stringify(["a", "model"]), b = JSON.stringify(["b", "model"]);
  const days = [{ date: "2026-12-07", breakdowns: [row("a", "model"), row("b", "model", usage(2000, 0, 300, false))] }];
  const result = api.summary(days, "", "", { [a]: { input: 10, cached: 1, output: 20 }, [b]: { input: 10, cached: 0, output: 20 } });
  assert.ok(Math.abs(result.estimatedCost - 0.0086) < 1e-12);
  assert.equal(result.pricedTokens, 1200);
  assert.equal(result.cacheKnown, false);
  assert.equal(api.summary(days,"","",{[a]:{input:0,cached:0,output:0}}).pricedTokens,1200);
  for (const cached of [null, "", -1, Infinity]) assert.equal(api.summary(days,"","",{[a]:{input:10,cached,output:20}}).pricedTokens,0);
});

test("installed plugins include disabled and custom sources, dedupe IDs, exclude catalog-only entries", () => {
  const installed = { id: "docs@openai-bundled", name: "docs", installed: true, enabled: false };
  const result = api.plugins({marketplaces:[{name:"openai-bundled",plugins:[installed,installed,{id:"ghost",name:"ghost",installed:false}]},{name:"my-market",plugins:[{id:"x@my-market",name:"x",installed:true,enabled:true}]}]}, {enabled:true,scripts:[{key:"user:tool",name:"tool",source:"user",enabled:true},{key:"builtin:session-delete",name:"Delete",source:"builtin"}]});
  assert.equal(result.length,3);
  assert.equal(result.find((x:any)=>x.name==="docs").group,"official");
  assert.equal(result.find((x:any)=>x.name==="docs").enabled,false);
  assert.equal(result.find((x:any)=>x.name==="x").group,"custom");
  assert.equal(result.find((x:any)=>x.name==="tool").group,"extensions");
});

test("recent requests obey selected date, model and provider without counting future records", () => {
  const now = new Date("2026-12-07T12:00:00");
  const entries = [{timestampMs:new Date("2026-12-07T10:00:00").getTime(),model:"m",relayId:"p"},{timestampMs:new Date("2026-12-01T10:00:00").getTime(),model:"m",relayId:"p"},{timestampMs:now.getTime()+1000,model:"m",relayId:"p"}];
  assert.equal(api.requests(entries,"today","p","m",now).length,1);
  assert.equal(api.requests(entries,"week","p","m",now).length,2);
  assert.equal(api.requests(entries,"all","other","m",now).length,0);
});

test("usage page releases its reader on close and respects the master enhancement switch", () => {
  let registered = 0, removed = 0, cleaned = 0;
  let page: any;
  const listeners: Array<() => void> = [];
  const disposers: Array<() => void> = [];
  const settings = { enhancementsEnabled: true };
  const context = vm.createContext({ codexPlusBackendSettings: settings, codexMaxUi: { text: (zh: string) => zh } });
  vm.runInContext(source, context);
  context.codexMaxRenderUsage = () => () => { cleaned += 1; };
  context.codexMaxUsageDashboardExtension({
    registerPage(definition: any) { registered += 1; page = definition; return () => { removed += 1; }; },
    on(_event: string, listener: () => void) { listeners.push(listener); },
    effect(fn: () => () => void) { disposers.push(fn()); },
  });
  assert.equal(registered, 1);
  page.render({ container: {} });
  page.onCleanup();
  assert.equal(cleaned, 1);
  settings.enhancementsEnabled = false;
  listeners.forEach(fn => fn());
  assert.equal(removed, 1);
  settings.enhancementsEnabled = true;
  listeners.forEach(fn => fn());
  assert.equal(registered, 2);
  page.render({ container: {} });
  disposers.forEach(fn => fn());
  assert.equal(cleaned, 2);
});

test("usage page keeps reading between index batches until pending files are exhausted", async () => {
  const nodes = new Map<string, any>();
  const node = (selector: string): any => {
    if (!nodes.has(selector)) nodes.set(selector, {
      value: selector === "[data-period]" ? "week" : "",
      style: {}, querySelector: node, querySelectorAll: () => [],
      addEventListener() {}, appendChild() {}, remove() {},
    });
    return nodes.get(selector);
  };
  const timers = new Map<number, () => Promise<void>>();
  let timerId = 0, reads = 0;
  const replies = [
    { complete: false, scan: { processing: true, indexedFiles: 0, discoveredFiles: 0, pendingFiles: 0 } },
    { complete: false, scan: { processing: false, indexedFiles: 4, discoveredFiles: 2317, pendingFiles: 2313 } },
    { complete: false, scan: { processing: false, indexedFiles: 1200, discoveredFiles: 2317, pendingFiles: 1117 } },
    { complete: true, scan: { processing: false, indexedFiles: 2317, discoveredFiles: 2317, pendingFiles: 0 } },
  ];
  const context = vm.createContext({
    document: { createElement: () => node("root") },
    codexMaxUi: { style() {}, text: (zh: string) => zh, escape: String, number: String, native: async () => ({}) },
    setTimeout: (fn: () => Promise<void>) => { timers.set(++timerId, fn); return timerId; },
    clearTimeout: (id: number) => timers.delete(id),
  });
  vm.runInContext(source, context);
  const dispose = context.codexMaxRenderUsage(node("container"), {
    storage: { get: () => ({}) },
    call: async (route: string) => route === "/usage/history"
      ? { status: "partial", days: [], ...replies[reads++] }
      : { entries: [] },
  });
  await new Promise(resolve => setImmediate(resolve));
  while (reads < replies.length) {
    assert.equal(timers.size, 1, `stopped polling after batch ${reads}: missing history remains`);
    await timers.values().next().value!();
  }
  assert.equal(timers.size, 0, "complete history should stop background reads");
  dispose();
});
