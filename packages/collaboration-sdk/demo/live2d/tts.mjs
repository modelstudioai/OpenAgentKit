export const maxSpeechLength = 1000;
const maxAudioBytes = 8 * 1024 * 1024;

function audioDownloadUrl(value) {
	const url = new URL(value);
	const officialBucket = /^dashscope-result(?:-[a-z0-9-]+)?\.oss-[a-z0-9-]+\.aliyuncs\.com$/.test(url.hostname);
	if (!officialBucket || !["http:", "https:"].includes(url.protocol) || url.port || url.username || url.password) {
		throw new Error("Invalid TTS audio URL");
	}
	url.protocol = "https:";
	return url;
}

async function readWave(response) {
	if (!response.ok || !response.body) throw new Error("Audio download failed");
	const chunks = [];
	let size = 0;
	for await (const chunk of response.body) {
		size += chunk.byteLength;
		if (size > maxAudioBytes) throw new Error("Audio exceeds limit");
		chunks.push(chunk);
	}
	const audio = Buffer.concat(chunks, size);
	if (audio.toString("ascii", 0, 4) !== "RIFF" || audio.toString("ascii", 8, 12) !== "WAVE") {
		throw new Error("Expected WAV audio");
	}
	return audio;
}

export function createTts({ baseUrl, apiKey, model, voice, fetchImpl = fetch }) {
	const url = new URL(baseUrl);
	if (url.protocol !== "https:" || url.username || url.password || !apiKey)
		throw new Error("Invalid TTS configuration");
	const endpoint = new URL("/api/v1/services/audio/tts/SpeechSynthesizer", url);
	return async function synthesize(text, signal) {
		const response = await fetchImpl(endpoint, {
			method: "POST",
			headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
			body: JSON.stringify({ model, input: { text, voice, format: "wav", sample_rate: 24000 } }),
			redirect: "error",
			signal: AbortSignal.any([signal, AbortSignal.timeout(30_000)]),
		});
		if (!response.ok) {
			await response.body?.cancel();
			throw new Error(`TTS returned HTTP ${response.status}`);
		}
		const value = await response.json();
		const audio = await fetchImpl(audioDownloadUrl(value.output?.audio?.url), {
			redirect: "error",
			signal: AbortSignal.any([signal, AbortSignal.timeout(15_000)]),
		});
		return readWave(audio);
	};
}
