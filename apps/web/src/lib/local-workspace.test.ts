import type { LocalWorkspaceSelection, LocalWorkspaceState } from "@openagentkit/sdk/protocol";
import { describe, expect, it, vi } from "vitest";
import { createWorkspacePicker } from "./local-workspace.ts";

const file: LocalWorkspaceSelection = { kind: "file", path: "src/index.ts" };
const directory: LocalWorkspaceSelection = { kind: "directory", path: "src" };
function client(state: LocalWorkspaceState = { available: true, selection: null }) {
	return {
		getLocalWorkspace: vi.fn(async () => state),
		pickLocalWorkspace: vi.fn(async (): Promise<LocalWorkspaceSelection | null> => file),
		clearLocalWorkspace: vi.fn(async () => undefined),
	};
}

describe("local workspace", () => {
	it("preserves the draft on cancel and clears it without touching any session", async () => {
		const api = client();
		const picker = createWorkspacePicker(api, "entry", null);
		await picker.load();
		await picker.change("file");
		expect(picker.getSnapshot().selection).toEqual(file);
		api.pickLocalWorkspace.mockResolvedValueOnce(null);
		await picker.change("any");
		expect(picker.getSnapshot().selection).toEqual(file);
		await picker.change(null);
		expect(picker.getSnapshot().selection).toBeNull();
		expect(api.clearLocalWorkspace).not.toHaveBeenCalled();
	});

	it("loads and changes the selected session only, and avoids overlapping dialogs", async () => {
		const api = client({ available: true, selection: directory });
		let finish!: (selection: LocalWorkspaceSelection) => void;
		api.pickLocalWorkspace.mockImplementationOnce(
			() =>
				new Promise((resolve) => {
					finish = resolve;
				}),
		);
		const picker = createWorkspacePicker(api, "entry", "a");
		await picker.load();
		expect(picker.getSnapshot().selection).toEqual(directory);
		const picking = picker.change("file");
		await picker.change("any");
		expect(api.pickLocalWorkspace).toHaveBeenCalledTimes(1);
		expect(api.pickLocalWorkspace).toHaveBeenCalledWith(
			{ agentSlug: "entry", sessionId: "a", kind: "file" },
			expect.any(AbortSignal),
		);
		finish(file);
		await picking;
		await picker.change(null);
		expect(api.clearLocalWorkspace).toHaveBeenCalledWith(
			{ agentSlug: "entry", sessionId: "a" },
			expect.any(AbortSignal),
		);
		expect(picker.getSnapshot().selection).toBeNull();
	});

	it("ignores a dialog that closes after switching away, and hides the action without a grant", async () => {
		const api = client({ available: true, selection: directory });
		const previous = createWorkspacePicker(api, "entry", "a");
		await previous.load();
		const result = previous.change("file");
		previous.dispose();
		await result;
		expect(previous.getSnapshot().selection).toEqual(directory);
		api.getLocalWorkspace.mockResolvedValueOnce({ available: false, selection: null });
		const next = createWorkspacePicker(api, "entry", "b");
		await next.load();
		await next.change("file");
		expect(next.getSnapshot()).toMatchObject({ available: false, selection: null });
		expect(api.pickLocalWorkspace).toHaveBeenCalledTimes(1);
	});

	it("recovers a saved selection when the picker response is lost", async () => {
		const api = client();
		const picker = createWorkspacePicker(api, "entry", "a");
		await picker.load();
		api.pickLocalWorkspace.mockRejectedValueOnce(new Error("offline"));
		api.getLocalWorkspace.mockResolvedValueOnce({ available: true, selection: file });
		await picker.change("file");
		expect(picker.getSnapshot()).toMatchObject({ selection: file, busy: false, error: "offline" });
	});
});
