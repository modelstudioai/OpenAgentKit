import { parentPort, workerData } from "node:worker_threads";
import { errorCode, failure } from "../file-tools/errors.js";
import type { ToolContext } from "./core/types.js";
import { globTool } from "./tools/glob/index.js";
import { grepTool } from "./tools/grep/index.js";

export type SearchRequest =
	| { name: "glob"; args: Parameters<typeof globTool.run>[0] }
	| { name: "grep"; args: Parameters<typeof grepTool.run>[0] };

function runSearch(request: SearchRequest, context: ToolContext) {
	switch (request.name) {
		case "glob":
			return globTool.run(request.args, context);
		case "grep":
			return grepTool.run(request.args, context);
	}
}

if (parentPort) {
	const { root, workspace, request } = workerData as Pick<ToolContext, "root" | "workspace"> & {
		request: SearchRequest;
	};
	const context: ToolContext = { root, workspace, writableRoots: [], signal: new AbortController().signal };
	try {
		parentPort.postMessage({ ok: true, data: await runSearch(request, context) });
	} catch (error) {
		parentPort.postMessage(failure(errorCode(error)));
	}
}
