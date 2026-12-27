import { AbortScope } from "../../internal/abort-scope.ts";
import { abortableResponse } from "../../internal/body.ts";
import { KitError, WriteTargetSchema } from "../../protocol/index.ts";
import type { RequestClient } from "../../request/index.ts";
import { loadSessionDirectory } from "../../sessions/load-directory.ts";
import type { ChatProvider } from "../contract.ts";
import { type BackendOperation, executeOperation } from "../http-operation.ts";
import { createLegacyKitClient, type LegacyKitClient, type LegacyKitClientOptions } from "./legacy-client.ts";

type HttpMethods = Omit<
	LegacyKitClient,
	"transport" | "auth" | "listEvents" | "stream" | "fileDownloadUrl" | "sessionDirectory"
> & {
	"auth.register": LegacyKitClient["auth"]["register"];
	"auth.updatePassword": LegacyKitClient["auth"]["updatePassword"];
	"auth.login": LegacyKitClient["auth"]["login"];
	"auth.loginWithCookie": LegacyKitClient["auth"]["loginWithCookie"];
	"auth.exchangeOidc": LegacyKitClient["auth"]["exchangeOidc"];
	"auth.exchangeOidcWithCookie": LegacyKitClient["auth"]["exchangeOidcWithCookie"];
	"auth.startOidc": LegacyKitClient["auth"]["startOidc"];
	"auth.completeOidc": LegacyKitClient["auth"]["completeOidc"];
	"auth.completeConfidentialOidcOnboarding": LegacyKitClient["auth"]["completeConfidentialOidcOnboarding"];
	"auth.cancelOidc": LegacyKitClient["auth"]["cancelOidc"];
	"auth.activity": LegacyKitClient["auth"]["activity"];
	"auth.completeOidcOnboarding": LegacyKitClient["auth"]["completeOidcOnboarding"];
	"auth.me": LegacyKitClient["auth"]["me"];
	"auth.logout": LegacyKitClient["auth"]["logout"];
};
export type ClientOperation = keyof HttpMethods;
/** Input tuples match the Client method arguments. Cancellation is also available in context.signal. */
export type ClientOperations = {
	[K in ClientOperation]?: BackendOperation<Parameters<HttpMethods[K]>, Awaited<ReturnType<HttpMethods[K]>>>;
};
export interface ExplicitKitClientOptions {
	request: RequestClient;
	operations: ClientOperations;
	/** Reuse an existing ChatProvider for legacy client streaming. No default is created. */
	chatProvider?: ChatProvider;
}
export type KitClientOptions = LegacyKitClientOptions | ExplicitKitClientOptions;
type OptionalAuthOperations =
	| "completeOidcOnboarding"
	| "register"
	| "updatePassword"
	| "loginWithCookie"
	| "exchangeOidc"
	| "exchangeOidcWithCookie"
	| "startOidc"
	| "completeOidc"
	| "completeConfidentialOidcOnboarding"
	| "cancelOidc"
	| "activity";
export type KitClient = Omit<LegacyKitClient, "listEvents" | "auth"> & {
	auth: Omit<LegacyKitClient["auth"], OptionalAuthOperations> &
		Partial<Pick<LegacyKitClient["auth"], OptionalAuthOperations>>;
	listEvents: ChatProvider["listEvents"];
	supports(operation: ClientOperation): boolean;
};

function unsupported(operation: string): never {
	throw new KitError("not_found", `Backend operation is not configured: ${operation}`);
}

/** Explicit mode only invokes the injected Request and configured operations. */
export function createKitClient(options: LegacyKitClientOptions): KitClient & { auth: LegacyKitClient["auth"] };
export function createKitClient(options: KitClientOptions): KitClient;
export function createKitClient(options: KitClientOptions): KitClient {
	const client = makeClient(options);
	const send = client.sendMessage;
	client.sendMessage = async (id, body) => {
		if (!body.write_target) return send(id, body);
		const target = WriteTargetSchema.safeParse(body.write_target);
		if (!target.success) throw new KitError("invalid_request", "写入位置无效");
		const input = { ...body, write_target: target.data };
		const state = await client.localTools(id);
		if (
			state.mode !== "preset" ||
			!(
				state.write_protection === "approval" ||
				(state.write_protection === "read_only" && target.data.location !== "cloud")
			)
		)
			throw new KitError("invalid_request", "当前会话无法保证写入位置，请使用已核实云写审批或只读的智能体新建会话");
		return send(id, input);
	};
	return client;
}

