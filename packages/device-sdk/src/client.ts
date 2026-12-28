import type { DeviceScope } from "./protocol.js";

/** 受信 Node 宿主的成员端客户端。Worker 使用单独的配对凭据，不能从本入口领取作业。 */
export type DeviceInvite = DeviceScope;
export interface DeviceInfo extends DeviceInvite {
	deviceId: string;
	ready: string[];
	lastSeen: number;
	revoked: boolean;
}
export interface DeviceJobPreview {
	project: string;
	agent: string;
	objective: string;
	path?: string;
	write: boolean;
}
export interface DeviceJob {
	jobId: string;
	deviceId: string;
	sessionId: string;
	project: string;
	agent: string;
	write: boolean;
	approvalRequired: boolean;
	round: string;
	turnEventId: string;
	requestEventId: string;
	callId: string;
	state: string;
	expiresAt: number;
	startedAt?: number;
	leaseUntil?: number;
	receipt?: string;
	outputEventId?: string;
}
export interface DeviceJobInput {
	sessionId: string;
	clientMessageId: string;
	text: string;
	previousJobId?: string;
	deviceId?: string;
}
export type DeviceAgentInfo = { slug: string; displayName: string };
export type DeviceSession = { sessionId: string; agentSlug: string };
export type DeviceMessage = { role: string; text: string };
export type DeviceClient = ReturnType<typeof createDeviceClient>;
type Page<T> = { data: T; next_page_token?: string | null };
type SessionRow = { session_id: string; agent_slug: string; history_only?: boolean; permission?: string };
type EventRow = {
	role?: string;
	type?: string;
	content?: { type: string; text?: string }[];
	metadata?: { thread_id?: string; session_thread_id?: string };
};
type Credential = { cookie: string; session: string };
const session = (row: SessionRow): DeviceSession => ({ sessionId: row.session_id, agentSlug: row.agent_slug });
const failure = (status: number) => Object.assign(new Error("设备服务请求失败"), { status });
function requestSignal(signal?: AbortSignal) {
	const timeout = AbortSignal.timeout(45000);
	return signal ? AbortSignal.any([timeout, signal]) : timeout;
}
function key(id: string) {
	if (!id || id === "." || id === ".." || /[\\/\s]/.test(id)) throw failure(400);
	return encodeURIComponent(id);
}

