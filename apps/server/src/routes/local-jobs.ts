import { createRoute, type OpenAPIHono, z } from "@hono/zod-openapi";
import { KitError, LocalBashJobLogsSchema, LocalBashJobSchema } from "@openagentkit/sdk/protocol";
import type { Context } from "hono";
import type { AppEnv } from "../app-env.ts";
import { ProtocolVersionHeadersSchema } from "./protocol-header.ts";

const path = "/api/kit/sessions/{sessionId}/local-jobs";
const params = z.object({ sessionId: z.string().min(1) });
const request = { headers: ProtocolVersionHeadersSchema, params };
const jobRequest = { ...request, params: params.extend({ jobId: z.string().min(1) }) };
function response<T extends z.ZodTypeAny>(description: string, schema: T) {
	return { description, content: { "application/json": { schema: z.object({ data: schema }) } } };
}
const error = {
	description: "任务不存在、身份或当前工作区不允许访问",
	content: { "application/json": { schema: z.object({ error: z.object({ code: z.string(), message: z.string() }) }) } },
};
const errors = { 400: error, 401: error, 403: error, 404: error, 409: error };
function memberId(c: Context<AppEnv>) {
	const id = c.get("memberSession")?.member_id;
	if (!id || id !== c.get("identity").subjectId) throw new KitError("forbidden", "请使用会话所属成员登录");
	return id;
}
export function registerLocalJobRoutes(app: OpenAPIHono<AppEnv>) {
	app.openapi(
		createRoute({
			method: "get",
			path,
			tags: ["kit"],
			request,
			responses: {
				200: response("当前会话工作区的本机后台任务", z.object({ jobs: z.array(LocalBashJobSchema) })),
				...errors,
			},
		}),
		async (c) => {
			const data = await c.get("services").localJobs.list(c.req.valid("param").sessionId, memberId(c));
			return c.json({ data }, 200);
		},
	);
	app.openapi(
		createRoute({
			method: "get",
			path: `${path}/{jobId}/logs`,
			tags: ["kit"],
			request: jobRequest,
			responses: { 200: response("本机任务最近的标准输出和标准错误", LocalBashJobLogsSchema), ...errors },
		}),
		async (c) => {
			const { sessionId, jobId } = c.req.valid("param");
			return c.json({ data: await c.get("services").localJobs.logs(sessionId, memberId(c), jobId) }, 200);
		},
	);
	app.openapi(
		createRoute({
			method: "post",
			path: `${path}/{jobId}/stop`,
			tags: ["kit"],
			request: jobRequest,
			responses: { 200: response("停止本机任务并返回状态", LocalBashJobSchema), ...errors },
		}),
		async (c) => {
			const { sessionId, jobId } = c.req.valid("param");
			return c.json({ data: await c.get("services").localJobs.stop(sessionId, memberId(c), jobId) }, 200);
		},
	);
}
