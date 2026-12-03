import { msg } from "gt-react";
import { encodePcm16Base64, resampleMonoPcm } from "@t3tools/client-runtime/live-voice";
import type {
  LiveVoiceAudioTransport,
  LiveVoiceAudioConfig,
} from "@t3tools/client-runtime/live-voice";
import {
  chooseRecordingMicrophone,
  listBrowserMicrophones,
  updateMicrophoneOrder,
  type BrowserMicrophone,
} from "./browserMicrophones";
import { isSystemDefaultDeviceId, preferMicrophone } from "./microphoneOrder";
import { requestMicrophone } from "./requestMicrophone";

/** The live call's devices; an empty id means System default. */
export interface LiveVoiceDevices {
  readonly microphones: ReadonlyArray<BrowserMicrophone>;
  readonly microphoneId: string;
  /** Empty where the browser cannot choose an output, such as Safari and Firefox. */
  readonly speakers: ReadonlyArray<BrowserMicrophone>;
  readonly speakerId: string;
}

let devices: LiveVoiceDevices | null = null;
let switcher: {
  readonly microphone: (deviceId: string) => Promise<void>;
  readonly speaker: (deviceId: string) => Promise<void>;
} | null = null;
const deviceListeners = new Set<() => void>();
const publishDevices = (next: LiveVoiceDevices | null) => {
  devices = next;
  for (const listener of deviceListeners) listener();
};

/** Devices for the call in progress, so its controls can switch them; null with no call. */
export const liveVoiceDevices = {
  subscribe(listener: () => void) {
    deviceListeners.add(listener);
    return () => {
      deviceListeners.delete(listener);
    };
  },
  snapshot: () => devices,
  selectMicrophone: (deviceId: string) => switcher?.microphone(deviceId) ?? Promise.resolve(),
  selectSpeaker: (deviceId: string) => switcher?.speaker(deviceId) ?? Promise.resolve(),
};

// Speakers play the assistant back into the microphone; a call needs the browser's echo canceller.
const CALL_AUDIO: MediaTrackConstraints = {
  echoCancellation: true,
  noiseSuppression: true,
  autoGainControl: true,
};

type SinkAudioContext = AudioContext & { setSinkId(sinkId: string): Promise<void> };
const canChooseSpeaker = (context: AudioContext): context is SinkAudioContext =>
  "setSinkId" in context;

/** Named devices only; System default is offered separately and aliases repeat a named one. */
const namedDevices = (list: ReadonlyArray<BrowserMicrophone>) =>
  list.filter((device) => !isSystemDefaultDeviceId(device.deviceId));

async function listSpeakers(): Promise<BrowserMicrophone[]> {
  const all = await navigator.mediaDevices.enumerateDevices();
  return all
    .filter((device) => device.kind === "audiooutput")
    .map(({ deviceId, label }) => ({ deviceId, label }));
}

function decodePcm16(base64: string): Float32Array {
  const binary = globalThis.atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
  const view = new DataView(bytes.buffer);
  const samples = new Float32Array(Math.floor(bytes.length / 2));
  for (let index = 0; index < samples.length; index += 1) {
    const value = view.getInt16(index * 2, true);
    samples[index] = value / (value < 0 ? 0x8000 : 0x7fff);
  }
  return samples;
}

