import { describe, expect, it } from "vitest";
import { getSessionView } from "./session-view.ts";

const idle = {
	connection: "disconnected",
	historyLoaded: false,
	streamError: null,
	canSend: false,
	turnRunning: false,
	phase: "idle",
} as const;

describe("Web 与 Vue 会话展示", () => {
	it("首次挂载与自动恢复期间都不显示手动重试", () => {
		expect(getSessionView(idle, "s", true, {})).toMatchObject({ unavailable: false, canRetry: false });
		for (const connection of ["connecting", "reconnecting"] as const) {
			const streamError = { code: "provider_error", message: "offline" };
			expect(getSessionView({ ...idle, connection, streamError }, "s", true, {})).toMatchObject({
				unavailable: false,
				canRetry: false,
			});
		}
	});

	it("SSE 正常结束后，只有可写会话可以重新同步", () => {
		const ended = { ...idle, historyLoaded: true };
		expect(getSessionView(ended, "s", true, {})).toMatchObject({ unavailable: true, canRetry: true });
		expect(getSessionView(ended, "s", false, {})).toMatchObject({ unavailable: false, canRetry: false });
		expect(getSessionView(ended, "s", true, { status: "removed" }).canRetry).toBe(false);
		expect(getSessionView(ended, "s", true, { remote_status: "terminated" }).canRetry).toBe(false);
	});

	it.each(["unauthorized", "forbidden", "not_found"])("访问拒绝 %s 不重试", (code) => {
		const denied = { ...idle, streamError: { code, message: "denied" } };
		expect(getSessionView(denied, "s", true, {})).toMatchObject({ unavailable: true, canRetry: false });
	});

	it("新会话可直接发送，已有会话在首轮历史完成且对账完成后才可操作", () => {
		expect(getSessionView(idle, null, true, null).canSend).toBe(true);
		const preview = { ...idle, historyLoaded: true, connection: "connecting", turnRunning: true } as const;
		expect(getSessionView(preview, "s", true, {})).toMatchObject({ canSend: false, canControl: false, canStop: false });
		const connected = { ...preview, connection: "connected" } as const;
		expect(getSessionView(connected, "s", true, {})).toMatchObject({ canControl: true, canStop: true });
		expect(getSessionView({ ...connected, phase: "stopping" }, "s", true, {}).canStop).toBe(false);
		expect(getSessionView({ ...connected, turnRunning: false, canSend: true }, "s", true, {}).canSend).toBe(true);
	});
});
