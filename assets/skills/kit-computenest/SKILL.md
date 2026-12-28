---
name: kit-computenest
description: "使用 aliyun CLI 与阿里云计算巢（Compute Nest）私有化部署 OpenAgentKit 完整套件（Kit Server、Web 体验页、Console 管理端）。适用于构建跨平台独立发布包、上传发布计算巢 File Artifact、创建或更新 ROS 私有化服务、部署并校验 HTTPS 实例以及清理计算巢资源。"
---

# 使用 aliyun CLI 通过计算巢部署 OpenAgentKit

本指南用于在阿里云计算巢（Compute Nest）私有化部署 OpenAgentKit 完整套件（`Kit Server`、`Web` 体验页与 `Console` 管理端）。
方案在单台 Ubuntu 24.04 ECS 上通过 Node.js 24（内置 `node:sqlite`，零原生 `.node` 依赖，无需 Docker）运行后端，
并通过 Nginx 在 `443` 与 `8443` 端口分别提供员工端与管理端 HTTPS 入口及同源 `/api` 反向代理。

配套资产位于本 Skill 目录：

- ROS 私有化编排模板：[ros-template.yaml](references/ros-template.yaml)
- 自动化部署脚本：[deploy.mjs](references/deploy.mjs)

## 安全红线与前置确认

执行任何建云资源操作前，必须先向用户确认以下参数，禁止静默假设或泄漏凭据：

1. **目标配置集与地域**：`aliyun` CLI profile 名称、实际部署 ECS 的地域（如 `cn-beijing`）与可用区。
2. **后端网关模式**：`mock`（演示模式）或 `sdk`（接入真实百炼）。
3. **百炼凭据（仅 `sdk` 模式）**：`BAILIAN_API_KEY` 与 `BAILIAN_WORKSPACE_ID`（或完整带 `/api/v1/agentstudio` 的 `BAILIAN_BASE_URL`）。
4. **凭据隔离原则**：
   - `BAILIAN_API_KEY`、`AdminPassword`、`InstancePassword` 仅通过进程环境变量与计算巢 `NoEcho: true` 参数注入，绝不写入仓库、ROS 模板默认值、日志或提交记录。
   - 若本机 `.env.development` 已有凭据，须经用户明确同意后再复用，且不在终端打印明文。
   - 仅 `BAILIAN_BASE_URL` 填成裸域名（例如 `https://ws-xxx.cn-beijing.maas.aliyuncs.com`）时，服务端发布接口会因缺少 `/api/v1/agentstudio` 返回 404。优先填写 `BAILIAN_WORKSPACE_ID=ws-xxx` 并留空 `BAILIAN_BASE_URL`，或确保 URL 以 `/api/v1/agentstudio` 结尾。

## 环境与鉴权预检

运行前确认本机具备：

- Node.js ≥ 24.11.0 与 pnpm 9.15.9（与仓库根 `package.json` 一致）
- `aliyun` CLI（已配置可用 profile）与 `aliyun ossutil`（首次调用 `aliyun ossutil version` 会自动下载到 `~/.aliyun/ossutil`）

先校验 `aliyun` CLI 实际登录态（不要仅凭 `aliyun configure list` 的 `Valid` 字段判断，OAuth refresh token 过期会在实际调用时报 `status code: 400`）：

```bash
aliyun sts GetCallerIdentity --profile <profile>
aliyun ossutil version
```

若返回 `failed to refresh token, status code: 400`，请用户先在终端重新登录：

```bash
aliyun configure --mode OAuth --profile <profile>
```

> **计算巢控制面地域说明**：中国大陆地区调用 `aliyun computenestsupplier` 与 `aliyun computenest` 时，控制面 `--region` / `--RegionId` 固定为 `cn-hangzhou`（海外为 `ap-southeast-1`）；实际创建 ECS 与 VPC 的目标地域（如 `cn-beijing`）通过 `--DeployRegionId` 与实例参数 `Parameters.RegionId` 指定。

## 一键部署流程（推荐脚本）

在 OpenAgentKit 仓库根目录执行配套脚本 [deploy.mjs](references/deploy.mjs)，脚本会自动串行完成打包、上传发布部署物、创建或更新计算巢服务、DryRun 预检、创建服务实例与状态轮询。

```bash
# 接入真实百炼（推荐通过 WORKSPACE_ID）
DEPLOY_BAILIAN_WORKSPACE_ID="ws-xxxxxxxx" \
DEPLOY_BAILIAN_API_KEY="<你的百炼 API Key>" \
node <skill-dir>/references/deploy.mjs \
  --profile default \
  --region cn-beijing \
  --zone cn-beijing-f \
  --instance-type ecs.u1-c1m2.large

# 仅演示模式（Mock 网关，无需百炼密钥）
node <skill-dir>/references/deploy.mjs \
  --profile default \
  --region cn-beijing \
  --zone cn-beijing-f \
  --gateway mock
```

