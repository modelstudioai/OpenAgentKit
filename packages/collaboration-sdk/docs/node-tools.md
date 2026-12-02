# Node 本机工具

通过 `@openagentkit/collaboration-sdk/node` 导入 `createLocalFileTools`。Kit Server 与协同 SDK 的
Node 宿主使用同一执行器。直接调用工厂时，调用方在所运行的机器上提供一个读取根和可选的可写目录。
搜索和后台 Bash 的 Worker 随协同 SDK 安装包交付。

`definitions` 给出可注册工具的名称、描述和参数 JSON Schema。`execute` 接受工具名、参数与可选的
`AbortSignal`，返回 `{ ok: true, data }` 或 `{ ok: false, error: { code, message } }`。

```ts
import { createLocalFileTools } from "@openagentkit/collaboration-sdk/node";

const { definitions, execute } = createLocalFileTools({
  root: "/srv/kit/project",
  writableRoots: ["/srv/kit/project/drafts"],
});

const result = await execute({
  name: "read",
  arguments: { path: "drafts/notes.txt", offset: 1, limit: 20 },
});
```

| 工具 | 参数 | 返回数据 |
| --- | --- | --- |
| `glob` | `pattern`、`path?`、`cursor?` | 按起始目录相对路径匹配通配模式。`{ files, next_cursor }` |
| `grep` | `pattern`、`path?`、`include?`、`literal?` | UTF-8 文本按行匹配，默认使用区分大小写的正则。`{ matches: [{ path, line, text }], truncated, skipped? }` |
| `read` | `path`、`offset?`、`limit?` | 从 1 开始取行，保留原行尾，默认取 200 行。`{ path, content, revision, next_offset, truncated_lines? }` |
| `write` | `path`、`content`、`expectedRevision?` | 创建文件，覆盖需匹配 `expectedRevision`。`{ path, revision, operation, diff }` |
| `edit` | `path`、`oldString`、`newString`、`expectedRevision` | 校验版本并替换唯一匹配的文本。`{ path, revision, operation, diff }` |
| `bash` | `command`、`cwd?`、`timeout_ms?`；后台支持 `run_in_background`、`port?`、`action`、`job_id` | 前台返回 `{ stdout, stderr, exit_code, signal, truncated }`。后台启动返回任务状态和 `job_id`，核实监听后附 `url`。 |

列出授权根内的所有可见文件时，调用 `glob({ pattern: "**/*" })`。指定 `path` 可以从某个子目录开始。`grep` 也可接受单个普通文件路径。输出路径相对于授权根，
继续分页时沿用相同目录和模式。列表每页和搜索每次最多 100 条。搜索最多 5 秒，超时返回
`timeout`。目录搜索单文件上限 64 KiB，遗漏数按原因记录在 `skipped.files` 和 `skipped.directories`，`truncated` 标识匹配数超限。显式指定文件时直接返回错误。扫描跳过隐藏项及符号链接，直接读取的链接目标必须在授权根内。

读取大文件时校验全文 UTF-8 并对全部原始字节计算 SHA-256。返回页最多 64 KiB，大文件中单行最多保留 8 KiB；`truncated_lines` 给出被裁剪行的原文件行号。`next_offset` 仍指向下一个待读的原文件行。写入大小上限独立保持 64 KiB。

成功写入后，`operation` 表示新建或更新。`diff` 提供实际改前、改后文本的逐行片段 `patch`、全文增删行数 `added`、`removed` 和截断标记 `truncated`。

创建和修改要求父目录已存在且处于显式授权的可写目录内。`revision` 来自完整文件字节，
因此分段读取同样能拿到完整文件版本。并发写入在当前进程按目标串行。提交前复核目录及版本，
版本冲突、重复或缺失匹配返回 `conflict`。

宿主可用 `bindLocalReadWorkspace(root, { kind, path })` 校验用户所选的文件或目录，再将返回值作为 `execute` 的 `workspace` 选项。选择目录后，`glob` 和 `grep` 返回的文件路径相对于该目录，可直接传给 `read`。选择单个文件后，`read({path: "."})` 读取该文件。三个工具在读取时重新校验授权和路径。

## 启用本机 Shell

Kit 的 Agents API 适配器使用工作区隔离模式，将 SDK 的 `bash` 注册为新 Beta 会话的 `local_bash`。成员获准使用本机 Shell 并选定项目目录后，在聊天页逐条审批。
Kit 的原生 MA 会话也按成员与工作区授权登记工具。[Kit Server 部署说明](../../../apps/server/README.md)

