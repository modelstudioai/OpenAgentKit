// AudioWorklet 的上下文固定为 16 kHz。每 100ms 交付一个单声道 PCM16 块。
class KitMicrophone extends AudioWorkletProcessor {
	buffer = new Int16Array(1600);
	offset = 0;
	constructor() {
		super();
		this.port.onmessage = ({ data }) => {
			this.context = data;
		};
	}
	process(inputs) {
		const samples = inputs[0]?.[0];
		if (samples)
			for (const x of samples) {
				// 主线程可能积压消息，取首个样本的代次。跨接管边界的块不能归给新任务。
				if (!this.offset) this.origin = this.context;
				this.buffer[this.offset++] = Math.round(Math.max(-1, Math.min(1, x)) * 32767);
				if (this.offset === this.buffer.length) {
					this.port.postMessage({ pcm: this.buffer, context: this.origin });
					this.offset = 0;
				}
			}
		return true;
	}
}
registerProcessor("kit-microphone", KitMicrophone);
