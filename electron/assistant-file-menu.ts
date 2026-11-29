import { execFile, spawn } from "node:child_process";
import { copyFile, open, realpath, stat } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import { app, BrowserWindow, clipboard, dialog, ipcMain, Menu, shell, type MenuItemConstructorOptions } from "electron";
import { resolveAppLocale } from "../shared/i18n.js";
import type { AppSettings } from "../shared/types.js";

const execute = promisify(execFile);
const maxTextBytes = 1024 * 1024;

async function openWith(window: BrowserWindow, file: string, title: string): Promise<void> {
  const mac = process.platform === "darwin";
  const windows = process.platform === "win32";
  const selected = await dialog.showOpenDialog(window, {
    title,
    ...(mac && { defaultPath: "/Applications" }),
    properties: ["openFile"],
    ...(mac || windows ? { filters: [{ name: title, extensions: [mac ? "app" : "exe"] }] } : {})
  });
  if (selected.canceled || !selected.filePaths[0]) return;
  const application = selected.filePaths[0];
  if (mac) {
    await execute("/usr/bin/open", ["-a", application, file], { timeout: 15_000 });
    return;
  }
  await new Promise<void>((resolve, reject) => {
    const child = spawn(application, [file], { detached: true, stdio: "ignore" });
    child.once("error", reject);
    child.once("spawn", () => { child.unref(); resolve(); });
  });
}

async function copyText(file: string, error: string): Promise<void> {
  const handle = await open(file, "r");
  try {
    const buffer = Buffer.alloc(maxTextBytes + 1);
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
    const bytes = buffer.subarray(0, bytesRead);
    if (bytesRead > maxTextBytes || bytes.includes(0)) throw new Error(error);
    let text: string;
    try { text = new TextDecoder("utf-8", { fatal: true }).decode(bytes); } catch { throw new Error(error); }
    clipboard.writeText(text);
  } finally {
    await handle.close();
  }
}

export function registerAssistantFileMenu(language: () => AppSettings["language"]): void {
  ipcMain.handle("assistant:showFileMenu", async (event, input: unknown): Promise<void> => {
    const zh = resolveAppLocale(language(), app.getLocale()) === "zh-CN";
    const label = (cn: string, en: string) => zh ? cn : en;
    if (typeof input !== "string" || input.length > 4096 || /[\0\r\n]/u.test(input) ||
        !(process.platform === "win32" ? /^[a-z]:[\\/]/i : /^\/(?![\\/])/u).test(input)) {
      throw new Error(label("文件路径无效。", "Invalid local file path."));
    }
    const target = path.normalize(input);
    const status = await stat(target).catch(() => null);
    if (!status?.isFile() && !status?.isDirectory()) throw new Error(label("找不到该文件或文件夹。", "This file or folder was not found."));
    const window = BrowserWindow.fromWebContents(event.sender);
    if (!window || window.isDestroyed()) return;

    const file = status.isFile();
    let selected: (() => void | Promise<void>) | undefined;
    const item = (name: string, action: () => void | Promise<void>, enabled = true): MenuItemConstructorOptions =>
      ({ label: name, enabled, click: () => { selected = action; } });
    const chooseApp = label("选择应用打开…", "Open With…");
    const menu = Menu.buildFromTemplate([
      item(file ? label("用默认应用打开", "Open in Default App") : label("打开文件夹", "Open Folder"), async () => {
        if (await shell.openPath(target)) throw new Error(label("无法打开该文件或文件夹。", "Could not open this file or folder."));
      }),
      item(chooseApp, () => openWith(window, target, chooseApp), file),
      { type: "separator" },
      item(label("另存为…", "Save As…"), async () => {
        const result = await dialog.showSaveDialog(window, {
          defaultPath: path.join(app.getPath("downloads"), path.basename(target)),
          properties: ["showOverwriteConfirmation"]
        });
        if (result.canceled || !result.filePath || result.filePath === target) return;
        if (await realpath(result.filePath).catch(() => null) === await realpath(target)) return;
        await copyFile(target, result.filePath);
      }, file),
      item(label("复制文件路径", "Copy File Path"), () => clipboard.writeText(target)),
      item(label("复制文件内容", "Copy File Contents"),
        () => copyText(target, label("只能复制 1 MB 以内的 UTF-8 文本文件。", "Only UTF-8 text up to 1 MB can be copied.")),
        file && status.size <= maxTextBytes),
      item(process.platform === "darwin" ? label("在 Finder 中显示", "Show in Finder") :
        label("在文件管理器中显示", "Show in File Manager"), () => shell.showItemInFolder(target))
    ]);
    await new Promise<void>((resolve) => { menu.popup({ window, callback: resolve }); });
    if (!window.isDestroyed()) await selected?.();
  });
}
