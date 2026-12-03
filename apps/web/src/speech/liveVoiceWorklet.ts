declare const sampleRate: number;
declare class AudioWorkletProcessor {
  readonly port: MessagePort;
}
declare function registerProcessor(name: string, processor: typeof AudioWorkletProcessor): void;

class LiveVoiceProcessor extends AudioWorkletProcessor {
  private chunk = new Float32Array(Math.round(sampleRate / 50));
  private length = 0;

  process(inputs: Float32Array[][]) {
    const mono = inputs[0]?.[0];
    if (!mono) return true;
    for (const sample of mono) {
      this.chunk[this.length++] = sample;
      if (this.length === this.chunk.length) {
        this.port.postMessage(this.chunk, [this.chunk.buffer]);
        this.chunk = new Float32Array(Math.round(sampleRate / 50));
        this.length = 0;
      }
    }
    return true;
  }
}

registerProcessor("t3-live-voice", LiveVoiceProcessor);
