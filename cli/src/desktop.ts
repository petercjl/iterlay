import { execFile } from "node:child_process";
import { lstat, mkdir, mkdtemp, readdir, realpath, rename, rm } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import { DirectDownloadDriver } from "../../electron/updater/driver.js";
import { NpmUpdateApiClient } from "../../electron/updater/npm-api-client.js";
import { compareVersions } from "../../shared/app-update.js";
import { BRAND } from "../../shared/brand.js";
import { candidateTudaAppRoots } from "./paths.js";

const run = promisify(execFile);
const bundleId = "io.github.petercjl.tuda";
const versionPattern = /^\d+\.\d+\.\d+(?:-[0-9a-z.-]+)?$/i;
type Action = "check" | "install" | "update";

async function entryInfo(filename: string) {
  return lstat(filename).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return null;
    throw error;
  });
}

async function powershell(script: string, appPath?: string, installer?: string) {
  const program = path.join(process.env.SystemRoot || "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
  const command = Buffer.from(`$ErrorActionPreference = 'Stop'; [Console]::OutputEncoding = [System.Text.Encoding]::UTF8; ${script}`, "utf16le").toString("base64");
  const { stdout } = await run(program, ["-NoProfile", "-NonInteractive", "-EncodedCommand", command], {
    windowsHide: true, timeout: installer ? undefined : 15_000,
    env: { ...process.env, TUDA_DESKTOP_TARGET: appPath, TUDA_DESKTOP_INSTALLER: installer }
  });
  return stdout.trim();
}

async function installedVersion(appPath: string): Promise<string | null> {
  const directory = await entryInfo(appPath);
  if (!directory) return null;
  const mac = process.platform === "darwin";
  const invalid = () => new Error(`DESKTOP_TARGET_INVALID: 无法确认该目录是 Tuda 安装：${appPath}`);
  if (!directory.isDirectory()) throw invalid();
  const binary = await entryInfo(path.join(appPath, mac ? "Contents/MacOS/Tuda" : "Tuda.exe"));
  // NSIS can reuse an empty directory left by Windows uninstall, without renaming it.
  if (!mac && !binary && (await readdir(appPath)).length === 0) return null;
  if (!binary?.isFile()) throw invalid();

  let version: string;
  if (mac) {
    const plist = path.join(appPath, "Contents/Info.plist");
    const read = async (key: string) => (await run("/usr/libexec/PlistBuddy", ["-c", `Print ${key}`, plist])).stdout.trim();
    if (await read("CFBundleIdentifier").catch(() => "") !== bundleId) throw invalid();
    version = await read("CFBundleShortVersionString").catch(() => "");
  } else {
    version = (await powershell("$v = (Get-Item -LiteralPath (Join-Path $env:TUDA_DESKTOP_TARGET 'Tuda.exe')).VersionInfo; if ($v.ProductName -eq 'Tuda') { $v.ProductVersion }", appPath)).replace(/^(\d+\.\d+\.\d+)\.0$/, "$1");
  }
  if (!versionPattern.test(version)) throw invalid();
  return version;
}

async function targetPath(explicitPath?: string): Promise<string> {
  if (explicitPath) {
    const target = path.resolve(explicitPath);
    if (target === path.parse(target).root || (process.platform === "darwin" && !target.endsWith(".app"))) {
      throw new Error("DESKTOP_TARGET_INVALID: 请指定 Tuda 的 .app 路径（Mac）或安装目录（Windows）。");
    }
    return target;
  }
  const candidates = candidateTudaAppRoots();
  if (process.platform === "win32") {
    const locations = await powershell(String.raw`$keys = @('HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\*', 'HKLM:\Software\Microsoft\Windows\CurrentVersion\Uninstall\*', 'HKLM:\Software\WOW6432Node\Microsoft\Windows\CurrentVersion\Uninstall\*'); Get-ItemProperty -Path $keys -ErrorAction SilentlyContinue | Where-Object { $_.DisplayName -eq 'Tuda' } | ForEach-Object { if ($_.InstallLocation) { $_.InstallLocation.Trim('"') } elseif ($_.UninstallString -match '^"([^"]+\.exe)"') { Split-Path -Parent $Matches[1] } }`);
    candidates.unshift(...locations.split(/\r?\n/).filter((location) => path.isAbsolute(location)).map((location) => path.resolve(location)));
  }
  let emptyWindowsTarget: string | undefined;
  for (const candidate of candidates) {
    const entry = await entryInfo(candidate);
    if (!entry) continue;
    if (process.platform !== "win32" || !entry.isDirectory() || (await readdir(candidate)).length > 0) return candidate;
    emptyWindowsTarget ??= candidate;
  }
  return emptyWindowsTarget ?? (process.platform === "darwin" ? candidates[1] : candidates[0]);
}

async function requireClosed(appPath: string) {
  const mac = process.platform === "darwin";
  const canonicalPath = mac ? await realpath(appPath) : appPath;
  const running = mac
    ? (await run("/bin/ps", ["-axo", "comm="], { maxBuffer: 8 * 1024 * 1024 })).stdout
      .split("\n").some((command) => [appPath, canonicalPath].some((root) => command.trimStart().startsWith(`${root}/Contents/`)))
    : await powershell("Get-Process | Where-Object { $_.ProcessName -eq 'Tuda' } | Select-Object -ExpandProperty Id");
  if (running) throw new Error("DESKTOP_RUNNING: 请保存画板并正常退出 Tuda（包括后台进程），再重试更新。");
}

async function installMac(installer: string, appPath: string, nextVersion: string, previousVersion: string | null): Promise<string | null> {
  const stage = await mkdtemp(path.join(path.dirname(appPath), ".tuda-install-"));
  const mount = path.join(stage, "mount");
  const stagedApp = path.join(stage, "Tuda.app");
  const backup = path.join(stage, "Tuda.previous.app");
  let mounted = false;
  let retainStage = false;
  try {
    await mkdir(mount);
    await run("/usr/bin/hdiutil", ["attach", installer, "-nobrowse", "-readonly", "-mountpoint", mount, "-quiet"], { timeout: 120_000 });
    mounted = true;
    const bundle = (await readdir(mount, { withFileTypes: true })).find((item) => item.isDirectory() && item.name === "Tuda.app");
    if (!bundle) throw new Error("DESKTOP_INSTALLER_INVALID: 安装包没有 Tuda.app。");
    await run("/usr/bin/ditto", [path.join(mount, bundle.name), stagedApp], { timeout: 120_000 });
    await run("/usr/bin/codesign", ["--verify", "--deep", "--strict", stagedApp], { timeout: 120_000 });
    if (await installedVersion(stagedApp) !== nextVersion) throw new Error("DESKTOP_INSTALLER_INVALID: 安装包版本与发布清单不一致。");
    if (await installedVersion(appPath) !== previousVersion) throw new Error("DESKTOP_TARGET_CHANGED: 安装目录已变化，请重新检查。");
    if (previousVersion) {
      await requireClosed(appPath);
      await rename(appPath, backup);
      retainStage = true;
    }
    let placed = false;
    try {
      await rename(stagedApp, appPath);
      placed = true;
      if (await installedVersion(appPath) !== nextVersion) throw new Error("DESKTOP_VERIFY_FAILED: 无法验证安装后的版本。");
    } catch (error) {
      if (placed) await rename(appPath, stagedApp).catch(() => undefined);
      if (previousVersion) {
        await rename(backup, appPath).catch(() => { throw new Error(`DESKTOP_RESTORE_REQUIRED: 旧版应用位于 ${backup}。`); });
        retainStage = false;
      }
      throw error;
    }
    return retainStage ? backup : null;
  } finally {
    if (mounted) {
      try { await run("/usr/bin/hdiutil", ["detach", mount, "-quiet"], { timeout: 30_000 }); mounted = false; }
      catch { /* Leave a mounted filesystem untouched. */ }
    }
    if (!retainStage && !mounted) await rm(stage, { recursive: true, force: true }).catch(() => undefined);
  }
}

export async function runDesktop(action: Action, explicitPath?: string) {
  const { platform, arch } = process;
  if (!((platform === "darwin" && arch === "arm64") || (platform === "win32" && arch === "x64"))) {
    throw new Error(`DESKTOP_UNSUPPORTED_PLATFORM: ${platform}/${arch}；桌面安装支持 Apple 芯片 Mac 和 Windows x64。`);
  }
  const appPath = await targetPath(explicitPath);
  const currentVersion = await installedVersion(appPath);
  const manifest = await new NpmUpdateApiClient().fetchLatest({ platform, arch, currentVersion: currentVersion ?? "0.0.0", channel: "stable" });
  if (!manifest) throw new Error("DESKTOP_RELEASE_UNAVAILABLE: npm 没有此平台的稳定版桌面安装包。");
  const updateAvailable = Boolean(currentVersion && compareVersions(manifest.version, currentVersion) > 0);
  const result = { package: BRAND.desktopPackageName, platform, arch, channel: "stable", appPath, currentVersion,
    latestVersion: manifest.version, installed: currentVersion !== null, updateAvailable };
  if (action === "check") return { ...result, status: "checked" };
  if (action === "install" && currentVersion) return { ...result, status: "already-installed" };
  if (action === "update" && !currentVersion) throw new Error("DESKTOP_NOT_INSTALLED: 请运行 tuda desktop install。");
  if (action === "update" && !updateAvailable) return { ...result, status: "up-to-date" };
  if (platform === "win32" && explicitPath) {
    const existingPath = await targetPath();
    if (existingPath.toLowerCase() !== appPath.toLowerCase() && await installedVersion(existingPath)) {
      throw new Error(`DESKTOP_TARGET_CONFLICT: Windows 已有 Tuda 安装：${existingPath}。请使用已有安装目录。`);
    }
  }
  if (currentVersion || platform === "win32") await requireClosed(appPath);

  await mkdir(path.dirname(appPath), { recursive: true });
  const lock = `${appPath}.tuda-lock`;
  await mkdir(lock, { mode: 0o700 }).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "EEXIST") throw new Error(`DESKTOP_INSTALL_BUSY: 安装或更新正在进行，或上次操作中断。请先检查安装版本和锁目录：${lock}`);
    throw error;
  });
  try {
    process.stderr.write(`Downloading Tuda desktop ${manifest.version}…\n`);
    let reportedPercent = 0;
    const installer = await new DirectDownloadDriver({ platform, downloadDir: lock }).download(manifest, {
      signal: AbortSignal.timeout(600_000),
      onProgress: ({ percent }) => {
        if (percent === undefined) return;
        const milestone = Math.floor(percent / 10) * 10;
        if (milestone <= reportedPercent) return;
        reportedPercent = milestone;
        process.stderr.write(`Tuda desktop download: ${milestone}%\n`);
      }
    });
    process.stderr.write(`Installing Tuda desktop ${manifest.version}…\n`);
    let backupPath: string | null = null;
    if (platform === "darwin") backupPath = await installMac(installer, appPath, manifest.version, currentVersion);
    else {
      if (await installedVersion(appPath) !== currentVersion) throw new Error("DESKTOP_TARGET_CHANGED: 安装目录已变化，请重新检查。");
      await requireClosed(appPath);
      // NSIS requires /D as the final argument with a literal, unquoted path.
      await powershell("$installer = Start-Process -FilePath $env:TUDA_DESKTOP_INSTALLER -ArgumentList ('/S /D=' + $env:TUDA_DESKTOP_TARGET) -Wait -PassThru; exit $installer.ExitCode", appPath, installer);
      if (await installedVersion(appPath) !== manifest.version) throw new Error("DESKTOP_VERIFY_FAILED: 安装器已结束，但未在目标路径验证到指定版本。");
    }
    return { ...result, previousVersion: currentVersion, currentVersion: manifest.version, installed: true,
      updateAvailable: false, status: currentVersion ? "updated" : "installed", verified: true, backupPath };
  } finally {
    await rm(lock, { recursive: true, force: true }).catch(() => undefined);
  }
}
