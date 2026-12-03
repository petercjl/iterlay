import { spawn } from "node:child_process";
import { access, mkdtemp, writeFile } from "node:fs/promises";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";

const startupTimeoutMs = 15_000;

const installScript = `
param([int]$ParentPid, [string]$InstallerPath, [string]$ApplicationPath, [string]$AttemptPath)
$ErrorActionPreference = 'Stop'
$log = Join-Path $AttemptPath 'install.log'

function Write-Stage([string]$Message) {
  Add-Content -LiteralPath $log -Value ((Get-Date -Format o) + ' ' + $Message) -Encoding UTF8
}

$accepted = $false
$exitCode = 0
try {
  $installer = Get-Item -LiteralPath $InstallerPath
  $app = Get-Item -LiteralPath $ApplicationPath
  if ($installer.PSIsContainer -or $app.PSIsContainer) { throw 'Expected executable files.' }
  $parent = Get-Process -Id $ParentPid
  if ($parent.Path -ne $app.FullName) { throw 'The parent is not the Tuda application.' }
  $null = $parent.Handle

  Write-Stage 'Ready; waiting for Tuda to quit.'
  [IO.File]::WriteAllText((Join-Path $AttemptPath 'ready'), '')
  $proceed = Join-Path $AttemptPath 'proceed'
  $deadline = (Get-Date).AddSeconds(20)
  while (-not (Test-Path -LiteralPath $proceed)) {
    if ((Get-Date) -ge $deadline) { throw 'Tuda did not confirm the update handoff.' }
    Start-Sleep -Milliseconds 100
  }
  $accepted = $true
  if (-not $parent.HasExited) { Wait-Process -InputObject $parent -Timeout 120 }

  Write-Stage 'Starting the Windows installer.'
  # NSIS expects /D to be the last argument. The directory must be unquoted.
  $process = Start-Process -FilePath $installer.FullName -WorkingDirectory $AttemptPath -ArgumentList ('/S /D=' + $app.DirectoryName) -Wait -PassThru
  Write-Stage ("Installer exit code: " + $process.ExitCode)
  $exitCode = $process.ExitCode
} catch {
  Write-Stage ("Update failed: " + $_.Exception.Message)
  $exitCode = 1
}

if ($accepted -and $parent.HasExited) {
  try {
    Start-Process -FilePath $ApplicationPath -WorkingDirectory (Split-Path -LiteralPath $ApplicationPath)
    Write-Stage 'Tuda process started.'
  } catch {
    Write-Stage ("Could not start Tuda: " + $_.Exception.Message)
    $exitCode = 1
  }
}
exit $exitCode
`;

export async function launchWindowsInstallerAfterExit(
  installerPath: string,
  processId: number,
  applicationPath: string
): Promise<void> {
  const attemptPath = await mkdtemp(path.join(path.dirname(installerPath), "install-"));
  const helperPath = path.join(attemptPath, "install.ps1");
  const logPath = path.join(attemptPath, "install.log");
  const readyPath = path.join(attemptPath, "ready");
  await writeFile(helperPath, installScript, { encoding: "utf8", flag: "wx" });

  await writeFile(logPath, `${new Date().toISOString()} Launching the Windows update helper.\r\n`, { flag: "wx" });

  // libuv stops non-detached Windows children when Tuda exits. Windows PowerShell 5.1
  // can skip script execution when spawned directly in detached mode, so detach cmd instead.
  const cmd = path.join(process.env.SystemRoot ?? "C:\\Windows", "System32", "cmd.exe");
  const bootstrap = "& $env:TUDA_UPDATE_SCRIPT -ParentPid $env:TUDA_UPDATE_PARENT -InstallerPath $env:TUDA_UPDATE_INSTALLER -ApplicationPath $env:TUDA_UPDATE_APPLICATION -AttemptPath $env:TUDA_UPDATE_ATTEMPT; exit $LASTEXITCODE";
  const encoded = Buffer.from(bootstrap, "utf16le").toString("base64");
  // Keep user paths out of the cmd string. PowerShell reads them as literal environment values.
  const command = `""%SystemRoot%\\System32\\WindowsPowerShell\\v1.0\\powershell.exe" -NoProfile -NonInteractive -WindowStyle Hidden -ExecutionPolicy Bypass -EncodedCommand ${encoded}"`;
  const child = spawn(cmd, ["/d", "/s", "/c", command], {
    cwd: attemptPath,
    detached: true,
    stdio: "ignore",
    windowsHide: true,
    windowsVerbatimArguments: true,
    env: {
      ...process.env,
      TUDA_UPDATE_SCRIPT: helperPath,
      TUDA_UPDATE_PARENT: String(processId),
      TUDA_UPDATE_INSTALLER: installerPath,
      TUDA_UPDATE_APPLICATION: applicationPath,
      TUDA_UPDATE_ATTEMPT: attemptPath
    }
  });
  let failure: string | undefined;
  child.once("error", (error) => { failure = error.message; });
  child.once("exit", (code, signal) => { failure = `exit ${code ?? signal ?? "unknown"}`; });

  const deadline = Date.now() + startupTimeoutMs;
  while (!failure && Date.now() < deadline) {
    if (await access(readyPath).then(() => true, () => false)) {
      await writeFile(path.join(attemptPath, "proceed"), "", { flag: "wx" });
      child.unref();
      return;
    }
    await delay(100);
  }

  child.kill();
  throw new Error(`Windows 更新程序未确认接管（${failure ?? "等待超时"}）。更新日志位置 ${logPath}`);
}
