import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { access, mkdir, mkdtemp, readFile, realpath, rename, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import path from "node:path";
import { promisify } from "node:util";
import { npmCliEntry, npmToolEnvironment } from "./npm-tools.js";

export const PORTABLE_CREATOR = "portable-skill-creator";
const packageName = "@lumyne/portable-skill-creator";
const require = createRequire(import.meta.url);
const exec = promisify(execFile);
const preparing = new Map<string, Promise<PortableSkillSystem>>();
const updating = new Map<string, Promise<PortableSkillSystem>>();

export interface PortableSkillSystem {
  root: string;
  version: string;
  skillPath: string;
  renderer: string;
  template: string;
  templateSkillPath: string;
}

function packageDirectory(name: string) {
  return process.resourcesPath && !process.defaultApp
    ? path.join(process.resourcesPath, "system-skill-packages", name)
    : path.dirname(require.resolve(name + "/package.json"));
}

export async function runPortableNode(root: string, entry: string, args: string[], signal?: AbortSignal) {
  const env = npmToolEnvironment(root);
  if (process.platform === "darwin") env.PATH = [env.PATH, "/opt/homebrew/bin", "/usr/local/bin", "/usr/bin"].filter(Boolean).join(path.delimiter);
  const { stdout } = await exec(process.execPath, [entry, ...args], {
    cwd: root, env: { ...env, PORTABLE_SKILL_STATE_DIR: path.join(root, "update-state") },
    signal, timeout: 120_000, windowsHide: true, maxBuffer: 2 * 1024 * 1024
  });
  return stdout;
}

const entrypoint = (dir: string) => path.join(dir, "bin", PORTABLE_CREATOR + ".mjs");
const skillEntry = (dir: string) => entrypoint(path.join(dir, ".runtime"));
async function jsonCommand(root: string, entry: string, args: string[], signal?: AbortSignal) {
  const result = JSON.parse(await runPortableNode(root, entry, [...args, "--json"], signal));
  if (result.ok !== true) throw new Error("portable-skill-creator 未通过检查。");
  return result;
}

async function install(root: string, source: string, dir: string, version: string, signal?: AbortSignal) {
  await mkdir(path.dirname(dir), { recursive: true, mode: 0o700 });
  const args = ["--agent", "tuda", "--target", dir];
  const status = await jsonCommand(root, entrypoint(source), ["skill", "status", ...args], signal);
  if (!status.current) await jsonCommand(root, entrypoint(source), ["skill", "install", ...args], signal);
  const receipt = await jsonCommand(root, skillEntry(dir), ["skill", "status", ...args], signal);
  if (!receipt.current || receipt.installedVersion !== version) throw new Error("系统 Skill 版本校验失败。");
  return resolveInstallation(root, dir, version);
}

async function resolveInstallation(root: string, dir: string, version: string): Promise<PortableSkillSystem> {
  const templateRoot = path.join(packageDirectory("@lumyne/skill-flow-explainer"), "skills", "skill-flow-explainer");
  const installation = {
    root, version, skillPath: path.join(dir, "SKILL.md"), renderer: path.join(dir, "scripts", "render-plan.mjs"),
    template: path.join(templateRoot, "assets", "report.html"), templateSkillPath: path.join(templateRoot, "SKILL.md")
  };
  await Promise.all([installation.skillPath, installation.renderer, installation.template, installation.templateSkillPath].map(file => access(file)));
  return installation;
}

const compatible = (version: string) => /^0\.[23]\.\d+$/.test(version);
function compareVersions(left: string, right: string) {
  const [, leftMinor, leftPatch] = left.split(".").map(Number);
  const [, rightMinor, rightPatch] = right.split(".").map(Number);
  return leftMinor - rightMinor || leftPatch - rightPatch;
}

export async function ensurePortableSkillSystem(agentDir: string) {
  await mkdir(agentDir, { recursive: true, mode: 0o700 });
  const root = path.join(await realpath(agentDir), "system-skills", PORTABLE_CREATOR);
  let pending = preparing.get(root);
  if (!pending) {
    pending = prepare(root).catch(error => { preparing.delete(root); throw error; });
    preparing.set(root, pending);
  }
  return pending;
}

async function prepare(root: string) {
  const source = packageDirectory(packageName);
  const { version } = JSON.parse(await readFile(path.join(source, "package.json"), "utf8")) as { version: string };
  await mkdir(root, { recursive: true, mode: 0o700 });
  const active = await readFile(path.join(root, "active.json"), "utf8").then(value => JSON.parse(value)).catch(() => null);
  if (active && typeof active.version === "string" && compatible(active.version) && compareVersions(active.version, version) >= 0
    && typeof active.generation === "string" && /^candidate-[a-zA-Z0-9]+$/.test(active.generation)) {
    const dir = path.join(root, active.generation, PORTABLE_CREATOR);
    const restored = await jsonCommand(root, skillEntry(dir), ["skill", "status", "--agent", "tuda", "--target", dir])
      .then(receipt => receipt.current && receipt.installedVersion === active.version ? resolveInstallation(root, dir, active.version) : null)
      .catch(() => null);
    if (restored) return restored;
  }
  return install(root, source, path.join(root, "bundled", version, PORTABLE_CREATOR), version);
}

export async function checkPortableSkillUpdate(system: PortableSkillSystem, signal?: AbortSignal) {
  const check = await jsonCommand(system.root, skillEntry(path.dirname(system.skillPath)), ["update", "check"], signal);
  return {
    current: system.version, latest: check.latest as string | undefined,
    available: typeof check.latest === "string" && compatible(check.latest) && compareVersions(check.latest, system.version) > 0
  };
}

export function updatePortableSkillSystem(system: PortableSkillSystem, version: string, signal?: AbortSignal) {
  const { root } = system;
  if (!compatible(version) || compareVersions(version, system.version) <= 0) throw new Error("请选择较新的兼容稳定版。");
  const previous = updating.get(root);
  if (previous) throw new Error("系统 Skill 更新正在进行。");
  const job = (async () => {
    const current = await preparing.get(root);
    if (!current || compareVersions(version, current.version) <= 0) throw new Error("系统 Skill 版本已变化，请重新检查。");
    const candidate = await mkdtemp(path.join(root, "candidate-"));
    await runPortableNode(root, npmCliEntry(), ["install", packageName + "@" + version, "--prefix", candidate, "--save-exact", "--ignore-scripts", "--no-audit", "--no-fund", "--registry=https://registry.npmjs.org"], signal);
    const source = path.join(candidate, "node_modules", packageName);
    const metadata = JSON.parse(await readFile(path.join(source, "package.json"), "utf8"));
    if (metadata.name !== packageName || metadata.version !== version) throw new Error("候选 npm 包身份不符。");
    const next = await install(root, source, path.join(candidate, PORTABLE_CREATOR), version, signal);
    await jsonCommand(root, skillEntry(path.dirname(next.skillPath)), ["doctor"], signal);
    const marker = path.join(root, "active-" + randomUUID() + ".json");
    await writeFile(marker, JSON.stringify({ version, generation: path.basename(candidate) }), { flag: "wx", mode: 0o600 });
    await rename(marker, path.join(root, "active.json"));
    preparing.set(root, Promise.resolve(next));
    return next;
  })();
  updating.set(root, job);
  return job.finally(() => updating.delete(root));
}

export function runPortableSkillCommand(system: PortableSkillSystem, args: string[], signal?: AbortSignal) {
  return jsonCommand(system.root, skillEntry(path.dirname(system.skillPath)), args, signal);
}