export function createDeviceClient({ baseUrl }: { baseUrl: string }) {
	const url = new URL(baseUrl);
	const local = ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname);
	if (
		url.username ||
		url.password ||
		url.search ||
		url.hash ||
		(url.protocol !== "https:" && !(url.protocol === "http:" && local))
	)
		throw failure(400);
	const base = `${url.href.replace(/\/+$/, "")}/api/kit`;
	let active: Credential | undefined;
	let loggingIn: AbortController | undefined;
	const send = async (path: string, input?: unknown, auth?: Credential, signal?: AbortSignal) => {
		const headers = new Headers({ origin: url.origin, "x-kit-session": "cookie" });
		if (auth) {
			headers.set("cookie", auth.cookie);
			headers.set("x-kit-session-id", auth.session);
		}
		if (input !== undefined) headers.set("content-type", "application/json");
		const res = await fetch(base + path, {
			method: input === undefined ? "GET" : "POST",
			body: input === undefined ? undefined : JSON.stringify(input),
			headers,
			redirect: "error",
			signal: requestSignal(signal),
		}).catch(() => {
			throw failure(signal?.aborted ? 401 : 503);
		});
		if (!res.ok) {
			if (res.status === 401 && active === auth) active = undefined;
			await res.body?.cancel();
			throw failure(res.status);
		}
		return res;
	};
	async function page<T>(path: string, body?: unknown) {
		const auth = active;
		if (!auth) throw failure(401);
		const res = await send(path, body, auth);
		const result = (await res.json().catch(() => {
			throw failure(502);
		})) as Page<T>;
		if (active !== auth) throw failure(401);
		return result;
	}
	const data = async <T>(path: string, body?: unknown) => (await page<T>(path, body)).data;
	async function pages<T>(path: string) {
		const auth = active;
		const rows: T[] = [];
		const seen = new Set<string>();
		let token = "";
		do {
			if (auth !== active) throw failure(401);
			const result = await page<T[]>(path + (token ? `&page_token=${encodeURIComponent(token)}` : ""));
			rows.push(...result.data);
			token = result.next_page_token ?? "";
			if (seen.has(token) || seen.size >= 100) throw failure(502);
			seen.add(token);
		} while (token);
		return rows;
	}
	return {
		async login({ username, password }: { username: string; password: string }) {
			if (active || loggingIn) throw failure(409);
			const attempt = new AbortController();
			loggingIn = attempt;
			try {
				const res = await send("/auth/login", { username, password }, undefined, attempt.signal);
				const cookies = res.headers.getSetCookie().filter((v) => /;\s*HttpOnly(?:;|$)/i.test(v));
				const cookie = cookies[0]?.split(";")[0];
				const row = (await res.json().catch(() => undefined)) as Page<SessionRow> | undefined;
				// 请求可能已经收到了响应头。退出后即使响应体仍可读取，也不得恢复旧身份。
				if (attempt !== loggingIn) throw failure(401);
				const id = row?.data?.session_id;
				if (!cookie || cookies.length !== 1 || !id || !/^[^=;\s]+=[^;\s]+$/.test(cookie)) throw failure(502);
				active = { cookie, session: id };
			} finally {
				if (attempt === loggingIn) loggingIn = undefined;
			}
		},
		async logout() {
			const attempt = loggingIn;
			loggingIn = undefined;
			const auth = active;
			active = undefined;
			attempt?.abort();
			if (auth) await (await send("/auth/logout", {}, auth)).body?.cancel();
		},
		async listAgents(): Promise<DeviceAgentInfo[]> {
			const rows = await data<{ slug: string; display_name: string; permission: string }[]>("/agents");
			return rows.filter((r) => r.permission === "use").map((r) => ({ slug: r.slug, displayName: r.display_name }));
		},
		async listSessions(slug: string) {
			const rows = await pages<SessionRow>(
				`/sessions?limit=100&include_archived=false&active_entry_only=true&agent_slug=${encodeURIComponent(slug)}`,
			);
			// prepare 模式不在会话索引附带 permission，具体派单始终由服务端复核成员和当前条目。
			return rows
				.filter(
					(r) => r.agent_slug === slug && !r.history_only && (r.permission === "use" || r.permission === undefined),
				)
				.map(session);
		},
		async createSession(slug: string) {
			return session(await data<SessionRow>("/sessions", { agent_slug: slug }));
		},
		async sessionMessages(id: string): Promise<DeviceMessage[]> {
			const events = await pages<EventRow>(`/sessions/${key(id)}/events?limit=100`);
			return events.flatMap((e) => {
				// 百炼主线程 ID 是动态 thrd_*，sthr_* 子线程和互相矛盾的标记不进入成员回复。
				const { thread_id: threadId, session_thread_id: sessionThreadId } = e.metadata ?? {};
				if (threadId && sessionThreadId && threadId !== sessionThreadId) return [];
				const thread = sessionThreadId ?? threadId;
				if (e.type !== "message" || e.role !== "assistant" || (thread && !thread.startsWith("thrd_"))) return [];
				const text = e.content?.map((b) => (b.type === "text" ? b.text : "")).join("");
				return text ? [{ role: e.role, text }] : [];
			});
		},
		invoke: <T>(action: string, input?: unknown) => data<T>("/device-app/invoke", { action, input }),
		setDeviceDefault: (id: string, agent: string) => data<{ ok: true }>(`/devices/${key(id)}/default`, { agent }),
		listDevices: () => data<DeviceInfo[]>("/devices"),
		inviteDevice: (input: DeviceInvite) => data<{ code: string; expiresAt: number }>("/devices/invite", input),
		revokeDevice: (id: string) => data<{ ok: true }>(`/devices/${key(id)}/revoke`, {}),
		listDeviceJobs: (id?: string) =>
			data<DeviceJob[]>(`/device-jobs${id ? `?sessionId=${encodeURIComponent(id)}` : ""}`),
		submitDeviceJob: (input: DeviceJobInput) => data<{ round: string; turnEventId: string }>("/device-jobs", input),
		previewDeviceJob: (id: string) => data<DeviceJobPreview>(`/device-jobs/${key(id)}/preview`),
		cancelDeviceJob: (id: string) => data<DeviceJob>(`/device-jobs/${key(id)}/cancel`, {}),
		approveDeviceJob: (id: string) => data<DeviceJob>(`/device-jobs/${key(id)}/approve`, {}),
	};
}
