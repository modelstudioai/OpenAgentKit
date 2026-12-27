import { afterEach, expect, it, vi } from "vitest";
import { processPreference } from "./process-display.ts";

afterEach(() => {
	vi.unstubAllGlobals();
});

it("执行过程偏好按服务与成员隔离，损坏或无法读取时保留详细模式", () => {
	const data = new Map<string, string>();
	vi.stubGlobal("localStorage", {
		getItem: (key: string) => data.get(key),
		setItem: (key: string, value: string) => data.set(key, value),
	});
	const preference = processPreference("https://example.org/a", "alice");
	preference.write("compact");
	expect(processPreference("https://example.org/a", "alice").read()).toBe("compact");
	expect(processPreference("https://example.org/b", "alice").read()).toBe("detailed");
	expect(processPreference("https://example.org/a", "bob").read()).toBe("detailed");
	for (const key of data.keys()) data.set(key, "invalid");
	expect(preference.read()).toBe("detailed");
	vi.stubGlobal("localStorage", undefined);
	expect(() => preference.write("compact")).not.toThrow();
	expect(preference.read()).toBe("detailed");
});
