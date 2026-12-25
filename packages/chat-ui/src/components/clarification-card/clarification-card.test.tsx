/** @vitest-environment jsdom */
import type { ClarificationCall } from "@openagentkit/sdk/protocol";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { ClarificationCard } from "./index.tsx";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

it("提交失败后保留回答，跳过整组不重复提交表单", async () => {
	const call: ClarificationCall = {
		request_event_id: "request",
		call_id: "call",
		questions: [{ id: "date", type: "text", prompt: "交付日期" }],
	};
	const onResponse = vi.fn(async () => undefined).mockRejectedValueOnce(new Error("timeout"));
	const host = document.createElement("div");
	document.body.append(host);
	const root = createRoot(host);
	try {
		await act(() => root.render(<ClarificationCard call={call} onResponse={onResponse} />));
		const answer = host.querySelector<HTMLTextAreaElement>('textarea[name="text-date"]')!;
		answer.value = "周三";
		await act(async () => host.querySelector<HTMLButtonElement>('button[type="submit"]')!.click());
		expect(host.querySelector('[role="alert"]')?.textContent).toContain("未能确认");
		expect(answer.value).toBe("周三");
		expect(onResponse).toHaveBeenCalledWith(
			expect.objectContaining({ status: "submitted", answers: [{ questionId: "date", text: "周三" }] }),
		);
		await act(async () => host.querySelector<HTMLButtonElement>('button[type="button"]')!.click());
		expect(onResponse).toHaveBeenCalledTimes(2);
		expect(onResponse).toHaveBeenLastCalledWith(expect.objectContaining({ status: "skipped", answers: [] }));
		expect(host.querySelectorAll("button:disabled")).toHaveLength(2);
	} finally {
		await act(() => root.unmount());
		host.remove();
	}
});
