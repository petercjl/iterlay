import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
const project = path.resolve(import.meta.dirname, "..");
const expectedVersion = JSON.parse(await readFile(path.join(project, "cli/package.json"), "utf8")).version;
const work = await mkdtemp(path.join(os.tmpdir(), "tuda-package-"));
const npmScript = process.platform === "win32" ? path.join(path.dirname(process.execPath), "node_modules/npm/bin/npm-cli.js") : null;
const npm = (args) => execFileSync(npmScript ? process.execPath : "npm", npmScript ? [npmScript, ...args] : args, { cwd: project, encoding: "utf8", env: { ...process.env, TUDA_NO_UPDATE_CHECK: "1" } });
const execute = (entry, args, ok = true) => {
  let out;
  try { out = execFileSync(process.execPath, [entry, ...args, "--json"], { encoding: "utf8", env: { ...process.env, TUDA_NO_UPDATE_CHECK: "1" } }); }
  catch (error) { if (ok) throw error; out = error.stdout; }
  const result = JSON.parse(out);
  assert.equal(result.ok, ok, JSON.stringify(result));
  return result;
};
try {
  const pack = JSON.parse(npm(["pack", "./cli", "--pack-destination", work, "--json", "--ignore-scripts"]));
  const bootstrap = path.join(work, "bootstrap");
  npm(["install", "--prefix", bootstrap, "--ignore-scripts", "--no-audit", "--no-fund", path.join(work, pack[0].filename)]);
  const entry = path.join(bootstrap, "node_modules/@lumyne/tuda-cli/dist/main.js");
  assert.equal(execute(entry, ["version"]).version, expectedVersion);
  execute(entry, ["skill", "install"], false);
  const legacyHome = path.join(work, "legacy-add-home");
  const addTarget = path.join(legacyHome, ".codex", "skills", "using-tuda");
  execute(entry, ["add", "--agent", "codex", "--home", legacyHome, "--user-data-path", path.join(work, "legacy-app-data")]);
  assert.equal(execute(entry, ["skill", "status", "--target", addTarget]).current, true);
  assert.equal(execute(path.join(addTarget, ".runtime", "dist", "main.js"), ["version"]).version, expectedVersion);
  const a = path.join(work, "host-a/using-tuda"), b = path.join(work, "host-b/using-tuda");
  execute(entry, ["skill", "install", "--target", a, "--agent", "arbitrary-agent"]);
  execute(entry, ["skill", "install", "--target", b, "--agent", "generic"]);
  assert.equal(execute(entry, ["skill", "install", "--target", a]).changed, false);
  assert.equal(execute(entry, ["skill", "status", "--target", a]).current, true);
  const receipt = path.join(a, ".tuda-skill.json");
  const legacyReceipt = JSON.parse(await readFile(receipt, "utf8"));
  await writeFile(receipt, JSON.stringify({ ...legacyReceipt, package: "@petercjl/tuda" }));
  const status = execute(entry, ["skill", "status", "--target", a]);
  assert.equal(status.managed, true);
  assert.equal(status.current, false);
  assert.equal(execute(entry, ["skill", "update", "--target", a]).changed, true);
  assert.equal(JSON.parse(await readFile(receipt, "utf8")).package, "@lumyne/tuda-cli");
  const legacyMetadata = `interface:
  display_name: "Using Tuda"
  short_description: "手动调用 Tuda，生成编辑图片视频、管理画板素材并验证交付"
  default_prompt: "Use $using-tuda to complete my request with Tuda and validate the delivered assets."
policy:
  allow_implicit_invocation: false
`;
  const aMetadata = path.join(a, "agents/openai.yaml");
  const bMetadata = path.join(b, "agents/openai.yaml");
  await writeFile(aMetadata, legacyMetadata);
  const customizedMetadata = legacyMetadata.replace("Using Tuda", "My Tuda");
  await writeFile(bMetadata, customizedMetadata);
  await rm(path.join(a, ".runtime/dist/main.js"));
  assert.equal(execute(entry, ["skill", "status", "--target", a]).current, false);
  assert.equal(execute(entry, ["skill", "update", "--target", a]).changed, true);
  assert.match(await readFile(aMetadata, "utf8"), /allow_implicit_invocation: true/);
  await rm(path.join(b, ".runtime/dist/main.js"));
  assert.equal(execute(entry, ["skill", "update", "--target", b]).changed, true);
  assert.equal(await readFile(bMetadata, "utf8"), customizedMetadata);
  await writeFile(path.join(a, "SKILL.md"), "user changes", "utf8");
  execute(entry, ["skill", "update", "--target", a], false);
  assert.equal(await readFile(path.join(a, "SKILL.md"), "utf8"), "user changes");
  const unmanaged = path.join(work, "unmanaged/using-tuda");
  await mkdir(unmanaged, { recursive: true });
  await writeFile(path.join(unmanaged, "SKILL.md"), "user owned");
  execute(entry, ["skill", "install", "--target", unmanaged], false);
  await rm(bootstrap, { recursive: true, force: true });
  await rm(path.dirname(a), { recursive: true, force: true });
  const ownEntry = path.join(b, ".runtime/dist/main.js");
  assert.equal(execute(ownEntry, ["version"]).version, expectedVersion);
  assert.equal(execute(ownEntry, ["doctor"]).runtimeReady, true);
  const result = { ok: true, packedInstall: true, explicitTarget: true, arbitraryHost: true, noOp: true, sameVersionRepair: true, localEditsPreserved: true, unmanagedPreserved: true, physicalHostIsolation: true };
  console.log(JSON.stringify(result, null, 2));
} finally { await rm(work, { recursive: true, force: true }); }
