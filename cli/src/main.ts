#!/usr/bin/env node
import { readFile, writeFile, mkdir, stat } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import path from "node:path";
import os from "node:os";
import { randomUUID } from "node:crypto";
import { handleManagement, automaticUpdateCheck, installSkill } from "./management.js";
import { runAdd, runRemove } from "./commands.js";
import { defaultUserDataPath } from "./paths.js";
import { connect, prepareDesktop } from "./runtime.js";
import { runDesktop } from "./desktop.js";
import { listWorkspaceTools } from "../../electron/workspace-tools.js";
import { assertInlineMediaByteLength } from "../../shared/media-import.js";
import type { CodingAgentId } from "../../shared/agent-integration.js";

const HELP = `Tuda CLI — 使用 App 保存的模型创作

tuda status                         工作区状态
tuda desktop prepare                准备桌面后台并返回不含凭证的实例身份
tuda desktop check                  检查桌面安装及可用稳定版本
tuda desktop install                首次安装 Tuda 桌面端
tuda desktop update                 更新已安装的 Tuda 桌面端
tuda providers list [--kind image]   已保存的模型服务（不包含密钥）
tuda providers show <id>             查看配置（不包含密钥）
tuda providers set --kind image|video|audio --provider <id> --model <id> [配置选项]
tuda providers default|remove <id> --kind video|audio
tuda models list --provider <id>     服务已保存的模型
tuda models set --kind video|audio --provider <id> --model <id> [--saved-model <id>]
配置：--type --name --base-url --voice --speech-endpoint --connection-provider
      --saved-model <id>（可重复） --default --api-key-env <变量名> | --api-key-stdin
      --clear-api-key 清除密钥；省略密钥参数则保留原凭证。audio 为独立 TTS 配置。
图片：--image-api-mode images|responses --image-task-protocol sync|task-id|business-id
      --generation-endpoint <路径> --reference-endpoint <路径> --supports-reference-images true|false
      --image-task-endpoint <包含 {id} 的查询路径，或 default>
tuda image generate --prompt <text> [--reference <file>] [--out <file>]
tuda image slice --path <managed-path> --rows 3 --columns 4 [--out <directory>]
tuda image edit --input <file> --prompt <text> [--out <file>]
tuda video generate --prompt <text> [--board <id>]
tuda tasks list|get|wait|cancel [task-id] [--kind video] [--out <file>]
tuda boards list|create|show|open [id] [--name <name>]
tuda assets list|import|export [--input <file>] [--path <managed-path>] [--out <file>]
tuda templates list|show [id]       查询可复用模板
tuda templates create --name <name> --prompt <rules>
tuda templates update <id> --prompt <rules>
模板字段：--description --category --mode --use-case；--input <JSON文件>
图片生成/编辑：--template <id> --prompt <本次内容>
tuda debug chats list|create|get|send|events|result|wait|cancel|respond [id]
  create --name <名称> [--board <id>]
  send <id> --prompt <内容> [--provider <文本模型ID>] [--request-id <id>] [--async]
  respond <id> --input '<包含 interactionId、action、values 的 JSON>'
tuda debug network [--conversation <id>]  实际模型请求元数据（不包含凭证）
tuda tools list                      完整操作目录及 JSON schema
tuda guard descriptor                离线输出 Guard 命令描述（不会安装或启用 Guard）
tuda call <operation> --input '<JSON>'  调用任意工作台操作
tuda add [--agent <id>]              安装 CLI Skill，迁移旧集成
tuda remove --agent <id>             移除 Skill

通用选项：--json --async --provider <id> --model <id> --board <id>
--user-data-path <path> --app-path <path> --no-launch --timeout <seconds> --startup-timeout <seconds>
默认自动启动隐藏后台服务，不显示 App 窗口；--no-launch 仅连接已有服务。
生成：--size auto --n 1 --quality high --background transparent
未指定 --board 时使用设置中的 CLI 默认画板；未配置时使用「CLI 创作」。
默认等待任务完成；Ctrl+C 只结束等待。已有输出文件不会覆盖，除非 --overwrite。`;

