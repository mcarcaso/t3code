import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";

import { createLiveVoiceAudioTransport, liveVoiceDevices } from "./audioTransport";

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
      createMediaStreamSource = node;
      createScriptProcessor = node;
      createGain = () => ({ ...node(), gain: { value: 1 } });
    },
  );
});

afterEach(() => {
  vi.unstubAllGlobals();
});

it("stops the microphone and closes the audio context when the context cannot start", async () => {
  audio.resume.mockRejectedValueOnce(new Error("Audio output unavailable"));
  await expect(createLiveVoiceAudioTransport(vi.fn(), config)).rejects.toThrow(
    "Audio output unavailable",
  );
  expect(audio.stopTrack).toHaveBeenCalledTimes(1);
  expect(audio.closeContext).toHaveBeenCalledTimes(1);
});

it("releases the microphone, graph and context once when closed", async () => {
  const transport = await createLiveVoiceAudioTransport(vi.fn(), config);
  transport.close();
  transport.close();
  expect(audio.stopTrack).toHaveBeenCalledTimes(1);
  expect(audio.disconnect).toHaveBeenCalledTimes(3);
  expect(audio.closeContext).toHaveBeenCalledTimes(1);
});

it("switches the call to another microphone and stops offering devices once closed", async () => {
  const transport = await createLiveVoiceAudioTransport(vi.fn(), config);
  expect(liveVoiceDevices.snapshot()?.microphones.map((device) => device.deviceId)).toEqual([
    "desk",
    "headset",
  ]);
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
