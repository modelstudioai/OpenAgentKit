import { spawn } from "node:child_process";
import { getDefaultEnvironment } from "@modelcontextprotocol/sdk/client/stdio.js";
import { z } from "zod";
import { action, failure, MAX_OUTPUT, type Result, type Tool } from "./tools.js";

const windows = process.platform === "win32";

export function runProcess(command: string, args: string[], cwd: string, signal: AbortSignal): Promise<Result> {
	signal.throwIfAborted();
	return new Promise((resolve) => {
		const child = spawn(command, args, {
			cwd,
			shell: false,
			detached: !windows,
			windowsHide: true,
			env: getDefaultEnvironment(),
			stdio: ["ignore", "pipe", "pipe"],
		});
		const stop = () => {
			// Shell 可能已退出，仍持有输出管道的子进程仍须一起停止。
			child.stdout.destroy();
			child.stderr.destroy();
			if (!child.pid) return;
			if (windows) {
				if (child.exitCode !== null) return;
				const killer = spawn("taskkill.exe", ["/PID", String(child.pid), "/T", "/F"], {
					stdio: "ignore",
					windowsHide: true,
					env: getDefaultEnvironment(),
				});
				killer.on("error", () => child.kill());
				killer.on("exit", (code) => {
					if (code) child.kill();
				});
			} else {
				try {
					process.kill(-child.pid, "SIGKILL");
				} catch {
					child.kill("SIGKILL");
				}
			}
		};
		const chunks: Buffer[] = [];
		let size = 0;
		const append = (chunk: Buffer) => {
			if (size < MAX_OUTPUT * 2) chunks.push(chunk.subarray(0, MAX_OUTPUT * 2 - size));
			size += chunk.length;
		};
		child.stdout.on("data", append);
		child.stderr.on("data", append);
		signal.addEventListener("abort", stop, { once: true });
		child.once("error", () => resolve(failure("无法启动本机进程，请检查可执行文件。")));
		child.once("close", (code) => {
			signal.removeEventListener("abort", stop);
			if (signal.aborted) return resolve(failure("操作已取消或超时，请核对本机结果。"));
			resolve({ output: `退出码 ${code ?? "未知"}\n${Buffer.concat(chunks).toString("utf8")}`, is_error: code !== 0 });
		});
	});
}

export function shellTool(workspace: string): Tool {
	const interpreter = windows ? "PowerShell" : "/bin/sh";
	const description = `在本机工作区执行命令，可访问工作区外内容，使用 ${interpreter}。`;
	return {
		id: "shell",
		kind: "shell",
		interpreter,
		label: "运行命令",
		description,
		actions: [
			action(
				"kit_local_shell",
				description,
				z.strictObject({ command: z.string().min(1).max(8192) }),
				({ command }, signal) =>
					windows
						? runProcess("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", command], workspace, signal)
						: runProcess("/bin/sh", ["-c", command], workspace, signal),
				true,
			),
		],
	};
}
