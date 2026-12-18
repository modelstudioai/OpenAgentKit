import { KitError, MemberOidcProfileSchema } from "../protocol/index.ts";

export function onboardingProfile(error: unknown) {
	const details = error instanceof KitError ? error.details : undefined;
	if (!details || typeof details !== "object" || !("profile" in details)) return undefined;
	return MemberOidcProfileSchema.safeParse(details.profile).data;
}

export function authSignal(signal: AbortSignal) {
	return AbortSignal.any([signal, AbortSignal.timeout(30_000)]);
}

export function passwordError(
	error: unknown,
	input: { password: string; current_password?: string; confirm_password?: string } | { action: "enter" },
) {
	if (!("password" in input)) return error;
	const message = error instanceof Error ? error.message : "";
	const serialized = error instanceof KitError ? JSON.stringify([error.details, error.messageParams]) : "";
	if (
		[input.password, input.current_password, input.confirm_password].some(
			(value) => value && (message.includes(value) || serialized.includes(JSON.stringify(value).slice(1, -1))),
		)
	) {
		if (!(error instanceof KitError)) return new Error("操作失败，请重试");
		// 输入可能与固定提示部分重合。脱敏后仍要区分密码错误与企业凭据失效。
		const invalidCredentials =
			error.status === 401 && error.code === "unauthorized" && error.messageKey === "serverErrors.invalidCredentials";
		return new KitError(error.code, "操作失败，请检查输入后重试", {
			status: error.status,
			messageKey: invalidCredentials ? "serverErrors.invalidCredentials" : undefined,
		});
	}
	return error;
}

export function publicPending(error: KitError, previousSessionId?: string) {
	const details = error.details;
	if (!details || typeof details !== "object" || !("state" in details)) return undefined;
	if (
		typeof details.state !== "string" ||
		!details.state ||
		details.state.length > 256 ||
		!("expires_at" in details) ||
		typeof details.expires_at !== "string"
	)
		throw new KitError("unauthorized", "首次登录信息无效");
	return {
		kind: "onboarding" as const,
		state: details.state,
		expires_at: details.expires_at,
		profile: onboardingProfile(error),
		previousSessionId,
	};
}
