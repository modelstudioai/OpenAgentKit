import type { CookieMemberAuthView } from "@openagentkit/sdk/protocol";
import { expect } from "vitest";

const sessions = new Map<string, Record<string, string>>();
export const loginHeaders = { origin: "http://localhost:5173", "x-kit-session": "cookie" };
export function testHeaders(value?: string): Record<string, string> {
	if (!value) return loginHeaders;
	return sessions.get(value) ?? { authorization: `Bearer ${value}` };
}
export async function readLogin(response: Response) {
	expect(response.status, await response.clone().text()).toBe(200);
	const data = ((await response.json()) as { data: CookieMemberAuthView }).data;
	expect(data).not.toHaveProperty("access_token");
	const cookie = response.headers.get("set-cookie")?.split(";")[0];
	if (!cookie || !data.session_id) throw Error("missing session cookie");
	const credential = cookie.slice(cookie.indexOf("=") + 1);
	sessions.set(credential, { ...loginHeaders, cookie, "x-kit-session-id": data.session_id });
	return { ...data, credential };
}
