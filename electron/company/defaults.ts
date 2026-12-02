import { readFile } from "node:fs/promises";
import path from "node:path";

export interface CompanyDefaults {
  accountOrigin?: string;
  omniOrigin?: string;
  legacyWorkspaceOrigin?: string;
  nasUrl?: string;
}
const OMNI_ORIGINS = {
  dev: "https://auth-dev.lumyne.cn",
  stable: "https://auth.lumyne.cn",
} as const;

/** Standalone builds use the OMNI environment for their Electron channel. */
export async function loadCompanyDefaults(
  { userData, resourcesPath, isPackaged, env = process.env }: {
    userData: string;
    resourcesPath?: string;
    isPackaged: boolean;
    env?: NodeJS.ProcessEnv;
  },
): Promise<CompanyDefaults> {
  const defaults: CompanyDefaults = {
    omniOrigin: OMNI_ORIGINS[isPackaged ? "stable" : "dev"],
  };
  if (!isPackaged && env.TUDA_PLAYWRIGHT === "1" && env.TUDA_OMNI_URL?.trim()) {
    const url = new URL(env.TUDA_OMNI_URL.trim());
    if (!["http:", "https:"].includes(url.protocol)
      || !["127.0.0.1", "[::1]", "localhost"].includes(url.hostname)
      || url.href !== url.origin + "/") {
      throw new Error("OMNI 自动化测试只能使用本机回环地址。");
    }
    defaults.omniOrigin = url.origin;
  }
  for (const directory of [resourcesPath, userData]) {
    if (!directory) continue;
    try {
      const value: unknown = JSON.parse(
        await readFile(path.join(directory, "company-defaults.json"), "utf8"),
      );
      if (!value || typeof value !== "object" || Array.isArray(value))
        throw new Error("公司默认配置格式无效。");
      const config = value as Record<string, unknown>;
      for (const key of ["accountOrigin", "legacyWorkspaceOrigin", "nasUrl"] as const) {
        if (config[key] !== undefined && typeof config[key] !== "string")
          throw new Error("公司默认地址格式无效。");
        if (typeof config[key] === "string" && config[key].trim())
          defaults[key] = config[key].trim();
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
  }
  return {
    ...defaults,
    ...(env.TUDA_COMPANY_URL?.trim()
      ? { accountOrigin: env.TUDA_COMPANY_URL.trim() }
      : {}),
    ...(env.TUDA_NAS_URL?.trim()
      ? { nasUrl: env.TUDA_NAS_URL.trim() }
      : {}),
  };
}
