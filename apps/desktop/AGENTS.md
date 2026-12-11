# apps/desktop — 用户端桌面壳

适用于本目录。先读[根规则](../../AGENTS.md)、[架构](../../docs/architecture.md)和
[ADR-0033](../../docs/adr/0033-desktop-user-shell-release.md)。

## 职责与入口

- `src/main/`：创建窗口，在本机打开体验页。企业登录留在原窗口；普通 http(s) 外链交给系统浏览器。
- `src/preload/`：在页面脚本运行前写入构建时的服务器地址。
- `src/renderer/`：体验页打不开时的说明。服务器没打开时只展示地址；固定端口被占用时说明要关掉占用它的程序。没有输入框。
- `electron-builder.yml`：Windows x64 exe、Mac Intel dmg、Mac M 系列 dmg。
  dmg 背景在 `assets/`，窗口标题是 OpenAgentKit。应用图标是 `assets/icon.png`，Mac 与 Windows 都用这一张。先拖入「应用程序」并首次打开。双击「隐私与安全性」打开「系统设置」里的这一页。这是网址文件，从浏览器下载的安装盘里双击仍然能打开。授权由用户自己完成。
- 服务器地址维护在仓库根 `.env.development` 与 `.env.production`，不在本目录另建环境文件。

## 不变量

1. 安装包只带用户端窗口和 `apps/web` 的静态产物。不打包服务端、管理端或数据库。
2. 服务器地址只来自构建时的 `KIT_DESKTOP_SERVER_URL`。开发读仓库根 `.env.development`，
   打安装包读仓库根 `.env.production`。文件不存在时才接受环境变量。GitHub 发布读取仓库变量
   `KIT_DESKTOP_SERVER_URL`，为空则连接 `http://127.0.0.1:8787`，发布继续。Release 不回落到开发文件。窗口不能改地址。
   服务器连不上时不退出窗口，展示该地址并可以重试。
3. preload 把它写成 `window.__OPENAGENTPACK_KIT__.apiBaseUrl`。体验页继续用现有解析顺序，
   桌面壳不在 `apps/web` 增加构建变量。
4. 页面由本机 `127.0.0.1` 提供。安装包固定打开 `http://127.0.0.1:47321/`，打包后的网页在 `resources/web`。
   开发时打开体验页的 Vite 地址。
5. Electron 固定在 45，沿用它自带的 Node 24。不升级到 Electron 46。
6. `appId` 为 `app.openagentkit.desktop`。正式版发出后不再修改。
7. 企业登录的授权页和回跳留在发起登录的窗口，PKCE 不离开这个浏览上下文。
   授权页提供返回体验页的入口。HTTP 302 回到体验页后结束本轮授权。
   普通 http(s) 链接才交给系统浏览器，其他协议拒绝。
   PDF 和图片预览使用沙箱窗口，只打开 `about:blank` 和 `blob:`。

## 修改步骤

1. 改窗口、地址注入或安装包目标时，同步 ADR-0033、架构文档和 `scripts/desktop-release.mjs`。
2. 地址校验只放在 `scripts/desktop-release.mjs`。构建配置读取它，不在窗口里再解析一份。
3. 发版流程改 `.github/workflows/publish.yml` 时，保持 stable 先推 tag、channel 现算版本。
   channel 版本必须包含 channel 名，不同 channel 不能共用同一个 Release。

## 验收

```bash
pnpm --filter desktop typecheck
pnpm --filter desktop test
pnpm test:scripts
```

服务端和体验页已在跑时，用 `pnpm dev:desktop` 打开窗口。一起启动用 `pnpm start:dev server web desktop`。
macOS 上这条命令会先检查开发用 Electron。二进制还没下载时先准备，没有签名时做临时 ad-hoc 签名，否则系统会立刻杀掉窗口。
这不使用苹果证书，安装包仍然不签名。
编译桌面壳：`pnpm build:desktop`。打安装包前要有 `apps/web/dist`。
发布工作流在 Linux 上用 `pnpm exec turbo run build --filter=web` 构建体验页及其工作区依赖。
Mac 与 Windows 下载 `apps/web/dist` 后只打包。Mac 使用 Apple Silicon 构建机，同时产出 x64 与 arm64。
未设置 `KIT_DESKTOP_SERVER_URL` 时连接 `http://127.0.0.1:8787`，GitHub 发布同样继续。当前 stable 与 channel 都不签名、不公证，
打包不读取苹果证书，Release 说明写明未签名。
