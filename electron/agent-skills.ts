import { lstat, mkdir, open, readFile, realpath, rmdir, unlink } from "node:fs/promises";
import path from "node:path";
import { Type } from "typebox";
import type { ToolDefinition } from "./agents/coding-runtime.js";

export function createUserSkillTool(agentDir: string, loadedSkills: ReadonlyArray<{ name: string }>): ToolDefinition {
  const parameters = Type.Object({
    name: Type.String({ minLength: 1, maxLength: 64, description: "Skill 名称，同时用作目录名。使用小写英文字母、数字和单连字符。" }),
    description: Type.String({ minLength: 1, maxLength: 1024, description: "简述 Skill 的用途和触发场景。" }),
    instructions: Type.String({ minLength: 1, description: "完整的 Markdown 执行说明。工具会自动生成 SKILL.md 的 front matter。" })
  });
  return {
    name: "create_user_skill",
    label: "创建用户 Skill",
    description: "用户要求创建或保存一个新 Skill 时，将执行说明保存到当前账号和空间的用户 Skill 目录。工具创建 SKILL.md，保留已有 Skill。保存成功后，下一轮可在 Skill 菜单选择并使用。",
    parameters,
    executionMode: "sequential",
    execute: async (_id, { name, description, instructions }, signal) => {
      if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/u.test(name) || /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])$/u.test(name) || name.length > 64) {
        throw new Error("Skill 名称须为 1 至 64 个小写英文字母、数字或单连字符，且可用作目录名。");
      }
      const summary = description.trim();
      const body = instructions.trim();
      if (!summary || summary.length > 1024 || !body) throw new Error("请提供有效的 Skill 简介与执行说明。");
      if (loadedSkills.some((skill) => skill.name.toLowerCase() === name)) throw new Error(`已有同名 Skill：${name}。`);

      signal?.throwIfAborted();
      const root = path.join(agentDir, "skills");
      const rootInfo = await lstat(root);
      if (!rootInfo.isDirectory() || rootInfo.isSymbolicLink()) throw new Error("当前用户 Skill 目录不可写入，请检查目录设置。");
      const folder = path.join(root, name);
      try {
        await mkdir(folder, { mode: 0o700 });
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "EEXIST") throw new Error(`已有同名 Skill 目录：${name}。`);
        throw error;
      }

      const skillPath = path.join(folder, "SKILL.md");
      const markdown = `---\nname: ${JSON.stringify(name)}\ndescription: ${JSON.stringify(summary)}\n---\n\n${body}\n`;
      let created = false;
      try {
        const file = await open(skillPath, "wx", 0o600);
        created = true;
        try { await file.writeFile(markdown, "utf8"); } finally { await file.close(); }
      } catch (error) {
        if (created) await unlink(skillPath).catch(() => undefined);
        await rmdir(folder).catch(() => undefined);
        throw error;
      }
      return { content: [{ type: "text", text: JSON.stringify({ name, path: skillPath, availableNextTurn: true }) }], details: {} };
    }
  };
}

export function validateUserSkillTool(agentDir: string): ToolDefinition {
  return {
    name: "validate_user_skill",
    label: "校验用户 Skill",
    description: "使用 Tuda 实际的 Pi Skill 加载器只读校验当前账号和空间的本地 SKILL.md。返回格式问题和是否可加载。",
    parameters: Type.Object({
      path: Type.String({ minLength: 1, description: "本地 SKILL.md 的绝对路径，例如 create_user_skill 回执中的 path。" })
    }),
    execute: async (_id, { path: skillPath }, signal) => {
      signal?.throwIfAborted();
      const folder = path.isAbsolute(skillPath) && await localSkillFolder(agentDir, skillPath);
      if (!folder) throw new Error("请选择当前空间的本地 SKILL.md。");
      const filePath = path.join(folder, "SKILL.md");
      const { loadSkills, parseFrontmatter } = await import("./agents/coding-runtime.js");
      const { skills, diagnostics } = loadSkills({ cwd: folder, agentDir, skillPaths: [filePath], includeDefaults: false });
      const issues = diagnostics.map((diagnostic) => diagnostic.message);
      if (skills.length) {
        const { frontmatter, body } = parseFrontmatter(await readFile(filePath, "utf8"));
        if (frontmatter.name !== path.basename(folder)) issues.push("front matter 的 name 必须与目录名一致。");
        if (!body.trim()) issues.push("SKILL.md 缺少执行说明。");
      } else if (!issues.length) {
        issues.push("Pi 未能加载此 Skill。");
      }
      return {
        content: [{ type: "text", text: JSON.stringify({ valid: issues.length === 0, loadable: skills.length > 0, path: filePath, issues }) }],
        details: {}
      };
    }
  };
}

/** Resolve a Tuda-owned local Skill folder without following symlinks. */
export async function localSkillFolder(agentDir: string, skillPath: string): Promise<string | null> {
  const root = path.resolve(agentDir, "skills");
  const file = path.resolve(skillPath);
  const folder = path.dirname(file);
  if (path.basename(file) !== "SKILL.md" || path.dirname(folder) !== root) return null;
  try {
    const [rootStat, folderStat, fileStat] = await Promise.all([lstat(root), lstat(folder), lstat(file)]);
    if (!rootStat.isDirectory() || rootStat.isSymbolicLink() || !folderStat.isDirectory()
      || folderStat.isSymbolicLink() || !fileStat.isFile() || fileStat.isSymbolicLink()) return null;
    if (path.dirname(await realpath(folder)) !== await realpath(root)) return null;
    return folder;
  } catch { return null; }
}

export async function removeLocalSkill(agentDir: string, skillPath: string, operations: {
  confirm: (folder: string) => Promise<boolean>;
  trash: (folder: string) => Promise<void>;
}): Promise<boolean> {
  const folder = await localSkillFolder(agentDir, skillPath);
  if (!folder) throw new Error("该 Skill 来自共享目录或安装包，请在其来源中管理。仅可删除 Tuda 本地 Skill。");
  if (!await operations.confirm(folder)) return false;
  if (await localSkillFolder(agentDir, skillPath) !== folder) throw new Error("Skill 路径已变化，请刷新后重试。");
  await operations.trash(folder);
  return true;
}

export function selectedSkillCommand(skills: Array<{ filePath: string; name: string }>, skillPath: string | undefined, instruction: string): string {
  if (!skillPath) return instruction;
  const skill = skills.find((item) => path.resolve(item.filePath) === path.resolve(skillPath));
  if (!skill || skills.find((item) => item.name === skill.name) !== skill) {
    throw new Error("所选 Skill 未能加载或名称冲突，请刷新 Skill 看板后重试。");
  }
  return `/skill:${skill.name} ${instruction}`;
}
