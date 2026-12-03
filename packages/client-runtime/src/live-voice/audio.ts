/** Resample mono capture data before PCM16 encoding at the provider's requested input rate. */
export function resampleMonoPcm(
  samples: Float32Array,
  sourceRate: number,
  targetRate: number,
): Float32Array {
  if (
    !Number.isFinite(sourceRate) ||
    !Number.isFinite(targetRate) ||
    sourceRate <= 0 ||
    targetRate <= 0
  )
    throw new Error("Audio sample rates must be positive finite numbers");
  if (sourceRate === targetRate) return samples;
  const ratio = sourceRate / targetRate;
  const result = new Float32Array(Math.floor(samples.length / ratio));
  for (let index = 0; index < result.length; index += 1) {
    const start = Math.floor(index * ratio);
    if (ratio < 1) {
      const fraction = index * ratio - start;
      const left = samples[start] ?? 0;
      result[index] =
        left + ((samples[Math.min(start + 1, samples.length - 1)] ?? left) - left) * fraction;
    } else {
      const end = Math.min(samples.length, Math.floor((index + 1) * ratio));
      let total = 0;
      for (let source = start; source < end; source += 1) total += samples[source] ?? 0;
      result[index] = total / Math.max(1, end - start);
    }
  }
  return result;
}

/** Encode mono samples as base64 little-endian PCM16, the Realtime `input_audio_buffer` format. */
export function encodePcm16Base64(samples: Float32Array): string {
  const bytes = new Uint8Array(samples.length * 2);
  const view = new DataView(bytes.buffer);
  for (let index = 0; index < samples.length; index += 1) {
    const sample = Math.max(-1, Math.min(1, samples[index] ?? 0));
    view.setInt16(index * 2, sample < 0 ? sample * 0x8000 : sample * 0x7fff, true);
  }
  let binary = "";
  // Chunked so the spread stays under engine argument limits for long buffers.
  for (let offset = 0; offset < bytes.length; offset += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + 0x8000));
  }
  return globalThis.btoa(binary);
}
