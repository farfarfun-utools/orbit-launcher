# Orbit

Orbit 是一个基于 REA 静态分析重构、采用 **Electron + Rust (`napi-rs`) 混合架构**独立 clean-room 实现的跨平台桌面启动器与本地 uTools 插件宿主（支持 Linux、macOS 与 Windows）。

## 核心特性

- **Rust 原生核心扩展（`native/` → `napi-rs`）**：
  - **中文拼音 / 首字母 / 混合检索引擎**：在 Rust 层实现全拼、首字母缩写（如 `jtb` → `剪贴板历史`、`sysd` → `算有所得`、`jsongf` → `JSON工坊`）与密集模糊打分，并回传 UTF-16 字符级高亮区间。
  - **跨平台输入模拟与自动粘贴**：在 macOS（CoreGraphics `CGEvent` FFI）、Windows（Win32 `SendInput` / `SetCursorPos` FFI）与 Linux（`wtype` / `xdotool`）上提供真实 `hideMainWindowPaste*` / `hideMainWindowTypeString` / `simulateKeyboardTap` / `simulateMouse*` 支持。
  - **系统上下文与应用图标提取**：支持 `readCurrentFolderPath`（Finder / Explorer）、`readCurrentBrowserUrl`（macOS 主流浏览器）与后台缓存提取 macOS `.app` / Windows `.lnk` 真实应用图标。
  - 保持 Electron 主进程 + 独立 Session 预加载，100% 保留对真实 uTools 插件与 Node `preload.js` 的兼容，并在未编译 `.node` 时自动平滑降级为纯 JS 模式。
- **经典 800×56 悬浮搜索框交互**：默认收起为简洁的 56px 顶部搜索栏，输入、粘贴附件或打开插件时动态展开；支持系统自适应浅色（`#f4f4f4`）与深色（`#303133`）双主题。
- **8 列图标网格与高频排序**：首页展示「已固定」「最近使用」「插件应用」图标网格；输入搜索词时按前缀 / 词边界 / 子串 / 模糊与 Frecency 频率打分，分为「最佳搜索结果」与「匹配推荐」。
- **拖拽 / 粘贴附件匹配**：在搜索框直接粘贴（`Ctrl/Cmd+V`）或拖入文件、文件夹、图片、长文本，自动生成附件胶囊并触发 `files`、`img`、`regex`、`over` 插件指令。
- **真实 uTools 插件运行时兼容**：
  - 按插件独立隔离 Electron Session，通过 `session.setPreloads([apisdk.cjs])` 先注入完整 `window.utools`，再加载插件自带的 Node `preload.js`（`nodeIntegration: false, sandbox: false, contextIsolation: false`），直接兼容本地 Node preload 插件。
  - **独立分离窗口（Detach）**：在插件内按 `Ctrl/Cmd+D`、双击顶栏或点击分离图标即可将插件分离为独立可缩放窗口（支持置顶、子输入框、重载、开发者工具），同时释放主搜索框。
  - **完整 `window.utools` API**：涵盖生命周期（`onPluginReady` / `onPluginEnter` / `onPluginOut` / `onPluginDetach` / `onMainPush`）、窗口与子输入框（`setExpendHeight` / `setSubInput*` / `createBrowserWindow` / `sendToParent`）、数据库（`db` + `db.promises` + 附件 `postAttachment`/`getAttachment` + `dbStorage` + `dbCryptoStorage`）、对话框、系统与屏幕信息、剪贴板、`redirect`、`setFeature`/`removeFeature`/`getFeatures` 及 `registerTool`。
