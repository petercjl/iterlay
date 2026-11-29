import { validateSceneCollaborationRequest } from "../electron/application/assistant-request.js";
import { mkdtemp, mkdir, readFile, writeFile, symlink, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { createUserSkillTool, localSkillFolder, removeLocalSkill, selectedSkillCommand, validateUserSkillTool } from "../electron/agent-skills.js";

const roots: string[] = [];
afterEach(async () => { await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true }))); });
async function fixture() {
  const root = await mkdtemp(path.join(os.tmpdir(), "tuda-skill-manager-")); roots.push(root);
  const folder = path.join(root, "skills", "test-skill"); await mkdir(folder, { recursive: true });
  const file = path.join(folder, "SKILL.md"); await writeFile(file, "---\nname: test-skill\ndescription: Test\n---\nTest instructions");
  return { root, folder, file };
}
it("requires confirmation before moving a Tuda local Skill folder to Trash", async () => {
  const f = await fixture(), trash = vi.fn(async () => {});
  expect(await removeLocalSkill(f.root, f.file, { confirm: async () => false, trash })).toBe(false);
  expect(trash).not.toHaveBeenCalled();
  expect(await removeLocalSkill(f.root, f.file, { confirm: async () => true, trash })).toBe(true);
  expect(trash).toHaveBeenCalledWith(f.folder);
});
it("rejects shared paths, root deletion and symlink escapes", async () => {
  const f = await fixture();
  expect(await localSkillFolder(f.root, path.join(f.root, "SKILL.md"))).toBeNull();
  expect(await localSkillFolder(f.root, path.join(f.root, "skills", "SKILL.md"))).toBeNull();
  const external = path.join(f.root, "external"); await mkdir(external); await writeFile(path.join(external, "SKILL.md"), "external");
  await symlink(external, path.join(f.root, "skills", "linked"));
  expect(await localSkillFolder(f.root, path.join(f.root, "skills", "linked", "SKILL.md"))).toBeNull();
  await expect(removeLocalSkill(f.root, path.join(external, "SKILL.md"), { confirm: vi.fn(), trash: vi.fn() })).rejects.toThrow("仅可删除 Tuda 本地");
});
it("creates one user Skill and preserves existing and external Skills", async () => {
  const f = await fixture();
  const other = path.join(f.root, "external");
  await mkdir(other);
  await symlink(other, path.join(f.root, "skills", "linked"), "junction");
  const create = (name: string, agentDir = f.root) => createUserSkillTool(agentDir, [{ name: "shared-skill" }])
    .execute("create", { name, description: '用途: "测试"', instructions: "# 执行说明" }, undefined, undefined, {} as never);
  const original = await readFile(f.file, "utf8");
  await expect(create("test-skill")).rejects.toThrow("已有同名 Skill");
  await expect(create("shared-skill")).rejects.toThrow("已有同名 Skill");
  await expect(create("linked")).rejects.toThrow("已有同名 Skill");
  await expect(create("../outside")).rejects.toThrow("Skill 名称");
  await expect(create("com1")).rejects.toThrow("Skill 名称");
  expect(await readFile(f.file, "utf8")).toBe(original);
  const foreignRoot = path.join(f.root, "foreign");
  await mkdir(foreignRoot);
  await symlink(other, path.join(foreignRoot, "skills"), "junction");
  await expect(create("new-skill", foreignRoot)).rejects.toThrow("目录不可写入");
  await expect(readFile(path.join(other, "new-skill", "SKILL.md"))).rejects.toMatchObject({ code: "ENOENT" });

  const concurrent = await Promise.allSettled([create("new-skill"), create("new-skill")]);
  expect(concurrent.map((result) => result.status).sort()).toEqual(["fulfilled", "rejected"]);
  const target = path.join(f.root, "skills", "new-skill", "SKILL.md");
  expect(await localSkillFolder(f.root, target)).toBe(path.dirname(target));
  expect(await readFile(target, "utf8")).toContain("# 执行说明");
});
it("validates a local Skill with Pi and reports loadable files with invalid content", async () => {
  const f = await fixture();
  const validate = (skillPath: string) => validateUserSkillTool(f.root)
    .execute("validate", { path: skillPath }, undefined, undefined, {} as never);
  expect((await validate(f.file)).content).toEqual([
    { type: "text", text: JSON.stringify({ valid: true, loadable: true, path: f.file, issues: [] }) }
  ]);

  await writeFile(f.file, "---\nname: other-skill\ndescription: Test\n---\n");
  expect((await validate(f.file)).content).toEqual([
    { type: "text", text: JSON.stringify({ valid: false, loadable: true, path: f.file, issues: [
      "front matter 的 name 必须与目录名一致。",
      "SKILL.md 缺少执行说明。"
    ] }) }
  ]);
  await expect(validate(path.join(f.root, "SKILL.md"))).rejects.toThrow("当前空间");
});
it("routes an explicit Skill through Pi's command expansion and rejects stale or conflicting selections", () => {
  const skills = [{ name: "one", filePath: "/skills/one/SKILL.md" }];
  expect(selectedSkillCommand(skills, skills[0].filePath, "分析图片")).toBe("/skill:one 分析图片");
  expect(selectedSkillCommand(skills, undefined, "分析图片")).toBe("分析图片");
  expect(() => selectedSkillCommand(skills, "/missing/SKILL.md", "分析图片")).toThrow("未能加载");
  expect(() => selectedSkillCommand([...skills, { name: "one", filePath: "/other/SKILL.md" }], "/other/SKILL.md", "分析图片")).toThrow("名称冲突");
});

it("preserves explicit Skill selection through request validation", () => {
  const request = { instruction: "分析图片", workflowMode: "generate", referenceImages: [], currentFields: [], selectedSkillPath: "/skills/test/SKILL.md" };
  expect(validateSceneCollaborationRequest(request).selectedSkillPath).toBe(request.selectedSkillPath);
  expect(() => validateSceneCollaborationRequest({ ...request, selectedSkillPath: { path: "invalid" } })).toThrow("Skill 路径无效");
  expect(() => validateSceneCollaborationRequest({ ...request, selectedSkillPath: " " })).toThrow("Skill 路径无效");
});
