import { randomBytes } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import {
	type DeviceDispatchHost,
	dispatchDeviceExchange,
	dispatchWorkerRequest,
	openDeviceServer,
} from "../src/index.js";

test("嵌入式设备入口仅开放主动领单操作，不能凭设备令牌批准作业", async () => {
	const directory = mkdtempSync(join(tmpdir(), "embedded-device-"));
	const server = openDeviceServer({ directory });
	try {
		const unused = (): never => {
			throw new Error("unexpected provider call");
		};
		const host: DeviceDispatchHost = {
			requireActive: async () => {},
			authorize: unused,
			readyToSend: unused,
			send: unused,
			recoverSubmission: unused,
			discover: unused,
			verify: unused,
			interrupt: unused,
			encode: unused,
			submitResult: unused,
			receipt: unused,
		};
		const service = server.start(host);
		const scope = { name: "A", project: "demo", agents: ["test"], defaultAgent: "test", write: true };
		expect(() => service.invite("member", { ...scope, write: false, autoWrite: true })).toThrowError(
			expect.objectContaining({ code: "invalid_request" }),
		);
		const { code } = service.invite("member", scope);
		const device = await dispatchWorkerRequest(service, "pair", "", { code });
		if (!device || !("token" in device)) throw Error();
		const request = (op: string, input: unknown) => dispatchWorkerRequest(service, op, device.token, input);
		await expect(request("heartbeat", { ready: ["test"] })).resolves.toMatchObject({ cancelled: false });
		await request("heartbeat", { ready: [], readOnly: true });
		await request("heartbeat", { ready: [], readOnly: false });
		expect(service.devices("member")[0]?.write).toBe(false);
		await expect(request("claim", { waitMs: 0 })).resolves.toBeNull();
		await expect(request("claim", { autoWrite: true })).resolves.toBeNull();
		for (const body of [{ owner: "member" }, { autoWrite: false }, { autoWrite: true, autoJobId: device.deviceId }]) {
			await expect(request("claim", body)).rejects.toMatchObject({ code: "invalid_request" });
		}
		for (const op of ["approve", "invite", "cancel", "rename", "exchange", "constructor"]) {
			await expect(request(op, {})).rejects.toMatchObject({ code: "not_found" });
		}
		await expect(
			dispatchDeviceExchange(service, device.token, { input: {} }, async (who) => who),
		).resolves.toMatchObject({ owner: "member", deviceId: device.deviceId });
		await expect(
			dispatchDeviceExchange(service, device.token, { input: {} }, async (who) =>
				service.rename(who.owner, who.deviceId, "A", "B"),
			),
		).resolves.toBe("renamed");
		expect(service.devices("member")[0]).toMatchObject({ deviceId: device.deviceId, name: "B", write: false });
		await expect(
			dispatchDeviceExchange(service, device.token, { input: {} }, async (who) => {
				service.revoke(who.owner, who.deviceId);
				return true;
			}),
		).rejects.toThrow();
		const other = randomBytes(32).toString("base64url");
		await expect(dispatchWorkerRequest(service, "claim", other, {})).rejects.toMatchObject({ code: "unauthorized" });
	} finally {
		await server.close();
		rmSync(directory, { recursive: true });
	}
});
