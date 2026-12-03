import type { LiveVoiceEngineId, LiveVoiceGrant } from "@t3tools/contracts";
import { openaiRealtimeVoice } from "./openai.ts";
import type { LiveVoiceConnectOptions, LiveVoiceEngine } from "./types.ts";

/** One engine per entry in `LIVE_VOICE_ENGINES`; its server adapter mints the grant it gets. */
const engines: { readonly [K in LiveVoiceEngineId]: LiveVoiceEngine<K> } = {
  openai: openaiRealtimeVoice,
};

/** Opens a call with the engine the server granted. */
export const connectLiveVoice = <K extends LiveVoiceEngineId>(
  options: LiveVoiceConnectOptions<Extract<LiveVoiceGrant, { _tag: K }>>,
) => {
  const engine: LiveVoiceEngine<K> = engines[options.grant._tag];
  return engine.connect(options);
};
