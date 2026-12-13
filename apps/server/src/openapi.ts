import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { generateOpenApi } from "./http/openapi.ts";
import { personalControllers, routeControllers } from "./module/http-controllers.ts";

function readDocument(path: string): unknown {
	try {
		return JSON.parse(readFileSync(path, "utf8"));
	} catch (error) {
		if (error instanceof SyntaxError || (error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
		throw error;
	}
}

const path = join(process.cwd(), "openapi.json");
const document = generateOpenApi([...routeControllers, ...personalControllers]);
const previous = readDocument(path);
if (!isDeepStrictEqual(previous, document)) {
	// 新路由追加到末尾。沿用原路径的顺序和未变合同，避免一次新增接口重排整份 SDK 类型。
	if (
		previous &&
		typeof previous === "object" &&
		"paths" in previous &&
		previous.paths &&
		typeof previous.paths === "object"
	) {
		const paths = { ...document.paths };
		document.paths = {};
		for (const [name, original] of Object.entries(previous.paths)) {
			const current = paths[name];
			if (!current) continue;
			document.paths[name] = isDeepStrictEqual(original, current) ? original : current;
			delete paths[name];
		}
		Object.assign(document.paths, paths);
	}
	writeFileSync(path, `${JSON.stringify(document, null, 2)}\n`);
}
console.warn(`openapi.json verified (${Object.keys(document.paths).length} paths)`);
