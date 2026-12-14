import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createInterface } from "node:readline/promises";

function endpoint() {
	const { KIT_MACHINE_TOKEN: token, KIT_API_BASE: base } = process.env;
	assert(token && base, "须注入机器令牌及目标服务地址");
	const url = new URL(base);
	assert(
		!url.username &&
			!url.password &&
			!url.search &&
			!url.hash &&
			(url.protocol === "https:" ||
				(url.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname))),
	);
	return { url, base, token };
}
export async function ownership(file, apply, completed) {
	const { url, base, token } = endpoint();
	const rows = JSON.parse(await readFile(file, "utf8"));
	assert(Array.isArray(rows));
	const counts = new Map();
	for (const row of rows) {
		assert(/^admin:(admin|auditor):[0-9a-f]{8}$/.test(row.legacy_subject));
		counts.set(row.legacy_subject, (counts.get(row.legacy_subject) ?? 0) + 1);
	}
	async function request(action, body) {
		const res = await fetch(base.replace(/\/$/, "") + "/api/admin/legacy-ownership/" + action, {
			method: "POST",
			redirect: "error",
			signal: AbortSignal.timeout(30000),
			headers: { "content-type": "application/json", authorization: "Bearer " + token },
			body: JSON.stringify(body),
		});
		assert(res.ok, `HTTP ${res.status}，停止并核实映射、权限与范围，禁止自动重发`);
		return (await res.json()).data;
	}
	for (const row of rows) {
		const { legacy_subject, admin_id } = row;
		if (
			counts.get(legacy_subject) !== 1 ||
			row.verified !== true ||
			row.shared !== false ||
			typeof admin_id !== "string" ||
			!/^member_[a-f0-9-]{36}$/.test(admin_id)
		) {
			console.warn("待核实", legacy_subject);
			process.exitCode = 2;
			continue;
		}
		if (completed.has(legacy_subject)) {
			assert(completed.get(legacy_subject) === admin_id, "映射冲突，禁止更改已有归属");
			console.log("已完成", legacy_subject, admin_id);
			continue;
		}
		const input = { legacy_subject, admin_id };
		const { plan_id, confirm_token, admin_subject, draft_ids, operation_ids, audit_count } = await request(
			"plan",
			input,
		);
		const view = { legacy_subject, admin_subject, draft_ids, operation_ids, audit_count };
		console.log(url.origin, admin_id, JSON.stringify(view));
		if (!apply) continue;
		assert(draft_ids.length || operation_ids.length || audit_count, "空范围不建立映射");
		assert(process.stdin.isTTY && confirm_token && plan_id, "需要交互终端和有效计划");
		const terminal = createInterface({ input: process.stdin, output: process.stdout });
		try {
			const expected = legacy_subject + " -> " + admin_id;
			if ((await terminal.question("确认已获授权且范围正确，输入 " + expected + " 继续：")) !== expected)
				throw new Error("未确认，停止");
		} finally {
			terminal.close();
		}
		const result = await request("apply", { ...input, plan_id, confirm_token });
		assert.deepEqual(result, view);
		console.log("已核对", legacy_subject, admin_id);
	}
}