独立使用 SDK 时，宿主传入 `bash.confirm` 才会注册 `bash`。SDK 为每次调用提供原始命令、绝对工作目录、Shell 类型、
可执行文件和执行时限。确认回调必须为本次请求返回布尔值 `true`。拒绝或回调失败会返回
`permission_denied`，通过 `AbortSignal` 取消会返回 `cancelled`。

```ts
import { createInterface } from "node:readline/promises";
import { createLocalFileTools } from "@openagentkit/collaboration-sdk/node";

const tools = createLocalFileTools({
  root: process.cwd(),
  bash: {
    async confirm(request, signal) {
      if (!process.stdin.isTTY) return false;
      const ui = createInterface({ input: process.stdin, output: process.stdout });
      try {
        const answer = await ui.question(
          `本次命令将以当前系统账号权限执行。\n${JSON.stringify(request, null, 2)}\n允许执行？[y/N] `,
          { signal },
        );
        return answer.trim().toLowerCase() === "y";
      } finally {
        ui.close();
      }
    },
  },
});

const result = await tools.execute({ name: "bash", arguments: { command: "pwd" } });
```

`cwd` 缺省为 `root`，可选其可见子目录。独立调用 SDK 并省略 `bash.isolation` 时，确认后的命令拥有运行 SDK 的系统账号权限，可以在
`root` 或 `writableRoots` 之外读写该账号可访问的文件。文件工具的只读或可写配置本身不授予 Shell 权限。

传入 `bash: { isolation: "workspace", confirm }` 时，`root` 应为用户选定的项目目录。审批请求包含解析后的 `workspace_root` 和本次 `cwd`。Shell 及子进程可读写该项目，`HOME` 和 `TMPDIR` 指向本次调用结束后清理的私有临时目录。系统命令、系统运行库、当前 Node 可执行文件，以及同一 Node 安装中可识别的 npm、pnpm、Corepack 工具包供只读运行。开发服务可在回环 TCP 地址监听；命令无法主动连接网络或其他本机服务。运行项目脚本前需备齐依赖。

`workspaceBashAvailable()` 用无副作用的命令探测 macOS Seatbelt 并在当前进程缓存结果。当前 Linux、Windows 和缺少可用 Seatbelt 的 macOS 返回 `false`，隔离调用报告 `sandbox_unavailable`。系统升级或隔离配置变更后重启宿主以重新探测。

macOS 和 Linux 默认启动 `/bin/bash`，Windows 默认启动 `%ProgramFiles%\PowerShell\7\pwsh.exe`。
使用其他安装位置时，宿主可传入 `bash.executable` 的绝对路径。子进程不加载 Shell 配置文件，
只继承路径、用户目录、临时目录及区域设置等基础环境变量。输入关闭，标准输出和标准错误以 UTF-8 返回，
合计最多捕获 64 KiB，超出部分通过 `truncated` 标记。非零退出码在 `exit_code` 中返回。

前台命令的执行时限从启动开始计算，默认 30 秒，最长 120 秒。超时返回 `timeout`。
Unix 上会清理命令的进程组，Windows 上取消或超时时会尝试终止仍在运行的进程树。
独立宿主需要为每个已授权的成员、会话和工作区选择创建一个 `createBashJobs()`，将其传入 `bash: { isolation: "workspace", jobs, confirm }`。释放授权或退出宿主时调用并等待 `jobs.close()`。日志和任务保存在内存中。

在启用工作区后台任务的 Kit Agents 会话中，启动服务使用 `local_bash({command:"pnpm dev",run_in_background:true})`。使用 `action:"list"` 查询该会话任务，使用 `action:"logs"` 或 `action:"stop"` 并指定 `job_id` 查看日志或停止任务。

启动最长等待 6 秒。系统确认任务进程组实际监听回环 TCP 地址后，SDK 才返回 `url`。给出 `port` 时，地址须匹配该端口；启动较慢时可稍后列出任务。提前失败会返回退出码和末尾最多 1 KiB 的标准错误 `error_tail`。日志分别保留 stdout 和 stderr 末尾 32 KiB。每个任务表最多同时运行 4 项、保留最近 20 项，单个 SDK 进程最多同时运行 32 项。

宿主可直接调用 `jobs.list()`、`jobs.logs(id)` 和 `await jobs.stop(id)`。macOS 上每个后台任务由独立监督进程托管，宿主退出后 IPC 断开并触发回收。监督进程异常退出时，宿主核实任务组长持有的专属文件描述符，再回收该进程组。项目应以常规前台命令启动，由 SDK 在后台管理；主动脱离进程组的系统服务需要独立管理。
