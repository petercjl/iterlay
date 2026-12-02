import { mkdtemp, mkdir, readFile, readdir, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { runDesktop } from "../cli/src/desktop";

const fixture = vi.hoisted(() => ({
  execFile: vi.fn(),
  fetchLatest: vi.fn(),
  download: vi.fn(),
  candidates: vi.fn(),
}));
vi.mock("node:child_process", async (importOriginal) => {
  // Match execFile's two-result promisify shape for stdout/stderr.
  Object.defineProperty(fixture.execFile, Symbol.for("nodejs.util.promisify.custom"), {
    value: (...args: unknown[]) => new Promise((resolve, reject) => {
      fixture.execFile(...args, (error: Error | null, stdout: string) => error ? reject(error) : resolve({ stdout }));
    }),
  });
  return { ...await importOriginal<typeof import("node:child_process")>(), execFile: fixture.execFile };
});
vi.mock("../electron/updater/npm-api-client", () => ({
  NpmUpdateApiClient: class { fetchLatest = fixture.fetchLatest; },
}));
vi.mock("../electron/updater/driver", () => ({
  DirectDownloadDriver: class { download = fixture.download; },
}));
vi.mock("../cli/src/paths", () => ({ candidateTudaAppRoots: fixture.candidates }));

const platform = Object.getOwnPropertyDescriptor(process, "platform")!;
const arch = Object.getOwnPropertyDescriptor(process, "arch")!;
let root: string;
let target: string;
let existing: string;

beforeEach(async () => {
  root = await mkdtemp(path.join(os.tmpdir(), "tuda-cli-desktop-"));
  target = path.join(root, "Tuda");
  existing = path.join(root, "Other Tuda");
  await mkdir(target);
  Object.defineProperty(process, "platform", { ...platform, value: "win32" });
  Object.defineProperty(process, "arch", { ...arch, value: "x64" });
  fixture.candidates.mockReturnValue([target, existing]);
  fixture.fetchLatest.mockResolvedValue({ version: "0.1.14" });
  fixture.download.mockResolvedValue(path.join(root, "verified-installer.exe"));
  fixture.execFile.mockImplementation((_program, args, options, callback) => {
    const script = Buffer.from(args.at(-1), "base64").toString("utf16le");
    if (script.includes("Start-Process")) {
      void writeFile(path.join(options.env.TUDA_DESKTOP_TARGET, "Tuda.exe"), "fixture").then(
        () => callback(null, ""),
        (error: Error) => callback(error),
      );
    } else {
      callback(null, script.includes(".VersionInfo") ? "0.1.14.0" : "");
    }
  });
});

afterEach(async () => {
  Object.defineProperty(process, "platform", platform);
  Object.defineProperty(process, "arch", arch);
  vi.resetAllMocks();
  await rm(root, { recursive: true, force: true });
});

it("installs in a Windows uninstall's empty target without moving the directory", async () => {
  expect(await runDesktop("check")).toMatchObject({ appPath: target, installed: false, currentVersion: null });
  await expect(runDesktop("update")).rejects.toThrow("DESKTOP_NOT_INSTALLED");
  expect(await runDesktop("install")).toMatchObject({ appPath: target, installed: true, currentVersion: "0.1.14" });
  expect(await readdir(target)).toEqual(["Tuda.exe"]);
});

it("chooses the existing Windows install ahead of an empty directory", async () => {
  await mkdir(existing);
  await writeFile(path.join(existing, "Tuda.exe"), "fixture");
  expect(await runDesktop("check")).toMatchObject({ appPath: existing, installed: true });
  await expect(runDesktop("install", target)).rejects.toThrow("DESKTOP_TARGET_CONFLICT");
  expect(fixture.download).not.toHaveBeenCalled();
});

it("protects even a hidden file in a nonempty target", async () => {
  const file = path.join(target, ".keep");
  await writeFile(file, "keep");
  await expect(runDesktop("install", target)).rejects.toThrow("DESKTOP_TARGET_INVALID");
  expect(fixture.download).not.toHaveBeenCalled();
  expect(await readFile(file, "utf8")).toBe("keep");
});

it("rechecks an empty target after download before launching the installer", async () => {
  const file = path.join(target, "user-file");
  fixture.download.mockImplementationOnce(async () => {
    await writeFile(file, "keep");
    return path.join(root, "verified-installer.exe");
  });
  await expect(runDesktop("install", target)).rejects.toThrow("DESKTOP_TARGET_INVALID");
  expect(await readdir(target)).toEqual(["user-file"]);
});
