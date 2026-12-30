/** 键必须与 zh-CN 双向对齐（pnpm check:i18n 强制）；语言名按惯例用该语言自称，两种词表中保持一致。 */
export default {
	serverErrors: {
		localToolsUnsupported:
			"This conversation does not support local tools. Continue chatting without them. To use local tools, start a new conversation with an agent published with the latest Kit.",
		invalidCredentials: "Incorrect username or password",
		usernameTaken: "This username is taken. Choose another.",
		enterpriseAlreadyLinked:
			"This Kit account or enterprise identity is already linked. Sign in with the original account or contact your administrator.",
		onboardingUsernameTaken:
			"This username is taken. Choose another or go back and select “Link an existing account” to verify your password.",
		cookieSessionUnconfirmed:
			"The browser did not retain this sign-in cookie, or the session changed. Sign in again using a same-site address.",
		memberNotBound: "Your enterprise account is not linked to a Kit member. Contact your administrator.",
		invalid_request: "The request parameters are invalid",
		unauthorized: "Your session has expired. Sign in again.",
		forbidden: "This identity cannot perform this action",
		not_found: "The requested resource does not exist",
		conflict: "The state changed. Refresh and try again.",
		confirmation_required: "Confirm the action again",
		rate_limited: "Too many requests. Try again later.",
		quota_exceeded: "Insufficient quota",
		request_pending: "A request is already pending",
		provider_error: "The upstream service is temporarily unavailable",
		not_implemented: "This operation is not implemented yet",
		internal: "Internal server error",
	},
	languageSwitcher: {
		zh: "中文",
		en: "English",
		switchTo: "Switch to {{language}}",
	},
	appTitle: "OpenAgentKit Workspace",
	bootstrapFailed: "Unable to load the service configuration",
	serverUnreachableHeading: "Can't reach the server",
	serverUnreachableBody: "The window stays open. Retry after the server is back.",
	serverUnreachableAddress: "Server: {{address}}",
	serverAddressFixed: "This address was set at build time and can't be changed in the window.",
	loading: "Loading…",
};
