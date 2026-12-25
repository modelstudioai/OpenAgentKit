import { describe, expect, it } from "vitest";
import {
	ClarificationArgumentsSchema,
	type ClarificationCall,
	type ClarificationResponse,
	clarificationResult,
} from "./clarifications.ts";

const options = [
	{ id: "a", label: "A" },
	{ id: "b", label: "B" },
];
const call: ClarificationCall = {
	request_event_id: "request",
	call_id: "call",
	questions: [
		{ id: "text", prompt: "Topic?", type: "text" },
		{ id: "one", prompt: "Duration?", type: "single", options },
		{ id: "many", prompt: "Styles?", type: "multiple", options, allowOther: true },
	],
};
const response = (answers: ClarificationResponse["answers"]): ClarificationResponse => ({
	request_event_id: call.request_event_id,
	call_id: call.call_id,
	status: "submitted",
	answers,
});

describe("澄清 Function 的答案校验", () => {
	it("按问题顺序回填部分答案、跳过状态、自填选项和补充说明", () => {
		expect(
			clarificationResult(call, {
				...response([
					{ questionId: "many", optionIds: ["b"], other: "C" },
					{ questionId: "one", optionIds: ["a"] },
				]),
				note: "Note",
			}),
		).toEqual({
			status: "submitted",
			answers: [
				{ questionId: "text", status: "skipped" },
				{ questionId: "one", status: "answered", optionIds: ["a"] },
				{ questionId: "many", status: "answered", optionIds: ["b"], other: "C" },
			],
			note: "Note",
		});
	});

	it.each([
		[{ questionId: "one", optionIds: ["a", "b"] }],
		[{ questionId: "one", other: "C" }],
		[{ questionId: "text", optionIds: ["a"] }],
		[{ questionId: "many", optionIds: ["a", "a"] }],
		[{ questionId: "missing", text: "x" }],
	])("拒绝不属于原问题的答案：%j", (...answers) => {
		expect(clarificationResult(call, response(answers))).toBeUndefined();
	});

	it("拒绝重复题目 ID，异常请求仍能整组跳过", () => {
		expect(
			ClarificationArgumentsSchema.safeParse({ questions: [call.questions?.[0], call.questions?.[0]] }).success,
		).toBe(false);
		expect(clarificationResult({ ...call, questions: null }, { ...response([]), status: "skipped" })).toEqual({
			status: "skipped",
			answers: [],
		});
	});
});
