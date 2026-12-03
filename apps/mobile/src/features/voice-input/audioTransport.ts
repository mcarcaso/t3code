import { msg } from "gt-react-native";
import { AudioContext, AudioManager, AudioRecorder } from "react-native-audio-api";
import { encodePcm16Base64 } from "@t3tools/client-runtime/live-voice";
import type {
  LiveVoiceAudioTransport,
  LiveVoiceAudioConfig,
} from "@t3tools/client-runtime/live-voice";

export async function createLiveVoiceAudioTransport(
  onInput: (base64Pcm: string) => void,
  config: LiveVoiceAudioConfig,
): Promise<LiveVoiceAudioTransport> {
  const permission = await AudioManager.requestRecordingPermissions();
  if (permission !== "Granted")
    throw new Error(msg("Microphone permission is required for voice mode"));
  AudioManager.setSystemOptions({
    ios: {
      category: "playAndRecord",
      mode: "voiceChat",
      options: ["allowBluetoothHFP", "defaultToSpeaker"],
    },
  });
  const releases: Array<() => void> = [];
  const release = () => {
    for (const step of releases.splice(0).reverse()) {
      try {
        step();
      } catch {
        // Keep releasing the remaining native resources.
      }
    }
  };
  try {
    await AudioManager.setAudioSessionActivity(true);
    releases.push(() => void AudioManager.setAudioSessionActivity(false));
    const context = new AudioContext({ sampleRate: config.outputSampleRate });
    releases.push(() => void context.close());
    await context.resume();
    const queue = context.createBufferQueueSource();
    queue.connect(context.destination);
    queue.start();
    releases.push(() => queue.stop());

    const recorder = new AudioRecorder({
      iosVoiceProcessing: true,
      androidInputPreset: "voiceCommunication",
    });
    releases.push(() => {
      recorder.clearOnAudioReady();
      void recorder.stop();
    });
    let muted = false;
    const callback = recorder.onAudioReady(
      {
        sampleRate: config.inputSampleRate,
        bufferLength: Math.round(config.inputSampleRate / 10),
        channelCount: config.channels,
      },
      ({ buffer }) => {
        if (!muted) onInput(encodePcm16Base64(buffer.getChannelData(0)));
      },
    );
    if (callback.status === "error") throw new Error(callback.message);
    const started = await recorder.start();
    if (started.status === "error") throw new Error(started.message);

    let closed = false;
    return {
      setMuted(nextMuted) {
        // iOS recorder.pause() pauses the shared playback engine as well.
        muted = nextMuted;
      },
      async play(base64Pcm) {
        if (closed) return;
        const buffer = await context.decodePCMInBase64(
          base64Pcm,
          config.outputSampleRate,
          config.channels,
          true,
        );
        if (!closed) queue.enqueueBuffer(buffer);
      },
      interrupt() {
        queue.clearBuffers();
      },
      close() {
        if (closed) return;
        closed = true;
        release();
      },
    };
  } catch (error) {
    release();
    throw error;
  }
}
