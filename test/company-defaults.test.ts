import { expect, it } from "vitest";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { loadCompanyDefaults } from "../electron/company/defaults.js";

it("pins OMNI to the build channel while merging legacy and NAS settings", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "tuda-defaults-"));
  const resources = path.join(root, "resources"),
    user = path.join(root, "user");
  const dev = { userData: user, isPackaged: false, env: {} };
  const stable = { userData: user, resourcesPath: resources, isPackaged: true, env: {} };
  try {
    await mkdir(resources);
    await mkdir(user);
    expect((await loadCompanyDefaults(dev)).omniOrigin).toBe("https://auth-dev.lumyne.cn");
    expect((await loadCompanyDefaults(stable)).omniOrigin).toBe("https://auth.lumyne.cn");
    await writeFile(
      path.join(resources, "company-defaults.json"),
      JSON.stringify({
        accountOrigin: "https://company.example",
        omniOrigin: "https://auth-dev.lumyne.cn",
        nasUrl: "https://nas.example",
      }),
      { flag: "wx" },
    );
    await writeFile(
      path.join(user, "company-defaults.json"),
      JSON.stringify({ nasUrl: "https://custom-nas.example" }),
      { flag: "wx", mode: 0o600 },
    );
    expect(await loadCompanyDefaults(stable)).toEqual({
      accountOrigin: "https://company.example",
      omniOrigin: "https://auth.lumyne.cn",
      nasUrl: "https://custom-nas.example",
    });
    expect((await loadCompanyDefaults({ ...stable, env: { TUDA_NAS_URL: "https://dev-nas.example" } })).nasUrl).toBe(
      "https://dev-nas.example",
    );
    const legacyDev = path.join(root, "legacy-dev");
    await mkdir(legacyDev);
    await writeFile(path.join(legacyDev, "company-defaults.json"), JSON.stringify({
      omniOrigin: "https://auth.lumyne.cn",
    }), { flag: "wx", mode: 0o600 });
    expect((await loadCompanyDefaults({
      ...dev, userData: legacyDev, env: { TUDA_OMNI_URL: "https://auth.lumyne.cn" },
    })).omniOrigin).toBe("https://auth-dev.lumyne.cn");
    expect((await loadCompanyDefaults({
      ...stable, env: { TUDA_OMNI_URL: "https://auth-dev.lumyne.cn" },
    })).omniOrigin).toBe("https://auth.lumyne.cn");

    const e2eEnv = { TUDA_PLAYWRIGHT: "1", TUDA_OMNI_URL: "http://127.0.0.1:18468" };
    expect((await loadCompanyDefaults({ ...dev, env: e2eEnv })).omniOrigin).toBe(e2eEnv.TUDA_OMNI_URL);
    expect((await loadCompanyDefaults({ ...stable, env: e2eEnv })).omniOrigin).toBe("https://auth.lumyne.cn");
    await expect(loadCompanyDefaults({
      ...dev, env: { ...e2eEnv, TUDA_OMNI_URL: "https://auth.lumyne.cn" },
    })).rejects.toThrow("本机回环地址");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
