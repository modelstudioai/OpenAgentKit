import { ModelSelector } from "@openagentpack/kit-chat-ui";
import { useState } from "react";

// 受控选择：value 在智能模式与推荐模型里查同一个 id；不传 modes/models 时用内置 MA 目录，
// 文案随 KitLocaleProvider 切换，触发器回显选中项的品牌 mark。
export function ModelSelection({ auto }: { auto: boolean }) {
	const [model, setModel] = useState(auto ? "auto" : "qwen3.8-max");
	return <ModelSelector value={model} onChange={setModel} />;
}
