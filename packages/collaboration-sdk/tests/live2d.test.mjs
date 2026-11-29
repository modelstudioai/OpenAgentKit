import assert from "node:assert/strict";
import test from "node:test";
import { finalReply } from "../demo/live2d/reply.mjs";
import { createTts } from "../demo/live2d/tts.mjs";

test("Live2D 只播报当前轮已完成的最终回复", () => {
	const old = {
		id: "old",
		turn_id: "one",
		type: "message",
		role: "assistant",
		phase: "final_answer",
		status: "completed",
		content: [{ text: "上一轮" }],
	};
	const user = { id: "new-user", turn_id: "two", type: "message", role: "user" };
	const answer = { ...old, id: "new-answer", turn_id: "two", content: [{ text: "可以慢慢说。" }] };
	const progress = { ...answer, phase: "commentary" };
	const before = new Set(["old"]);
	function snapshot(status, ...items) {
		return { session: { status }, items };
	}
	assert.equal(finalReply(snapshot("idle", old, user, progress), before), undefined);
	assert.equal(finalReply(snapshot("idle", old, user), before), undefined);
	assert.equal(finalReply(snapshot("running", old, user, answer), before), undefined);
	assert.equal(finalReply(snapshot("idle", old, user, answer), new Set(["old", "new-user", "new-answer"])), undefined);
	assert.deepEqual(finalReply(snapshot("idle", old, user, answer), before), { id: "new-answer", text: "可以慢慢说。" });
});

test("Live2D TTS 通过 HTTPS 获取 WAV，并隔离百炼认证头", async () => {
	const wave = Buffer.from("RIFF1234WAVE");
	const calls = [];
	const makeTts = (link) =>
		createTts({
			baseUrl: "https://workspace.example/compatible-mode/v1",
			apiKey: "fixture-key",
			model: "fixture-model",
			voice: "fixture-voice",
			fetchImpl: async (url, options) => {
				calls.push({ url, options });
				if (options.method === "POST") {
					return Response.json({ output: { audio: { url: link } } });
				}
				return new Response(wave);
			},
		});
	const signal = new AbortController().signal;
	const synthesize = makeTts("http://dashscope-result-bj.oss-cn-beijing.aliyuncs.com/reply.wav");
	assert.deepEqual(await synthesize("你好", signal), wave);
	assert.equal(calls[0].url.pathname, "/api/v1/services/audio/tts/SpeechSynthesizer");
	assert.equal(calls[0].options.headers.Authorization, "Bearer fixture-key");
	assert.deepEqual(JSON.parse(calls[0].options.body).input, {
		text: "你好",
		voice: "fixture-voice",
		format: "wav",
		sample_rate: 24000,
	});
	assert.equal(calls[1].url.protocol, "https:");
	assert.equal(calls[1].options.headers, undefined);
	assert.equal(calls[1].options.redirect, "error");
	await assert.rejects(makeTts("https://example.com/reply.wav")("你好", signal), /Invalid TTS audio URL/);
	assert.equal(calls.length, 3);
});
