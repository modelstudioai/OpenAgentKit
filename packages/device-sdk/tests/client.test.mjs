import assert from "node:assert/strict";
import { test } from "node:test";
import { createDeviceClient } from "@openagentkit/device-sdk/client";

test("独立宿主的账号只驻留内存，退出后不得接收迟到的会话数据", async (t) => {
	const client = createDeviceClient({ baseUrl: "http://127.0.0.1:8989/kit/" });
	const pending = Promise.withResolvers();
	const response = (data) => Response.json({ data });
	t.mock.method(globalThis, "fetch", async (url, options) => {
		assert.equal(options.redirect, "error");
		assert.equal(options.headers.get("x-kit-session"), "cookie");
		if (url.endsWith("/login")) {
			assert.equal(options.headers.has("cookie"), false);
			return Response.json(
				{ data: { session_id: "employee" } },
				{ headers: { "set-cookie": "credential=example; Path=/kit/api/kit; HttpOnly" } },
			);
		}
		assert.equal(options.headers.get("cookie"), "credential=example");
		assert.equal(options.headers.get("x-kit-session-id"), "employee");
		if (url.endsWith("/logout")) return new Response(null, { status: 204 });
		if (url.endsWith("/devices")) return pending.promise;
		if (url.includes("/events?")) {
			const event = { role: "assistant", type: "message", content: [{ type: "text", text: "答复" }] };
			return response([
				{ ...event, metadata: { thread_id: "thrd_01", session_thread_id: "thrd_01" } },
				{ ...event, metadata: { thread_id: "sthr_01" } },
				{ ...event, metadata: { thread_id: "sthr_01", session_thread_id: "thrd_01" } },
				{ ...event, role: "user" },
				{ ...event, type: "reasoning" },
			]);
		}
		assert(url.startsWith("http://127.0.0.1:8989/kit/api/kit/sessions?"));
		assert.equal(new URL(url).searchParams.get("active_entry_only"), "true");
		return response([
			{ session_id: "prepare", agent_slug: "worker" },
			{ session_id: "read", permission: "read", agent_slug: "worker" },
			{ session_id: "enforced", permission: "use", agent_slug: "worker" },
			{ session_id: "old", history_only: true, agent_slug: "worker" },
		]);
	});
	await assert.rejects(client.listDevices(), { status: 401 });
	await client.login({ username: "test", password: "sample" });
	assert.deepEqual(
		(await client.listSessions("worker")).map((row) => row.sessionId),
		["prepare", "enforced"],
	);
	assert.deepEqual(await client.sessionMessages("prepare"), [{ role: "assistant", text: "答复" }]);
	const delayed = client.listDevices();
	await client.logout();
	pending.resolve(response([]));
	await assert.rejects(delayed, { status: 401 });
	await assert.rejects(client.listDevices(), { status: 401 });
});

test("退出作废正在登录的请求，旧响应不能恢复或覆盖新账号，也不能解锁新登录", async (t) => {
	const client = createDeviceClient({ baseUrl: "https://kit.example.org" });
	const first = Promise.withResolvers();
	const second = Promise.withResolvers();
	const logins = [first, second];
	const reply = (id) =>
		Response.json({ data: { session_id: id } }, { headers: { "set-cookie": `credential=${id}; HttpOnly` } });
	const auth = [];
	const transport = t.mock.method(globalThis, "fetch", async (url, { headers }) => {
		if (url.endsWith("/login")) return logins.shift().promise;
		auth.push([headers.get("cookie"), headers.get("x-kit-session-id")]);
		return Response.json({ data: [] });
	});
	const login = (username) => client.login({ username, password: "sample" });
	const old = login("first");
	await client.logout();
	assert.equal(transport.mock.calls[0].arguments[1].signal.aborted, true);
	const current = login("second");
	first.resolve(reply("old-private"));
	await assert.rejects(old, (e) => e.status === 401 && !e.message.includes("old-private"));
	await assert.rejects(client.listDevices(), { status: 401 });
	await assert.rejects(login("third"), { status: 409 });
	second.resolve(reply("current"));
	await current;
	await client.listDevices();
	assert.deepEqual(auth, [["credential=current", "current"]]);
});

test("退出后即使旧账号的登录响应体最后才到，也不替换新凭据", async (t) => {
	const client = createDeviceClient({ baseUrl: "https://kit.example.org" });
	const body = Promise.withResolvers();
	const reading = Promise.withResolvers();
	let loggedIn = false;
	const auth = [];
	t.mock.method(globalThis, "fetch", async (url, { headers }) => {
		if (url.endsWith("/login")) {
			if (loggedIn)
				return Response.json(
					{ data: { session_id: "new" } },
					{ headers: { "set-cookie": "credential=new; HttpOnly" } },
				);
			loggedIn = true;
			return {
				ok: true,
				headers: new Headers({ "set-cookie": "credential=old; HttpOnly" }),
				json() {
					reading.resolve();
					return body.promise;
				},
			};
		}
		auth.push([headers.get("cookie"), headers.get("x-kit-session-id")]);
		return Response.json({ data: [] });
	});
	const old = client.login({ username: "first", password: "sample" });
	await reading.promise;
	await client.logout();
	await client.login({ username: "second", password: "sample" });
	body.resolve({ data: { session_id: "old" } });
	await assert.rejects(old, { status: 401 });
	await client.listDevices();
	assert.deepEqual(auth, [["credential=new", "new"]]);
});

test("拒绝不可信地址，错误不回显凭据，不自动重试写请求", async (t) => {
	for (const baseUrl of ["http://remote.invalid", "https://user@example.org", "https://example.org/#fragment"])
		assert.throws(() => createDeviceClient({ baseUrl }), { status: 400 });
	const client = createDeviceClient({ baseUrl: "https://kit.example.org" });
	const transport = t.mock.method(globalThis, "fetch", async (url) =>
		url.endsWith("/login")
			? Response.json({ data: { session_id: "member" } }, { headers: { "set-cookie": "credential=example; HttpOnly" } })
			: new Response("sensitive-reply", { status: 409 }),
	);
	await client.login({ username: "test", password: "example" });
	assert.throws(() => client.approveDeviceJob(".."), { status: 400 });
	await assert.rejects(
		client.approveDeviceJob("test"),
		(e) => e.status === 409 && !e.message.includes("sensitive-reply"),
	);
	assert.equal(transport.mock.callCount(), 2);
});
