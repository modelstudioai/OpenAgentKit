import { createContext, createElement, type ReactNode, useContext } from "react";

/** 组件语言集合：zh-CN 是 copy-in 默认，宿主不包裹 Provider 时行为与接入前一致。 */
export type KitLocale = "zh-CN" | "en";

/** 组件词典表：zh-CN 是唯一事实来源，en 键对齐由 pnpm check:i18n 守护。 */
export interface KitStringTable<T extends object> {
	"zh-CN": T;
	en: T;
}

const KitLocaleContext = createContext<KitLocale>("zh-CN");

/** copy-in 宿主设定语言：`<KitLocaleProvider locale="en">`；未包裹时回落 zh-CN，行为与接入前一致。 */
export function KitLocaleProvider({ locale, children }: { locale: KitLocale; children: ReactNode }) {
	return createElement(KitLocaleContext.Provider, { value: locale }, children);
}

export function useKitLocale(): KitLocale {
	return useContext(KitLocaleContext);
}

/** 纯合并：locale 取词典，再让调用方 strings 覆盖生效；无 DOM 可测。 */
export function resolveStrings<T extends object>(
	table: KitStringTable<T>,
	locale: KitLocale,
	overrides?: Partial<T>,
): T {
	const base = locale === "en" ? table.en : table["zh-CN"];
	return overrides ? { ...base, ...overrides } : base;
}

/** 组件内部取当前语言词典（不含调用方覆盖时用这个）。 */
export function useKitStrings<T extends object>(table: KitStringTable<T>): T {
	return resolveStrings(table, useKitLocale());
}

/** 轻量插值：把词典字符串里的 {{name}} 换成值；词典叶子保持字符串，check:i18n 兼容。 */
export function format(template: string, values: Record<string, string | number>): string {
	return template.replace(/\{\{(\w+)\}\}/g, (_match, key: string) => String(values[key] ?? ""));
}

/** 长标识符和路径优先在分隔符后断行。wbr 不改变原文、复制结果和检索，超长输入仍由 CSS 兜底。 */
export function withIdentifierBreaks(text: string) {
	if (!/[_/\\]/.test(text)) return text;
	const parts: ReactNode[] = [];
	let start = 0;
	for (const match of text.matchAll(/[a-zA-Z0-9_/\\.-]{12,}/g)) {
		for (const separator of match[0].matchAll(/[_/\\](?=[a-zA-Z0-9])/g)) {
			if (separator.index === 0) continue;
			if (parts.length >= 128) break;
			const end = match.index + separator.index + 1;
			parts.push(text.slice(start, end), createElement("wbr", { key: end }));
			start = end;
		}
		if (parts.length >= 128) break;
	}
	if (!start) return text;
	parts.push(text.slice(start));
	return parts;
}
