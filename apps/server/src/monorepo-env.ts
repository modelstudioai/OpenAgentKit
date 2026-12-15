import path from "node:path";

/** 发行包没有仓库 scripts/ 时，用这段判断决定是否沿用平台环境。加载器内部错误必须继续抛出。 */
export function isMissingLoaderModule(error: unknown, loaderUrl: URL): boolean {
	return (
		typeof error === "object" &&
		error !== null &&
		"code" in error &&
		error.code === "ERR_MODULE_NOT_FOUND" &&
		"url" in error &&
		error.url === loaderUrl.href
	);
}

export function rejectPlaceholderAdminToken(env: NodeJS.ProcessEnv): void {
	if (env.ADMIN_TOKEN?.trim() === "change-me") {
		throw new Error(
			"生产环境不能使用占位管理员令牌 change-me。请移除 ADMIN_TOKEN，使用管理员 Cookie 或独立的 KIT_MACHINE_TOKENS。",
		);
	}
}

/** 开发态交给配置解析统一拒绝旧凭据。其余入口提前拒绝占位值。 */
export function rejectPlaceholderAdminTokenUnlessDevelopment(env: NodeJS.ProcessEnv): void {
	if (env.KIT_ENV?.trim() === "development") return;
	rejectPlaceholderAdminToken(env);
}

/** 只有仓库自己的 apps/server 入口才读取仓库配置。解压在 checkout 其他目录的发行包不算。 */
export function isRepoServerEntry(binPath: string, root: string, pathApi: typeof path = path): boolean {
	const relative = pathApi.relative(pathApi.resolve(root, "apps/server"), pathApi.resolve(binPath));
	return relative !== "" && !relative.startsWith("..") && !pathApi.isAbsolute(relative);
}
