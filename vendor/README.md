# 原生 MA 建会话的 SDK 候选包

`apps/server` 从本目录安装 `@openagentpack/sdk@0.10.1-kit.0`。开发和部署都通过
`pnpm-lock.yaml` 校验归档。客户端 SDK 与评测包从 npm 安装各自锁定的 `0.10.0`。

候选包基于已发布的 `0.10.0` 构建，保留 Kit 使用的用量查询等公开接口。[构建基线 154a90e](https://github.com/modelstudioai/OpenAgentPack/tree/154a90e6bfd0fd1fbc5e91d9ab22a5b23547ec5f)

本目录的源码补丁来自 `codex/ma-remote-session-create`，该分支从上游 `main` 的
`f49e029` 开发了远端建会话接口。[功能开发基线 f49e029](https://github.com/modelstudioai/OpenAgentPack/tree/f49e029e4ba5648194a16c0b98145eea33747ea3)

SDK 公开的 `createRemoteSession` 使用远端 Agent ID 并支持固定版本。调用方省略 `tools` 时继承
Agent 的工具。显式传入 `tools` 会替换整组工具，空数组会清空。要同时提供内置工具组和自定义函数，
在同一列表中提供所需的 `builtin_toolkit`、`mcp_toolkit` 和扁平的 `function` 条目。
具有本地只读目录授权的成员创建原生 MA 会话时，Kit 通过此 SDK 在会话级追加文件工具，并保留对应 Agent 版本的配置。

## 重建与校验

归档使用 Node.js 24.22.1、npm 11.19.1、Bun 1.4.4 构建。以下命令从 Kit 仓库根目录运行，
在临时目录中重建归档，并与 Kit 随附的归档逐字节比较。

| 文件 | SHA-256 |
| --- | --- |
| `openagentpack-sdk-ma-session.patch` | `63f8d888a36fee13f356db17ebe9454343cd8c35f80712080b6f1a66c5cea6ad` |
| `openagentpack-sdk-0.10.1-kit.0.tgz` | `9d1085794b52c301073c737aacdd0c88cddc70173b3f1a4b13075e086976a320` |

```sh
set -eu
kit_vendor="$(pwd)/vendor"
sdk_build="$(mktemp -d)"
sdk_stage="$sdk_build/package"
sdk_patch="openagentpack-sdk-ma-session.patch"
sdk_archive="openagentpack-sdk-0.10.1-kit.0.tgz"

git clone https://github.com/modelstudioai/OpenAgentPack.git "$sdk_build/OpenAgentPack"
cd "$sdk_build/OpenAgentPack"
git checkout --detach 154a90e6bfd0fd1fbc5e91d9ab22a5b23547ec5f
git apply "$kit_vendor/$sdk_patch"
bun install --frozen-lockfile --ignore-scripts
bun run --cwd packages/sdk build

mkdir "$sdk_stage"
cp -R packages/sdk/dist "$sdk_stage/"
cp packages/sdk/README.md packages/sdk/NOTICE LICENSE "$sdk_stage/"
node --input-type=module - "$sdk_stage/package.json" <<'JS'
import { readFileSync, writeFileSync } from "node:fs";
const manifest = JSON.parse(readFileSync("packages/sdk/package.json", "utf8"));
manifest.version = "0.10.1-kit.0";
writeFileSync(process.argv[2], JSON.stringify(manifest, null, 2) + "\n");
JS

cd "$sdk_stage"
npm pack --pack-destination "$sdk_build" --ignore-scripts --offline
shasum -a 256 "$kit_vendor/$sdk_patch" "$sdk_build/$sdk_archive"
cmp "$kit_vendor/$sdk_archive" "$sdk_build/$sdk_archive"
```
