import { useKitLocale } from "@openagentpack/kit-chat-ui";
import english from "./locales/en/workstation.ts";
import chinese from "./locales/zh-CN/workstation.ts";

export function useWorkstationText() {
	const strings: typeof chinese = useKitLocale() === "zh-CN" ? chinese : english;
	return (key: keyof typeof chinese) => strings[key];
}
