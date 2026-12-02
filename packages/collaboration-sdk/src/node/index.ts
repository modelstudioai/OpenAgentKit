import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { CollaborationClient } from "../client.js";
import { type ClientOptions, CollaborationError, type InvocationResult, type InvocationStore } from "../types.js";
import { type NodeLocalToolsOptions, nodeLocalTools } from "./local-tools.js";

export type { ToolRegistration } from "../client.js";
export * from "../types.js";
export type { NodeLocalToolsOptions } from "./local-tools.js";
export * from "./tools/index.js";

export class NodeCollaborationClient extends CollaborationClient {
	async registerLocalTools(options: NodeLocalToolsOptions) {
		const { sessionId } = options;
		const signal = this.localRegistrationSignal;
		const binding = await nodeLocalTools(options);
		try {
			return await this.bindLocalTools(sessionId, binding.root, binding.definitions, signal, binding.close);
		} catch (error) {
			await binding.close();
			throw error;
		}
	}
}

export function createNodeClient(options: ClientOptions) {
	return new NodeCollaborationClient(options);
}

/** A per-device journal. Exclusive claims prevent a second worker from executing the same invocation. */
export function createFileInvocationStore(directory: string): InvocationStore {
	function path(id: string) {
		if (!/^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i.test(id)) {
			throw new CollaborationError("invalid_invocation_id");
		}
		return join(directory, `${id}.json`);
	}

	return {
		async read(id) {
			try {
				return JSON.parse(await readFile(path(id), "utf8")) as "started" | InvocationResult;
			} catch (error) {
				if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
			}
		},
		async claim(id) {
			const file = path(id);
			await mkdir(directory, { recursive: true, mode: 0o700 });
			try {
				await writeFile(file, JSON.stringify("started"), { flag: "wx", mode: 0o600 });
				return true;
			} catch (error) {
				if ((error as NodeJS.ErrnoException).code === "EEXIST") return false;
				throw error;
			}
		},
		async complete(id, result) {
			const file = path(id);
			const temporary = join(directory, `.${randomUUID()}.tmp`);
			try {
				await writeFile(temporary, JSON.stringify(result), { flag: "wx", mode: 0o600 });
				await rename(temporary, file);
			} finally {
				await rm(temporary, { force: true });
			}
		},
	};
}
