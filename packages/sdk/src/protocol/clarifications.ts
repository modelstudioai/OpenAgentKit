import { z } from "zod";

export const clarificationFunctionName = "kit_ask_user";

const id = z
	.string()
	.max(64)
	.regex(/^[A-Za-z0-9_-]+$/);
const text = z.string().trim().min(1).max(2000);
const option = z.strictObject({ id, label: z.string().trim().min(1).max(200) });
const question = z.strictObject({
	id,
	prompt: z.string().trim().min(1).max(500),
	type: z.enum(["text", "single", "multiple"]),
	options: z.array(option).min(2).max(8).optional(),
	allowOther: z.boolean().optional(),
});
const argumentsSchema = z.strictObject({ questions: z.array(question).min(1).max(6) });

export function clarificationFunction() {
	const { $schema: _, ...parameters } = z.toJSONSchema(argumentsSchema, { target: "draft-7" });
	return {
		type: "function" as const,
		name: clarificationFunctionName,
		description:
			"用户目标或关键约束不明时，用用户的语言一次问清。本机与云端都有可能时，先问读哪份、改哪份，再问改法。选择题用 single 或 multiple，提供带唯一 ID 的 options，可设 allowOther。自由输入用 text，不带 options 或 allowOther。每题 ID 唯一。等待结果。关键位置未回答或被跳过，停止依赖该位置的操作，不猜测、不改用另一端或创建副本，不重复追问。同一任务中“这里”“项目根目录”“同目录”等相对位置沿用已明确的项目。确实有多个合理保存目标时才先问写入位置。",
		parameters,
	};
}

/** 发布和启用本机工具时同时核验说明；旧会话仍可按结构完成待回答的问题。 */
export function isCurrentClarificationFunction(value: unknown) {
	return sameSchema(value, clarificationFunction());
}

export function isClarificationFunction(value: unknown): boolean {
	const expected = clarificationFunction();
	const actual = z
		.object({
			type: z.literal("function"),
			name: z.literal(clarificationFunctionName),
			parameters: z.record(z.string(), z.unknown()),
		})
		.safeParse(value);
	return actual.success && sameSchema(actual.data.parameters, expected.parameters);
}

function sameSchema(actual: unknown, expected: unknown): boolean {
	if (!expected || typeof expected !== "object") return actual === expected;
	if (!actual || typeof actual !== "object" || Array.isArray(actual) !== Array.isArray(expected)) return false;
	return (
		Object.keys(actual).length === Object.keys(expected).length &&
		Object.entries(expected).every(
			([key, value]) => Object.hasOwn(actual, key) && sameSchema((actual as Record<string, unknown>)[key], value),
		)
	);
}

export const ClarificationArgumentsSchema = argumentsSchema.refine(
	({ questions }) =>
		new Set(questions.map((item) => item.id)).size === questions.length &&
		questions.every((item) =>
			item.type === "text"
				? item.options === undefined && item.allowOther === undefined
				: item.options && new Set(item.options.map((choice) => choice.id)).size === item.options.length,
		),
);
export type ClarificationArguments = z.infer<typeof ClarificationArgumentsSchema>;

export const ClarificationCallSchema = z.strictObject({
	request_event_id: z.string().min(1),
	call_id: z.string().min(1),
	session_thread_id: z.string().min(1).optional(),
	// 无法解析的请求仍可整组跳过，从而释放 Provider 待办。
	questions: ClarificationArgumentsSchema.shape.questions.nullable(),
});
export type ClarificationCall = z.infer<typeof ClarificationCallSchema>;

const answer = z.strictObject({
	questionId: id,
	optionIds: z.array(id).min(1).max(8).optional(),
	text: text.optional(),
	other: text.optional(),
});
export type ClarificationAnswer = z.infer<typeof answer>;

