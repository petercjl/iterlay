import { createHash, randomUUID } from "node:crypto";
import { access, mkdir, readFile, realpath, rename, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { Type } from "typebox";
import { localSkillFolder } from "../agent-skills.js";
import type { InlineExtension, ToolDefinition } from "./coding-runtime.js";
import { checkPortableSkillUpdate, PORTABLE_CREATOR, runPortableNode, runPortableSkillCommand, updatePortableSkillSystem, type PortableSkillSystem } from "./portable-skill-system.js";
import type { PiAgentResourceOptions } from "../providers/text-assistant.js";

type KnowledgeDesign = {
  mode: "hybrid" | "knowledge-compiled";
  profile: "shareable" | "internal" | "platform" | "local";
  wikiAccess: "not-requested" | "user-authorized";
  entry: string;
  strategyFiles: string[];
};

type Plan = {
  revision: number;
  ledgerRevision: number;
  name: string;
  mode: "create" | "update";
  sha256: string;
  htmlSha256: string;
  status: "READY" | "BLOCKED";
  presented?: true;
  delivered?: true;
  directory: string;
  creatorVersion: string;
  knowledgeDesign?: KnowledgeDesign;
};

const digest = (value: string) => createHash("sha256").update(value).digest("hex");
const localName = /^[a-z0-9]+(?:-[a-z0-9]+)*$/u;
const result = (data: object) => ({ content: [{ type: "text" as const, text: JSON.stringify(data) }], details: {} });

function isKnowledgeDesign(value: unknown): value is KnowledgeDesign {
  if (!value || typeof value !== "object") return false;
  const { mode, profile, wikiAccess, entry, strategyFiles } = value as Partial<KnowledgeDesign>;
  return (mode === "hybrid" || mode === "knowledge-compiled")
    && /^(?:shareable|internal|platform|local)$/u.test(profile ?? "")
    && (wikiAccess === "not-requested" || wikiAccess === "user-authorized")
    && (entry === "references/index.md" || /^references\/queries\/(?:[\w-]+\/)*[\w-]+\.md$/u.test(entry ?? ""))
    && Array.isArray(strategyFiles) && strategyFiles.length > 0
    && strategyFiles.every(file => typeof file === "string" && /^references\/topics\/(?:[\w-]+\/)*[\w-]+\.md$/u.test(file));
}

export function requestsSkillCreation(instruction: string): boolean {
  const text = instruction.trim();
  if (/^\/skill:(?:portable-skill-creator|skill-creator)(?:\s|$)/i.test(text)) return true;
  if (/(?:安装|卸载|下载|升级|更新)\s*.*?(?:npm|@lumyne\/portable-skill-creator)/i.test(text)) return false;
  return /(?:创建|新建|制作|编写|写一个|做一个|保存|修改|更新|优化)[^。！？\n]{0,32}(?:\bskill\b|技能)|\b(?:create|build|write|make|update|revise|edit)\s+(?:\w+\s+){0,3}skills?\b/i.test(text);
}

function planConfirmation(instruction: string): number | "current" | undefined {
  const text = instruction.trim().replace(/[。.!！]+$/u, "").trim();
  const match = /^(?:好的[，,\s]*)?(?:我)?(?:确认|同意|通过|批准|按)\s*第?\s*(\d+)\s*版(?:规划|方案)?(?:[，,、\s]*(?:请)?(?:开始)?(?:创建|实施|执行|保存)(?:\s*Skill)?(?:吧)?)?$/iu.exec(text);
  if (match) return Number(match[1]);
  if (/^(?:好的[，,\s]*)?(?:我)?(?:确认|同意|通过|批准)(?:(?:这版|该版|当前版本)(?:规划|方案)?|(?:按|按照)(?:这版|当前)?(?:规划|方案))?(?:[，,、\s]*(?:请)?(?:可以)?(?:开始)?(?:创建|实施|执行|保存)(?:\s*Skill)?(?:吧)?)?$/iu.test(text)
    || /^(?:可以[，,\s]*)?(?:按|按照)(?:(?:这版|该版|当前)(?:规划|方案)?|规划|方案)(?:开始|去)?(?:创建|实施|执行|保存|生成\s*Skill)(?:\s*Skill)?(?:吧)?$/iu.test(text)
    || /^(?:confirm|approve)(?:[,\s]+(?:start|proceed)(?:\s+with creation)?)?$/iu.test(text)) return "current";
}

export function confirmsSkillPlan(instruction: string, revision: number): boolean {
  const confirmation = planConfirmation(instruction);
  return confirmation === "current" || confirmation === revision;
}

const inside = (root: string, target: string) => {
  const rel = path.relative(root, target);
  return rel !== ".." && !rel.startsWith(".." + path.sep) && !path.isAbsolute(rel);
};

async function canonicalPath(target: string): Promise<string> {
  try { return await realpath(target); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    const parent = path.dirname(target);
    return parent === target ? target : path.join(await canonicalPath(parent), path.basename(target));
  }
}

export async function skillCreationWorkflow(system: PortableSkillSystem, agentDir: string, cwd: string,
  sessionDir: string, instruction: string, interaction?: PiAgentResourceOptions["presentInteraction"], selectedCreator = false,
  getLoadedSkills?: () => ReadonlyArray<{ name: string; filePath: string }>) {
  const root = path.join(sessionDir, "skill-plans");
  const current = path.join(root, "current.json");
  const initial = await readFile(current, "utf8").then(value => JSON.parse(value) as Plan).catch(error => {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    return undefined;
  });
  const requested = selectedCreator || requestsSkillCreation(instruction);
  let active = initial;
  let approved: Plan | undefined;
  let reviewText: string | undefined;
  const dependencies = () => ["skill-creator", "skill-flow-explainer"].map(name => {
    const filePath = getLoadedSkills?.().find(skill => skill.name === name)?.filePath;
    return { name, filePath, ...(filePath && name === "skill-flow-explainer" ? {
      template: path.join(path.dirname(filePath), "assets", "report.html")
    } : {}) };
  });
  const verified = async (plan: Plan) => {
    if (!plan.presented || plan.delivered || plan.status !== "READY" || !isKnowledgeDesign(plan.knowledgeDesign)
      || plan.creatorVersion !== system.version || !inside(root, plan.directory)) return false;
    const [json, html] = await Promise.all(["plan.json", "plan.html"].map(file => readFile(path.join(plan.directory, file), "utf8")));
    return digest(json) === plan.sha256 && digest(html) === plan.htmlSha256
      && JSON.stringify(JSON.parse(json).knowledgeDesign) === JSON.stringify(plan.knowledgeDesign);
  };
  const confirmation = planConfirmation(instruction);
  let confirmationNotice: string | undefined;
  if (initial && !initial.delivered && confirmation !== undefined) {
    if (confirmation !== "current" && confirmation !== initial.revision) {
      confirmationNotice = "当前待审的是第 " + initial.revision + " 版，请确认这一版后再创建。";
    } else if (await verified(initial).catch(() => false)) {
      approved = initial;
    } else if (initial.status === "BLOCKED") {
      confirmationNotice = "第 " + initial.revision + " 版还有待解决的问题，无法开始创建。请补充规划中列出的信息。";
    } else if (!isKnowledgeDesign(initial.knowledgeDesign)) {
      confirmationNotice = "第 " + initial.revision + " 版是旧结构的规划。请先生成包含流程与策略知识层的新版规划，然后确认。";
    } else {
      confirmationNotice = "第 " + initial.revision + " 版暂时无法核验。请重新生成可审阅的规划后再确认。";
    }
  }

  function assertApproved(name: string, mode: Plan["mode"] = "create") {
    if (!approved || approved !== active || approved.name !== name || approved.mode !== mode) {
      throw new Error("请先交付文字与 HTML 规划，并由用户确认当前版本后再保存 Skill。");
    }
  }

  async function persist(plan: Plan) {
    const record = path.join(root, randomUUID() + ".json");
    await writeFile(record, JSON.stringify(plan), { flag: "wx", mode: 0o600 });
    await rename(record, current);
    active = plan;
  }

  const tools: ToolDefinition[] = [{
    name: "publish_skill_plan", label: "生成 Skill 审阅方案",
    description: "交付文字与独立 HTML。planJson 必须有 knowledgeDesign：mode (hybrid 或 knowledge-compiled)、profile、wikiAccess (not-requested 或 user-authorized)、entry (references/index.md 或查询页)、strategyFiles (references/topics/ 下的 Markdown 路径列表)。策略应与主流程分开，并注明按需读法。openDecisions 只记录真正阻塞实施的决定。",
    parameters: Type.Object({
      name: Type.String({ minLength: 1, maxLength: 64 }),
      mode: Type.Union([Type.Literal("create"), Type.Literal("update")]),
      planJson: Type.String({ minLength: 2, maxLength: 200_000 })
    }),
    executionMode: "sequential",
    execute: async (_id, { name, mode, planJson }, signal) => {
      if (approved) throw new Error("当前方案已由用户确认。请按此版本创建或更新 Skill。");
      if (!localName.test(name)) throw new Error("请使用小写字母、数字和单连字符作为 Skill 名。");
      const plan = JSON.parse(planJson);
      if (!plan || typeof plan !== "object" || Array.isArray(plan) || !["READY", "BLOCKED"].includes(plan.status)) {
        throw new Error("计划需要有效的规划工件 JSON，并标注 READY 或 BLOCKED。");
      }
      if (!isKnowledgeDesign(plan.knowledgeDesign)) {
        return result({ accepted: false, correction: "请补齐 knowledgeDesign：默认 hybrid、profile、wikiAccess、本地入口和策略文件路径。流程和策略分开，未获得明确授权时使用 not-requested。" });
      }
      const knowledgeDesign: KnowledgeDesign = plan.knowledgeDesign;
      if (system.version.startsWith("0.2.")) {
        plan.scope += "\n\n知识层：" + knowledgeDesign.mode + " / " + knowledgeDesign.profile
          + "。企业 Wiki：" + (knowledgeDesign.wikiAccess === "user-authorized" ? "用户已授权" : "本次未请求")
          + "。读取入口：" + knowledgeDesign.entry + "。策略文件：" + knowledgeDesign.strategyFiles.join("、") + "。";
      }
      if (plan.status === "READY" && Array.isArray(plan.openDecisions) && plan.openDecisions.length) {
        if (plan.openDecisions.every((item: unknown) => typeof item === "string" && /^(?:建议(?!先)|推荐|默认)/u.test(item.trim()))) {
          plan.summary += "\n\n随本版一起审阅的建议设置：" + plan.openDecisions.join(" ");
          plan.openDecisions = [];
        } else {
          return result({ accepted: false, correction: "将可由整份方案一并确认的默认值写入步骤或 summary。只有缺少的信息确实让实施无法继续时才用 BLOCKED，并列出该问题。" });
        }
      }
      const previousLedger = mode === "update" ? await readFile(path.join(agentDir, "skills", name, "planning", "plan.json"), "utf8")
        .then(value => JSON.parse(value) as { revision: number }).catch(error => {
          if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
          return undefined;
        }) : undefined;
      const revision = Math.max(active?.revision ?? 0, previousLedger?.revision ?? 0) + 1;
      const ledgerRevision = previousLedger ? previousLedger.revision + 1 : revision;
      const directory = path.join(root, "revision-" + revision + "-" + randomUUID());
      await mkdir(directory, { recursive: true, mode: 0o700 });
      const json = JSON.stringify({ ...plan, revision: ledgerRevision,
        ...(ledgerRevision !== revision ? { summary: "本轮审阅编号 " + revision + "。 " + plan.summary } : {}) }, null, 2) + "\n";
      const jsonPath = path.join(directory, "plan.json");
      const htmlPath = path.join(directory, "plan.html");
      await writeFile(jsonPath, json, { flag: "wx", mode: 0o600 });
      const markdown = await runPortableNode(system.root, system.renderer, [jsonPath, htmlPath, system.template], signal);
      const html = await readFile(htmlPath, "utf8");
      await persist({ revision, ledgerRevision, name, mode, sha256: digest(json), htmlSha256: digest(html), status: plan.status, directory, creatorVersion: system.version, knowledgeDesign });
      const next = plan.status === "READY" ? "审阅后可以回复「确认，开始创建」或「确认第 " + revision + " 版」。" : "待解决上面的问题后，可以继续修订规划。";
      reviewText = markdown.trim() + "\n\n[打开独立 HTML 规划页](<" + htmlPath + ">)\n\n" + next;
      return { ...result({ revision, status: plan.status, markdown, planJson: jsonPath, html: htmlPath,
        next: "Tuda 将交付同版文字和 HTML。请结束本轮并等待用户。" }), terminate: true };
    }
  }, {
    name: "finalize_skill_plan", label: "保存 Skill 规划记录",
    description: "批准并实施、校验通过后，用便携创建器原版脚本将同版规划与变更记录存到目标 Skill 的 planning/index.html。",
    parameters: Type.Object({
      change: Type.String({ minLength: 1, maxLength: 2000 }),
      reason: Type.String({ minLength: 1, maxLength: 2000 }),
      validation: Type.String({ minLength: 1, maxLength: 4000 })
    }),
    executionMode: "sequential",
    execute: async (_id, { change, reason, validation }, signal) => {
      if (!approved || approved !== active || !await verified(approved)) throw new Error("需要本轮已确认的规划。");
      const plan = approved;
      const design = plan.knowledgeDesign;
      if (!design) throw new Error("请先确认包含知识层的规划。");
      const file = path.join(agentDir, "skills", plan.name, "SKILL.md");
      const dir = await localSkillFolder(agentDir, file);
      const instructions = dir ? await readFile(file, "utf8") : "";
      if (!dir || !instructions.includes("(planning/index.html)")) {
        throw new Error("请先实现并校验本地 Skill，在正文中加入 planning/index.html 链接。");
      }
      if (![...instructions.matchAll(/\]\((references\/[^)\s#]+\.md)(?:#[^)]*)?\)/gu)].some(match => match[1] === design.entry)) {
        throw new Error("SKILL.md 缺少已确认的知识层入口链接：" + design.entry);
      }
      const root = await realpath(dir);
      for (const relative of [design.entry, ...design.strategyFiles]) {
        const target = await realpath(path.join(root, relative)).catch(() => null);
        if (!target || !inside(path.join(root, "references"), target) || !(await readFile(target, "utf8").catch(() => "")).trim()) {
          throw new Error("已确认的知识层文件缺失或为空：" + relative);
        }
      }
      await runPortableSkillCommand(system, ["validate", "--path", dir, "--profile", design.profile, "--mode", design.mode], signal);
      const date = new Date();
      const day = [date.getFullYear(), date.getMonth() + 1, date.getDate()].map((n, i) => String(n).padStart(i === 0 ? 4 : 2, "0")).join("-");
      const record = path.join(plan.directory, "delivery-" + randomUUID() + ".json");
      const hasLedger = await readFile(path.join(dir, "planning", "receipt.json"), "utf8").then(() => true).catch(error => {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
        return false;
      });
      await writeFile(record, JSON.stringify({ approval: { revision: plan.ledgerRevision, planSha256: plan.sha256 },
        kind: plan.mode === "create" ? "created" : hasLedger ? "updated" : "baseline", date: day, change, reason,
        validation: validation + "\nTuda 已按批准的 " + design.mode + " 模式验证本地目录与策略文件。" }), { flag: "wx", mode: 0o600 });
      const templateVersion = JSON.parse(await readFile(path.join(path.dirname(system.templateSkillPath), "manifest.json"), "utf8")).version;
      await runPortableNode(system.root, path.join(path.dirname(system.renderer), "sync-plan.mjs"),
        [dir, path.join(plan.directory, "plan.json"), record, system.template, templateVersion], signal);
      await persist({ ...plan, delivered: true });
      return result({ revision: plan.revision, path: path.join(dir, "planning", "index.html") });
    }
  }, {
    name: "run_skill_creator_checks", label: "运行创建器预检或验证",
    description: "执行当前系统 portable-skill-creator 的预检或校验。prepare 返回当前运行实际加载的依赖路径，直接按返回的 filePath 读取，不需要搜索、猜测或到用户目录寻找系统 Skill。",
    parameters: Type.Object({
      action: Type.Union([Type.Literal("prepare"), Type.Literal("validate")]),
      directory: Type.Optional(Type.String()),
      profile: Type.Optional(Type.Union([Type.Literal("shareable"), Type.Literal("internal"), Type.Literal("platform"), Type.Literal("local")])),
      mode: Type.Optional(Type.Union([Type.Literal("hybrid"), Type.Literal("knowledge-compiled")]))
    }),
    execute: async (_id, { action, directory, profile, mode }, signal) => {
      if (action === "prepare") {
        if (!getLoadedSkills) return result(await runPortableSkillCommand(system, ["prepare"], signal));
        const resolved = await Promise.all(dependencies().map(async dependency => {
          const { filePath, template } = dependency;
          const available = filePath && await Promise.all([access(filePath), ...(template ? [access(template)] : [])])
            .then(() => true).catch(() => false);
          return { ...dependency, status: available ? "resolved" : "missing" };
        }));
        const missing = resolved.filter(dependency => dependency.status === "missing").map(dependency => dependency.name);
        if (missing.length) return result({ ok: false, code: "DEPENDENCY_MISSING", missing, dependencies: resolved });
        return result({ ...await runPortableSkillCommand(system, ["prepare"], signal), dependencies: resolved });
      }
      const localRoot = path.join(agentDir, "skills");
      if (!directory || !path.isAbsolute(directory) || path.dirname(await realpath(directory)) !== await realpath(localRoot)) {
        throw new Error("请指定当前空间的本地 Skill 目录。");
      }
      const design = approved?.knowledgeDesign;
      if (approved && await realpath(directory) !== await canonicalPath(path.join(localRoot, approved.name))) {
        throw new Error("请校验当前规划确认的 Skill 目录。");
      }
      return result(await runPortableSkillCommand(system, ["validate", "--path", directory, "--profile", design?.profile ?? profile ?? "shareable",
        "--mode", design?.mode ?? mode ?? "hybrid"], signal));
    }
  }, {
    name: "manage_system_skill_creator", label: "检查或更新系统 Skill 创建器",
    description: "检查或更新 Tuda 当前空间的系统 portable-skill-creator。更新使用内置 npm，并由用户在 Tuda 确认；通过校验后下一轮启用。",
    parameters: Type.Object({ action: Type.Union([Type.Literal("check"), Type.Literal("update")]) }),
    executionMode: "sequential",
    execute: async (_id, { action }, signal) => {
      const check = await checkPortableSkillUpdate(system, signal);
      if (action === "check" || !check.available || !check.latest) return result(check);
      const response = await interaction?.({ type: "confirm", title: "更新系统 Skill 创建器",
        description: "从 " + check.current + " 更新至 " + check.latest + "，更新验证通过后下一轮使用。",
        confirmLabel: "更新", cancelLabel: "取消" });
      if (response?.action !== "submit") return result({ ...check, cancelled: true });
      const updated = await updatePortableSkillSystem(system, check.latest, signal);
      return result({ version: updated.version, availableNextTurn: true });
    }
  }];

  const guard: InlineExtension = {
    name: "tuda-skill-plan-guard",
    factory: pi => {
      pi.on("tool_call", async event => {
        if (!["write", "edit"].includes(event.toolName) || !("path" in event.input) || typeof event.input.path !== "string") return;
        const localRoot = path.join(agentDir, "skills");
        const raw = event.input.path.replace(/^~(?=[\\/])/u, os.homedir());
        const target = path.resolve(cwd, raw);
        const [resolvedRoot, resolvedTarget] = await Promise.all([canonicalPath(localRoot), canonicalPath(target)]);
        if (!inside(localRoot, target) && !inside(resolvedRoot, resolvedTarget)) return;
        if (!approved || approved !== active || !inside(path.join(resolvedRoot, approved.name), resolvedTarget)) {
          return { block: true, reason: "写入本地用户 Skill 前，请交付文字与 HTML 规划，等用户确认本版后再修改该目标。" };
        }
      });
    }
  };

  return { tools: approved ? tools.filter(tool => tool.name !== "publish_skill_plan") : tools, guard, assertApproved, confirmationNotice, dependencies,
    get deliveryPending() { return Boolean(approved && !active?.delivered); },
    get review() { return reviewText && active ? { revision: active.revision, status: active.status } : undefined; },
    completeReview: async () => {
      if (reviewText && active) await persist({ ...active, presented: true });
      return reviewText;
    },
    useCreator: requested || Boolean(initial && !initial.delivered && (approved || /(?:规划|方案|改版|第\s*\d+\s*版)/u.test(instruction))),
    context: { version: system.version, skillPath: system.skillPath, templateSkillPath: system.templateSkillPath,
      pending: initial && !initial.delivered ? { revision: initial.revision, target: initial.name, mode: initial.mode, status: initial.status,
        planJson: path.join(initial.directory, "plan.json"), html: path.join(initial.directory, "plan.html") } : undefined,
      approved: approved ? { revision: approved.revision, target: approved.name, sha256: approved.sha256, knowledgeDesign: approved.knowledgeDesign } : undefined } };
}