- **超级面板（Super Panel）**：通过全局快捷键（默认 `Alt+Q`，可自定义）或托盘菜单在鼠标光标处呼出上下文超级面板，自动识别剪贴板文本/图片/文件、活动窗口、当前 Finder/Explorer 目录与浏览器 URL，自动匹配支持插件、实时计算、网页搜索、一键「加入本地启动」，并支持将任意指令固定到超级面板。
- **后台保活与 `clear` 指令**：插件退出后默认在后台驻留缓存（二次打开 0ms 秒开），随时可在主框输入 `clear` 一键清理全部后台插件释放内存，或在管理中心按插件单独控制是否保活与结束进程；同时内置 `重启 Orbit`、`退出 Orbit`、`清空剪贴板历史`、`锁定屏幕` 与 `本机 IP` 等常用原生指令。
- **完整对齐 uTools 8.0.2 新特性**：
  - **窗口毛玻璃质感**：支持 macOS `vibrancy` 与 Windows 11 `acrylic` 半透明毛玻璃主搜索框与超级面板（可在设置开关）。
  - **本地 MCP 服务（AI Agent 连接）**：内置本地回环 HTTP MCP Server（默认端口 `33128`，支持自定义端口），可将 Orbit 内置工具及所有插件注册的 `tools` / `utools.registerTool()` 直接暴露给外部 AI Agent 调用。
  - **桌面悬浮球（8.0.2 更新）**：可拖拽、点击呼出主框、拖拽文件直达匹配，支持右键「隐藏 30 分钟后自动恢复」。
  - **插件定时任务（8.0 新增）**：内置 5 段 Cron 与间隔周期调度器，支持管理中心可视化配置及插件 `utools.requestSchedule()` / `utools.onScheduleTrigger()` API。
  - **模板插件引擎（`window.exports`）**：完整支持无 `main` 仅有 `preload.js` 的 `list`（列表搜索选择）、`none`（无界面指令）与 `doc`（离线文档搜索预览）三类模板插件。
  - **主框实时推送（`mainPush`）与窗口上下文匹配（`type: "window"`）**：支持插件通过 `utools.onMainPush` 直接在主搜索框实时渲染推送结果；支持 `type: "window"` 匹配当前活动窗口的应用与标题，以及 `mainHide: true` 无界面静默指令。
  - **交互式区域截图与 9×9 放大镜取色**：主框输入「截图」或「取色」（及插件调用 `screenCapture`/`screenColorPick`）弹出全屏十字准星框选截图与 9×9 像素放大镜拾色器，松手自动复制并联动搜索框。
  - **高频效率细节**：支持复制后 N 秒内呼出**自动粘贴搜索框**（`autoPasteSeconds`）、主框历史输入回溯（`↑` / `Ctrl+↑`）、子输入框导航键精准转发、单插件**自动分离独立窗口**、分离窗口尺寸/缩放记忆（`Ctrl/Cmd + / - / 0`）、`development.main` 本地热加载调试以及 macOS/Windows 开机自启动。
  - **100%（108 / 108）uTools 8.0.2 `window.utools` 完整 API 兼容**：
    - `ubrowser` 自动化浏览器引擎（`goto`/`viewport`/`userAgent`/`css`/`evaluate`/`wait`/`when`/`click`/`value`/`screenshot`/`pdf`/`cookies`、`getIdleUBrowsers`、`setUBrowserProxy`、`clearUBrowserCache`）。
    - `utools.ai`（支持 OpenAI / DeepSeek / Ollama 等 OpenAI 兼容接口的同步与 SSE 流式对话及 `abort()`）、`allAiModels`、`redirectAiModelsSetting`。
    - `screenColorPick`（屏幕取色）、`runFFmpeg`（带进度解析与 `.kill()`/`.quit()`）、`sharp`（原生 `sharp` 优先，自动降级至 `nativeImage` 兼容层）。
    - `File.prototype.path` 与 `ipcRenderer.sendTo` Electron 34+/45 兼容层、`getPluginLocalDataPath`、`getPluginTempPath`、`captureDisplay`、`getFileIconAsync`、`getCopiedFiles`、`getCmdHotKey`、`redirectHotKeySetting`、`requestSchedule`、`getSchedules`、`removeSchedule` 以及本地化账号/付费状态兼容接口。