export const ClarificationResponseSchema = z.strictObject({
	request_event_id: z.string().min(1),
	call_id: z.string().min(1),
	status: z.enum(["submitted", "skipped"]),
	answers: z.array(answer).max(6),
	note: text.optional(),
});
export type ClarificationResponse = z.infer<typeof ClarificationResponseSchema>;

export const ClarificationStateSchema = z.strictObject({ pending: z.array(ClarificationCallSchema) });

function matchesQuestion(item: z.infer<typeof question>, input: ClarificationAnswer) {
	const { text, optionIds, other } = input;
	if (item.type === "text") return Boolean(text) && !optionIds && !other;
	const ids = optionIds ?? [];
	if (text || (other && !item.allowOther)) return false;
	const count = ids.length + Number(Boolean(other));
	if (!count || (item.type === "single" && count !== 1)) return false;
	return new Set(ids).size === ids.length && ids.every((id) => item.options?.some((choice) => choice.id === id));
}

export function clarificationResult(call: ClarificationCall, response: ClarificationResponse) {
	const { status, answers, note } = response;
	const questions = call.questions ?? [];
	const hasContent = answers.length > 0 || Boolean(note);
	if (status === "skipped") {
		if (hasContent) return;
		return { status, answers: questions.map(({ id }) => ({ questionId: id, status: "skipped" as const })) };
	}
	if (!call.questions || !hasContent) return;
	const answersById = new Map(answers.map((item) => [item.questionId, item]));
	if (answersById.size !== answers.length) return;
	const result = [];
	for (const question of questions) {
		const input = answersById.get(question.id);
		if (!input) {
			result.push({ questionId: question.id, status: "skipped" as const });
			continue;
		}
		if (!matchesQuestion(question, input)) return;
		answersById.delete(question.id);
		result.push({ ...input, status: "answered" as const });
	}
	if (answersById.size) return;
	return { status, answers: result, ...(note ? { note } : {}) };
}

const submittedResult = z.strictObject({
	status: z.literal("submitted"),
	answers: z
		.array(
			z.discriminatedUnion("status", [
				answer.extend({ status: z.literal("answered") }),
				z.strictObject({ questionId: id, status: z.literal("skipped") }),
			]),
		)
		.max(6),
	note: text.optional(),
});

function readJson(value: unknown): unknown {
	if (typeof value !== "string") return value;
	try {
		return JSON.parse(value);
	} catch {
		return undefined;
	}
}

/** 校验所有原题与回填一一匹配。回答完整也不代表用户批准写入。 */
export function hasCompleteClarification(input: unknown, output: unknown) {
	const request = ClarificationArgumentsSchema.safeParse(readJson(input)).data;
	const result = submittedResult.safeParse(readJson(output)).data;
	if (!request || !result || request.questions.length !== result.answers.length) return false;
	const answers = new Map(result.answers.map((item) => [item.questionId, item]));
	return request.questions.every((question) => {
		const item = answers.get(question.id);
		return item?.status === "answered" && matchesQuestion(question, item);
	});
}

/** 用原题目将已回填的选项 ID 还原成标签，供聊天正文展示。 */
export function readClarificationReply(input: unknown, output: unknown) {
	const result = submittedResult.safeParse(readJson(output)).data;
	if (!result) return;

	const request = ClarificationArgumentsSchema.safeParse(readJson(input)).data;
	const answers = new Map(result.answers.map((item) => [item.questionId, item]));
	const rows = [];
	for (const question of request?.questions ?? []) {
		const item = answers.get(question.id);
		if (item?.status !== "answered" || !matchesQuestion(question, item)) continue;
		const labels = question.options?.filter(({ id }) => item.optionIds?.includes(id)).map(({ label }) => label) ?? [];
		rows.push({
			id: question.id,
			prompt: question.prompt,
			values: item.text ? [item.text] : [...labels, ...(item.other ? [item.other] : [])],
		});
	}
	if (rows.length || result.note) return { rows, note: result.note };
}
