import type { ChatToolApproval } from "@openagentkit/sdk/chat";
import type { SessionEvent, WriteTarget } from "@openagentkit/sdk/protocol";
import i18n from "i18next";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import zh from "../i18n/locales/zh-CN/chat.ts";
import { denyAndDraft, draftWriteTarget } from "./local-tools.ts";

const approval: ChatToolApproval = {
	batch_id: "batch",
	call_id: "write",
	request_event_id: "request",
	name: "write",
	tool_type: "builtin",
	status: "pending",
	actionable: true,
	arguments: JSON.stringify({ file_path: "/mnt/session/outputs/TODO.md", content: "untrusted" }),
};
const decision = (result = "deny"): SessionEvent => ({
	type: "tool_approval_response",
	content: [{ type: "data", data: { batch_id: "batch", call_id: "write", result } }],
});
const end: SessionEvent = {
	type: "session_status",
	content: [{ type: "data", data: { session_status: "idle", stop_reason: { type: "end_turn" } } }],
};

function unexpectedHistory(scenario: string) {
	const events: SessionEvent[] = [decision(), end];
	if (scenario === "allowed") events[0] = decision("allow");
	if (scenario === "otherThread") events[0] = { ...decision(), metadata: { session_thread_id: "sthr_other" } };
	if (scenario === "missingEnd") events.pop();
	if (scenario === "anotherUser") events.push({ type: "message", role: "user" });
	return events;
}

function fixture() {
	type Review = Parameters<typeof denyAndDraft>[1];
	const state: ReturnType<Review["current"]> = {
		sessionId: "session",
		phase: "requires_action",
		canSend: false,
		providerTurn: { status: "active", startEventId: "start" },
		occupied: false,
	};
	const listEvents = vi.fn(async () => ({ data: [decision(), end], next_page_token: null as string | null }));
	const review = {
		current: () => state,
		provider: { listEvents },
		submit: vi.fn(async () => undefined),
		notify: vi.fn(),
		fill: vi.fn(),
	};
	function complete() {
		state.phase = "idle";
		state.canSend = true;
		state.providerTurn = { status: "completed", startEventId: "start", activeMs: 100 };
	}
	return { review, complete, listEvents, state };
}

describe("云写拒绝后准备本机草稿", () => {
	beforeAll(async () => {
		await i18n.init({ lng: "zh-CN", resources: { "zh-CN": { chat: zh } }, interpolation: { escapeValue: false } });
	});
	beforeEach(() => {
		vi.useFakeTimers();
	});
	afterEach(() => {
		vi.useRealTimers();
	});
	it("同轮结束且分页历史确认拒绝后才预填，只建议本机文件名，不复用工具正文", async () => {
		const { review, complete, listEvents } = fixture();
		listEvents
			.mockResolvedValueOnce({ data: [], next_page_token: null })
			.mockResolvedValueOnce({ data: [decision()], next_page_token: "next" })
			.mockResolvedValueOnce({ data: [end], next_page_token: null });
		const pending = denyAndDraft(approval, review);
		await vi.advanceTimersByTimeAsync(500);
		expect(listEvents).not.toHaveBeenCalled();
		expect(review.fill).not.toHaveBeenCalled();
		expect(review.notify).not.toHaveBeenCalled();
		complete();
		await vi.advanceTimersByTimeAsync(1000);
		await pending;
		expect(review.submit).toHaveBeenCalledExactlyOnceWith(
			expect.objectContaining({ batch_id: "batch", call_id: "write", request_event_id: "request", result: "deny" }),
		);
		expect(listEvents).toHaveBeenLastCalledWith("session", { pageToken: "next" });
		expect(review.fill).toHaveBeenCalledExactlyOnceWith(expect.stringContaining("TODO.md"), {
			location: "local",
		});
		expect(review.fill.mock.calls[0]?.[0]).not.toMatch(/untrusted|mnt\/session/);
		expect(review.notify).toHaveBeenCalledExactlyOnceWith(zh.writeTarget.ready, "success");
	});
	it.each([
		[{ location: "local", path: "docs/手选.md" }, { location: "local", path: "docs/手选.md" }, "docs/手选.md"],
		[{ location: "local", path: "old.md", source: "inferred" }, { location: "local" }, "old.md"],
		[{ location: "cloud", path: "/mnt/session/outputs/TODO.md" }, { location: "local" }, "TODO.md"],
	] satisfies [WriteTarget, WriteTarget, string][])(
		"只保留本人明确选过的本机路径，拒绝后草稿不会继承模型建议的免确认权限（%j）",
		async (prior, expected, path) => {
			const { review, complete } = fixture();
			const pending = denyAndDraft({ ...approval, write_target: prior }, review);
			complete();
			await vi.advanceTimersByTimeAsync(400);
			await pending;
			expect(review.fill).toHaveBeenCalledExactlyOnceWith(expect.stringContaining(path), expected);
			const [draft, target] = review.fill.mock.calls[0]!;
			expect(draftWriteTarget(draft, true, target)).toEqual(expected);
		},
	);
	it.each(["allowed", "otherThread", "missingEnd", "anotherUser", "changed", "occupied", "interrupted", "newTurn"])(
		"不确定或草稿已变化时不覆盖、不重交（%s）",
		async (scenario) => {
			const { review, complete, listEvents, state } = fixture();
			const pending = denyAndDraft(approval, review);
			complete();
			if (scenario === "changed") state.sessionId = "other";
			if (scenario === "occupied") state.occupied = true;
			if (scenario === "interrupted") state.phase = "interrupted";
			if (scenario === "newTurn") state.providerTurn = { status: "completed", startEventId: "other", activeMs: null };
			const events = unexpectedHistory(scenario);
			listEvents.mockResolvedValue({ data: events, next_page_token: null });
			await vi.advanceTimersByTimeAsync(2000);
			await pending;
			expect(review.submit).toHaveBeenCalledTimes(1);
			expect(review.fill).not.toHaveBeenCalled();
			if (scenario === "changed") expect(review.notify).not.toHaveBeenCalled();
			else expect(review.notify).toHaveBeenCalledExactlyOnceWith(expect.any(String), "error");
		},
	);
	it("拒绝提交结果未知时停止，不读历史猜测成功", async () => {
		const { review, listEvents } = fixture();
		review.submit.mockRejectedValueOnce(new Error("timeout"));
		await expect(denyAndDraft(approval, review)).rejects.toThrow("timeout");
		expect(listEvents).not.toHaveBeenCalled();
		expect(review.submit).toHaveBeenCalledTimes(1);
		expect(review.fill).not.toHaveBeenCalled();
		expect(review.notify).toHaveBeenCalledExactlyOnceWith(zh.writeTarget.unknown, "error");
	});
});