type Flags = Record<string, string[]>;
function parse(argv: string[]): { words: string[]; flags: Flags } {
  const words: string[] = [], flags: Flags = {};
  const bools = new Set(["json", "async", "no-launch", "overwrite", "help", "version", "default", "api-key-stdin", "clear-api-key"]);
  const values = new Set(["conversation", "template", "description", "category", "mode", "use-case", "expected-prompt", "agent", "home", "kind", "provider", "model", "prompt", "input", "out", "path", "board", "name", "size", "quality", "style", "background", "n", "reference", "ratio", "duration", "resolution", "timeout", "startup-timeout", "request-id", "app-path", "user-data-path", "type", "base-url", "voice", "speech-endpoint", "connection-provider", "saved-model", "api-key-env", "rows", "columns", "margin", "gap", "crops", "node"]);
  for (const flag of ["image-api-mode", "image-task-protocol", "image-task-endpoint", "generation-endpoint",
    "reference-endpoint", "supports-reference-images"]) values.add(flag);
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (!arg.startsWith("--")) { words.push(arg); continue; }
    const key = arg.slice(2);
    if (bools.has(key)) { flags[key] = ["true"]; continue; }
    if (!values.has(key)) throw new Error(`未知参数 --${key}。`);
    const value = argv[++i];
    if (!value || value.startsWith("--")) throw new Error(`参数 --${key} 缺少值。`);
    (flags[key] ??= []).push(value);
  }
  return { words, flags };
}
function record(value: unknown): Record<string, unknown> { return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {}; }
const moduleDir = path.dirname(fileURLToPath(import.meta.url));

function isDesktopLifecycleAction(action: string): action is "check" | "install" | "update" {
  return action === "check" || action === "install" || action === "update";
}

function desktopJson(value: unknown) {
  const json = JSON.stringify(value, null, 2);
  // Keep JSON readable by Windows PowerShell pipes that use legacy code pages.
  return process.platform === "win32" ? json.replace(/[^\x00-\x7f]/g, (unit) => `\\u${unit.charCodeAt(0).toString(16).padStart(4, "0")}`) : json;
}

