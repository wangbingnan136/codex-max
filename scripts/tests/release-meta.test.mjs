import assert from "node:assert/strict";
import test from "node:test";
import { githubRepoFromRemote, normalizeNewlines, readVersions, VERSION_FILES } from "../release-meta.mjs";

test("all workspace manifests and lockfiles agree on the app version", () => {
  const versions = readVersions();
  assert.ok(versions[0].version);
  for (const entry of versions) assert.equal(entry.version, versions[0].version, entry.file);
});

test("a release bump updates local codex-max crates and preserves registry versions", () => {
  const lock = VERSION_FILES.find(({ file }) => file === "Cargo.lock");
  const pkg = (name, version) => '\n[[package]]\nname = "' + name + '"\nversion = "' + version + '"\n';
  const deps = pkg("codex-max-dependency", "2.9.7") + 'source = "registry+https://example.test"\n';
  const workspace = (version) => pkg("codex-max-core", version) + pkg("codex-max-manager", version);
  const before = workspace("2.9.7") + deps;
  const after = lock.bump(before, "2.9.7", "0.0.1");
  assert.equal(after, workspace("0.0.1") + deps);
  assert.equal(lock.read(after), "0.0.1");
  assert.equal(lock.read(pkg("codex-max-core", "2.9.7") + pkg("codex-max-manager", "0.0.1")), undefined);
});

test("release metadata accepts CRLF checkouts", () => {
  assert.equal(normalizeNewlines("line 1\r\nline 2\r\n"), "line 1\nline 2\n");
});

test("release checks follow the GitHub push URL for HTTPS and SSH remotes", () => {
  for (const remote of ["https://github.com/team/app.git", "git@github.com:team/app.git", "ssh://git@github.com/team/app"]) {
    assert.equal(githubRepoFromRemote(remote), "team/app");
  }
  assert.equal(githubRepoFromRemote("https://example.org/team/app"), undefined);
});
