import { enableAutoUnmount, flushPromises, mount } from "@vue/test-utils";
import { afterEach, beforeAll, expect, it, vi } from "vitest";
import { initI18n, setLocale } from "../../i18n/index.ts";
import MemberAccount from "./member-account.vue";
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

it("直接进入只提交 enter，关联失败后清空并隐藏密码，可返回或取消", async () => {
	const onComplete = vi.fn().mockRejectedValue(new Error());
	const onLogout = vi.fn().mockResolvedValue(undefined);
	const dialog = mount(OidcOnboardingDialog, {
		props: {
			pending: false,
			error: null,
			onComplete,
			onLogout,
		},
		attachTo: document.body,
	});
	await flushPromises();
	expect(document.body.textContent).toContain("欢迎使用 OpenAgentKit");
	expect(document.body.textContent).toContain("直接进入将创建独立账号，后续无法与其他已有账号合并。");
	expect(document.querySelector("input")).toBeNull();
	expect(document.querySelectorAll("button")).toHaveLength(3);
	await click("直接进入");
	expect(onComplete.mock.calls).toEqual([[{ action: "enter" }]]);
	expect(document.body.textContent).toContain("操作未完成");
	expect(document.querySelector('[role="alert"] strong')).not.toBeNull();
	await click("关联已有账号");
	expect(document.body.textContent).not.toContain("操作未完成");
	input("username").value = "legacy";
	input("password").value = "old";
	document.querySelector<HTMLButtonElement>("button[aria-pressed]")?.click();
	await flushPromises();
	expect(input("password").type).toBe("text");
	await click("关联并登录");
	expect(onComplete).toHaveBeenLastCalledWith({ action: "bind", username: "legacy", password: "old" });
	await dialog.setProps({ error: "用户名或密码错误" });
	const alert = document.querySelector('[role="alert"]');
	expect(alert?.textContent?.trim()).toBe("用户名或密码错误");
	expect(alert?.querySelector("strong, button")).toBeNull();
	expect(alert?.nextElementSibling?.tagName).toBe("FORM");
	expect(input("username").value).toBe("legacy");
	expect(input("password").type).toBe("password");
	expect(input("password").value).toBe("");
	input("password").value = "new";
	input("password").dispatchEvent(new Event("input", { bubbles: true }));
	await flushPromises();
	expect(document.querySelector('[role="alert"]')).toBeNull();
	await click("关联并登录");
	expect(onComplete).toHaveBeenLastCalledWith({ action: "bind", username: "legacy", password: "new" });
	await dialog.setProps({ error: "该企业账号已关联其他成员" });
	expect(document.querySelector('[role="alert"]')?.textContent?.trim()).toBe("该企业账号已关联其他成员");
	await click("返回");
	expect(document.querySelector('[role="alert"]')).toBeNull();
	expect(document.querySelector("input")).toBeNull();
	await click("×");
	expect(onLogout).toHaveBeenCalledOnce();
});

it("进入处理中不能重复提交、切换关联或取消", async () => {
	let finish: (() => void) | undefined;
	const onComplete = vi.fn(
		() =>
			new Promise<void>((resolve) => {
				finish = resolve;
			}),
	);
	const onLogout = vi.fn();
	mount(OidcOnboardingDialog, {
		props: { pending: false, error: null, onComplete, onLogout },
		attachTo: document.body,
	});
	await flushPromises();
	const enter = document.querySelector<HTMLButtonElement>("button");
	enter?.click();
	enter?.click();
	await flushPromises();
	expect(onComplete).toHaveBeenCalledOnce();
	expect(document.querySelectorAll("button:disabled")).toHaveLength(3);
	finish?.();
	await flushPromises();
	expect(onLogout).not.toHaveBeenCalled();
});

it("旧成员展示名等于占位用户名时，菜单正文、提示和无障碍名称均不泄露占位名", async () => {
	const member = {
		member_id: "member-1",
		display_name: "kc-placeholder",
		username: "kc-placeholder",
		has_password: false,
		oidc_bound: true,
		created_at: "",
		updated_at: "",
		status: "active" as const,
	};
	const menu = mount(MemberAccount, { props: { member, onLogout: vi.fn() } });
	expect(menu.html()).not.toContain("kc-placeholder");
	await menu.setProps({ member: { ...member, has_password: true, username: "chosen", display_name: "Member" } });
	expect(menu.get("[title]").attributes("title")).toBe("chosen");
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
	const label = action === "set" ? "Set username and password" : "Change password";
	await click(label);
	if (action === "set") {
		expect(document.body.textContent).not.toContain("old.name");
		expect(input("username").value).toBe("");
		input("username").value = "edited";
	} else {
		input("current_password").value = "old";
	}
	input("password").value = "Example!4";
	input("confirm_password").value = "Example!5";
	await click(label);
	expect(onUpdate).not.toHaveBeenCalled();
	expect(document.body.textContent).toContain("Passwords do not match");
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