常用可选参数：

- `--step all|package|artifact|service|deploy|delete`：按阶段单独执行，默认 `all`。
- `--control-region cn-hangzhou`：计算巢控制面地域，默认 `cn-hangzhou`。
- `--service-id <service-xxx>`：复用已有计算巢服务并创建新版本（`beta` 服务会自动建新 `draft`）。
- `--artifact-id <artifact-xxx>` 与 `--artifact-version <v>`：跳过重新上传，复用已发布部署物。
- `--dry-run`：仅运行 `CreateServiceInstance --DryRun true` 预检，不创建真实云资源。
- `--service-instance-id <si-xxx>`：配合 `--step delete` 删除指定服务实例。

临时构建产物、状态记录（`deploy-state.json`）与初始管理员口令（权限 `0600` 的 `instance-credentials.json`，不含百炼 API Key）均落在已 gitignore 的 `.scratch/computenest/`。

## 分步操作说明

如需手动排查或拆分执行，各步骤要点如下。

### 1. 构建跨平台独立发布包

```bash
pnpm exec turbo run build --filter=@openagentpack/kit-server --filter=web --filter=console
pnpm --filter @openagentpack/kit-server deploy --prod "$PWD/.scratch/computenest/stage/server"
```

- `pnpm deploy --prod` **必须传绝对路径**，否则 `--filter` 会把相对路径解析到 `apps/server/` 下。
- 复制 `apps/web/dist` 与 `apps/console/dist` 到 `stage/sites/{web,console}`，删除 `*.map` 避免发布 source map。
- 核对 `find stage/server -name '*.node'` 为空（SQLite 走 Node 24 内置 `node:sqlite`），即可跨平台打包为 `openagentkit-release.tgz`。

### 2. 上传并发布计算巢 File Artifact

1. 获取临时上传凭据：

   ```bash
   aliyun computenestsupplier GetArtifactRepositoryCredentials \
     --profile <profile> --region cn-hangzhou \
     --ArtifactType File --DeployRegionId cn-beijing
   ```

2. 使用临时 STS 凭据直接调用 `~/.aliyun/ossutil` 上传（**不要用 `aliyun ossutil`**，否则会注入 CLI profile 凭据导致 403 `AccessDenied`）：

   ```bash
   OSS_ACCESS_KEY_ID="..." OSS_ACCESS_KEY_SECRET="..." OSS_SESSION_TOKEN="..." \
   ~/.aliyun/ossutil cp .scratch/computenest/openagentkit-release.tgz \
     "oss://<RepositoryName>/<Path>/openagentkit-release.tgz" \
     -c /dev/null --region cn-beijing --endpoint https://oss-cn-beijing.aliyuncs.com --force
   ```

3. 注册并发布部署物：

   ```bash
   aliyun computenestsupplier CreateArtifact --profile <profile> --region cn-hangzhou \
     --ArtifactType File --Name openagentkit-release --VersionName v1 \
     --SupportRegionIds.1 cn-beijing \
     --ArtifactProperty '{"Url":"https://<RepositoryName>.oss-cn-beijing.aliyuncs.com/<Path>/openagentkit-release.tgz"}'

   aliyun computenestsupplier ReleaseArtifact --profile <profile> --region cn-hangzhou \
     --ArtifactId <ArtifactId>
   ```

   轮询 `ListArtifactVersions` 直到非 `draft` 版本（如 `1`）变为 `Status: Available`（`Progress: 100`）。

### 3. 上传 ROS 模板并创建计算巢私有化服务

1. 通过 `GetUploadCredentials --FileName openagentkit-template.yaml` 获取临时凭据并用 `~/.aliyun/ossutil` 上传 [ros-template.yaml](references/ros-template.yaml)。
2. 调用 `CreateService` 创建 `DeployType=ros`、`ServiceType=private` 服务。`DeployMetadata.TemplateConfigs[0].Url` 必须为 `https://service-info-(public|private).*`（不可用 `oss://`）。
3. 已有服务在部署过一次后会自动从 `draft` 转为 `beta`；后续更新模板请调用 `CreateService --ServiceId <ServiceId>` 创建新 `draft` 版本（不要调 `UpdateService`，否则报 `EntityNotExist.DraftService`）。

### 4. 部署服务实例与自动化装机

