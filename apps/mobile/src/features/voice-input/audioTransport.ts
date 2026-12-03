import { msg } from "gt-react-native";
import { AppState } from "react-native";
import { activateKeepAwakeAsync, deactivateKeepAwake } from "expo-keep-awake";
import {
  acquireAudioSession,
  activateAudioSession,
  releaseAudioSession,
} from "../../lib/audioSession";
import { AudioContext, AudioManager, AudioRecorder } from "react-native-audio-api";
import { encodePcm16Base64 } from "@t3tools/client-runtime/live-voice";
import type {
  LiveVoiceAudioTransport,
  LiveVoiceAudioFactory,
} from "@t3tools/client-runtime/live-voice";

export async function prepareLiveVoiceAudio(signal: AbortSignal) {
  const permission = await AudioManager.requestRecordingPermissions();
  signal.throwIfAborted();
  if (permission !== "Granted")
    throw new Error(msg("Microphone permission is required for voice mode"));
}

export const createLiveVoiceAudioTransport: LiveVoiceAudioFactory = async (
  onInput,
  config,
  signal,
  onError,
): Promise<LiveVoiceAudioTransport> => {
  signal.throwIfAborted();
  const token = acquireAudioSession("liveVoice");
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
  signal.addEventListener("abort", release, { once: true });
  releases.push(() => signal.removeEventListener("abort", release));
  try {
    releases.push(
      () =>
        void releaseAudioSession(token, () => AudioManager.setAudioSessionActivity(false)).catch(
          () => {},
        ),
    );
    const active = await activateAudioSession(token, {
      activateNative: async () => {
        AudioManager.setSystemOptions({
          ios: {
            category: "playAndRecord",
            mode: "voiceChat",
            options: ["allowBluetoothHFP", "defaultToSpeaker"],
          },
          android: { mode: "inCommunication" },
        });
        await AudioManager.setAudioSessionActivity(true);
      },
    });
    if (!active) throw new Error(msg("Could not start voice mode."));
    signal.throwIfAborted();
    const keepAwakeTag = "live-voice";
    const keepAwake = activateKeepAwakeAsync(keepAwakeTag);
    releases.push(
      () => void keepAwake.then(() => deactivateKeepAwake(keepAwakeTag)).catch(() => {}),
    );
    const appState = AppState.addEventListener("change", (state) => {
      if (state === "background")
        onError(msg("Voice input stopped when the app moved to the background."));
    });
    releases.push(() => appState.remove());
    AudioManager.observeAudioInterruptions(true);
    releases.push(() => AudioManager.observeAudioInterruptions(false));
    const interruptions = AudioManager.addSystemEventListener("interruption", (event) => {
      if (event.type === "began") onError(msg("Voice recording was interrupted."));
    });
    releases.push(() => interruptions.remove());
    const routing = AudioManager.addSystemEventListener("routeChange", (event) => {
      if (event.reason === "NoSuitableRouteForCategory")
        onError(msg("Voice recording was interrupted."));
    });
    releases.push(() => routing.remove());
    const context = new AudioContext({ sampleRate: config.outputSampleRate });
    releases.push(() => void context.close());
    await context.resume();
    signal.throwIfAborted();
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
        if (!muted && !signal.aborted) onInput(encodePcm16Base64(buffer.getChannelData(0)));
      },
    );
    if (callback.status === "error") throw new Error(callback.message);
    const started = await recorder.start();
    signal.throwIfAborted();
    if (started.status === "error") throw new Error(started.message);

    let closed = false;
    let generation = 0;
    let playback = Promise.resolve();
    return {
      setMuted(nextMuted) {
        // iOS recorder.pause() pauses the shared playback engine as well.
        muted = nextMuted;
      },
      play(base64Pcm) {
        const current = generation;
        const next = playback.then(async () => {
          if (closed || current !== generation) return;
          const buffer = await context.decodePCMInBase64(
            base64Pcm,
            config.outputSampleRate,
            config.channels,
            true,
          );
          if (!closed && current === generation) queue.enqueueBuffer(buffer);
        });
        playback = next.catch(() => {});
        return next;
      },
      interrupt() {
        generation++;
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
};
