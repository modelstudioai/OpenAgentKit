# ADR-0033：桌面壳只套用户端，地址在构建时写入

## 状态更新

体验页在 Linux 上构建一次。Mac 与 Windows 下载 `apps/web/dist` 后再打包，不再各自编译体验页。
两份 dmg 仍由一台 macOS 构建机同时产出，这台机器用 Apple Silicon。x64 dmg 使用 Electron 的预编译二进制，
不单独占用 Intel 构建机。

服务器地址不再使用工作流输入。GitHub 发布读取仓库变量 `KIT_DESKTOP_SERVER_URL`。
准备任务把地址传给打包任务。变量为空时安装包连接 `http://127.0.0.1:8787`，发布继续。

## 背景

员工需要一个桌面窗口来使用已经部署好的 Kit，并与同事共用同一套成员、模版和聊天记录。
ADR-0024 曾把 Electron 壳放进 `apps/desktop`，2026-11-13 又连同打包链路一起移除。
恢复桌面壳需要重新决定安装包里装什么、服务器地址从哪里来，以及正式版和 channel 的版本如何生成。

## 决策

1. 恢复 `apps/desktop`，只作为用户端窗口。服务端、管理端和数据库继续由现有的
   `pnpm build:release` 部署，不打进桌面安装包。
2. 桌面端使用 Electron 45（当前 45.4.1，自带 Node 24）。不升级到已改用 Node 26 的 Electron 46。
   应用标识 `app.openagentkit.desktop` 随正式版发出后不再修改。
3. 服务器地址不在窗口里填写，也不另建桌面环境文件。桌面壳使用单独的
   `KIT_DESKTOP_SERVER_URL`，不读取服务端的 `KIT_PUBLIC_BASE_URL`。开发窗口只读仓库根
   `.env.development` 的这一项，打 Release 只读仓库根 `.env.production` 的同一个键。
   未设置时连接 `http://127.0.0.1:8787`。写了但不是合法 http(s) 地址则失败，不回落到
   另一份文件，也不接受 shell 里的同名变量。GitHub 上没有这份被忽略的生产文件时，stable 与 channel 都读取仓库变量
   `KIT_DESKTOP_SERVER_URL`。工作流没有地址输入。变量为空时安装包连接 `http://127.0.0.1:8787`，发布继续。
   地址由准备任务传给打包任务，编译进 preload，并在页面脚本运行前写成
   `window.__OPENAGENTPACK_KIT__.apiBaseUrl`。构建只读取这一个值，不把其余配置带进安装包。
4. 安装包只有三份：Windows x64 的 NSIS exe、Mac Intel 的 x64 dmg、Mac M 系列共用的 arm64 dmg。
   不打 Linux。两份 dmg 由一台 Apple Silicon 构建机同时产出。体验页只在 Linux 上构建一次。
5. 发版对齐 bailian-cli 的 `publish.yml`。stable 使用已合并的 `apps/desktop/package.json`
   版本，必须是 `x.y.z`；production 批准后、打包前推送轻量 tag `vX.Y.Z`。channel 版本按
   `0.0.0-beta-${channel}-${7位提交哈希}-${UTC年月日时分}` 现算，只写在构建机的 package.json 里，不提交。
   channel 名进入版本，不同 channel 不会打进同一个 GitHub Release。
   本仓库只上传 GitHub Release 里的安装包，不发 npm，也不上传 OSS。

## 理由

员工电脑上的窗口只是体验页的宿主。把地址放进构建，安装包就固定连向这一次发布选定的服务器，
窗口里不需要、也不能改地址。桌面壳单独使用 `KIT_DESKTOP_SERVER_URL`：服务端的
`KIT_PUBLIC_BASE_URL` 留空表示与页面同源，桌面窗口在 `127.0.0.1` 上打开，没有这种同源。
Electron 45 满足仓库的 Node 24 要求。版本规则沿用 stable / channel 流程。channel 版本带上
channel 名，避免不同 channel 在同一分钟写成同一个预发布。

## 后果

- 换服务器要修改配置并重新打 Release。连不上服务器时窗口保持打开，展示编译进去的地址，并可以重试。
- 安装包在 `http://127.0.0.1:47321/` 打开体验页。Keycloak 的 Valid redirect URIs 登记
  `http://127.0.0.1:47321/`，Web Origins 登记 `http://127.0.0.1:47321`。开发窗口仍打开体验页的 Vite 地址。
  服务端跨域名单必须保留 `http://127.0.0.1:*`。
- 当前 stable 与 channel 都不做 Mac 签名或公证，打包不读取苹果证书。Release 说明写明未签名。
  接入证书后再打开签名，不作为这次发布的前置条件。macOS 上 `pnpm dev:desktop` 若发现
  开发用 Electron 没有签名，会先做临时 ad-hoc 签名，否则系统会立刻杀掉进程。这不读取苹果证书。
- 正式版的 tag 在打包前推送。重跑时只有远端 tag 指向同一次提交的完整 SHA 才继续；
  指向其他提交则准备任务失败，必须加大版本号。三份安装包和 `SHA256SUMS` 都已在该 Release 上时，
  同样必须加大版本号。只缺校验文件时，同版本补齐，校验值对应当次上传的安装包。
- 企业登录的授权页和回跳留在发起登录的窗口，授权页可以返回体验页。HTTP 302 回到体验页后结束本轮授权。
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