- **完整 9 标签管理中心**：点击顶栏右侧 Orbit 图标或搜索「插件管理 / 本地启动 / 全局快捷键 / 超级面板设置 / 定时任务 / AI Agent 连接 / 我的数据 / 设置 / 所有功能」即可打开：
  - **已安装插件**：支持安装 **`.upx`（Gzip+ASAR）**、**`.zip`**、单个 `plugin.json` 或批量扫描目录导入，支持启停插件、单独开关后台保活、查看运行中进程并一键结束。
  - **本地启动（Local Open）**：将本地文件、目录或常用网址与别名关键词加入主搜索框（也可直接拖拽文件到主框一键加入）。
  - **全局快捷键**：按键录制并绑定任意全局快捷键到指定插件指令、`clear` 或超级面板。
  - **我的数据**：查看各插件本地 DB 文档数、KV 项、附件数与占用体积，支持单插件清空数据、重置使用记录与清空剪贴板历史。
- **CommonJS 预加载兼容**：通过 `apisdk.cjs` 以独立 CommonJS 加载器执行插件 `preload.js` 及其相对依赖，避免 Electron 新版本受上层 `package.json` 的 `"type": "module"` 影响导致 `require is not defined`。

## 快捷键

| 快捷键 | 说明 |
| :--- | :--- |
| `Alt+Space`（可在设置中切换） | 全局唤起 / 隐藏 Orbit |
| `↑` `↓` `←` `→` / `Enter` | 网格与列表导航 / 打开选中项 |
| `Ctrl+V` / `Cmd+V` 或拖拽文件 | 将剪贴板文件、图片、长文本附着到搜索框进行插件匹配 |
| `Ctrl+D` / `Cmd+D` 或双击顶栏 | 将当前插件分离为独立窗口 |
| `Backspace`（空子输入框） | 退出当前插件返回搜索框 |
| `Esc` | 插件内退出插件；有附件或搜索词时先清除，为空时隐藏窗口 |

## 构建、打包与发布

在具备 Node.js 22.12+、npm 与 Rust (`cargo`) 的环境中运行：

```bash
npm ci
cargo test --manifest-path native/Cargo.toml
npm run build:native     # 编译当前平台的 Rust napi-rs 扩展到 native/orbit-native.<platform>-<arch>.node
npm run check
npm test
npm run build:linux      # 生成 Linux .deb 安装包到 release/
npm run build:mac:arm64  # 生成 macOS Apple Silicon (.dmg) 安装包到 release/
npm run build:mac:x64    # 生成 macOS Intel (.dmg) 安装包到 release/
npm run build:win        # 生成 Windows x64 NSIS .exe 安装包到 release/
```

### GitHub Actions 自动发版与 macOS 签名公证

- **CI（`.github/workflows/ci.yml`）**：在 `ubuntu-latest`、`macos-latest`、`windows-latest` 上自动执行语法检查与单元测试。
- **Release（`.github/workflows/release.yml`）**：推送与 `package.json` 版本一致的 `v*` 标签（如 `v0.3.0`）或手动触发 `workflow_dispatch`，自动生成各平台原生安装包并附带 `SHA256SUMS.txt`：
  - Linux (amd64)：`Orbit-v<version>-linux-amd64.deb`
  - macOS (Apple Silicon)：`Orbit-v<version>-macos-arm64.dmg`
  - macOS (Intel)：`Orbit-v<version>-macos-x64.dmg`
  - Windows (x64)：`Orbit-v<version>-win-x64-setup.exe`（NSIS 安装向导）

#### macOS 完整签名与 Apple 公证流程（`scripts/mac-package.sh` + `electron-builder.yml`）

严格遵循以下顺序，并在每个关键环节执行阻断式校验（任一步失败立即中止发布）：

1. 构建 `Orbit.app` 并使用 Hardened Runtime 与 `build/entitlements.mac.plist`（保留 Electron JIT 与库加载权限）逐层签名嵌套 Frameworks、Helpers 与主应用。
2. 校验 `.app` 签名：`codesign --verify --deep --strict --verbose=2`、`codesign -dvv`。
3. 配置 Apple 凭据时：提交 `Orbit.app` 公证（`xcrun notarytool submit --wait`）、装订票据（`xcrun stapler staple`）、验证票据（`xcrun stapler validate`）并通过 Gatekeeper 评估（`spctl --assess --type execute --verbose=4`）。
4. 基于已完成签名与公证的 `Orbit.app` 生成最终 `.dmg`（不改动 `.app` 内任何文件）。
5. 对 `.dmg` 执行签名、公证、装订并执行 `xcrun stapler validate`。

