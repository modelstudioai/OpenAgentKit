import { execFile } from "node:child_process";
import { accessSync, constants } from "node:fs";
import { join, sep } from "node:path";
import { promisify } from "node:util";
import { KitError, type LocalWorkspaceSelection } from "@openagentkit/sdk/protocol";

const run = promisify(execFile);
type Kind = LocalWorkspaceSelection["kind"] | "any";
type Program = { executable: string; type: "mac" | "windows" | "zenity" | "kdialog" };

function executable(path: string) {
	try {
		accessSync(path, constants.X_OK);
		return true;
	} catch {
		return false;
	}
}

function findProgram(): Program | undefined {
	if (process.platform === "darwin") return { type: "mac", executable: "/usr/bin/osascript" };
	if (process.platform === "win32") {
		const path = join(process.env.SystemRoot ?? "C:\\Windows", "System32/WindowsPowerShell/v1.0/powershell.exe");
		if (executable(path)) return { type: "windows", executable: path };
	}
	if (process.platform === "linux" && (process.env.DISPLAY || process.env.WAYLAND_DISPLAY)) {
		for (const type of ["zenity", "kdialog"] as const) {
			if (executable(`/usr/bin/${type}`)) return { type, executable: `/usr/bin/${type}` };
		}
	}
}

// osascript 的 JavaScript 桥直接使用系统面板。同一窗口可选择普通文件或目录。
const macPickerScript = `ObjC.import('AppKit');
function run(argv) {
  const app = $.NSApplication.sharedApplication;
  app.setActivationPolicy($.NSApplicationActivationPolicyAccessory);
  const panel = $.NSOpenPanel.openPanel;
  panel.setTitle("选择工作区");
  panel.setCanChooseFiles(argv[1] !== "directory");
  panel.setCanChooseDirectories(argv[1] !== "file");
  panel.setAllowsMultipleSelection(false);
  panel.setResolvesAliases(false);
  panel.setDirectoryURL($.NSURL.fileURLWithPath(argv[0]));
  app.activateIgnoringOtherApps(true);
  return Number(panel.runModal) === Number($.NSModalResponseOK) ? ObjC.unwrap(panel.URL.path) : "";
}`;

function pickerArguments(type: Program["type"], kind: Kind, root: string) {
	if (type === "mac") return ["-l", "JavaScript", "-e", macPickerScript, root, kind];
	if (type === "windows") {
		const dialog =
			kind === "file"
				? "$d = New-Object System.Windows.Forms.OpenFileDialog; $d.InitialDirectory = $env:KIT_PICKER_ROOT; $p = 'FileName'"
				: "$d = New-Object System.Windows.Forms.FolderBrowserDialog; $d.SelectedPath = $env:KIT_PICKER_ROOT; $d.ShowNewFolderButton = $false; $p = 'SelectedPath'";
		return [
			"-NoProfile",
			"-NonInteractive",
			"-STA",
			"-Command",
			[
				"Add-Type -AssemblyName System.Windows.Forms",
				"[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false)",
				dialog,
				"try { if ($d.ShowDialog() -eq 'OK') { [Console]::Write($d.$p) } } finally { $d.Dispose() }",
			].join("; "),
		];
	}
	if (type === "zenity")
		return [
			"--file-selection",
			...(kind === "file" ? [] : ["--directory"]),
			"--title=选择工作区",
			`--filename=${root}${sep}`,
		];
	return ["--title", "选择工作区", kind === "file" ? "--getopenfilename" : "--getexistingdirectory", root];
}

export interface NativeWorkspacePicker {
	available(): boolean;
	choose(root: string, kind: Kind, signal: AbortSignal): Promise<string | null>;
}

let open = false;
export const nativeWorkspacePicker: NativeWorkspacePicker = {
	available: () => findProgram() !== undefined,
	async choose(root, kind, signal) {
		const program = findProgram();
		if (!program) throw new KitError("conflict", "这台机器没有可用的系统文件选择器");
		if (open) throw new KitError("conflict", "已有工作区选择窗口打开");
		const timeout = AbortSignal.timeout(180_000);
		open = true;
		try {
			const { stdout } = await run(program.executable, pickerArguments(program.type, kind, root), {
				signal: AbortSignal.any([signal, timeout]),
				maxBuffer: 32_768,
				encoding: "utf8",
				windowsHide: true,
				...(program.type === "windows" ? { env: { ...process.env, KIT_PICKER_ROOT: root } } : {}),
			});
			const path = program.type === "windows" ? stdout : stdout.replace(/\n$/, "");
			return path || null;
		} catch (error) {
			if (signal.aborted) throw new KitError("conflict", "工作区选择已取消");
			if (timeout.aborted) throw new KitError("conflict", "工作区选择已超时，请重试");
			if ((program.type === "zenity" || program.type === "kdialog") && (error as { code?: unknown }).code === 1)
				return null;
			throw new KitError("conflict", "无法打开系统文件选择器，请确认本机桌面可用");
		} finally {
			open = false;
		}
	},
};
