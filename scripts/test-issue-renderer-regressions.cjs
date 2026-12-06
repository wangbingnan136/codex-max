const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const root = path.resolve(__dirname, '..');
const output = process.env.CODEX_ISSUE_TEST_OUTPUT;
if (output) fs.mkdirSync(output, { recursive: true });
const shard = name => fs.readFileSync(path.join(root, 'assets/inject/renderer-inject', name), 'utf8');
function extract(source, name) {
  const result = source.match(new RegExp(`^  (?:async )?function ${name}\\([^]*?^  \\}`, 'm'));
  assert.ok(result, name);
  return result[0];
}

async function diagnostics() {
  const source = shard('60-plugin-marketplace.js');
  for (const mode of ['success', 'rejected', 'failed-status', 'throw', 'absent', 'beacon-failed']) {
    const calls = { bridge: 0, beacon: 0, fetch: 0 };
    const scope = {
      helperBase: 'http://127.0.0.1:12345', Blob, JSON,
      codexPlusDiagnosticPayload: (event, detail) => ({ event, detail }),
      navigator: { sendBeacon: () => { calls.beacon++; return mode !== 'beacon-failed'; } },
      fetch: async () => { calls.fetch++; return {}; }, window: {},
    };
    if (mode !== 'absent' && mode !== 'beacon-failed') scope.window.__codexSessionDeleteBridge = () => {
      calls.bridge++;
      if (mode === 'throw') throw new Error('fixture');
      if (mode === 'rejected') return Promise.reject(new Error('fixture'));
      return Promise.resolve({ status: mode === 'success' ? 'ok' : 'failed' });
    };
    vm.createContext(scope);
    vm.runInContext(extract(source, 'sendCodexPlusDiagnostic'), scope);
    await scope.sendCodexPlusDiagnostic('fixture', {});
    assert.equal(calls.beacon, mode === 'success' ? 0 : 1, mode);
    assert.equal(calls.fetch, mode === 'beacon-failed' ? 1 : 0, mode);
    assert.equal(calls.bridge, ['absent', 'beacon-failed'].includes(mode) ? 0 : 1, mode);
  }
  console.log('diagnostic bridge/fallback: 6 cases passed');
}

(async () => {
  await diagnostics();
})().catch(error => { console.error(error); process.exit(1); });
