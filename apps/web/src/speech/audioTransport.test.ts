import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";

import { beginLiveVoiceAudio, liveVoiceDevices } from "./audioTransport";

const config = {
  encoding: "pcm16le",
  channels: 1,
  inputSampleRate: 16_000,
  outputSampleRate: 24_000,
} as const;

const audio = vi.hoisted(() => ({
  getUserMedia: vi.fn(),
  stopTrack: vi.fn(),
  closeContext: vi.fn(async () => {}),
  disconnect: vi.fn(),
  resume: vi.fn(async () => {}),
  createSource: vi.fn(() => node()),
}));

const node = () => ({ connect: vi.fn(), disconnect: audio.disconnect });

beforeEach(() => {
  vi.clearAllMocks();
  audio.getUserMedia.mockImplementation(async () => {
    const track = { stop: audio.stopTrack, enabled: true };
    return { getTracks: () => [track], getAudioTracks: () => [track] };
  });
  vi.stubGlobal("navigator", {
    mediaDevices: {
      getUserMedia: audio.getUserMedia,
      enumerateDevices: async () => [
        { kind: "audioinput", deviceId: "default", label: "Default - Desk mic" },
        { kind: "audioinput", deviceId: "desk", label: "Desk mic" },
        { kind: "audioinput", deviceId: "headset", label: "Headset" },
      ],
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    },
  });
  vi.stubGlobal(
    "AudioContext",
    class {
      sampleRate = config.outputSampleRate;
      currentTime = 0;
      destination = {};
      resume = audio.resume;
      close = audio.closeContext;
      createMediaStreamSource = audio.createSource;
      audioWorklet = { addModule: async () => {} };
    },
  );
  vi.stubGlobal(
    "AudioWorkletNode",
    class {
      connect = vi.fn();
      disconnect = audio.disconnect;
      port = { close: vi.fn() };
    },
  );
});

afterEach(() => {
  vi.unstubAllGlobals();
});

async function createTransport() {
  const setup = beginLiveVoiceAudio();
  const signal = new AbortController().signal;
  await setup.prepare(signal);
  return setup.createAudio(vi.fn(), config, signal, vi.fn());
}

it("stops the microphone and closes a suspended audio context when setup is cancelled", async () => {
  audio.resume.mockImplementationOnce(() => new Promise(() => {}));
  const setup = beginLiveVoiceAudio();
  const controller = new AbortController();
  const prepared = expect(setup.prepare(controller.signal)).rejects.toThrow();
  await vi.waitFor(() => expect(audio.getUserMedia).toHaveBeenCalled());
  controller.abort();
  await prepared;
  expect(audio.stopTrack).toHaveBeenCalledTimes(1);
  expect(audio.closeContext).toHaveBeenCalledTimes(1);
});

it("releases the microphone, graph and context once when closed", async () => {
  const transport = await createTransport();
  transport.close();
  transport.close();
  expect(audio.stopTrack).toHaveBeenCalledTimes(1);
  expect(audio.disconnect).toHaveBeenCalledTimes(2);
  expect(audio.closeContext).toHaveBeenCalledTimes(1);
});

it("switches the call to another microphone and stops offering devices once closed", async () => {
  const transport = await createTransport();
  await vi.waitFor(() =>
    expect(liveVoiceDevices.snapshot()?.microphones.map((device) => device.deviceId)).toEqual([
      "desk",
      "headset",
    ]),
  );
  await liveVoiceDevices.selectMicrophone("headset");
  expect(audio.getUserMedia).toHaveBeenLastCalledWith({
    audio: {
      echoCancellation: true,
      noiseSuppression: true,
      autoGainControl: true,
      deviceId: { exact: "headset" },
    },
  });
  expect(audio.stopTrack).toHaveBeenCalledTimes(1);
  expect(liveVoiceDevices.snapshot()?.microphoneId).toBe("headset");
  transport.close();
  expect(liveVoiceDevices.snapshot()).toBeNull();
});

it("stops a newly captured microphone when opening its audio source fails", async () => {
  const transport = await createTransport();
  audio.createSource.mockImplementationOnce(() => {
    throw new Error("Device sample rate mismatch");
  });
  await expect(liveVoiceDevices.selectMicrophone("headset")).rejects.toThrow(
    "Device sample rate mismatch",
  );
  expect(audio.stopTrack).toHaveBeenCalledTimes(1);
  transport.close();
  expect(audio.stopTrack).toHaveBeenCalledTimes(2);
});
