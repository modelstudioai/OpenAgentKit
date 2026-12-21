import { type ComputedRef, computed, onScopeDispose, ref } from "vue";

/**
 * 路径视图路由（与 React 版 `apps/web/src/lib/use-route.ts` 保持同一语义；
 * 不引 router 库，静态托管时由托管侧对应用路径回退 index.html）。
 *
 * 路径方案：
 * 1. `/` 新任务页（默认首页）；`/plaza` 广场；`/usage` 用量；
 * 2. `/chat/{agent}` 直达该 Agent 的新会话；`/chat/{agent}/{session}` 直达具体会话；
 * 3. 其余路径回落 new（与旧查询路由「未知 view 回落 new」一致）。
 *
 * 旧查询参数深链（`/?agent=…&session=…`、`/?view=…`）仍可解析，仅限根路径；
 * 初始化时一次性 replace 归一为路径形式，`api=`、`lang=` 等宿主参数原样保留。
 */
export type ViewId = "plaza" | "new" | "chat" | "usage";

export interface RouteTarget {
	view?: ViewId;
	/** chat 深链的 agent slug；留在 chat 时缺省沿用当前值，传 null 显式清除。 */
	agent?: string | null;
	/** chat 深链的会话 id；留在 chat 时缺省沿用当前值，传 null 显式清除。 */
	session?: string | null;
}

export interface RouteState {
	view: ViewId;
	agentSlug: string | null;
	sessionId: string | null;
}

export type NavigateFn = (next: RouteTarget, options?: { replace?: boolean }) => void;

export interface UseRouteResult {
	view: ComputedRef<ViewId>;
	agentSlug: ComputedRef<string | null>;
	sessionId: ComputedRef<string | null>;
	navigate: NavigateFn;
}

const ROUTE_EVENT = "kit:route-change";

const VIEW_PATH: Record<Exclude<ViewId, "chat">, string> = { plaza: "/plaza", new: "/", usage: "/usage" };

/** 尾斜杠归一；根路径保持 `/`。 */
function normalizePath(pathname: string): string {
	const path = pathname.startsWith("/") ? pathname : `/${pathname}`;
	return path.length > 1 && path.endsWith("/") ? path.slice(0, -1) : path;
}

function decodeSegment(value: string): string {
	try {
		return decodeURIComponent(value);
	} catch {
		return value;
	}
}

/** 旧查询参数深链：根路径且带 agent/view 键时按旧规则解析，否则返回 null（session 不能脱离 agent）。 */
function parseLegacySearch(search: string): RouteState | null {
	const params = new URLSearchParams(search);
	const agent = params.get("agent");
	if (agent) return { view: "chat", agentSlug: agent, sessionId: params.get("session") };
	const view = params.get("view");
	if (view === "usage" || view === "plaza" || view === "new") return { view, agentSlug: null, sessionId: null };
	return null;
}

function parsePathRoute(pathname: string): RouteState {
	const segments = normalizePath(pathname).split("/").filter(Boolean).map(decodeSegment);
	const [head, agent, session] = segments;
	if (head === "plaza" || head === "usage" || head === "new") return { view: head, agentSlug: null, sessionId: null };
	if (head === "chat") {
		// /chat 无 agent 按会话页解析（agent 由目录回落）；段数超出按未知路径处理。
		if (agent === undefined) return { view: "chat", agentSlug: null, sessionId: null };
		if (session !== undefined && segments[3] === undefined)
			return { view: "chat", agentSlug: agent, sessionId: session };
		if (session === undefined) return { view: "chat", agentSlug: agent, sessionId: null };
	}
	// 默认首页是新任务页：根路径与未知路径都回落 new。
	return { view: "new", agentSlug: null, sessionId: null };
}

export function parseRoute(pathname: string, search: string): RouteState {
	if (normalizePath(pathname) === "/") {
		const legacy = parseLegacySearch(search);
		if (legacy) return legacy;
	}
	return parsePathRoute(pathname);
}

function withSearch(path: string, params: URLSearchParams): string {
	const qs = params.toString();
	return qs ? `${path}?${qs}` : path;
}

/** chat 段取值：显式传入优先（null 表示清除），缺省沿用当前 chat 路径的值。 */
function pickChatSegment(next: string | null | undefined, fallback: string | null): string | null {
	return next !== undefined ? next : fallback;
}

/**
 * 生成目标地址：视图与 agent/session 走路径段，其余查询参数（如宿主联调用的 `api=`）原样保留。
 * `view: "chat"` 未显式给 agent/session 时沿用当前路径的值，避免产出「/chat 却丢会话」；
 * 显式传 null 清除。session 脱离 agent 没有路径形态，忽略。
 */
export function routeUrl(
	next: RouteTarget,
	pathname: string = window.location.pathname,
	search: string = window.location.search,
): string {
	const params = new URLSearchParams(search);
	// 路由键不透传：旧查询路由的 agent/view/session 痕迹从查询串剥离。
	params.delete("agent");
	params.delete("view");
	params.delete("session");
	const current = parseRoute(pathname, search);
	const view = next.view ?? current.view;
	if (view === "chat") {
		const inChat = current.view === "chat";
		const agent = pickChatSegment(next.agent, inChat ? current.agentSlug : null);
		const session = pickChatSegment(next.session, inChat ? current.sessionId : null);
		if (agent) {
			const base = `/chat/${encodeURIComponent(agent)}`;
			return withSearch(session ? `${base}/${encodeURIComponent(session)}` : base, params);
		}
		return withSearch("/chat", params);
	}
	return withSearch(VIEW_PATH[view], params);
}

/** 旧查询参数深链一次性归一为路径形式；幂等，已是路径形态时跳过。 */
function normalizeLegacyLocation(): void {
	const { pathname, search } = window.location;
	const params = new URLSearchParams(search);
	if (normalizePath(pathname) !== "/" || !(params.has("agent") || params.has("view"))) return;
	const state = parseRoute(pathname, search);
	const url =
		state.view === "chat"
			? routeUrl({ view: "chat", agent: state.agentSlug, session: state.sessionId }, pathname, search)
			: routeUrl({ view: state.view }, pathname, search);
	window.history.replaceState(null, "", url);
}

/** Vue 版路由状态：pushState 不触发 popstate，因此导航后广播自定义事件同步所有实例。 */
export function useRoute(): UseRouteResult {
	normalizeLegacyLocation();
	const route = ref<RouteState>(parseRoute(window.location.pathname, window.location.search));

	const sync = () => {
		route.value = parseRoute(window.location.pathname, window.location.search);
	};
	window.addEventListener("popstate", sync);
	window.addEventListener(ROUTE_EVENT, sync);
	onScopeDispose(() => {
		window.removeEventListener("popstate", sync);
		window.removeEventListener(ROUTE_EVENT, sync);
	});

	const navigate: NavigateFn = (next, options) => {
		const url = routeUrl(next);
		if (options?.replace) window.history.replaceState(null, "", url);
		else window.history.pushState(null, "", url);
		window.dispatchEvent(new Event(ROUTE_EVENT));
	};

	return {
		view: computed(() => route.value.view),
		agentSlug: computed(() => route.value.agentSlug),
		sessionId: computed(() => route.value.sessionId),
		navigate,
	};
}
