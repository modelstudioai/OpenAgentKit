import assert from "node:assert/strict";
import { test } from "node:test";
import { localAgentFunction, localAgentTargets } from "@openagentkit/device-sdk";
import { createDeviceWorker } from "@openagentkit/device-sdk/worker";

test("宿主独立使用公开声明，候选仅投影显示字段和本机标记", () => {
	const fn = localAgentFunction();
	assert.equal(fn.name, "run_local_agent");
	assert.deepEqual(fn.parameters.required, ["round", "target", "objective"]);
	const a = {
		target: "opaque",
		device: "internal",
		deviceName: "workstation",
		agent: "codex",
		project: "demo",
		online: true,
		ready: true,
		config: "secret",
	};
	const plain = localAgentTargets([a]);
	assert.deepEqual(plain, [
		{ target: "opaque", device: "workstation", agent: "codex", project: "demo", online: true, ready: true },
	]);
	assert.equal(localAgentTargets([a], "internal")[0].local, true);
	assert.throws(() => localAgentTargets([a, a]));
	assert.equal(localAgentTargets([{ ...a, agent: "vendor_qa-1" }])[0].agent, "vendor_qa-1");
	assert.throws(() => localAgentTargets([{ ...a, agent: "bad/agent" }]));
});
test("仅 Worker 入口加载无驱动的设备客户端", async () => {
	assert.equal(typeof createDeviceWorker, "function");
	const root = await import("@openagentkit/device-sdk");
	assert.equal("createDeviceWorker" in root, false);
});
