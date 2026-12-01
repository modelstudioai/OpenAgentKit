import { getConnInfo } from "@hono/node-server/conninfo";
import { createRoute, type OpenAPIHono, z } from "@hono/zod-openapi";
import {
	KitError,
	type LocalWorkspaceSelection,
	LocalWorkspaceSelectionSchema,
	LocalWorkspaceStateSchema,
} from "@openagentkit/sdk/protocol";
import type { Context } from "hono";
import type { AppEnv } from "../app-env.ts";
import { type NativeWorkspacePicker, nativeWorkspacePicker } from "../services/native-workspace-picker.ts";

const target = z.object({ agent_slug: z.string().min(1), session_id: z.string().min(1).optional() });
const withSession = target.extend({ session_id: z.string().min(1) });
const error = {
	description: "工作区选择失败",
	content: {
		"application/json": {
			schema: z.object({ error: z.object({ code: z.string(), message: z.string(), retryable: z.boolean() }) }),
		},
	},
};
const errors = { 400: error, 401: error, 403: error, 404: error, 409: error };
type Target = z.infer<typeof target>;

function loopback(address?: string) {
	return address === "127.0.0.1" || address === "::1" || address === "::ffff:127.0.0.1";
}

function localOrigin(value: string) {
	try {
		const u = new URL(value);
		return (
			["http:", "https:"].includes(u.protocol) &&
			["localhost", "127.0.0.1", "[::1]"].includes(u.hostname) &&
			!u.username &&
			!u.password
		);
	} catch {
		return false;
	}
}

function localDesktopRequest(c: Context<AppEnv>) {
	try {
		if (!loopback(getConnInfo(c).remote.address) || !localOrigin(c.req.url)) return false;
	} catch {
		return false;
	}
	const host = c.req.header("host");
	if (host !== undefined && !localOrigin(`http://${host}`)) return false;
	const origin = c.req.header("origin");
	if (origin !== undefined && !localOrigin(origin)) return false;
	// Vite 转发实际客户端地址，避免远端请求借助本机代理打开系统弹窗。
	if (c.req.header("forwarded") || c.req.header("via")) return false;
	const hosts = c.req.header("x-forwarded-host");
	if (hosts && !hosts.split(",").every((host) => localOrigin(`http://${host.trim()}`))) return false;
	return [c.req.header("x-forwarded-for"), c.req.header("x-real-ip")].every(
		(header) => header === undefined || header.split(",").every((value) => loopback(value.trim())),
	);
}

async function grantRoot(c: Context<AppEnv>, input: Target, memberId: string) {
	const { catalog, sessionIndex, config, localWorkspaces } = c.get("services");
	if (input.session_id) {
		const row = await sessionIndex.getForSubject(input.session_id, memberId);
		if (!row || row.agent_slug !== input.agent_slug) throw new KitError("not_found", "会话不存在");
		return localWorkspaces.root(memberId, input.agent_slug, row.session_api);
	}
	const agent = await catalog.getBySlug(input.agent_slug);
	if (agent?.status !== "listed") throw new KitError("not_found", "智能体未上架");
	const beta = config.agentsChat?.enabled && config.agentsChat.bindings.has(input.agent_slug);
	return localWorkspaces.root(memberId, input.agent_slug, beta ? "agents" : "ma");
}

function localMember(c: Context<AppEnv>) {
	const member = c.get("memberSession");
	return member && member.member_id === c.get("identity").subjectId && localDesktopRequest(c) ? member : undefined;
}

async function validatePickedPath(
	c: Context<AppEnv>,
	root: string,
	path: string,
	kind: LocalWorkspaceSelection["kind"] | "any",
) {
	const { localWorkspaces } = c.get("services");
	if (kind !== "any") return localWorkspaces.validate(root, { path, kind });
	// 类型由授权路径校验确定。两种检查均先核对授权根，拒绝隐藏项和符号链接。
	try {
		return await localWorkspaces.validate(root, { path, kind: "directory" });
	} catch (error) {
		if (!(error instanceof KitError) || error.code !== "invalid_request") throw error;
		return localWorkspaces.validate(root, { path, kind: "file" });
	}
}

export function registerLocalWorkspaceRoutes(
	app: OpenAPIHono<AppEnv>,
	picker: NativeWorkspacePicker = nativeWorkspacePicker,
) {
	app.openapi(
		createRoute({
			method: "get",
			path: "/api/kit/local-workspace",
			tags: ["kit"],
			request: { query: target },
			responses: {
				200: {
					description: "当前工作区及系统选择器是否可用",
					content: { "application/json": { schema: z.object({ data: LocalWorkspaceStateSchema }) } },
				},
				...errors,
			},
		}),
		async (c) => {
			c.header("Cache-Control", "no-store");
			const input = c.req.valid("query");
			const member = localMember(c);
			const root = member && (await grantRoot(c, input, member.member_id));
			const available = Boolean(root && picker.available());
			const selection = root && input.session_id ? await c.get("services").localWorkspaces.get(input.session_id) : null;
			return c.json({ data: { available, selection } }, 200);
		},
	);

	app.openapi(
		createRoute({
			method: "post",
			path: "/api/kit/local-workspace/pick",
			tags: ["kit"],
			request: {
				body: {
					required: true,
					content: { "application/json": { schema: target.extend({ kind: z.enum(["file", "directory", "any"]) }) } },
				},
			},
			responses: {
				200: {
					description: "选中的相对路径，取消选择时返回 null",
					content: { "application/json": { schema: z.object({ data: LocalWorkspaceSelectionSchema.nullable() }) } },
				},
				...errors,
			},
		}),
		async (c) => {
			c.header("Cache-Control", "no-store");
			const input = c.req.valid("json");
			const member = localMember(c);
			if (!member) throw new KitError("forbidden", "请使用本机浏览器和成员账号选择工作区");
			const root = await grantRoot(c, input, member.member_id);
			if (!root) throw new KitError("forbidden", "当前成员没有本机目录授权");
			const { memberAuth, localWorkspaces } = c.get("services");
			const auth = await memberAuth.bindStream(member);
			try {
				const signal = AbortSignal.any([auth.signal, c.req.raw.signal]);
				const path = await picker.choose(root, input.kind, signal);
				if (!path) return c.json({ data: null }, 200);
				await auth.assertActive();
				if (signal.aborted || root !== (await grantRoot(c, input, member.member_id)))
					throw new KitError("conflict", "工作区选择已失效");
				const selection = await validatePickedPath(c, root, path, input.kind);
				if (input.session_id) await localWorkspaces.set(input.session_id, root, selection);
				return c.json({ data: selection }, 200);
			} finally {
				auth.close();
			}
		},
	);

	app.openapi(
		createRoute({
			method: "delete",
			path: "/api/kit/local-workspace",
			tags: ["kit"],
			request: { query: withSession },
			responses: { 204: { description: "工作区已清除" }, ...errors },
		}),
		async (c) => {
			const input = c.req.valid("query");
			const member = localMember(c);
			if (!member) throw new KitError("forbidden", "请使用本机浏览器和成员账号清除工作区");
			const root = await grantRoot(c, input, member.member_id);
			if (!root) throw new KitError("forbidden", "当前成员没有本机目录授权");
			await c.get("services").localWorkspaces.set(input.session_id, root, null);
			return c.body(null, 204);
		},
	);
}
