import { KitError } from "@openagentkit/sdk/protocol";
import type { ServerConfig } from "./config.ts";
import { hasPasswordAdmin, initializeAdmin, maintainAccount } from "./service/shared/account-maintenance.ts";
import { openDatabaseConnection } from "./store/connect.ts";

async function readSecret() {
	if (process.stdin.isTTY)
		throw new KitError("invalid_request", "请从受保护的标准输入提供单行密码，不允许命令行参数或终端回显");
	let value = "";
	for await (const chunk of process.stdin) {
		value += chunk;
		if (value.length > 128) throw new KitError("invalid_request", "密码格式不正确");
	}
	return value.replace(/\r?\n$/, "");
}

export async function runAccountCommand(config: ServerConfig, args: string[]) {
	const [action, target, confirm, ...rest] = args;
	if (
		!target ||
		rest.length ||
		!["init", "reset", "disable", "enable"].includes(action ?? "") ||
		(action === "init" ? confirm !== undefined : confirm !== `--confirm=${target}`)
	)
		throw new KitError(
			"invalid_request",
			"用法 accounts init <用户名> 或 accounts reset|disable|enable <账号ID> --confirm=<账号ID>",
		);
	const db = await openDatabaseConnection(config);
	try {
		if (action === "init") {
			const admin = await initializeAdmin(db, config, target, await readSecret());
			process.stdout.write(`${["首位管理员已创建", admin.member_id, admin.subject].join(" ")}\n`);
		} else if (action === "reset" || action === "disable" || action === "enable") {
			await maintainAccount(db, config, target, action, action === "reset" ? await readSecret() : undefined);
			process.stdout.write(`已变更账号，并撤销该账号的全部会话 ${target}\n`);
		}
	} finally {
		await db.close();
	}
}

export async function requireManagementPath(config: ServerConfig) {
	if (config.adminPrincipals.length || config.oidc?.groups?.adminRedirectUri) return;
	if (config.adminPasswordLogin) {
		const db = await openDatabaseConnection(config);
		try {
			if (await hasPasswordAdmin(db)) return;
		} finally {
			await db.close();
		}
	}
	throw new Error("缺少可用的管理入口，请先使用 accounts init 初始化首管，或复核企业回调与机器凭据配置");
}
