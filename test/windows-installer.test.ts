import { EventEmitter } from "node:events";
import { access, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { launchWindowsInstallerAfterExit } from "../electron/updater/windows-installer.js";

const { spawn } = vi.hoisted(() => ({ spawn: vi.fn() }));
vi.mock("node:child_process", () => ({ spawn }));

let root: string | undefined;
afterEach(async () => {
  if (root) await rm(root, { recursive: true, force: true });
  spawn.mockReset();
});

async function startHelper() {
  root = await mkdtemp(path.join(os.tmpdir(), "tuda-installer-test-"));
  const child = Object.assign(new EventEmitter(), { unref: vi.fn(), kill: vi.fn() });
  let attemptPath: string;
  const started = new Promise<void>((resolve) => {
    spawn.mockImplementation((_exe: string, _args: string[], options: { env: NodeJS.ProcessEnv }) => {
      attemptPath = options.env.TUDA_UPDATE_ATTEMPT!;
      resolve();
      return child;
    });
  });
  const update = launchWindowsInstallerAfterExit(path.join(root, "update.exe"), 1234, path.join(root, "Tuda.exe"));
  await started;
  return { child, attemptPath: attemptPath!, update };
}

it("requests handoff only after the Windows helper creates its readiness file", async () => {
  const { child, attemptPath, update } = await startHelper();
  expect(child.unref).not.toHaveBeenCalled();
  await expect(access(path.join(attemptPath, "proceed"))).rejects.toHaveProperty("code", "ENOENT");
  expect(spawn).toHaveBeenCalledWith(expect.stringContaining("cmd.exe"), expect.any(Array), expect.objectContaining({ cwd: attemptPath, detached: true }));
  await writeFile(path.join(attemptPath, "ready"), "", { flag: "wx" });
  await expect(update).resolves.toBeUndefined();
  await expect(access(path.join(attemptPath, "proceed"))).resolves.toBeUndefined();
  expect(child.unref).toHaveBeenCalledOnce();
  expect(child.kill).not.toHaveBeenCalled();
});

it("reports a helper exit before handoff so Tuda can stay open", async () => {
  const { child, attemptPath, update } = await startHelper();
  const failed = expect(update).rejects.toThrow(/未确认接管.*exit 1/);
  child.emit("exit", 1, null);
  await failed;
  expect(child.unref).not.toHaveBeenCalled();
  expect(child.kill).toHaveBeenCalledOnce();
  await expect(access(path.join(attemptPath, "proceed"))).rejects.toHaveProperty("code", "ENOENT");
  expect(path.dirname(attemptPath)).toBe(root);
});
