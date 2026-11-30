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
			"生产环境不能使用占位管理员令牌 change-me。请在 .env.production 填写正式 ADMIN_TOKEN，或将该项留空以使用平台注入的值。",
		);
	}
}
