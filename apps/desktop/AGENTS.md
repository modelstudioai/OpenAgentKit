# apps/desktop — 用户端桌面壳

适用于本目录。先读[根规则](../../AGENTS.md)、[架构](../../docs/architecture.md)和
[ADR-0033](../../docs/adr/0033-desktop-user-shell-release.md)。

## 职责与入口

- `src/main/` 管理站点分区、窗口导航、版本检查和一次性登录交接。
- `src/preload/` 仅在受信站点顶层页面暴露分角色接口。
- `src/renderer/` 站点打不开时的离线说明及重试入口。
- `electron-builder.yml`：Windows x64 exe、Mac Intel dmg、Mac M 系列 dmg。
  dmg 背景在 `assets/`，窗口标题是 OpenAgentKit。应用图标是 `assets/icon.png`，Mac 与 Windows 都用这一张。先拖入「应用程序」并首次打开。双击「隐私与安全性」打开「系统设置」里的这一页。这是网址文件，从浏览器下载的安装盘里双击仍然能打开。授权由用户自己完成。
- 服务器地址维护在仓库根 `.env.development` 与 `.env.production`，不在本目录另建环境文件。

## 不变量

1. 打包主进程、受限 preload、离线错误页和本机工具 utilityProcess（ADR-0039）。仅可信主窗可用本机工具，路径由原生选择器返回，禁止增加本地业务监听。
2. 生产站点 `KIT_DESKTOP_SERVER_URL` 必须是 HTTPS。生产文件不存在才用环境变量。开发使用 Vite。
3. 生产 API 固定为同源。第三方身份源和预览页面不继承 IPC 权限。
4. 两个业务窗口复用同一站点分区。主进程核对角色、来源、主框架和事务标识，禁止传递凭据。
5. Electron 固定在 45，沿用它自带的 Node 24。不升级到 Electron 46。
6. `appId` 为 `app.openagentkit.desktop`。正式版发出后不再修改。
7. 主窗完成密码登录。仅点击企业登录后才创建附属于主窗的模态认证窗，企业页不注入脚本，授权不走系统浏览器。企业登录后两窗独立回读身份。会话过期先锁定工作区，同一成员重新验证后恢复；换人或退出时卸载旧工作区。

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
编译桌面壳：`pnpm build:desktop`。使用 [站点与打包说明](../../docs/desktop-deployment.md) 做双窗回归。站点与桌面包分开发行。
当前 stable 与 channel 都不签名、不公证，
打包不读取苹果证书，Release 说明写明未签名。
