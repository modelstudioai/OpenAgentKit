import { mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { nativeWorkspacePicker } from "../src/services/native-workspace-picker.ts";
import { setup } from "./fixtures/agents-chat.ts";

const base = "http://localhost:5173/api/kit/local-workspace";
const nodePeer = (remoteAddress = "127.0.0.1") => ({ incoming: { socket: { remoteAddress } } });

afterEach(() => vi.restoreAllMocks());

it("本机成员通过代理选择文件或目录，取消保留原选择，清除只影响当前会话", async () => {
	const { app, headers, fileRoot, seed } = await setup(true);
	const id = await seed();
	const input = { agent_slug: "pilot", session_id: id };
	const state = `${base}?${new URLSearchParams(input)}`;
	const http = {
		...headers,
		origin: "http://localhost:5173",
		"x-forwarded-for": "127.0.0.1",
		"x-forwarded-host": "localhost:5173",
	};
	const pick = (kind: "file" | "directory" | "any", pickedTarget: object = input) =>
		app.request(
			`${base}/pick`,
			{ method: "POST", headers: http, body: JSON.stringify({ ...pickedTarget, kind }) },
			nodePeer(),
		);
	vi.spyOn(nativeWorkspacePicker, "available").mockReturnValue(true);
	const dialog = vi.spyOn(nativeWorkspacePicker, "choose");
	const dir = join(fileRoot, "selected");
	mkdirSync(dir);
	const file = join(dir, "readme.txt");
	writeFileSync(file, "only a local fixture");
	dialog.mockResolvedValueOnce(dir);
	const draft = await pick("any", { agent_slug: "pilot" });
	expect(await draft.json()).toEqual({ data: { kind: "directory", path: "selected" } });
	expect(await (await app.request(state, { headers }, nodePeer())).json()).toEqual({
		data: { available: true, selection: null },
	});
	dialog.mockResolvedValueOnce(file);
	const selected = await pick("any");
	const view = { kind: "file", path: "selected/readme.txt" };
	expect(await selected.json()).toEqual({ data: view });
	expect(dialog).toHaveBeenLastCalledWith(fileRoot, "any", expect.any(AbortSignal));
	const link = join(dir, "link.txt");
	symlinkSync(file, link);
	dialog.mockResolvedValueOnce(link);
	expect((await pick("any")).status).toBe(400);
	dialog.mockResolvedValueOnce(null);
	expect(await (await pick("directory")).json()).toEqual({ data: null });
	expect(await (await app.request(state, { headers }, nodePeer())).json()).toEqual({
		data: { available: true, selection: view },
	});
	expect((await app.request(state, { method: "DELETE", headers: http }, nodePeer())).status).toBe(204);
	expect(await (await app.request(state, { headers }, nodePeer())).json()).toEqual({
		data: { available: true, selection: null },
	});
});

it("非本机连接、代理的远端客户、非本机页面和其他成员都无法打开选择器", async () => {
	const { app, headers, fileRoot, seed, dataDir, login } = await setup(true);
	const id = await seed();
	const dialog = vi.spyOn(nativeWorkspacePicker, "choose").mockResolvedValue(dataDir);
	const payload = JSON.stringify({ agent_slug: "pilot", session_id: id, kind: "directory" });
	const request = (extra: Record<string, string>, address = "127.0.0.1", url = base) =>
		app.request(
			`${url}/pick`,
			{
				method: "POST",
				headers: { ...headers, ...extra },
				body: payload,
			},
			nodePeer(address),
		);
	for (const response of [
		await request({}, "10.2.3.4"),
		await request({ "x-forwarded-for": "10.2.3.4, 127.0.0.1" }),
		await request({ origin: "https://untrusted.example" }),
		await request({ host: "untrusted.example" }),
		await request({}, "127.0.0.1", "http://untrusted.example/api/kit/local-workspace"),
	])
		expect(response.status).toBe(403);
	const peer = await login("picker-peer");
	expect((await request(peer)).status).toBe(404);
	expect(dialog).not.toHaveBeenCalled();
	expect((await request({})).status).toBe(400);
	expect(dialog).toHaveBeenLastCalledWith(fileRoot, "directory", expect.any(AbortSignal));
});

it("选择窗尚未关闭时退出登录会撤销本次选择", async () => {
	const { app, headers, fileRoot, services, seed } = await setup(true);
	const sessionId = await seed();
	let finish!: (path: string) => void;
	const waiting = new Promise<string>((resolve) => {
		finish = resolve;
	});
	const dialog = vi.spyOn(nativeWorkspacePicker, "choose").mockReturnValue(waiting);
	const response = app.request(
		`${base}/pick`,
		{
			method: "POST",
			headers,
			body: JSON.stringify({ agent_slug: "pilot", session_id: sessionId, kind: "any" }),
		},
		nodePeer(),
	);
	await vi.waitFor(() => expect(dialog).toHaveBeenCalledTimes(1));
	await services.memberAuth.logout(headers.authorization.slice(7));
	expect(dialog.mock.calls[0]![2].aborted).toBe(true);
	finish(fileRoot);
	expect((await response).status).toBe(401);
	expect(await services.localWorkspaces.get(sessionId)).toBeNull();
});
