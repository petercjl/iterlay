# Tuda 桌面 0.1.10 差分发布记录

2026-11-27（Asia/Shanghai），0.1.10 发布到 npm 的 `desktop-patch` 标签，为 macOS arm64 和 Windows x64 的 0.1.9 提供应用内差分。官网下载中心及 npm 整包标签 `latest` 提供 0.1.9。 [npm 精确版本](https://www.npmjs.com/package/@petercjl/tuda-desktop/v/0.1.10) · [Lumyne 下载中心](https://download.lumyne.cn/)

## 构建和发布实测

| 阶段 | macOS arm64 | Windows x64 |
| --- | ---: | ---: |
| 应用目录构建 | 75 秒 | 657.62 秒 |
| 差分制品生成 | 2 秒 | 4.8 秒 |

macOS 首次在新路径构建约 70 秒，原生组件字节与基线不同，差分检查拒绝该制品。回到基线构建路径重新生成后，Mac 和 Windows 的差分清单、基线哈希和重组目标哈希都与此前的原生升级验收一致，复用两平台画板及设置保留的证据。 [0.1.9 验收记录](./tuda-0.1.9.md)

公开 npm 差分分块合计 16877957 字节，较上次整包分块 261227056 字节下降 93.5%。从首个分块被 npm 接收到公开清单通过检查，0.1.9 用时约 12.1 分钟，本次约 12.1 分钟，两次都包含 npm 等待。本次清单单独提交到公开 npm 精确版本可查约 3.5 分钟。

## 制品核验

| 平台 | npm 传输字节 | 解包后字节 | SHA-256 |
| --- | ---: | ---: | --- |
| darwin/arm64 | 8429003 | 14995610 | `fe41c9943279ecfef894935de16e12bc1dea2f975e80a4982d0fe062fdf07ad9` |
| win32/x64 | 8448954 | 14965907 | `7cc45863ae31ede34e15973e970f5e3946581d4c1ee7a0b819f582136847b703` |

已核对公开下载的两份差分、清单 SRI、npm 精确安装和两平台应用内更新服务的版本选择。用户正式版的实际更新时间由用户观察。

npm 清单 SRI 为 `sha512-Clo6FVX6TPpbF7xjGUNAv7RZmR4ENLh/RQLAPwu9sSJicTHuzsoPAnxdiu68l5tFjiskTszUPDVXs5v2imS4+g==`。