1. 调用 `GetServiceProvisions` 核对无缺失服务角色。
2. 调用 `GetArtifact --ArtifactId <ArtifactId> --ArtifactVersion <Version>` 获取带有效期的预签名 `PackageUrl`（校验请用 `curl -r 0-0` 而非 `curl -I`，OSS 预签名链接仅允许 `GET`）。
3. 先带 `--DryRun true` 预检，再正式调用 `aliyun computenest CreateServiceInstance`（`--RegionId cn-hangzhou`，在 `--Parameters` JSON 中传入 `"RegionId": "cn-beijing"` 及各参数）。
4. 轮询 `GetServiceInstance` 至 `Status=Deployed`（注意失败终态为 `DeployedFailed`）。

ROS 模板中的云助手脚本会自动完成：安装 Nginx 与 Node.js 24、下载解压发布包、写入 `chmod 600` 的 `/etc/openagentkit/server.env`、执行 `accounts init` 初始化首管、启动 `openagentkit.service`、签发含公网 IP SAN 的自签名 HTTPS 证书（443 提供 Web，8443 提供 Console，80/8080 自动跳转 HTTPS 并保留 `/healthz`）、校验本地健康检查。

## 部署后验收与体验

实例进入 `Deployed` 后，执行以下最小验收：

```bash
# 1. 健康检查与网关模式确认（自签名 IP 证书加 -k）
curl -skf https://<PublicIp>/healthz
curl -skf https://<PublicIp>/api/config

# 2. 核对 Web 与 Console 静态入口返回 200
curl -skI https://<PublicIp>/ | head -n 5
curl -skI https://<PublicIp>:8443/ | head -n 5
```

- **为什么必须走 HTTPS**：OpenAgentKit 对非本机（非 `localhost` / `127.0.0.1`）来源强制下发 `HttpOnly; SameSite=Lax; Secure` 会话 Cookie。纯 HTTP 访问公网 IP 会导致浏览器丢弃 Cookie 无法登录；使用 `443` / `8443` HTTPS 后，自签名证书仅需在浏览器首次点击「继续前往」，生产接入正式域名时替换 `/etc/nginx/ssl/openagentkit.{crt,key}` 即可。
- **体验闭环**：
  1. 登录管理端 `https://<PublicIp>:8443/`（接口直调登录需携带 `X-Kit-Session: cookie`，后续请求携带 Cookie 与 `X-Kit-Session-Id`）。
  2. 创建或导入智能体 → `plan → 确认发布` → 保存并**上架**。
  3. 在「成员管理」创建员工账号，并在目标智能体的「权限管理」中将员工权限设为**可使用**（默认添加为「只读」，仅查看不可发送消息）。
  4. 用员工账号登录 `https://<PublicIp>/` 发起真实对话验证流式回复。

## 释放资源

体验或测试结束后，使用计算巢单条命令即可完整删除由 ROS 创建的 VPC、交换机、安全组与 ECS：

```bash
aliyun computenest DeleteServiceInstances \
  --profile <profile> --region cn-hangzhou --RegionId cn-hangzhou \
  --ServiceInstanceId.1 <ServiceInstanceId>
```

或运行配套脚本：

```bash
node <skill-dir>/references/deploy.mjs --profile <profile> --step delete --service-instance-id <ServiceInstanceId>
```

## 常见故障排查

| 现象 | 原因 | 处理方式 |
| --- | --- | --- |
| `failed to refresh token, status code: 400` | `aliyun` CLI OAuth 刷新令牌失效 | 运行 `aliyun configure --mode OAuth --profile <profile>` 重新登录 |
| `ossutil` 上传返回 403 `AccessDenied` | 经由 `aliyun ossutil` 调用混入了默认 profile 凭据 | 直接调用 `~/.aliyun/ossutil ... -c /dev/null` 并仅用环境变量传临时 STS |
| `CreateService` 报 `TemplateConfigs[0].url` 格式错误 | 传入了 `oss://` 地址 | 改为 `https://service-info-private.oss-<region>.aliyuncs.com/<Key>` |
| 更新服务报 `EntityNotExist.DraftService` | 原 `draft` 已在首次部署时转为 `beta` | 改用 `CreateService --ServiceId <ServiceId>` 创建新的 `draft` 版本 |
| 管理端发布智能体时报 `http_status: 404` | `BAILIAN_BASE_URL` 填成裸域名缺少 `/api/v1/agentstudio` | 改用 `BAILIAN_WORKSPACE_ID=ws-xxx`（留空 `BAILIAN_BASE_URL`）或补齐 `/api/v1/agentstudio` |
| 浏览器登录成功却立刻退回登录页 | 通过纯 HTTP 访问公网 IP，浏览器丢弃了 `Secure` Cookie | 改用 `https://<PublicIp>/` 与 `https://<PublicIp>:8443/` 访问 |
| 员工端看不到智能体或提示「只读权限」 | 尚未授权员工或权限仍停留在默认「只读」 | 在管理端「智能体管理 → 权限管理」添加员工并将权限改为「可使用」 |