export async function createLiveVoiceAudioTransport(
  onInput: (base64Pcm: string) => void,
  config: LiveVoiceAudioConfig,
): Promise<LiveVoiceAudioTransport> {
  if (!navigator.mediaDevices?.getUserMedia)
    throw new Error(msg("Microphone access is unavailable"));
  const releases: Array<() => void> = [];
  const release = () => {
    for (const step of releases.splice(0).reverse()) {
      try {
        step();
      } catch {
        // Keep releasing the remaining audio resources.
      }
    }
  };
  try {
    // The microphone the user prefers in Voice settings, the same one dictation uses.
    let microphoneId = await chooseRecordingMicrophone();
    let stream = await requestMicrophone(microphoneId, undefined, CALL_AUDIO);
    releases.push(() => stream.getTracks().forEach((track) => track.stop()));
    // The device's own rate: Firefox cannot connect a microphone to a context at another rate.
    const context = new AudioContext();
    releases.push(() => void context.close());
    await context.resume();
    let source = context.createMediaStreamSource(stream);
    releases.push(() => source.disconnect());
    const processor = context.createScriptProcessor(4_096, 1, 1);
    releases.push(() => processor.disconnect());
    const silent = context.createGain();
    releases.push(() => silent.disconnect());
    silent.gain.value = 0;
    source.connect(processor);
    processor.connect(silent);
    silent.connect(context.destination);
    processor.onaudioprocess = (event) => {
      const samples = event.inputBuffer.getChannelData(0);
      onInput(
        encodePcm16Base64(resampleMonoPcm(samples, context.sampleRate, config.inputSampleRate)),
      );
    };

    let nextPlaybackTime = 0;
    let closed = false;
    let muted = false;
    let speakerId = "";
    const refreshDevices = async () => {
      const [microphones, speakers] = await Promise.all([
        listBrowserMicrophones().catch(() => []),
        canChooseSpeaker(context) ? listSpeakers().catch(() => []) : [],
      ]);
      if (closed) return;
      publishDevices({
        microphones: namedDevices(microphones),
        microphoneId,
        speakers: namedDevices(speakers),
        speakerId,
      });
    };
    const onDeviceChange = () => void refreshDevices();
    navigator.mediaDevices.addEventListener("devicechange", onDeviceChange);
    releases.push(() => {
      navigator.mediaDevices.removeEventListener("devicechange", onDeviceChange);
      switcher = null;
      publishDevices(null);
    });
    switcher = {
      async microphone(deviceId) {
        const id = isSystemDefaultDeviceId(deviceId) ? "" : deviceId;
        const next = await requestMicrophone(id, undefined, CALL_AUDIO);
        if (closed) {
          next.getTracks().forEach((track) => track.stop());
          return;
        }
        next.getAudioTracks().forEach((track) => {
          track.enabled = !muted;
        });
        const nextSource = context.createMediaStreamSource(next);
        nextSource.connect(processor);
        source.disconnect();
        stream.getTracks().forEach((track) => track.stop());
        stream = next;
        source = nextSource;
        microphoneId = id;
        const label = devices?.microphones.find((device) => device.deviceId === id)?.label ?? "";
        updateMicrophoneOrder((order) =>
          preferMicrophone(
            order,
            id ? { kind: "device", deviceId: id, label } : { kind: "default" },
          ),
        );
        await refreshDevices();
      },
      async speaker(deviceId) {
        if (!canChooseSpeaker(context)) return;
        await context.setSinkId(deviceId);
        speakerId = deviceId;
        await refreshDevices();
      },
    };
    await refreshDevices();
    const playing = new Set<AudioBufferSourceNode>();
    const interrupt = () => {
      for (const player of playing) {
        try {
          player.stop();
        } catch {
          // The source may already have ended.
        }
      }
      playing.clear();
      nextPlaybackTime = context.currentTime;
    };
    return {
      setMuted(next) {
        muted = next;
        stream.getAudioTracks().forEach((track) => {
          track.enabled = !next;
        });
      },
      async play(base64Pcm) {
        if (closed) return;
        const samples = decodePcm16(base64Pcm);
        const buffer = context.createBuffer(1, samples.length, config.outputSampleRate);
        buffer.copyToChannel(new Float32Array(samples), 0);
        const player = context.createBufferSource();
        player.buffer = buffer;
        player.connect(context.destination);
        playing.add(player);
        player.onended = () => playing.delete(player);
        nextPlaybackTime = Math.max(context.currentTime, nextPlaybackTime);
        player.start(nextPlaybackTime);
        nextPlaybackTime += buffer.duration;
      },
      interrupt,
      close() {
        if (closed) return;
        closed = true;
        interrupt();
        release();
      },
    };
  } catch (error) {
    release();
    throw error;
  }
}
