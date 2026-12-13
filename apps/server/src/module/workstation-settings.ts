import { createHash } from "node:crypto";
import { mkdir, readFile, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { parseEnv } from "node:util";
import type { WorkstationConnection } from "@openagentkit/sdk/protocol";
import { z } from "zod";
import { loadConfig } from "../config.ts";

const launchSchema = z
	.object({
		mock: z.boolean().optional(),
		connection: z.object({ apiKey: z.string().min(1), baseUrl: z.string().min(1) }).optional(),
	})
	.strict();

/** CLI 和 Server 通过子进程 stdin 传递启动配置，EOF 仍用于退出。 */
export async function readWorkstationLaunch(): Promise<z.output<typeof launchSchema>> {
	if (process.stdin.isTTY) return {};
	const lines = createInterface({ input: process.stdin, terminal: false });
	try {
		const line = await new Promise<string>((resolve) => {
			lines.once("line", resolve);
			lines.once("close", () => resolve(""));
		});
		if (!line) return {};
		try {
			return launchSchema.parse(JSON.parse(line));
		} catch {
			throw new Error("工作台启动配置无效");
		}
	} finally {
		lines.close();
	}
}

async function readOptional(path: string) {
	try {
		return await readFile(path, "utf8");
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
		return undefined;
	}
}

async function marker(directory: string, name: string, value: string) {
	await mkdir(directory, { recursive: true, mode: 0o700 });
	const path = join(directory, name);
	try {
		await writeFile(path, value, { flag: "wx", mode: 0o600 });
		return value;
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
		return await readFile(path, "utf8");
	}
}

function selectConnection(local: NodeJS.ProcessEnv, launch: Awaited<ReturnType<typeof readWorkstationLaunch>>) {
	if (launch.mock || local.KIT_GATEWAY?.trim() === "mock") return { connection: "demo" } as const;
	const legacyLocation = local.BAILIAN_BASE_URL?.trim() || local.BAILIAN_WORKSPACE_ID?.trim();
	const legacyKey = local.BAILIAN_API_KEY?.trim();
	if (legacyKey && legacyLocation) {
		return {
			connection: "bailian",
			legacy: true,
			location: legacyLocation,
			apiKey: legacyKey,
			baseUrl: local.BAILIAN_BASE_URL,
			workspaceId: local.BAILIAN_WORKSPACE_ID,
		} as const;
	}
	if (launch.connection) {
		return {
			connection: "bailian",
			legacy: false,
			location: launch.connection.baseUrl,
			...launch.connection,
			workspaceId: undefined,
		} as const;
	}
	return { connection: "setup" } as const;
}

async function storage(directory: string, selected: ReturnType<typeof selectConnection>, local: NodeJS.ProcessEnv) {
	if (selected.connection === "setup") return { dataDir: join(directory, "data", "setup") };
	if (selected.connection === "demo") {
		const dataDir = join(directory, "data", "mock");
		const existing = await stat(join(dataDir, "kit.sqlite")).catch((error: NodeJS.ErrnoException) => {
			if (error.code !== "ENOENT") throw error;
		});
		const mode = await marker(dataDir, "workstation-demo", existing ? "legacy" : "new");
		return { dataDir, agentId: mode === "legacy" ? "agent_mock_assistant" : undefined };
	}
	const key = createHash("sha256").update(selected.location.replace(/\/+$/, "")).digest("hex");
	const legacyDir = join(directory, "data", "sdk");
	if (selected.legacy && (await marker(legacyDir, "workstation-connection", key)) === key) {
		return { dataDir: legacyDir, agentId: local.BAILIAN_AGENT_ID?.trim() };
	}
	return {
		dataDir: join(directory, "data", "workspaces", key),
		agentId: selected.legacy ? local.BAILIAN_AGENT_ID?.trim() : undefined,
	};
}

export async function workstationSettings(
	directory: string,
	launch: Awaited<ReturnType<typeof readWorkstationLaunch>>,
) {
	const local = parseEnv((await readOptional(join(directory, ".env"))) ?? "");
	const selected = selectConnection(local, launch);
	const connection: WorkstationConnection = selected.connection;
	const { dataDir, agentId } = await storage(directory, selected, local);
	const provider = selected.connection === "bailian" ? selected : undefined;
	const config = loadConfig({
		...local,
		BAILIAN_API_KEY: provider?.apiKey,
		BAILIAN_BASE_URL: provider?.baseUrl,
		BAILIAN_WORKSPACE_ID: provider?.workspaceId,
		ADMIN_TOKEN: "",
		KIT_ADMIN_TOKENS: "",
		KIT_GATEWAY: connection === "bailian" ? "sdk" : "mock",
		KIT_DATA_DIR: dataDir,
		KIT_DB_DRIVER: "sqlite",
		KIT_AUTH_MODE: "member",
		KIT_SSO_ENABLED: "false",
		KIT_AGENT_ACCESS_MODE: "prepare",
		KIT_KEYCLOAK_ENABLED: "false",
		KIT_PUBLIC_BASE_URL: "",
		KIT_CORS_ORIGINS: "",
		KIT_QUOTA_DEFAULT_MONTHLY: local.KIT_QUOTA_DEFAULT_MONTHLY?.trim() || "-1",
	});
	if (connection === "demo") config.workstationMockStatePath = join(dataDir, "mock-provider.json");
	return { config, connection, agentId };
}
