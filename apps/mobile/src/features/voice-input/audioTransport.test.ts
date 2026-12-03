import { beforeEach, expect, it, vi } from "vite-plus/test";

const audio = vi.hoisted(() => ({
  input: null as
    | null
    | ((event: { buffer: { getChannelData(channel: number): Float32Array } }) => void),
  engineRunning: true,
  enqueue: vi.fn(),
  pause: vi.fn(),
  resume: vi.fn(),
  clear: vi.fn(),
  stop: vi.fn(),
  queueStop: vi.fn(),
  closeContext: vi.fn(),
  sessionActivity: vi.fn(async (_active: boolean) => {}),
  startResult: { status: "success" } as
    | { status: "success" }
    | { status: "error"; message: string },
}));
vi.mock("react-native-audio-api", () => ({
  AudioManager: {
    requestRecordingPermissions: async () => "Granted",
    setSystemOptions: vi.fn(),
    setAudioSessionActivity: audio.sessionActivity,
  },
  AudioContext: class {
    async resume() {
      audio.engineRunning = true;
    }
    createBufferQueueSource() {
      return {
        connect() {},
        start() {},
        enqueueBuffer: audio.enqueue,
        clearBuffers: audio.clear,
        stop: audio.queueStop,
      };
    }
    async decodePCMInBase64() {
      return {};
    }
    close = audio.closeContext;
  },
  AudioRecorder: class {
    onAudioReady(_config: unknown, callback: NonNullable<typeof audio.input>) {
      audio.input = callback;
      return { status: "success" };
    }
    async start() {
      audio.engineRunning = audio.startResult.status === "success";
      return audio.startResult;
    }
    pause = async () => {
      audio.pause();
      audio.engineRunning = false;
    };
    resume = async () => {
      audio.resume();
      audio.engineRunning = true;
    };
    clearOnAudioReady() {
      audio.input = null;
    }
    stop = audio.stop;
  },
}));
import { createLiveVoiceAudioTransport } from "./audioTransport";

const config = {
  encoding: "pcm16le",
  channels: 1,
  inputSampleRate: 16_000,
  outputSampleRate: 24_000,
} as const;

beforeEach(() => {
  vi.clearAllMocks();
  audio.startResult = { status: "success" };
});

it("mutes microphone transmission while playback keeps running, and resumes capture without restarting the engine", async () => {
  const input = vi.fn();
  const transport = await createLiveVoiceAudioTransport(input, config);
  const buffer = { getChannelData: () => new Float32Array([0.5, -0.5]) };
  try {
    audio.input?.({ buffer });
    expect(input).toHaveBeenCalledTimes(1);
    await transport.setMuted(true);
    audio.input?.({ buffer });
    expect(input).toHaveBeenCalledTimes(1);
    expect(audio.engineRunning).toBe(true);
    expect(audio.pause).not.toHaveBeenCalled();
    await transport.play("AAAA");
    expect(audio.enqueue).toHaveBeenCalledTimes(1);
    await transport.setMuted(false);
    audio.input?.({ buffer });
    expect(input).toHaveBeenCalledTimes(2);
    expect(audio.resume).not.toHaveBeenCalled();
  } finally {
    transport.close();
  }
});

it("releases the audio session, context, queue and recorder when the recorder fails to start", async () => {
  audio.startResult = { status: "error", message: "Recorder unavailable" };
  await expect(createLiveVoiceAudioTransport(vi.fn(), config)).rejects.toThrow(
    "Recorder unavailable",
  );
  expect(audio.input).toBeNull();
  expect(audio.stop).toHaveBeenCalledTimes(1);
  expect(audio.queueStop).toHaveBeenCalledTimes(1);
  expect(audio.closeContext).toHaveBeenCalledTimes(1);
  expect(audio.sessionActivity.mock.calls).toEqual([[true], [false]]);
});

it("releases each native resource once when closed", async () => {
  const transport = await createLiveVoiceAudioTransport(vi.fn(), config);
  transport.close();
  transport.close();
  expect(audio.stop).toHaveBeenCalledTimes(1);
  expect(audio.queueStop).toHaveBeenCalledTimes(1);
  expect(audio.closeContext).toHaveBeenCalledTimes(1);
  expect(audio.sessionActivity.mock.calls).toEqual([[true], [false]]);
});
