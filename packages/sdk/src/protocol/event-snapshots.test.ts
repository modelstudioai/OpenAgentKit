import { expect, it } from "vitest";
import { mergeEventSnapshots, reconcileSnapshotHistory } from "./event-snapshots.ts";
import type { SessionEvent } from "./events.ts";

const pending: SessionEvent = {
	type: "message",
	role: "user",
	event_id: "queued",
	content: [{ type: "text", text: "原任务" }],
	metadata: { kit_delivery: "next_turn", ma_delivery: "pending", event_status: "completed" },
};

it.each(["canceled", "delivered", undefined])(
	"同 ID 的 Inbox 终态 %s 在历史和实时快照交错时不退回 pending",
	(delivery) => {
		const final: SessionEvent = {
			...pending,
			content: [{ type: "text", text: "修订后的任务" }],
			metadata: { kit_delivery: "next_turn", event_status: "completed", ...(delivery && { ma_delivery: delivery }) },
		};
		expect(mergeEventSnapshots(pending, final)).toEqual(final);
		expect(mergeEventSnapshots(final, pending)).toBe(final);
		expect(reconcileSnapshotHistory([pending], [{ event: final }, { event: pending }]).at(-1)?.event).toEqual(final);
		expect(reconcileSnapshotHistory([final], [{ event: pending }])).toEqual([{ event: final }]);
	},
);

it("元数据补丁没有投递证据时保留 pending", () => {
	const patch = { type: "message", event_id: pending.event_id, metadata: { event_status: "completed" } };
	expect(mergeEventSnapshots(pending, patch).metadata?.ma_delivery).toBe("pending");
});
