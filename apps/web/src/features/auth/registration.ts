import { KitError, type MemberRegistrationRequest, MemberRegistrationRequestSchema } from "@openagentkit/sdk/protocol";

export type Register = (input: MemberRegistrationRequest) => Promise<void>;

function registrationIssue(error: unknown) {
	if (error instanceof KitError) {
		switch (error.status) {
			case 409:
				return "registration.taken";
			case 403:
				return "registration.disabled";
			case 429:
				return "registration.limited";
			case 400:
				return "registration.invalid";
		}
	}
	return "registration.unknown";
}

// 不把服务端正文或请求参数显示在表单上。结果不明时不重放注册。
export async function registerMember(register: Register, input: MemberRegistrationRequest) {
	const parsed = MemberRegistrationRequestSchema.safeParse(input);
	if (!parsed.success) {
		const field = parsed.error.issues[0]?.path[0];
		if (field === "username") return "onboarding.usernameRule" as const;
		if (field === "confirm_password") return "onboarding.mismatch" as const;
		return "onboarding.passwordRule" as const;
	}
	try {
		await register(parsed.data);
	} catch (error) {
		return registrationIssue(error);
	}
}
export type RegistrationIssue = Awaited<ReturnType<typeof registerMember>>;
