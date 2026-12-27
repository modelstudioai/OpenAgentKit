// AudioWorklet 的上下文固定为 16 kHz。每 100ms 交付一个单声道 PCM16 块。
class KitMicrophone extends AudioWorkletProcessor {
	buffer = new Int16Array(1600);
	offset = 0;
	process(inputs) {
		const samples = inputs[0]?.[0];
		if (samples)
			for (const x of samples) {
				this.buffer[this.offset++] = Math.round(Math.max(-1, Math.min(1, x)) * 32767);
				if (this.offset === this.buffer.length) {
					this.port.postMessage(this.buffer);
					this.offset = 0;
				}
			}
		return true;
	}
}
registerProcessor("kit-microphone", KitMicrophone);
