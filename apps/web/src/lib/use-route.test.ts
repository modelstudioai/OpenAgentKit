import { describe, expect, it } from "vitest";
import { parseRoute, routeUrl } from "./use-route.ts";

describe("路径路由", () => {
	it("路径解析：默认新任务页，广场/用量直达，chat 按 agent/session 分段", () => {
		expect(parseRoute("/", "")).toEqual({ view: "new", agentSlug: null, sessionId: null });
		expect(parseRoute("/plaza", "")).toEqual({ view: "plaza", agentSlug: null, sessionId: null });
		expect(parseRoute("/usage", "")).toEqual({ view: "usage", agentSlug: null, sessionId: null });
		expect(parseRoute("/chat/demo", "")).toEqual({ view: "chat", agentSlug: "demo", sessionId: null });
		expect(parseRoute("/chat/demo/s1", "")).toEqual({ view: "chat", agentSlug: "demo", sessionId: "s1" });
		// /chat 无 agent：按会话页解析，agent 由目录回落
		expect(parseRoute("/chat", "")).toEqual({ view: "chat", agentSlug: null, sessionId: null });
	});

	it("未知路径与多余段回落默认页，尾斜杠归一，转义段还原", () => {
		expect(parseRoute("/unknown", "")).toEqual({ view: "new", agentSlug: null, sessionId: null });
		expect(parseRoute("/chat/demo/s1/extra", "")).toEqual({ view: "new", agentSlug: null, sessionId: null });
		expect(parseRoute("/plaza/", "")).toEqual({ view: "plaza", agentSlug: null, sessionId: null });
		expect(parseRoute("/chat/a%20b", "")).toEqual({ view: "chat", agentSlug: "a b", sessionId: null });
	});

	it("旧查询参数深链仅在根路径兼容解析", () => {
		expect(parseRoute("/", "?agent=demo&session=s1")).toEqual({ view: "chat", agentSlug: "demo", sessionId: "s1" });
		expect(parseRoute("/", "?agent=demo")).toEqual({ view: "chat", agentSlug: "demo", sessionId: null });
		expect(parseRoute("/", "?view=usage")).toEqual({ view: "usage", agentSlug: null, sessionId: null });
		expect(parseRoute("/", "?view=plaza")).toEqual({ view: "plaza", agentSlug: null, sessionId: null });
		expect(parseRoute("/", "?view=new")).toEqual({ view: "new", agentSlug: null, sessionId: null });
		// session 不能脱离 agent：仍回落默认页
		expect(parseRoute("/", "?session=s1")).toEqual({ view: "new", agentSlug: null, sessionId: null });
		// 非根路径不再解析路由键
		expect(parseRoute("/chat/demo", "?view=usage")).toEqual({ view: "chat", agentSlug: "demo", sessionId: null });
	});

	it("切会话写回路径且保留宿主参数，新会话显式清除 session", () => {
		expect(routeUrl({ view: "chat", session: "s1" }, "/chat/demo", "")).toBe("/chat/demo/s1");
		expect(routeUrl({ view: "chat", session: "s2" }, "/chat/demo/s1", "?api=x")).toBe("/chat/demo/s2?api=x");
		expect(routeUrl({ view: "chat", session: null }, "/chat/demo/s1", "")).toBe("/chat/demo");
		// 未显式给 session 时留在 chat 沿用当前会话，避免 URL 静默丢会话
		expect(routeUrl({ view: "chat" }, "/chat/demo/s1", "")).toBe("/chat/demo/s1");
		expect(routeUrl({ view: "chat", agent: "other", session: null }, "/chat/demo", "")).toBe("/chat/other");
	});

	it("草稿参数仅保留在工作台编辑页，离开时保留宿主参数", () => {
		expect(routeUrl({ view: "plaza", draft: "d1" }, "/chat/demo/s1", "?lang=zh-CN")).toBe("/plaza?lang=zh-CN&draft=d1");
		expect(routeUrl({ view: "plaza" }, "/plaza", "?draft=d1&lang=zh-CN")).toBe("/plaza?lang=zh-CN");
		expect(routeUrl({ view: "chat", agent: "demo" }, "/plaza", "?draft=d1")).toBe("/chat/demo");
	});

	it("离开 chat 视图走各自路径并剥离旧路由键，agent/session 一并清除", () => {
		expect(routeUrl({ view: "usage" }, "/chat/demo/s1", "?agent=demo")).toBe("/usage");
		expect(routeUrl({ view: "plaza" }, "/chat/demo", "?api=x&agent=demo")).toBe("/plaza?api=x");
		expect(routeUrl({ view: "new" }, "/chat/demo", "")).toBe("/");
	});

	it("agent/session 特殊字符转义；session 脱离 agent 不产路径", () => {
		expect(routeUrl({ view: "chat", agent: "a b" }, "/", "")).toBe("/chat/a%20b");
		expect(routeUrl({ view: "chat", session: "s1" }, "/chat", "")).toBe("/chat");
	});
});
