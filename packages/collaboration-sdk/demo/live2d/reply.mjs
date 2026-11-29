export function finalReply(view, before) {
	if (view?.session.status !== "idle") return undefined;
	const input = view.items.findLast((entry) => entry.type === "message" && entry.role === "user");
	if (!input?.turn_id || before?.has(input.id)) return undefined;
	const item = view.items.findLast(
		(entry) =>
			entry.type === "message" &&
			entry.role === "assistant" &&
			entry.phase === "final_answer" &&
			entry.status === "completed" &&
			entry.turn_id === input.turn_id,
	);
	if (typeof item?.id !== "string" || before?.has(item.id)) return undefined;
	const text = (item.content ?? [])
		.map((part) => part.text ?? "")
		.join("\n")
		.trim();
	return text ? { id: item.id, text } : undefined;
}
