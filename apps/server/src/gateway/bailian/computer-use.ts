import { KitError } from "@openagentkit/sdk/protocol";
import type { BailianCredentials } from "../../config.ts";

export async function streamComputerUse(
	credentials: BailianCredentials,
	input: Record<string, unknown>,
	signal: AbortSignal,
): Promise<Response> {
	const workspace = credentials.workspaceId;
	if (!workspace || !/^[a-z0-9][a-z0-9-]{0,79}$/i.test(workspace)) {
		throw new KitError("not_found", "此部署未配置 Computer Use 规划模型");
	}
	const endpoint = `https://${workspace}.cn-beijing.maas.aliyuncs.com/compatible-mode/v1/chat/completions`;
	const response = await fetch(endpoint, {
		method: "POST",
		redirect: "error",
		signal: AbortSignal.any([signal, AbortSignal.timeout(30_000)]),
		headers: {
			Authorization: `Bearer ${credentials.apiKey}`,
			"Content-Type": "application/json",
		},
		body: JSON.stringify({ ...input, model: "qwen3.8-flash", stream: true, enable_thinking: false }),
	}).catch(() => {
		throw new KitError("provider_error", "Computer Use 规划模型请求失败");
	});
	if (!response.ok || !response.body || !response.headers.get("content-type")?.includes("text/event-stream")) {
		await response.body?.cancel();
		throw new KitError("provider_error", "Computer Use 规划模型未返回事件流");
	}
	return new Response(response.body, {
		headers: { "Content-Type": "text/event-stream", "Cache-Control": "no-store" },
	});
}
