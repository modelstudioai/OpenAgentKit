export function createSpeechPlayer(onState) {
	const audio = new Audio();
	let context;
	let analyser;
	let waveform;
	let request;
	let objectUrl;
	let cachedId;
	let mouth = 0;

	function stop() {
		request?.abort();
		request = undefined;
		audio.pause();
		mouth = 0;
	}

	audio.addEventListener("ended", () => {
		mouth = 0;
		onState("ready");
	});

	function clearAudio() {
		if (objectUrl) URL.revokeObjectURL(objectUrl);
		audio.removeAttribute("src");
		audio.load();
		objectUrl = undefined;
		cachedId = undefined;
	}

	async function prepareAudio(id, text, signal) {
		onState("loading");
		const response = await fetch("/live2d/tts", {
			method: "POST",
			body: JSON.stringify({ text }),
			headers: { "Content-Type": "application/json" },
			signal,
		});
		if (!response.ok || !response.headers.get("Content-Type")?.startsWith("audio/wav")) {
			throw new Error("语音合成暂时不可用");
		}
		const blob = await response.blob();
		signal.throwIfAborted();
		if (objectUrl) URL.revokeObjectURL(objectUrl);
		objectUrl = URL.createObjectURL(blob);
		audio.src = objectUrl;
		cachedId = id;
	}

	return {
		async enable() {
			if (!context) {
				context = new AudioContext();
				analyser = context.createAnalyser();
				analyser.fftSize = 512;
				waveform = new Float32Array(analyser.fftSize);
				context.createMediaElementSource(audio).connect(analyser).connect(context.destination);
			}
			await context.resume();
			onState("ready");
		},
		async play({ id, text }) {
			if (!context) return;
			stop();
			const controller = new AbortController();
			request = controller;
			try {
				if (cachedId !== id) await prepareAudio(id, text, controller.signal);
				audio.currentTime = 0;
				await audio.play();
				if (!controller.signal.aborted) onState("playing");
			} catch {
				if (!controller.signal.aborted) {
					clearAudio();
					onState("error");
				}
			}
		},
		async togglePause() {
			if (!audio.paused) {
				audio.pause();
				mouth = 0;
				onState("paused");
				return;
			}
			const active = request;
			try {
				await audio.play();
				if (request === active) onState("playing");
			} catch {
				if (request === active) onState("error");
			}
		},
		stop() {
			stop();
			onState(context ? "ready" : "off");
		},
		readMouth() {
			if (!analyser || audio.paused || audio.ended || audio.readyState < HTMLMediaElement.HAVE_CURRENT_DATA) return 0;
			analyser.getFloatTimeDomainData(waveform);
			let energy = 0;
			for (const sample of waveform) energy += sample * sample;
			const target = Math.min(1, Math.max(0, Math.sqrt(energy / waveform.length) * 4 - 0.04));
			mouth += (target - mouth) * 0.35;
			return mouth;
		},
		dispose() {
			stop();
			clearAudio();
			void context?.close().catch(() => {});
		},
	};
}
