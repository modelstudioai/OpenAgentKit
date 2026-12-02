import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { createFileInvocationStore, createNodeClient } from "../dist/node.js";

const baseUrl = process.env.COLLAB_CENTER_URL;
const code = process.env.COLLAB_PAIR_CODE;
const directory = process.env.COLLAB_DEVICE_DIR;
if (!baseUrl || (!code && !directory)) throw new Error("设置 COLLAB_CENTER_URL 和 COLLAB_PAIR_CODE。");
const credentialStore = directory
	? {
			async load() {
				try {
					return JSON.parse(await readFile(join(directory, "device.json"), "utf8"));
				} catch (error) {
					if (error.code !== "ENOENT") throw error;
				}
			},
			async save(credential) {
				await mkdir(directory, { recursive: true, mode: 0o700 });
				await writeFile(join(directory, "device.json"), JSON.stringify(credential), { flag: "wx", mode: 0o600 });
			},
		}
	: undefined;
const client = createNodeClient({
	baseUrl,
	credentialStore,
	invocationStore: directory ? createFileInvocationStore(join(directory, "invocations")) : undefined,
	onConnectionState: (state) => process.stdout.write(`node: ${state}\n`),
	onError: (error) => process.stderr.write(`${error.message}\n`),
});
await client.registerTool({
	name: "read_local_reconciliation",
	description: "从财务电脑的本地模拟账套读取指定期间的对账摘要",
	inputSchema: {
		type: "object",
		properties: { period: { type: "string" } },
		required: ["period"],
		additionalProperties: false,
	},
	annotations: { readOnlyHint: true },
	async execute({ period }) {
		const ledger = JSON.parse(await readFile(new URL("ledger.json", import.meta.url), "utf8"));
		if (typeof period !== "string" || !Object.hasOwn(ledger, period)) throw new Error("期间不存在");
		return ledger[period];
	},
});
const saved = await credentialStore?.load();
await client.connect(saved ?? (code ? await client.pair(code, "财务电脑") : undefined));
for (const signal of ["SIGINT", "SIGTERM"]) process.once(signal, () => void client.disconnect());
