const UNREACHABLE = /failed to fetch|networkerror|load failed|fetch failed|network request failed/i;

/** 浏览器把连不上服务器报成 TypeError。协议不兼容等业务错误沿用原文。 */
export function isServerUnreachable(error: unknown): boolean {
	if (!(error instanceof Error)) return false;
	return error.name === "NetworkError" || UNREACHABLE.test(error.message);
}

export function bootstrapFailureMessage(input: {
	error: unknown;
	address: string;
	desktop: boolean;
	fallback: string;
	body: string;
	addressLine: string;
	fixedAddress: string;
}): string {
	if (!isServerUnreachable(input.error)) {
		return input.error instanceof Error && input.error.message.trim() ? input.error.message : input.fallback;
	}
	const lines = [input.body];
	if (input.address.trim()) lines.push(input.addressLine);
	if (input.desktop) lines.push(input.fixedAddress);
	return lines.join("\n");
}