在仓库 **Settings → Secrets and variables → Actions** 中配置以下 5 个 Secrets 即可自动启用正式 Developer ID 签名与 Apple 公证（同时可设置 Repository Variable `REQUIRE_MAC_NOTARIZATION=true` 禁止未公证包发布）：

- `CSC_LINK`：Developer ID Application `.p12` 证书的 Base64 编码内容
- `CSC_KEY_PASSWORD`：`.p12` 证书导出密码
- `APPLE_ID`：Apple Developer 账号邮箱
- `APPLE_APP_SPECIFIC_PASSWORD`：Apple 应用专用密码
- `APPLE_TEAM_ID`：10 位 Apple Team ID

> 若仓库尚未配置上述 Apple Developer Secrets，流水线会对整个 `Orbit.app` 执行完整 deep ad-hoc 签名并生成 `Contents/_CodeSignature`（确保 `codesign --verify --deep --strict` 通过，避免“code has no resources”损坏包错误），但通过浏览器下载仍需配置上述 Apple Developer 证书与公证凭据才能通过默认 Gatekeeper 检查。

## REA 静态分析依据

Orbit 的窗口交互、插件会话预加载模型、分离窗口设计与 `window.utools` 兼容层参考了对本地样本的 REA 静态分析证据，所有代码与界面均为独立 clean-room 实现：

- **uTools 7.8.0 Linux amd64 (`app.asar`)**：
  - REA 应用分析证据：`ev_a8cb152e742051f7f160daa3e3a866211367d9e3cc071d51c8012bb6e2a15865`（归档 SHA-256：`6914172d36bdd04daa725d22a2f4677f43a28b173d25bec7cc52e3ab2d498a49`）
  - REA Electron Fuses 证据：`ev_74bfe38ab3d586f081ab24be223d750fd8c27495f2bf8ec983c30c00c83dd128`（二进制 SHA-256：`361acca89a56d047ced1023774038832381f2d362a5327b12210891e34641321`）
  - 静态观察到的核心架构事实：主窗口初始尺寸 `800×56`、展开插件默认高度 `600`、浅/深色背景 `#f4f4f4` / `#303133`；每个插件通过独立 Session `setPreloads(["apisdk.js"])` 经统一 `plugin.api` IPC 暴露 `window.utools`，再加载插件 `preload.js`；支持 `detachPlugin` 独立 56px 顶栏窗口、`createBrowserWindow` 代理窗口对象、`db`/`db.promises`/`dbStorage`/`dbCryptoStorage` 及 `registerTool`。
- **uTools 8.0.2 Linux amd64 (`utools_8.0.2_amd64.deb` + `app.asar`)**：
  - 安装包 SHA-256：`3904b1081ae0562cd1ae4c3f3d33592521f3a9001f72392b5b0228cde3c23056`；先前 REA 证据：`ev_f287c9179cb9e92fd1276ab7543c16ae299be9efba4f5607b5a6af5aa3de61cf` 与 V8 缓存证据 `ev_43f6d4df3efe9b502a41120d237e4b9edfc49a26823ceac8287cd0708236f3c7`。
  - 直接核对 8.0.2 `dist/apisdk.js`、`dist/topdot/index.html`、`dist/schedule/index.html`、`dist/plugins/ffffffff/plugin.json` 与 `dist/index.js` 样式（`#2B2B2B` 主输入文字、毛玻璃背景、`File.prototype.path` 兼容、`onScheduleTrigger` / `requestSchedule` / `getPluginLocalDataPath` / `captureDisplay` / `getFileIconAsync` / `getCopiedFiles` / `getCmdHotKey` / 悬浮球 30 分钟隐藏自动恢复）。
- 云端账号、云同步、在线插件市场、付费与闭源原生扩展模块不在本项目的本地开源实现范围内。
