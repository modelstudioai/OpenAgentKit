import { Badge, Button, ButtonGroup, Card, Input, Textarea } from "@openagentpack/kit-chat-ui";
import { useState } from "react";

// 编辑区只持有草稿，交给宿主处理引导或排队。
export function ComposerControls({ onSend }: { onSend: (text: string, mode: "steer" | "next_turn") => void }) {
	const [text, setText] = useState("");
	const [name, setName] = useState("");
	return (
		<Card className="grid gap-2 p-3">
			<Badge variant="secondary">编辑任务</Badge>
			<Input aria-label="任务名称" value={name} onChange={(event) => setName(event.target.value)} />
			<Textarea aria-label="补充要求" value={text} onChange={(event) => setText(event.target.value)} />
			<ButtonGroup aria-label="发送方式">
				<Button variant="outline" disabled={!text.trim()} onClick={() => onSend([name, text].join("\n"), "steer")}>
					引导
				</Button>
				<Button variant="outline" disabled={!text.trim()} onClick={() => onSend([name, text].join("\n"), "next_turn")}>
					排队
				</Button>
			</ButtonGroup>
		</Card>
	);
}
