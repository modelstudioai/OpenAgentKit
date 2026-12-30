// @vitest-environment jsdom
import type { ArtifactDescriptor } from "@openagentkit/sdk/protocol";
import { createKitClient } from "@openagentkit/sdk/providers/kit";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { useConversationArtifacts } from "./use-conversation-artifacts.ts";

it("切换会话取消旧清单，慢首拉不遮挡实时文件，旧会话迟到的文件不会混入", async () => {
	vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
	const requests: ((response: Response) => void)[] = [];
	const fetchImpl = vi.fn<typeof fetch>(() => new Promise((resolve) => requests.push(resolve)));
	const client = createKitClient({ baseUrl: "https://kit.example", fetchImpl });
	const root = createRoot(document.createElement("div"));
	const host = {};
	let current!: ReturnType<typeof useConversationArtifacts>;
	function Test({ id, delivered = [] }: { id: string | null; delivered?: ArtifactDescriptor[] }) {
		current = useConversationArtifacts({ client, sessionId: id, running: false, host, delivered });
		return null;
	}
	const delivered = [{ file_id: "new", filename: "报告.pdf" }];
	try {
		await act(() => root.render(<Test id="A" />));
		expect(current.loading).toBe(true);
		await act(() => root.render(<Test id="B" delivered={delivered} />));
		expect(fetchImpl.mock.calls[0]?.[1]?.signal?.aborted).toBe(true);
		expect(current.loading).toBe(false);
		expect(current.artifacts).toEqual(delivered);
		await act(async () => {
			requests[1]?.(Response.json({ data: [{ file_id: "new", size: 12 }] }));
			requests[0]?.(Response.json({ data: [{ file_id: "stale" }] }));
		});
		expect(current.artifacts).toEqual([{ ...delivered[0], size: 12 }]);
		await act(() => root.render(<Test id={null} delivered={delivered} />));
		expect(current.artifacts).toEqual([]);
		expect(fetchImpl).toHaveBeenCalledTimes(2);
	} finally {
		await act(() => root.unmount());
		vi.unstubAllGlobals();
	}
});
