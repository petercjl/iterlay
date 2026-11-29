import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { ensurePortableSkillSystem } from "../electron/agents/portable-skill-system.js";
import { confirmsSkillPlan, requestsSkillCreation, skillCreationWorkflow } from "../electron/agents/skill-creation-workflow.js";

describe("Tuda system Skill creator", () => {
  it("recognizes the original natural request and preserves npm routing", () => {
    expect(requestsSkillCreation("我需要创建一个skill，这个skill根据输入的滑雪服的产品图生成海报。")).toBe(true);
    expect(requestsSkillCreation("更新 @lumyne/portable-skill-creator")).toBe(false);
    expect(requestsSkillCreation("生成滑雪服海报")).toBe(false);
    expect(confirmsSkillPlan("确认第 2 版", 1)).toBe(false);
    expect(confirmsSkillPlan("确认第 1 版", 1)).toBe(true);
    expect(confirmsSkillPlan("确认，开始创建", 1)).toBe(true);
    expect(confirmsSkillPlan("可以按照方案生成skill", 1)).toBe(true);
    expect(confirmsSkillPlan("确认第 1 版，但先不要创建", 1)).toBe(false);
  });

  it("installs bundled assets offline and gates writes on the reviewed revision", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "tuda-system-creator-"));
    try {
      const session = path.join(dir, "session");
      const system = await ensurePortableSkillSystem(dir);
      expect(system.version).toBe("0.2.2");
      expect(await readFile(system.skillPath, "utf8")).toContain("name: portable-skill-creator");
      const workflow = (instruction: string, sessionDir = session) => skillCreationWorkflow(system, dir, dir, sessionDir, instruction);
      const draft = await workflow("我需要创建一个 Skill");
      const prefix = { key: "sample", language: "zh-CN", title: "海报创建", summary: "设计", revision: 1,
        input: "商品图", output: "海报", openDecisions: [], scope: "本地", verification: "查看文件",
        knowledgeDesign: { mode: "hybrid", profile: "shareable", wikiAccess: "not-requested", entry: "references/index.md",
          strategyFiles: ["references/topics/poster.md"] },
        steps: [{ name: "规划", input: "商品", work: "规划任务", handoff: "文件", method: "按需求", evidence: "用户输入", decision: "独立策略", exception: "缺图追问", acceptance: "打开文件" }] };
      const publish = draft.tools.find(t => t.name === "publish_skill_plan")!;
      async function render(status: string) {
        const reply = await publish.execute("publish", { name: "sample", mode: "create",
          planJson: JSON.stringify({ ...prefix, status, openDecisions: status === "BLOCKED" ? ["待提供示例"] : [] })
        }, undefined, undefined, {} as never);
        expect(await draft.completeReview()).toContain("打开独立 HTML 规划页");
        return JSON.parse((reply.content[0] as { text: string }).text);
      }
      expect(() => draft.assertApproved("sample")).toThrow("用户确认");
      const rejected = await publish.execute("legacy", { name: "sample", mode: "create", planJson: JSON.stringify({
        ...prefix, status: "READY", knowledgeDesign: { ...prefix.knowledgeDesign, mode: "direct" }
      }) }, undefined, undefined, {} as never);
      expect((rejected.content[0] as { text: string }).text).toContain('"accepted":false');
      await render("BLOCKED");
      expect((await workflow("确认第 1 版")).context.approved).toBeUndefined();
      expect((await workflow("确认，开始创建")).confirmationNotice).toContain("还有待解决的问题");
      const ready = await render("READY");
      expect(ready.revision).toBe(2);
      expect(await readFile(ready.html, "utf8")).toContain("海报创建");
      expect((await workflow("确认第 1 版")).context.approved).toBeUndefined();
      expect((await workflow("确认第 2 版", path.join(dir, "other"))).context.approved).toBeUndefined();
      const approved = await workflow("确认第 2 版");
      expect(() => approved.assertApproved("sample")).not.toThrow();
      expect(approved.tools.some(t => t.name === "publish_skill_plan")).toBe(false);
      expect(() => approved.assertApproved("another")).toThrow();
      expect(() => approved.assertApproved("sample", "update")).toThrow();
      const skill = path.join(dir, "skills", "sample");
      await mkdir(skill, { recursive: true });
      await writeFile(path.join(skill, "SKILL.md"), "---\nname: sample\ndescription: test\n---\n\n在当前知识依赖节点按需读[策略入口](references/index.md)。\n\n[规划](planning/index.html)\n");
      const finalize = () => approved.tools.find(t => t.name === "finalize_skill_plan")!.execute("finish",
        { change: "新增示例", reason: "按方案写入", validation: "测试生成" }, undefined, undefined, {} as never);
      await expect(finalize()).rejects.toThrow("知识层文件缺失");
      await mkdir(path.join(skill, "references", "topics"), { recursive: true });
      await mkdir(path.join(skill, "references", "queries"), { recursive: true });
      for (const [relative, text] of Object.entries({
        "SCHEMA.md": "# Schema",
        "index.md": "[Query](queries/design.md)",
        "log.md": "# Log",
        "source-manifest.md": "Coverage: bootstrap\nSource classes: W/U/E/A\nRecompile when inputs change.",
        "queries/design.md": "[Strategy](../topics/poster.md)",
        "topics/poster.md": "# Poster strategy\nPreserve the product shape."
      })) await writeFile(path.join(skill, "references", relative), text);
      await finalize();
      expect(await readFile(path.join(skill, "planning", "index.html"), "utf8")).toContain("新增示例");
      expect((await workflow("确认第 2 版")).context.approved).toBeUndefined();
      const next = await render("READY");
      await writeFile(next.html, "tampered");
      expect((await workflow("确认第 3 版")).context.approved).toBeUndefined();
    } finally { await rm(dir, { recursive: true, force: true }); }
  }, 20000);
});
