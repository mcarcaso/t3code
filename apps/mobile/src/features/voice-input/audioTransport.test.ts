import { beforeEach, expect, it, vi } from "vite-plus/test";

const audio = vi.hoisted(() => ({
  input: null as
    | null
    | ((event: { buffer: { getChannelData(channel: number): Float32Array } }) => void),
  engineRunning: true,
  enqueue: vi.fn(),
  decode: vi.fn(async (_base64: string) => ({})),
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
    observeAudioInterruptions: vi.fn(),
    addSystemEventListener: () => ({ remove: vi.fn() }),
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
    decodePCMInBase64 = audio.decode;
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
vi.mock("expo-audio", () => ({
  AudioModule: {},
  setAudioModeAsync: vi.fn(),
  setIsAudioActiveAsync: vi.fn(),
}));
vi.mock("expo-keep-awake", () => ({
  activateKeepAwakeAsync: vi.fn(async () => {}),
  deactivateKeepAwake: vi.fn(),
}));
vi.mock("react-native", () => ({
  AppState: { addEventListener: () => ({ remove: vi.fn() }) },
}));
import { createLiveVoiceAudioTransport } from "./audioTransport";

const config = {
  encoding: "pcm16le",
  channels: 1,
  inputSampleRate: 16_000,
  outputSampleRate: 24_000,
} as const;

const createTransport = (input = vi.fn()) =>
  createLiveVoiceAudioTransport(input, config, new AbortController().signal, vi.fn());

beforeEach(() => {
  vi.clearAllMocks();
  audio.startResult = { status: "success" };
});

it("mutes microphone transmission while playback keeps running, and resumes capture without restarting the engine", async () => {
  const input = vi.fn();
  const transport = await createTransport(input);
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
  await expect(createTransport()).rejects.toThrow("Recorder unavailable");
  expect(audio.input).toBeNull();
  expect(audio.stop).toHaveBeenCalledTimes(1);
  expect(audio.queueStop).toHaveBeenCalledTimes(1);
  expect(audio.closeContext).toHaveBeenCalledTimes(1);
  await vi.waitFor(() => expect(audio.sessionActivity.mock.calls).toEqual([[true], [false]]));
});

it("releases each native resource once when closed", async () => {
  const transport = await createTransport();
  transport.close();
  transport.close();
  expect(audio.stop).toHaveBeenCalledTimes(1);
  expect(audio.queueStop).toHaveBeenCalledTimes(1);
  expect(audio.closeContext).toHaveBeenCalledTimes(1);
  await vi.waitFor(() => expect(audio.sessionActivity.mock.calls).toEqual([[true], [false]]));
});

it("keeps late decoded audio from re-entering an interrupted playback queue", async () => {
  const first = Promise.withResolvers<object>();
  audio.decode.mockReturnValueOnce(first.promise);
  const transport = await createTransport();
  const played = transport.play("first");
  await vi.waitFor(() => expect(audio.decode).toHaveBeenCalledWith("first", 24000, 1, true));
  transport.interrupt();
  first.resolve({});
  await played;
  expect(audio.enqueue).not.toHaveBeenCalled();
  await transport.play("next");
  expect(audio.enqueue).toHaveBeenCalledTimes(1);
  transport.close();
});
