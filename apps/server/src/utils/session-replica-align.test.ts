import { describe, expect, it } from "vitest";
import { inspectReplicaAlignment } from "./session-replica-align.ts";

function messages(input: { page?: unknown[]; match?: boolean } = {}) {
	return {
		page: async () => input.page ?? [],
		matchesReplica: async () => input.match ?? true,
	};
}

describe("共用副本对齐判断", () => {
	it("云上没有事件且本地空编号、没有可见正文时对齐", async () => {
		await expect(
			inspectReplicaAlignment({
				sessionId: "sess_1",
				tail: null,
				savedEventId: "",
				savedEpoch: "rev",
				messages: messages(),
			}),
		).resolves.toEqual({ kind: "aligned", empty: true });
	});

	it("末条已定稿、编号一致且校验通过时对齐", async () => {
		await expect(
			inspectReplicaAlignment({
				sessionId: "sess_1",
				tail: { id: "evt_1", settled: true },
				savedEventId: "evt_1",
				savedEpoch: "rev",
				messages: messages({ match: true }),
			}),
		).resolves.toEqual({ kind: "aligned", empty: false, revision: "rev" });
	});

	it("末条未定稿或 kit.noid. 编号算未定稿", async () => {
		await expect(
			inspectReplicaAlignment({
				sessionId: "sess_1",
				tail: { id: "evt_1", settled: false },
				savedEventId: "evt_1",
				savedEpoch: "rev",
				messages: messages(),
			}),
		).resolves.toEqual({ kind: "unsettled" });
		await expect(
			inspectReplicaAlignment({
				sessionId: "sess_1",
				tail: { id: "kit.noid.abc", settled: true },
				savedEventId: "kit.noid.abc",
				savedEpoch: "rev",
				messages: messages(),
			}),
		).resolves.toEqual({ kind: "unsettled" });
	});

	it("编号不同、校验失败或空列表但本地不是空编号时不一致", async () => {
		await expect(
			inspectReplicaAlignment({
				sessionId: "sess_1",
				tail: { id: "evt_2", settled: true },
				savedEventId: "evt_1",
				savedEpoch: "rev",
				messages: messages(),
			}),
		).resolves.toEqual({ kind: "mismatch" });
		await expect(
			inspectReplicaAlignment({
				sessionId: "sess_1",
				tail: { id: "evt_1", settled: true },
				savedEventId: "evt_1",
				savedEpoch: "rev",
				messages: messages({ match: false }),
			}),
		).resolves.toEqual({ kind: "mismatch" });
		await expect(
			inspectReplicaAlignment({
				sessionId: "sess_1",
				tail: null,
				savedEventId: "evt_1",
				savedEpoch: "rev",
				messages: messages({ page: [{}] }),
			}),
		).resolves.toEqual({ kind: "mismatch" });
	});
});
