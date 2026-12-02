import {
	type FileArguments,
	type FileToolName,
	fileContracts,
	fileParameters,
	ToolError,
} from "../file-tools/index.js";
import { LocalToolFailure } from "../local-result.js";
import type { JsonObject, ToolDefinition } from "../types.js";
import { checkPermission, fileError, hasPermission } from "./files.js";
import type { BrowserLocalToolOptions } from "./options.js";
import { editFile } from "./tools/edit/index.js";
import { readFilePage } from "./tools/read/index.js";
import { writeFile } from "./tools/write/index.js";

function search(root: FileSystemDirectoryHandle, name: "grep" | "glob", args: JsonObject, signal: AbortSignal) {
	signal.throwIfAborted();
	// Regular expressions run off the UI thread; terminating the worker also interrupts a pathological expression.
	const worker = new Worker(new URL("./browser-search-worker.js", import.meta.url), { type: "module" });
	return new Promise<unknown>((resolve, reject) => {
		function close() {
			clearTimeout(timer);
			signal.removeEventListener("abort", abort);
			worker.terminate();
		}
		function fail(error: unknown) {
			close();
			reject(error);
		}
		const abort = () => fail(new ToolError("cancelled"));
		const timer = setTimeout(() => fail(new ToolError("timeout")), 5_000);
		signal.addEventListener("abort", abort, { once: true });
		worker.onerror = () => fail(new ToolError("io_error"));
		worker.onmessageerror = () => fail(new ToolError("io_error"));
		worker.onmessage = ({ data }) => {
			close();
			if (data.ok) resolve(data.value);
			else reject(new ToolError(data.code, data.reason));
		};
		try {
			worker.postMessage({ root, name, args });
		} catch (error) {
			fail(error);
		}
	});
}

function bindTool<Name extends FileToolName>(
	root: FileSystemDirectoryHandle,
	name: Name,
	run: (root: FileSystemDirectoryHandle, args: FileArguments<Name>, signal: AbortSignal) => Promise<unknown>,
): ToolDefinition {
	const contract = fileContracts[name];
	return {
		name: `local_${name}`,
		description: `在本会话选中的浏览器目录内使用相对路径。${contract.description}`,
		inputSchema: fileParameters(name, "所选浏览器目录内的相对路径，目录根用点号（.）"),
		async execute(input, { signal }) {
			try {
				await checkPermission(root, name === "write" || name === "edit" ? "readwrite" : "read");
				signal.throwIfAborted();
				// Validate on the device as well as in the center; a grant is independent of remote validation.
				const parsed = contract.schema.safeParse(input);
				if (!parsed.success) throw new ToolError("invalid_arguments");
				return await run(root, parsed.data as FileArguments<Name>, signal);
			} catch (error) {
				const outcome = fileError(error);
				const failure = signal.aborted && outcome.reason !== "partial_create" ? new ToolError("cancelled") : outcome;
				throw new LocalToolFailure(failure.code, failure.reason, failure.message);
			}
		},
	};
}

export async function browserDefinitions({
	directoryHandle: root,
	access = "read",
}: BrowserLocalToolOptions): Promise<ToolDefinition[]> {
	if (root?.kind !== "directory" || (access !== "read" && access !== "readwrite")) {
		throw new LocalToolFailure("invalid_arguments");
	}
	if (!(await hasPermission(root, "read"))) throw new LocalToolFailure("permission_denied");
	const definitions = [
		bindTool(root, "read", readFilePage),
		bindTool(root, "glob", (directory, args, signal) => search(directory, "glob", args, signal)),
		bindTool(root, "grep", (directory, args, signal) => search(directory, "grep", args, signal)),
	];
	if (access === "readwrite" && navigator.locks && (await hasPermission(root, "readwrite"))) {
		definitions.push(bindTool(root, "write", writeFile), bindTool(root, "edit", editFile));
	}
	return definitions;
}
