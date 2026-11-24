# Orbit

Orbit 是一个 Linux x64 桌面启动器，使用独立实现和原创界面。它支持快捷键唤起、应用与插件搜索、打开网址、临时文本剪贴板历史和本地插件。

## 构建与运行

在具备 Node.js 22.12+、npm、图形会话和 `gio` 的 Linux 桌面上运行。

```bash
npm ci
npm test
npm run build
./dist/Orbit-linux-x64/Orbit
```

`Alt+Space` 唤起启动器。如果该组合键无法注册，程序会试用 `Ctrl+Shift+Space`。搜索框支持方向键、回车和 Esc。剪贴板历史由用户开启，退出 Orbit 或停止记录时清空。X11 需要 `xclip`，Wayland 需要 `wl-paste`（wl-clipboard）。首次运行可用内置「便笺」试用插件功能。

## 本地插件

通过「导入本地插件」选择 `plugin.json`。Orbit 识别 `main`、可选的 `preload` 和 `features` 中的文本指令。插件页面使用隔离的浏览器环境，`preload` 作为页面脚本运行。

已实现的 `window.utools` 方法包括 `onPluginEnter`、`setExpandHeight`、`setExpendHeight`、`setSubInput`、`removeSubInput`、`outPlugin`、`copyText` 和 `shellOpenExternal`。兼容范围限于上述 API 和本地文本指令。插件市场、云同步、系统级集成及依赖 Node preload 的插件超出当前版本的覆盖范围。

## REA 调查依据

样本为官网发布的 uTools 8.0.2 Linux amd64。REA 对其中的 `app.asar` 做了定向静态分析，归档 SHA-256 为 `0ac3a20d688ed6833e0093fdf7a33ac574a86cd45418faee777360d1fe828c60`。REA 还发现归档声明的原生扩展哈希与随包文件有一处不一致，分析保留了该差异。已记录的 REA 分析证据是 `ev_f287c9179cb9e92fd1276ab7543c16ae299be9efba4f5607b5a6af5aa3de61cf`。[官方下载页](https://www.u-tools.cn/download/)

在该样本的 `dist/apisdk.js` 中，新旧两个高度方法都经 `plugin.api` 同步发送 `setExpandHeight`。子输入框 API 在页面侧保留回调，再把占位符和焦点参数交给宿主。主进程入口通过 Bytenode 加载 `dist/main.jsc`。REA CLI 的证据 `ev_43f6d4df3efe9b502a41120d237e4b9edfc49a26823ceac8287cd0708236f3c7` 保留了 V8 缓存头和可打印字节，其中 `plugin.api` 位于偏移 758321。接收端的完整逻辑仍待验证。[REA 的 V8 缓存分析说明](https://github.com/morluto/rea/blob/rea-agents-6.10.1/docs/guides/javascript/v8-code-cache.md)
