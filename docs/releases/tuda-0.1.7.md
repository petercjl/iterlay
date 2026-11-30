# Tuda 桌面 0.1.7 发布记录

2026-11-25（Asia/Shanghai），[`@petercjl/tuda-desktop@0.1.7`](https://www.npmjs.com/package/@petercjl/tuda-desktop/v/0.1.7) 已发布到 npm 稳定渠道 `latest`。macOS arm64 和 Windows x64 安装包均从[同一提交](https://github.com/petercjl/iterlay/commit/e6a9a16eeb618724237567a46a2cdbca3a0afd8f)构建。

## 变更

- 创作助手可以在未选模板时正常提交图片生成。传入不存在的模板 ID 仍会提示错误。
- 新建画板直接显示空白画布，保留画布工具栏和创作助手。

## 验收

- macOS 安装包实际挂载并验证签名，打包版通过新建空白画板和模拟生图回归。Mac 全量测试 2,563 项通过、4 项跳过。
- Windows x64 完成 NSIS 实装、空模板参数回归、新建画板验证和同版本重装。重装后隔离测试账号的会话及画板成功恢复。
- 六个 npm 分块的 SRI 与准备制品一致。两个安装包均通过官方 npm 下载重组及 SHA-256 校验。公共 registry 的精确版本、稳定标签和实际 npm 安装均已核对，更新客户端能为 0.1.6 的两个平台选到 0.1.7。
- 生图回归使用模拟服务。此次验收包括 Windows 同版本重装，未覆盖从 0.1.6 到 0.1.7 的完整覆盖安装。

| 平台 | 安装包 | 字节数 | SHA-256 |
| --- | --- | ---: | --- |
| darwin/arm64 | `Tuda-0.1.7-arm64.dmg` | 139467046 | `f60bc9e933a34df2114e59939f75b62ccd067c3f3a8f5fbf3723f7157ffddf6a` |
| win32/x64 | `Tuda-0.1.7-x64.exe` | 122436145 | `3b1c43a75d7796771c986c0bf9b39ec6d76b127a09faa4ac7bf1894bbd08e658` |

npm 清单 SRI 为 `sha512-0Gv+atzD3E2EEVavFFVl+EGFD9gNExJFHQuoJz/9U8hFaSlLNtfP4NcOojXjgXy04AQZyjyYggSWiToIY0ehjQ==`。
