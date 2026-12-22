import { expect, it } from "vitest";
import { ProviderRegistry } from "../src/service/shared/auth-sources.ts";

it("独立提供方并列注册，禁止覆盖及跨实例共享", () => {
	class Local {
		verify() {
			return true;
		}
	}
	class Extension {
		verify() {
			return false;
		}
	}
	const registry = new ProviderRegistry();
	registry.register(Local, new Local());
	registry.register(Extension, new Extension());
	expect(registry.get(Local)?.verify()).toBe(true);
	expect(registry.get(Extension)?.verify()).toBe(false);
	expect(() => registry.register(Local, new Local())).toThrow();
	expect(() => new ProviderRegistry().register(Local, new Extension())).toThrow();
	expect(new ProviderRegistry().get(Extension)).toBeUndefined();
});
