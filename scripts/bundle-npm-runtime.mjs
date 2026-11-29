import { cp } from "node:fs/promises";
import { createRequire } from "node:module";
import path from "node:path";

const require = createRequire(import.meta.url);
export const npmPackagePath = require.resolve("npm/package.json");

export function copyNpmRuntime(resources) {
  // Copy the npm distribution as a unit, including its own bundled node_modules.
  return cp(path.dirname(npmPackagePath), path.join(resources, "npm-runtime"), { recursive: true });
}

function copySystemSkillPackage(resources, name) {
  const source = path.dirname(require.resolve(name + "/package.json"));
  return cp(source, path.join(resources, "system-skill-packages", name), { recursive: true });
}

export default function afterPack({ appOutDir, electronPlatformName, packager }) {
  const resources = electronPlatformName === "darwin" || electronPlatformName === "mas"
    ? path.join(appOutDir, `${packager.appInfo.productFilename}.app`, "Contents", "Resources")
    : path.join(appOutDir, "resources");
  return Promise.all([
    copyNpmRuntime(resources),
    copySystemSkillPackage(resources, "@lumyne/portable-skill-creator"),
    copySystemSkillPackage(resources, "@lumyne/skill-flow-explainer")
  ]);
}