async function handleDesktopLifecycle(args: string[]): Promise<boolean> {
  const [group, action, ...options] = args;
  if (group !== "desktop" || !isDesktopLifecycleAction(action)) return false;
  let appPath: string | undefined;
  let json = false;
  for (let index = 0; index < options.length; index++) {
    const option = options[index];
    if (option === "--json" && !json) json = true;
    else if (option === "--app-path" && appPath === undefined) {
      appPath = options[++index];
      if (!appPath || appPath.startsWith("--")) throw new Error("INVALID_OPTION: --app-path 缺少路径。");
    } else if (option === "--help") {
      process.stdout.write(`tuda desktop ${action} [--app-path <Mac .app 或 Windows 安装目录>] [--json]\n`);
      return true;
    } else throw new Error(`INVALID_OPTION: 无效或重复的参数 ${option}。`);
  }
  const result = await runDesktop(action, appPath);
  process.stdout.write((json ? desktopJson({ schemaVersion: 1, ok: true, data: result }) : JSON.stringify(result, null, 2)) + "\n");
  return true;
}
async function importFile(call: Awaited<ReturnType<typeof connect>>, file: string, boardId?: string): Promise<string> {
  const mime: Record<string, string> = { ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".webp": "image/webp", ".gif": "image/gif", ".mp4": "video/mp4", ".mov": "video/quicktime", ".webm": "video/webm" };
  const mimeType = mime[path.extname(file).toLowerCase()];
  if (!mimeType) throw new Error("不支持的素材文件格式。");
  const label = `素材「${path.basename(file)}」`;
  const info = await stat(file);
  if (!info.isFile()) throw new Error(`${label}不是普通文件。`);
  assertInlineMediaByteLength(info.size, label);
  const bytes = await readFile(file);
  // Recheck after reading in case the file changed since stat().
  assertInlineMediaByteLength(bytes.length, label);
  const result = await call(mimeType.startsWith("video/") ? "import_video" : "import_image", { dataUrl: `data:${mimeType};base64,${bytes.toString("base64")}`, ...(boardId ? { boardId } : {}) });
  if (typeof result === "string") return result;
  const r = record(result);
  const managed = r.path ?? r.videoPath ?? r.imagePath;
  if (typeof managed !== "string") throw new Error("素材导入未返回受管路径。");
  return managed;
}
async function exportFiles(call: Awaited<ReturnType<typeof connect>>, paths: string[], destination: string, overwrite: boolean): Promise<string[]> {
  if (!paths.length) throw new Error("没有可导出的素材。");
  const directory = paths.length > 1 || destination.endsWith(path.sep) || (await stat(destination).catch(() => null))?.isDirectory();
  const outputs: string[] = [];
  for (let i = 0; i < paths.length; i++) {
    const target = path.resolve(directory ? path.join(destination, `${i + 1}-${path.basename(paths[i])}`) : destination);
    const data = record(await call("read_asset", { path: paths[i] })).dataUrl;
    if (typeof data !== "string" || !/^data:[^;]+;base64,/u.test(data)) throw new Error("素材数据格式无效。");
    await mkdir(path.dirname(target), { recursive: true });
    await writeFile(target, Buffer.from(data.slice(data.indexOf(",") + 1), "base64"), { flag: overwrite ? "w" : "wx" });
    outputs.push(target);
  }
  return outputs;
}
async function main(): Promise<void> {
  if (await handleManagement(process.argv.slice(2))) return;
  if (await handleDesktopLifecycle(process.argv.slice(2))) return;
  const { words, flags } = parse(process.argv.slice(2));
  if (!(words[0] === "desktop" && words[1] === "prepare")) await automaticUpdateCheck();
  const get = (key: string) => flags[key]?.at(-1);
  if (flags.help || words[0] === "help" || (!words.length && !flags.version)) { process.stdout.write(HELP + "\n"); return; }
  if (flags.version || words[0] === "version") {
    const pkg = JSON.parse(await readFile(path.resolve(moduleDir, "../package.json"), "utf8")) as { version: string };
    process.stdout.write(pkg.version + "\n"); return;
  }
  const timeout = Number(get("timeout") ?? "600");
  if (!Number.isFinite(timeout) || timeout <= 0) throw new Error("--timeout 必须是正数。");
  const userDataPath = get("user-data-path") ?? process.env.TUDA_USER_DATA_PATH ?? defaultUserDataPath();
  const [group, action, id] = words;
  const output = (data: unknown) => process.stdout.write(JSON.stringify(flags.json ? { schemaVersion: 1, ok: true, data } : data, (key, value: unknown) => key === "previewImageDataUrls" ? undefined : value, 2) + "\n");
  if (group === "desktop" && action === "prepare") {
    output(await prepareDesktop({ userDataPath, appRoot: get("app-path"), noLaunch: Boolean(flags["no-launch"]),
      startupTimeoutMs: get("startup-timeout") === undefined ? Number(process.env.TUDA_STARTUP_TIMEOUT_MS ?? 120000) : Number(get("startup-timeout")) * 1000 }));
    return;
  }
  if (group === "guard" && action === "descriptor") {
    output(JSON.parse(await readFile(path.resolve(moduleDir,"../guard/command.tuda.json"),"utf8")));
    return;
  }
  if (group === "add" || group === "remove") {
    const agents = flags.agent as CodingAgentId[] | undefined;
    const supported = new Set(["codex", "claude-code", "workbuddy", "cursor", "windsurf", "cline", "roo-cline", "gemini-cli", "opencode"]);
    if (agents?.some((a) => !supported.has(a))) throw new Error("未知的 Coding Agent。");
    const options = { homeDir: get("home") ?? os.homedir(), userDataPath, agents: agents ?? null, bundledSkillPath: path.resolve(moduleDir, "../skills/using-tuda") };
    output(await (group === "add" ? runAdd({ ...options, installManagedSkill: installSkill }) : runRemove(options))); return;
  }
  if (group === "tools" && action === "list") { output(listWorkspaceTools()); return; }
  const call = await connect({ ...(get("startup-timeout") === undefined ? {} : { startupTimeoutMs: Number(get("startup-timeout")) * 1000 }), userDataPath, appRoot: get("app-path"), noLaunch: Boolean(flags["no-launch"]) || Boolean(process.env.TUDA_USER_DATA_PATH) || Boolean(get("user-data-path")) });
  if (group === "debug") {
    if (action === "network") { output(await call("debug_network", {conversationId:get("conversation")})); return; }
    if (action !== "chats" || !["list","create","get","send","events","result","wait","cancel","respond"].includes(id)) throw new Error("请使用 debug chats list|create|get|send|events|result|wait|cancel|respond 或 debug network。");
    const conversationId=words[3];
    if (!["list","create"].includes(id) && !conversationId) throw new Error("缺少对话 ID。");
    const args: Record<string,unknown> = {conversationId};
    if (id === "create") Object.assign(args,{name:get("name"),boardId:get("board")});
    if (id === "send") {
      if (!get("prompt")) throw new Error("send 需要 --prompt。");
      Object.assign(args,{prompt:get("prompt"),providerId:get("provider"),requestId:get("request-id") ?? randomUUID()});
    }
    if (id === "respond") { const input=record(JSON.parse(get("input") ?? "{}")); Object.assign(args,{interactionId:input.interactionId,action:input.action,values:input.values}); }
    let result=await call(`debug_chats_${id === "wait" ? "result" : id}`,args);
    if (id === "wait" || (id === "send" && !flags.async)) {
      const deadline=Date.now()+timeout*1000;
      while (["running"].includes(String(record(result).status))) {
        if (Date.now() >= deadline) throw new Error(`等待超时；请求仍在执行，请用 debug chats result ${conversationId} 读取，避免重复发送。`);
        await new Promise(resolve=>setTimeout(resolve,500));
        result=await call("debug_chats_result",{conversationId});
      }
    }
    output(result); return;
  }
  if (group === "status" || group === "doctor") { output(await call("status")); return; }
  if (group === "providers" && action === "list") { output(await call("list_providers", get("kind") ? { kind: get("kind") } : {})); return; }
  if (group === "providers" && action === "show") { output(await call("get_provider", { providerId: id ?? get("provider") })); return; }
  if ((group === "providers" && ["set", "default", "remove"].includes(action)) || (group === "models" && action === "set")) {
    const kind = get("kind");
    const imageSet = group === "providers" && action === "set" && kind === "image";
    if (!imageSet && kind !== "video" && kind !== "audio") throw new Error("请用 providers set --kind image 配置图片，或指定 --kind video / audio。");
    const input: Record<string, unknown> = { kind, action: action === "set" ? "upsert" : action, providerId: id ?? get("provider") };
    if (action !== "set" && !input.providerId) throw new Error("缺少 Provider ID。");
    if (imageSet && !input.providerId) throw new Error("配置图片请指定 --provider <id>。");
    const fields: Record<string, string> = { name: "name", type: "type", "base-url": "baseUrl", model: "model", voice: "voice", "speech-endpoint": "speechEndpoint", "connection-provider": "connectionProviderId" };
    for (const [flag, field] of Object.entries(fields)) if (get(flag) !== undefined) input[field] = get(flag) === "none" && flag === "connection-provider" ? "" : get(flag);
    const imageFields = { "image-api-mode": "apiMode", "image-task-protocol": "imageTaskProtocol", "image-task-endpoint": "imageTaskEndpoint",
      "generation-endpoint": "generationEndpoint", "reference-endpoint": "referenceEndpoint" };
    for (const [flag, field] of Object.entries(imageFields)) {
      const value = get(flag);
      if (value === undefined) continue;
      if (!imageSet) throw new Error(`--${flag} 仅用于 providers set --kind image。`);
      input[field] = flag === "image-task-endpoint" && value === "default" ? null : value;
    }
    const supportsReferences = get("supports-reference-images");
    if (supportsReferences !== undefined) {
      if (!imageSet || !["true", "false"].includes(supportsReferences))
        throw new Error("--supports-reference-images 仅用于图片配置，值须为 true 或 false。");
      input.supportsReferenceImages = supportsReferences === "true";
    }
    if (flags["saved-model"]) input.models = flags["saved-model"];
    if (flags.default) input.setDefault = true;
    const keySources = [Boolean(get("api-key-env")), Boolean(flags["api-key-stdin"]), Boolean(flags["clear-api-key"])].filter(Boolean).length;
    if (keySources > 1) throw new Error("密钥参数不能同时使用。");
    if (action !== "set" && (keySources || Object.keys(input).some((key) => !["kind", "action", "providerId"].includes(key)))) throw new Error("默认/删除操作不接受其它配置字段。");
    if (get("api-key-env")) {
      const key = process.env[get("api-key-env")!];
      if (!key?.trim()) throw new Error("指定的 API Key 环境变量为空或不存在。");
      input.apiKey = key.trim();
    }
    if (flags["api-key-stdin"]) {
      if (process.stdin.isTTY) throw new Error("请通过管道向 stdin 提供密钥。");
      const chunks: Buffer[] = []; let bytes = 0;
      for await (const chunk of process.stdin) {
        const buffer = Buffer.from(chunk as Uint8Array); bytes += buffer.length;
        if (bytes > 100_000) throw new Error("API Key 输入过长。");
        chunks.push(buffer);
      }
      const key = Buffer.concat(chunks).toString("utf8").trim();
      if (!key) throw new Error("API Key 输入为空；清除请使用 --clear-api-key。");
      input.apiKey = key;
    }
    if (flags["clear-api-key"]) input.apiKey = "";
    output(await call("configure_provider", input)); return;
  }
  if (group === "models" && action === "list") { output(await call("list_models", { providerId: get("provider") })); return; }
  if (group === "call") {
    if (!action || !listWorkspaceTools().some((tool) => tool.name === action)) throw new Error("未知的工作台操作，请运行 tuda tools list。");
    const args: unknown = JSON.parse(get("input") ?? "{}");
    if (!args || typeof args !== "object" || Array.isArray(args)) throw new Error("--input 必须是 JSON 对象。");
    output(await call(action, args as Record<string, unknown>)); return;
  }
  let result: unknown;
  const video = group === "video" || get("kind") === "video";
  if (group === "templates") {
    const methods: Record<string, string> = { list: "list_templates", show: "get_template", create: "create_template", update: "update_template" };
    if (!methods[action]) throw new Error("未知模板操作。");
    if (["show", "update"].includes(action) && !id) throw new Error("缺少模板 ID。");
    let input: Record<string, unknown> = {};
    if (get("input")) {
      const parsed: unknown = JSON.parse(await readFile(get("input")!, "utf8"));
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("模板文件必须是 JSON 对象。");
      input = parsed as Record<string, unknown>;
    }
    for (const [flag, field] of Object.entries({ name: "name", prompt: "prompt", description: "description", category: "category", mode: "mode", "use-case": "useCase", "expected-prompt": "expectedPrompt" })) {
      if (get(flag) !== undefined) input[field] = get(flag);
    }
    if (id) input.templateId = id;
    output(await call(methods[action], input)); return;
  }
  if (group === "boards") {
    const methods: Record<string, string> = { list: "list_boards", create: "create_board", show: "get_board", open: "open_board", active: "get_active_board" };
    if (!methods[action]) throw new Error("未知画板操作。");
    output(await call(methods[action], { boardId: id, name: get("name") })); return;
  }
  if (group === "assets") {
    if (action === "list") { output(await call("list_assets")); return; }
    if (action === "import" && get("input")) { output({ path: await importFile(call, get("input")!, get("board")) }); return; }
    if (action === "export" && get("path") && get("out")) { output({ paths: await exportFiles(call, [get("path")!], get("out")!, Boolean(flags.overwrite)) }); return; }
    throw new Error("素材操作缺少参数。运行 tuda help 查看用法。");
  }
  if (group === "image" && action === "slice") {
    if ([get("input"), get("path"), get("node")].filter(Boolean).length !== 1) throw new Error("切图须指定且仅指定 --input、--path 或 --node。");
    const args: Record<string, unknown> = {};
    for (const key of ["rows", "columns", "margin", "gap"]) if (get(key) !== undefined) args[key] = Number(get(key));
    if (get("crops")) args.crops = JSON.parse(get("crops")!);
    // Resolve/create the board only after local argument validation.
    if (args.crops === undefined && (!get("rows") || !get("columns"))) throw new Error("请指定 --rows 和 --columns，或 --crops JSON。");
    const boardId = get("board") ?? String(record(await call("resolve_generation_board")).boardId);
    args.boardId = boardId;
    if (get("node")) args.nodeId = get("node");
    else args.sourcePath = get("path") ?? await importFile(call, get("input")!, boardId);
    const sliced = record(await call("slice_image", args));
    if (get("out")) {
      try { sliced.exportedPaths = await exportFiles(call, (sliced.images as Array<{ path: string }>).map((image) => image.path), path.resolve(get("out")!) + path.sep, Boolean(flags.overwrite)); }
      catch (error) { throw new Error(`切图已保存到画板 ${boardId}；导出失败，可用 assets export 重试：${error instanceof Error ? error.message : String(error)}`); }
    }
    output(sliced); return;
  }
  if (group === "tasks" && action === "list") { output(await call("list_tasks")); return; }
  if (group === "tasks" && action === "cancel") {
    if (!id) throw new Error("缺少任务 ID。");
    if (video) throw new Error("视频远端取消不在此操作范围；仅停止等待不会停止远端任务。");
    output(await call("cancel_generation",{generationId:id})); return;
  }
  if (group === "tasks" && (action === "get" || action === "wait")) {
    if (!id) throw new Error("缺少任务 ID。");
    result = await call(video ? "get_video_generation_status" : "get_generation_status", video ? { videoGenerationId: id } : { generationId: id });
    if (action === "get") { const r = record(result); delete r.previewImageDataUrls; output(r); return; }
  } else if ((group === "image" && (action === "generate" || action === "edit")) || (group === "video" && action === "generate")) {
    if (video && get("template")) throw new Error("--template 目前只支持图片生成和编辑。");
    if (!get("prompt")?.trim()) throw new Error("缺少 --prompt。");
    if (action === "edit" && !get("input")) throw new Error("缺少 --input。");
    let boardId = get("board");
    if (!boardId) {
      boardId = String(record(await call("resolve_generation_board")).boardId);
    }
    const args: Record<string, unknown> = { templateId: get("template"), boardId, prompt: get("prompt"), providerId: get("provider"), model: get("model"), size: get("size"), quality: get("quality"), background: get("background"), style: get("style"), n: get("n") ? Number(get("n")) : 1 };
    if (flags.reference) args[video ? "referenceImagePaths" : "referencePaths"] = await Promise.all(flags.reference.map((file) => importFile(call, file, boardId)));
    if (action === "edit") { if (!get("input")) throw new Error("缺少 --input。"); args.sourcePath = await importFile(call, get("input")!, boardId); }
    if (video) { args.aspectRatio = get("ratio"); args.durationSeconds = get("duration") ? Number(get("duration")) : undefined; args.resolution = get("resolution"); }
    args.requestId = get("request-id") ?? randomUUID();
    if (!video) process.stderr.write(`提交请求 ${String(args.requestId)}\n`);
    try { result = await call(video ? "generate_video" : action === "edit" ? "edit_image" : "generate_image", args); }
    catch (error) { throw new Error(`${error instanceof Error ? error.message : String(error)}${video ? "" : `；请求 ID ${String(args.requestId)}，请先查询任务状态再决定是否重新生成。`}`); }
    if (flags.async) { output(result); return; }
  } else throw new Error("未知命令。运行 tuda help 查看用法。");
  let task = record(result);
  const taskId = task.generationId ?? task.videoGenerationId;
  if (typeof taskId !== "string") throw new Error("任务不存在或未返回任务 ID。");
  process.stderr.write(`任务 ${taskId}；Ctrl+C 结束等待，可用 tasks wait ${taskId}${video ? " --kind video" : ""} 继续。\n`);
  const deadline = Date.now() + timeout * 1000;
  while (!["succeeded", "completed", "failed", "cancelled", "interrupted", "unknown"].includes(String(task.status))) {
    if (Date.now() >= deadline) throw new Error(`等待超时，任务仍可查询：${taskId}`);
    await new Promise((resolve) => setTimeout(resolve, 1000));
    task = record(await call(video ? "get_video_generation_status" : "get_generation_status", video ? { videoGenerationId: taskId } : { generationId: taskId }));
  }
  delete task.previewImageDataUrls;
  if (["failed", "cancelled", "interrupted", "unknown"].includes(String(task.status))) throw new Error(`任务 ${taskId}：${String(task.error ?? task.status)}`);
  if (get("out")) {
    const paths = video ? [String(record(task.video).path)] : (task.images as Array<{ path: string }> ?? []).map((image) => image.path);
    try { task.exportedPaths = await exportFiles(call, paths, get("out")!, Boolean(flags.overwrite)); }
    catch (error) { throw new Error(`生成已完成，任务 ${taskId}；导出失败：${error instanceof Error ? error.message : String(error)}。可再次 tasks wait 导出。`); }
  }
  output(task);
}
void main().catch((error) => {
  const message = error instanceof Error ? error.message : String(error);
  if (process.argv.includes("--json")) {
    const payload = { schemaVersion: 1, ok: false, error: { code: /^([A-Z][A-Z0-9_]+):/.exec(message)?.[1] ?? "TUDA_ERROR", message } };
    const lifecycle = process.argv[2] === "desktop" && isDesktopLifecycleAction(process.argv[3]);
    process.stdout.write((lifecycle ? desktopJson(payload) : JSON.stringify(payload)) + "\n");
  }
  else process.stderr.write(`tuda：${message}\n`);
  process.exitCode = 1;
});
