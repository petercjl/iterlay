# Install Tuda for the current Agent

Send your Agent: “Install the npm package @lumyne/tuda-cli and its companion Skill.”

The Agent installs this package and invokes the `bin.tuda` entry from that exact npm installation. If command discovery selects a desktop launcher, resolve the npm installation directory and run its `dist/main.js` with Node.js 22.12+. Verify the full package name with `version --json`. Use that entry for `capabilities --json`, `skill source --json` and `skill install --target <absolute-directory> --agent <current-agent> --json`. Resolve the exact `using-tuda` directory from the current host. Confirm `skill status` reports `current: true`, then load the installed Skill through the host. Existing unmanaged or edited directories are preserved.

Each selected Skill receives a physical copy of the required bundled CLI under `.runtime/`; it can execute with Node.js 22.12+ independently of the bootstrap npm installation. Canvas operations require Tuda desktop. The package does not grant model access. Installation changes only the selected target. Host discovery is confirmed by the Agent, separately from package installation.

# 宿主原生画板插件

宿主安装 `@lumyne/tuda-cli@latest` 到自己的私有运行时目录，读取 `capabilities.json` 的 `nativePlugin` 合同，校验 contract、desktopCompatibility、prepare 与鉴权交接要求，再使用自己的 Node.js 执行 `dist/board-plugin.js`。原生入口无需安装 Skill 或全局 CLI；用户无需手动安装。Tuda 桌面应用独立安装和更新，宿主通过公开连接契约使用它；包不会隐式下载桌面或授予服务权限。首次内置包可作为离线回退。
