import type { FileArguments } from "../file-tools/index.js";
import { checkPermission, fileError } from "./files.js";
import { globFiles } from "./tools/glob/index.js";
import { grepFiles } from "./tools/grep/index.js";

type Search = { name: "glob"; args: FileArguments<"glob"> } | { name: "grep"; args: FileArguments<"grep"> };

self.onmessage = async ({ data }: MessageEvent<Search & { root: FileSystemDirectoryHandle }>) => {
	try {
		const value = data.name === "glob" ? await globFiles(data.root, data.args) : await grepFiles(data.root, data.args);
		await checkPermission(data.root, "read");
		self.postMessage({ ok: true, value });
	} catch (error) {
		const failure = fileError(error);
		self.postMessage({ ok: false, code: failure.code, reason: failure.reason });
	}
};
