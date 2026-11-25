# Orbit

Orbit 是一个跨平台桌面启动器（支持 Linux、macOS 与 Windows），使用独立实现和原创界面。它支持快捷键唤起、模糊与高频优先的应用/插件搜索、即时计算器、网址打开、可置顶剪贴板历史和沙箱化本地插件宿主。

## 主要特性

- **智能搜索与排序**：支持前缀、词边界、子串和模糊匹配，自动记录使用频率与最近使用（Frecency），并高亮匹配字符。
- **即时计算器**：在搜索框直接输入算式（如 `128 * 3.5 + 42`、`2^10`、`sqrt(144)`、`round(pi, 4)`），采用纯 JS 递归下降解析器（无 `eval`），回车复制结果。
- **跨平台应用发现与启动**：
  - Linux：解析 `.desktop` 规范（本地化 `Name`/`Comment`/`GenericName`/`Keywords`、`OnlyShowIn`/`NotShowIn` 与主题图标），优先 `gio launch`，缺失 `gio` 时回退安全 `Exec` 启动。
  - macOS：扫描 `/Applications`、`/System/Applications` 与 `~/Applications` 中的 `.app` 应用，通过 `open -a` 启动。
  - Windows：扫描开始菜单程序目录中的 `.lnk` / `.url` 快捷方式并通过系统壳层启动。
- **网址识别**：支持完整 `http(s)://` 网址与常见裸域名（如 `github.com/farfarfun-utools`、`localhost:3000`），拒绝不安全协议与含凭据的链接。
- **剪贴板历史**：Linux 支持 Wayland（`wl-paste`）、X11（`xclip`）并自动回退至 Electron 原生剪贴板；macOS / Windows 直接使用 Electron 原生剪贴板。支持单条置顶、单条删除、清空未置顶条目与相对时间/字符数预览。
- **窗口与交互**：自动在光标所在显示器居中弹出，支持窗口置顶（禁用失焦自动隐藏）、插件工具栏开发者工具开关与全键盘操作。

## 快捷键

| 快捷键 | 说明 |
| :--- | :--- |
| `Alt+Space`（备选 `Ctrl+Shift+Space`） | 全局唤起 / 隐藏 Orbit |
| `↑` / `↓` / `PageUp` / `PageDown` | 上下选择结果 |
| `Enter` | 打开选中项 / 复制计算或剪贴板结果 |
| `Tab` / `Shift+Tab` / `Alt+1..4` | 切换分类（全部 / 应用 / 插件 / 剪贴板） |
| `Shift+Delete` | 删除选中剪贴板条目或移除已导入的本地插件 |
| `Esc` | 插件内返回启动器；有搜索词时先清空，搜索词为空时隐藏窗口 |

## 构建、打包与发布

在具备 Node.js 22.12+ 与 npm 的环境中运行：

```bash
npm ci
npm run check
npm test
npm run build:linux      # 生成 Linux .deb 安装包到 release/
npm run build:mac:arm64  # 生成 macOS Apple Silicon (.dmg) 安装包到 release/
npm run build:mac:x64    # 生成 macOS Intel (.dmg) 安装包到 release/
npm run build:win        # 生成 Windows x64 NSIS .exe 安装包到 release/
```

### GitHub Actions 自动发版

- **CI（`.github/workflows/ci.yml`）**：在 `ubuntu-latest`、`macos-latest`、`windows-latest` 上自动执行语法检查与单元测试。
- **Release（`.github/workflows/release.yml`）**：推送与 `package.json` 版本一致的 `v*` 标签（如 `v0.1.0`）或手动触发 `workflow_dispatch`，自动生成各平台原生安装包并附带 `SHA256SUMS.txt`：
  - Linux (amd64)：`Orbit-v<version>-linux-amd64.deb`
  - macOS (Apple Silicon)：`Orbit-v<version>-macos-arm64.dmg`
  - macOS (Intel)：`Orbit-v<version>-macos-x64.dmg`
  - Windows (x64)：`Orbit-v<version>-win-x64-setup.exe`（NSIS 安装向导）

首次运行可用内置「便笺」体验插件功能，也可在搜索框直接输入 `记: 内容` 或 `note: text` 触发正则指令快速摘录。

## 本地插件

通过「导入本地插件」选择 `plugin.json`，已导入的插件可在列表中直接移除。Orbit 识别：

- `pluginName`、`version`、`description`、`logo`、`main`、可选的 `preload`、`pluginSetting.height`
- `features` 中的文本指令（字符串 `cmds`）以及 `regex` / `over` 动态文本匹配指令

插件页面运行在隔离的 `WebContentsView` 沙箱中（`contextIsolation: true`、`sandbox: true`、自定义 `orbit-plugin://` 协议与路径越界校验），`preload` 作为页面脚本运行。

已实现的 `window.utools` 方法：

- **生命周期**：`onPluginReady`、`onPluginEnter`、`onPluginOut`
- **窗口与子输入框**：`setExpandHeight`、`setExpendHeight`、`setSubInput`、`setSubInputValue`、`subInputFocus`、`subInputBlur`、`subInputSelect`、`removeSubInput`、`outPlugin`、`hideMainWindow`、`showMainWindow`
- **系统与剪贴板**：`copyText`、`copyImage`、`shellOpenExternal`、`showNotification`、`isDarkColors`、`isLinux`、`isMacOs`、`isWindows`
- **动态指令**：`getFeatures`、`setFeature`、`removeFeature`
- **隔离本地存储**：`dbStorage`（`getItem` / `setItem` / `removeItem`）与 `db`（`get` / `put` / `remove` / `allDocs`，支持 `_rev` 冲突检测）

兼容范围限于上述 API 和本地文本/正则/泛文本指令。插件市场、云同步、系统级集成及依赖 Node `require` preload 的插件超出当前版本的覆盖范围。

## REA 调查依据

样本为官网发布的 uTools 8.0.2 Linux amd64。REA 对其中的 `app.asar` 做了定向静态分析，归档 SHA-256 为 `0ac3a20d688ed6833e0093fdf7a33ac574a86cd45418faee777360d1fe828c60`。REA 还发现归档声明的原生扩展哈希与随包文件有一处不一致，分析保留了该差异。已记录的 REA 分析证据是 `ev_f287c9179cb9e92fd1276ab7543c16ae299be9efba4f5607b5a6af5aa3de61cf`。[官方下载页](https://www.u-tools.cn/download/)

在该样本的 `dist/apisdk.js` 中，新旧两个高度方法都经 `plugin.api` 同步发送 `setExpandHeight`。子输入框 API 在页面侧保留回调，再把占位符和焦点参数交给宿主。主进程入口通过 Bytenode 加载 `dist/main.jsc`。REA CLI 的证据 `ev_43f6d4df3efe9b502a41120d237e4b9edfc49a26823ceac8287cd0708236f3c7` 保留了 V8 缓存头和可打印字节，其中 `plugin.api` 位于偏移 758321。接收端的完整逻辑仍待验证。[REA 的 V8 缓存分析说明](https://github.com/morluto/rea/blob/rea-agents-6.10.1/docs/guides/javascript/v8-code-cache.md)
