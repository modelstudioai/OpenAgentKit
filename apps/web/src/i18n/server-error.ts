import { type ErrorCode, KitError } from "@openagentkit/sdk/protocol";
import i18n from "i18next";

const HAN = /\p{Script=Han}/u;

const sessionLoadErrors = [
	"errors.sessionHistory",
	"errors.sessionRecent",
	"errors.sessionSearch",
	"errors.sessionMore",
] as const;

/** SDK 目录与搜索只提供字符串。仅翻译固定提示，保留更具体的错误详情。 */
export function resolveSessionLoadError(
	message: string | null,
	translate: (key: (typeof sessionLoadErrors)[number]) => string,
) {
	if (!message) return message;
	const key = sessionLoadErrors.find((key) => message === i18n.t(key, { ns: "layout", lng: "zh-CN" }));
	return key ? translate(key) : message;
}

function serverErrorText(code: ErrorCode): string {
	switch (code) {
		case "invalid_request":
			return i18n.t("serverErrors.invalid_request");
		case "unauthorized":
			return i18n.t("serverErrors.unauthorized");
		case "forbidden":
			return i18n.t("serverErrors.forbidden");
		case "not_found":
			return i18n.t("serverErrors.not_found");
		case "conflict":
			return i18n.t("serverErrors.conflict");
		case "confirmation_required":
			return i18n.t("serverErrors.confirmation_required");
		case "rate_limited":
			return i18n.t("serverErrors.rate_limited");
		case "quota_exceeded":
			return i18n.t("serverErrors.quota_exceeded");
		case "request_pending":
			return i18n.t("serverErrors.request_pending");
		case "provider_error":
			return i18n.t("serverErrors.provider_error");
		case "not_implemented":
			return i18n.t("serverErrors.not_implemented");
		case "internal":
			return i18n.t("serverErrors.internal");
	}
}

/** 凭据错误统一使用本地文案。其他错误中文保留服务端提示，其他语言优先按 message_key 翻译。 */
export function resolveServerErrorMessage(error: unknown): string | undefined {
	if (!(error instanceof KitError)) return undefined;
	if (error.messageKey === "serverErrors.invalidCredentials")
		return error.status === 401 && error.code === "unauthorized"
			? i18n.t("serverErrors.invalidCredentials")
			: serverErrorText(error.code);
	const language = i18n.resolvedLanguage ?? i18n.language;
	if (language?.toLowerCase().startsWith("zh")) return undefined;
	if (error.messageKey === "serverErrors.memberNotBound") return i18n.t("serverErrors.memberNotBound");
	if (error.messageKey === "serverErrors.usernameTaken") return i18n.t("serverErrors.usernameTaken");
	if (error.messageKey === "serverErrors.enterpriseAlreadyLinked")
		return i18n.t("serverErrors.enterpriseAlreadyLinked");
	if (error.messageKey === "serverErrors.onboardingUsernameTaken")
		return i18n.t("serverErrors.onboardingUsernameTaken");
	if (error.messageKey === "serverErrors.cookieSessionUnconfirmed")
		return i18n.t("serverErrors.cookieSessionUnconfirmed");
	if (error.messageKey && i18n.exists(error.messageKey)) {
		const translate = i18n.getFixedT(null, "common") as unknown as (
			key: string,
			options?: Record<string, unknown>,
		) => string;
		return translate(error.messageKey, error.messageParams);
	}
	if (!HAN.test(error.message)) return undefined;
	return serverErrorText(error.code);
}
