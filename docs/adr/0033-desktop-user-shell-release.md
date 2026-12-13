# ADR-0033：桌面壳只套用户端，地址在构建时写入

## 状态更新（2026-12-13）

桌面桥 v2 在主窗提供部署已启用的登录方式，密码在原页验证。员工点击企业登录后才发起共享分区的模态认证事务。会话过期时锁定主窗，同一成员通过验证后恢复现场，退出或换人时卸载旧现场。壳和员工页面需配套部署。

macOS 附属模态窗没有独立的关闭按钮。登录子窗由桌面壳保留顶部取消工具栏，下方的 `WebContentsView` 加载认证页面。工具栏不加载站点 preload，认证视图沿用原站点分区和桌面桥 v2。取消时销毁本次视图并作废交接，不改身份源页面。此改动随桌面壳发布。

## 状态更新（2026-12-12）

桌面改为加载客户部署的 HTTPS 员工站点，替代原本机打包 Web 和固定回环端口方案。登录改在共享分区的独立内置窗口完成，支持 PAR。版本、平台、未签名交付及 stable / channel 约定继续有效。

## 背景

员工需要一个桌面窗口来使用已经部署好的 Kit，并与同事共用同一套成员、模版和聊天记录。
ADR-0024 曾把 Electron 壳放进 `apps/desktop`，2026-11-13 又连同打包链路一起移除。
恢复桌面壳需要重新决定安装包里装什么、服务器地址从哪里来，以及正式版和 channel 的版本如何生成。

## 决策

1. 恢复 `apps/desktop`，只作为用户端窗口。服务端、管理端和数据库继续由现有的
   `pnpm build:release` 部署，不打进桌面安装包。
2. 桌面端使用 Electron 45（当前 45.4.1，自带 Node 24）。不升级到已改用 Node 26 的 Electron 46。
   应用标识 `app.openagentkit.desktop` 随正式版发出后不再修改。
3. 生产通过仓库根 `.env.production` 或文件不存在时的 `KIT_DESKTOP_SERVER_URL` 注入 HTTPS 员工站点，未配置即停止构建。开发使用本地 Vite 和可选的 `.env.development` API 覆盖。
4. Windows x64 NSIS exe，Mac Intel 与 Apple Silicon 各一份 dmg。两份 dmg 由同一台 Apple Silicon 构建机产出。站点可独立构建和发布。
5. 发版对齐 bailian-cli 的 `publish.yml`。stable 使用已合并的 `apps/desktop/package.json`
   版本，必须是 `x.y.z`；production 批准后、打包前推送轻量 tag `vX.Y.Z`。channel 版本按
   `0.0.0-beta-${channel}-${7位提交哈希}-${UTC年月日时分}` 现算，只写在构建机的 package.json 里，不提交。
   channel 名进入版本，不同 channel 不会打进同一个 GitHub Release。
   本仓库只上传 GitHub Release 里的安装包，不发 npm，也不上传 OSS。

## 理由

员工 Web 与桌面共享站点入口，页面与 API 同源，普通浏览器和桌面会话相互独立。前端发布不要求重装桌面壳。Electron 45 满足仓库的 Node 24 要求。版本规则沿用 stable / channel 流程。channel 版本带上
channel 名，避免不同 channel 在同一分钟写成同一个预发布。

## 后果

- 换服务器要修改配置并重新打 Release。连不上服务器时窗口保持打开，展示编译进去的地址，并可以重试。
- 站点地址变更需重发桌面包。复用 Web 入口时，Keycloak 无需增加桌面回调。详见[部署说明](../desktop-deployment.md)。
- 当前 stable 与 channel 都不做 Mac 签名或公证，打包不读取苹果证书。Release 说明写明未签名。
  接入证书后再打开签名，不作为这次发布的前置条件。macOS 上 `pnpm dev:desktop` 若发现
  开发用 Electron 没有签名，会先做临时 ad-hoc 签名，否则系统会立刻杀掉进程。这不读取苹果证书。
- 正式版的 tag 在打包前推送。重跑时只有远端 tag 指向同一次提交的完整 SHA 才继续；
  指向其他提交则准备任务失败，必须加大版本号。三份安装包和 `SHA256SUMS` 都已在该 Release 上时，
  同样必须加大版本号。只缺校验文件时，同版本补齐，校验值对应当次上传的安装包。
- 独立登录窗保留 PKCE 和回调上下文，主窗口只接收一次性事务与公开身份标识。企业禁止内嵌时结束登录，保留原 Web 入口。
  普通 http(s) 链接交给系统浏览器，其他协议拒绝。
  PDF 和图片在沙箱窗口里预览。macOS 开发窗口在签名前会先下载缺失的 Electron 二进制。
- 同一 channel、同一提交在同一 UTC 分钟内重跑，会覆盖该 channel 的预发布。不同 channel 版本不同，
  不会互相覆盖。下一分钟是新版本。
- 移动壳、项目生成器和目录 Project API 仍然退役，不因为恢复桌面壳而回来。

## 备选方案

- 由员工在窗口里填写并记住服务器地址：安装包可以连不同服务器，但和这次「地址属于发布配置」
  的要求相反，已否决。
- 把服务端和管理端打进同一个桌面应用：适合单机使用，不满足多人共用一台服务器，已否决。
- 继续支持 Linux 安装包：当前没有这份交付要求，已否决。
