import { URL } from "node:url";
import console from "node:console";
import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
const read = async name => JSON.parse(await readFile(new URL(name, import.meta.url), "utf8"));
const p = await read("package.json"), m = await read("release-manifest.json");
const names = ["@lumyne/tuda", "@petercjl/tuda-desktop"];
assert(names.includes(p.name));
assert.equal(p.version, m.applicationVersion);
assert.deepEqual(p.tudaRelease, m, "Prepare the verified platform releases before packing");
assert(m.installers.length > 0);
const targets=new Set();
for (const item of m.installers) {
  assert.equal(item.version, p.version);
  assert(["win32","darwin"].includes(item.platform));
  assert(["x64","arm64"].includes(item.arch));
  const target=`${item.platform}/${item.arch}`;assert(!targets.has(target),"Duplicate platform artifact");targets.add(target);
  assert.match(item.sha256, /^[a-f0-9]{64}$/);
  assert(item.npmPayloads.length > 0);
  assert.equal(item.fileSize, item.npmPayloads.reduce((n, part) => n + part.fileSize, 0));
  for (const part of item.npmPayloads) {
    assert.match(part.sha256, /^[a-f0-9]{64}$/);
    assert(part.fileSize > 0 && part.fileSize <= 48 * 1024 * 1024);
    const allowed = p.name === "@petercjl/tuda-desktop" ? [p.name] : names;
    assert(allowed.some(name => part.url === `https://registry.npmjs.org/${name}/-/${name.split("/")[1]}-0.0.0-payload.${part.sha256}.tgz`));
  }
}
console.log(JSON.stringify({ok:true, package:p.name, version:p.version}));