function makeClient(options: KitClientOptions): KitClient {
	if (!("request" in options)) return { ...createLegacyKitClient(options), supports: () => true };
	const { request, operations, chatProvider } = options;
	const invoke = <K extends ClientOperation>(
		key: K,
		args: Parameters<HttpMethods[K]>,
		signal?: AbortSignal,
	): Promise<Awaited<ReturnType<HttpMethods[K]>>> => {
		const operation = operations[key];
		if (!operation) unsupported(key);
		const scope = new AbortScope(signal);
		return executeOperation<typeof args, Awaited<ReturnType<HttpMethods[K]>>>(
			request,
			operation as BackendOperation<typeof args, Awaited<ReturnType<HttpMethods[K]>>>,
			args,
			scope,
		).then(
			(output) => {
				if (output instanceof Response)
					return abortableResponse(output, scope.signal, () => scope.release()) as typeof output;
				scope.release();
				return output;
			},
			(error: unknown) => {
				scope.dispose();
				throw error;
			},
		);
	};
	const methods = Object.fromEntries(
		Object.keys(operations)
			.filter((key) => !key.startsWith("auth."))
			.map((key) => [
				key,
				(...args: unknown[]) => {
					const last = args.at(-1);
					const signal =
						last instanceof AbortSignal
							? last
							: last && typeof last === "object" && "signal" in last
								? (last as { signal?: AbortSignal }).signal
								: undefined;
					return invoke(key as ClientOperation, args as never, signal);
				},
			]),
	) as unknown as HttpMethods;
	const keys: ClientOperation[] = [
		"config",
		"agents",
		"agent",
		"plaza",
		"usageLimits",
		"quota",
		"quotaRequests",
		"createQuotaRequest",
		"sessions",
		"sessionAgents",
		"createSession",
		"session",
		"renameSession",
		"setSessionSteer",
		"sendMessage",
		"toolApprovals",
		"submitToolApproval",
		"clarifications",
		"submitClarification",
		"skydive",
		"inbox",
		"updateInbox",
		"localTools",
		"submitLocalToolOutput",
		"interrupt",
		"events",
		"listThreads",
		"listThreadEvents",
		"sessionPlan",
		"archiveSession",
		"deleteSession",
		"uploadFile",
		"fileStatus",
		"downloadFile",
	];
	for (const key of keys) if (!(key in methods)) Object.assign(methods, { [key]: () => unsupported(key) });
	return {
		...methods,
		supports: (key) => Boolean(operations[key]),
		auth: {
			register: (...args) => invoke("auth.register", args, args[1]),
			loginWithCookie: (...args) => invoke("auth.loginWithCookie", args, args[1]),
			exchangeOidc: (...args) => invoke("auth.exchangeOidc", args, args[1]),
			updatePassword: (...args) => invoke("auth.updatePassword", args, args[1]),
			exchangeOidcWithCookie: (...args) => invoke("auth.exchangeOidcWithCookie", args, args[1]),
			startOidc: (...args) => invoke("auth.startOidc", args, args[1]),
			completeOidc: (...args) => invoke("auth.completeOidc", args, args[1]),
			completeConfidentialOidcOnboarding: (...args) => invoke("auth.completeConfidentialOidcOnboarding", args, args[1]),
			cancelOidc: (...args) => invoke("auth.cancelOidc", args, args[1]),
			activity: (...args) => invoke("auth.activity", args, args[0]),
			completeOidcOnboarding: (...args) => invoke("auth.completeOidcOnboarding", args, args[1]),
			login: (...args) => invoke("auth.login", args, args[1]),
			me: (...args) => invoke("auth.me", args, args[0]),
			logout: (...args) => invoke("auth.logout", args, args[0]),
		},
		transport: {
			request: request.json,
			response: request.response,
			url: request.url,
			stream: () => unsupported("transport.stream"),
		},
		stream: (...args) => (chatProvider ? chatProvider.stream(...args) : unsupported("stream")),
		listEvents: chatProvider?.listEvents?.bind(chatProvider),
		fileDownloadUrl: () => unsupported("fileDownloadUrl"),
		sessionDirectory: (signal) => loadSessionDirectory(methods, signal),
	};
}
