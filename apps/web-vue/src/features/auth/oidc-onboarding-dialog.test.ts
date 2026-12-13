import { enableAutoUnmount, flushPromises, mount } from "@vue/test-utils";
import { afterEach, beforeAll, expect, it, vi } from "vitest";
import { initI18n, setLocale } from "../../i18n/index.ts";
import OidcOnboardingDialog from "./oidc-onboarding-dialog.vue";

enableAutoUnmount(afterEach);
beforeAll(async () => {
	await initI18n();
	await setLocale("zh-CN");
});

async function click(label: string) {
	const button = [...document.querySelectorAll("button")].find((node) => node.textContent?.trim() === label);
	if (!button) throw new Error(label);
	button.click();
	await flushPromises();
}

function input(name: string) {
	const field = document.querySelector<HTMLInputElement>(`input[name="${name}"]`);
	if (!field) throw new Error(name);
	return field;
}

it("创建失败后保留用户名并清空、隐藏密码，返回后可关联已有账号或取消", async () => {
	const onComplete = vi.fn().mockRejectedValue(new Error());
	const onLogout = vi.fn().mockResolvedValue(undefined);
	mount(OidcOnboardingDialog, {
		props: {
			profile: { subject: "employee-id", preferred_username: "test.user" },
			pending: false,
			error: null,
			onComplete,
			onLogout,
		},
		attachTo: document.body,
	});
	await flushPromises();
	expect(document.body.textContent).toContain("employee-id");
	expect(document.body.textContent).not.toContain("跳过");
	await click("创建新账号");
	expect(input("username").value).toBe("test.user");
	input("username").value = "edited";
	input("password").value = "Example!4";
	input("confirm_password").value = "Example!5";
	await click("创建并登录");
	expect(onComplete).not.toHaveBeenCalled();
	expect(document.body.textContent).toContain("两次输入的密码不一致");
	input("confirm_password").value = "Example!4";
	document.querySelector<HTMLButtonElement>("button[aria-pressed]")?.click();
	await flushPromises();
	expect(input("password").type).toBe("text");
	await click("创建并登录");
	expect(onComplete).toHaveBeenCalledWith({
		action: "create",
		username: "edited",
		password: "Example!4",
		confirm_password: "Example!4",
	});
	expect(input("username").value).toBe("edited");
	expect(input("password").type).toBe("password");
	expect(input("password").value).toBe("");
	expect(input("confirm_password").value).toBe("");
	await click("返回");
	await click("关联已有账号");
	input("username").value = "legacy";
	input("password").value = "old";
	await click("关联并登录");
	expect(onComplete).toHaveBeenLastCalledWith({ action: "bind", username: "legacy", password: "old" });
	await click("取消");
	expect(onLogout).toHaveBeenCalledOnce();
});

it.each(["set", "change"] as const)("账号与安全按 %s 提交对应凭据并在成功后关闭", async (action) => {
	await setLocale("en");
	const onUpdate = vi.fn().mockResolvedValue(undefined);
	const onLogout = vi.fn().mockResolvedValue(undefined);
	mount(OidcOnboardingDialog, {
		props: {
			member: {
				member_id: "member-1",
				display_name: "Member",
				username: "old.name",
				has_password: action === "change",
				oidc_bound: true,
				created_at: "",
				updated_at: "",
				status: "active",
			},
			pending: false,
			error: null,
			onComplete: vi.fn(),
			onUpdate,
			onLogout,
		},
		attachTo: document.body,
	});
	await flushPromises();
	const label = action === "set" ? "Set password" : "Change password";
	await click(label);
	if (action === "set") {
		expect(input("username").value).toBe("old.name");
		input("username").value = "edited";
	} else {
		input("current_password").value = "old";
	}
	input("password").value = "Example!4";
	input("confirm_password").value = "Example!4";
	await click(label);
	expect(onUpdate).toHaveBeenCalledWith({
		action,
		...(action === "set" ? { username: "edited" } : { current_password: "old" }),
		password: "Example!4",
		confirm_password: "Example!4",
	});
	expect(onLogout).toHaveBeenCalledOnce();
});
