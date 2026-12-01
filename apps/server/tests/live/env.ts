import { fileURLToPath } from "node:url";

type ModeFileLoader = {
	loadModeFile(options: { root: string; env: NodeJS.ProcessEnv }): { env: NodeJS.ProcessEnv };
};

/** 真实 Cloud 脚本读取仓库根的模式文件。未设置 KIT_ENV 时用 development。不写 process.env。 */
export async function loadLiveEnv(): Promise<NodeJS.ProcessEnv> {
	const root = fileURLToPath(new URL("../../../..", import.meta.url));
	const loader = (await import(new URL("../../../../scripts/load-env.mjs", import.meta.url).href)) as ModeFileLoader;
	return loader.loadModeFile({ root, env: process.env }).env;
}
