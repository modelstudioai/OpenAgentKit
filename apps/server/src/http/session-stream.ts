import { encodeFrame, KitError, type SseFrame } from "@openagentkit/sdk/protocol";
import type { AuthStreamBinding } from "../utils/expiring-auth-stream.ts";
import { type SseWriter, streamResponse } from "./sse.ts";

/** 先给活跃浏览器发送认证错误；读端背压时也必须有限时地释放 writer 与上游订阅。 */
function bindCancellation(stream: SseWriter, request: AbortSignal, grant: AbortSignal) {
	const abort = new AbortController();
	let deadline: ReturnType<typeof setTimeout> | undefined;
	const onClose = () => {
		abort.abort();
		stream.abort();
	};
	const onRevoke = () => {
		deadline ??= setTimeout(() => stream.abort(), 250);
		deadline.unref();
	};
	stream.onAbort(onClose);
	request.addEventListener("abort", onClose, { once: true });
	grant.addEventListener("abort", onRevoke, { once: true });
	if (request.aborted) onClose();
	if (grant.aborted) onRevoke();
	return {
		closed: abort.signal,
		signal: AbortSignal.any([abort.signal, grant]),
		revoke: onRevoke,
		close() {
			clearTimeout(deadline);
			request.removeEventListener("abort", onClose);
			grant.removeEventListener("abort", onRevoke);
			abort.abort();
		},
	};
}

async function forwardFrames(
	stream: SseWriter,
	frames: AsyncGenerator<SseFrame>,
	grant: AuthStreamBinding,
	signal: AbortSignal,
	access?: AuthStreamBinding,
) {
	for await (const frame of frames) {
		if (signal.aborted) break;
		await grant.assertActive();
		await access?.assertActive();
		if (signal.aborted) break;
		await stream.write(encodeFrame(frame));
		if (frame.type === "done") break;
	}
}

async function reportRejection(stream: SseWriter, connection: ReturnType<typeof bindCancellation>, error: unknown) {
	if (connection.closed.aborted) return;
	if (!(error instanceof KitError) || (error.code !== "unauthorized" && error.code !== "forbidden")) throw error;
	connection.revoke();
	await stream.write(
		encodeFrame({
			type: "error",
			data: {
				code: error.code,
				message: error.code === "unauthorized" ? "登录已失效，请重新登录" : error.message,
				retryable: false,
			},
		}),
	);
}

/** 归属检查在调用方完成；此处负责认证到期/撤销与 HTTP 连接的共同生命周期。 */
export function streamSession(
	request: AbortSignal,
	grant: AuthStreamBinding,
	frames: (signal: AbortSignal) => AsyncGenerator<SseFrame>,
	access?: AuthStreamBinding,
): Response {
	const lifetime = access ? AbortSignal.any([grant.signal, access.signal]) : grant.signal;
	return streamResponse(
		request,
		async (stream) => {
			const connection = bindCancellation(stream, request, lifetime);
			try {
				const { signal } = connection;
				await forwardFrames(stream, frames(signal), grant, signal, access);
				if (connection.closed.aborted) return;
				if (grant.signal.aborted) throw new KitError("unauthorized", "登录已失效，请重新登录");
				access?.signal.throwIfAborted();
			} catch (error) {
				await reportRejection(stream, connection, error);
			} finally {
				connection.close();
			}
		},
		() => {
			grant.close();
			access?.close();
		},
	);
}
