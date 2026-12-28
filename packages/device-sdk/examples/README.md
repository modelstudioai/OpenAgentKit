# 独立设备 Worker 的只读 Codex 示例

这个示例通过 `@openagentkit/device-sdk/worker` 注入受限驱动，只在本仓单独构建。生产 SDK 不包含 CLI、驱动或用户登录配置。
使用 Node.js 24.11 或更高版本。先在目标设备上准备独立测试账号和受信任的 Codex CLI。

## 构建和首次配对

在仓库根执行以下命令。第二条命令使用第一条生成的公开 SDK 入口打包。

```bash
pnpm --filter @openagentkit/device-sdk build
pnpm --filter @openagentkit/device-sdk build:example
node packages/device-sdk/examples/dist/device-worker-example.mjs --help
```

仅需将 `device-worker-example.mjs` 作为独立示例放到获准的测试设备，核对两端文件摘要一致。
以下命令在示例所在目录执行。将服务来源替换为获准的 HTTPS 地址。仅回环测试允许 HTTP。
如使用自己的证书颁发机构，将 `NODE_EXTRA_CA_CERTS` 指向受信任的 CA 文件，禁止关闭 TLS 校验。

```bash
mkdir -m 700 ./worker-demo
printf '%s\n' 'VERIFY-demo' > ./worker-demo/verification.txt
node ./device-worker-example.mjs --url https://kit.example.com --state ./worker-private \
  --workspace ./worker-demo --file verification.txt --pair
```

首次启动通过标准输入提供一行一次性配对码，避免写进命令行、脚本和日志。重启省略 `--pair`。
按 Ctrl+C 退出。工作目录与状态目录必须独立。更换工作目录或设备时，用新的状态目录重新配对。
凭据、执行记录和回执恢复见[设备 SDK](../README.md#设备-worker)。

## 执行范围

| 模式 | 允许的任务 |
| --- | --- |
| `--file verification.txt` | 仅在独立测试目录读取本机指定的单行校验码。核对一次成功的命令、原文件和 Codex 的最终答复。 |
| `--allow-read-tasks` | 由宿主按 `path` 提供一份至多 16 KiB 的 UTF-8 文件，或一层目录清单。省略路径时只列工作目录。输入总量上限 32 KiB。Codex 只做阅读和分析，禁用命令工具。 |

两种模式互斥。仅使用支持 `--strict-config` 和命名权限的 Codex CLI，可用 `--codex` 指定可执行文件。
禁用插件、记忆与沙箱网络，拒绝写入和状态目录访问。模型推理仍需连接模型服务。
获准的材料可能提交给模型，结果会回到 Kit Server，请勿选择含生产数据或凭据的目录。
