import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { LIVE_VOICE_ENGINES, LiveVoiceEngineId } from "./speech.ts";

const OptionName = (fallback: string) =>
  Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(200)).pipe(
    Schema.withDecodingDefault(Effect.succeed(fallback)),
  );

export const LiveVoicePreferences = Schema.Struct({
  engine: LiveVoiceEngineId.pipe(Schema.withDecodingDefault(Effect.succeed("openai" as const))),
  language: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(80)).pipe(
    Schema.withDecodingDefault(Effect.succeed("English")),
  ),
  instructions: Schema.String.check(Schema.isMaxLength(4000)).pipe(
    Schema.withDecodingDefault(Effect.succeed("")),
  ),
  /** The engine's model and voice; one the engine does not offer falls back to its first. */
  model: OptionName(LIVE_VOICE_ENGINES.openai.models[0]),
  voice: OptionName(LIVE_VOICE_ENGINES.openai.voices[0]),
});
export type LiveVoicePreferences = typeof LiveVoicePreferences.Type;
export const DEFAULT_LIVE_VOICE_PREFERENCES = Schema.decodeSync(LiveVoicePreferences)({});
export const LiveVoiceConfiguration = Schema.Struct({
  configured: Schema.Boolean,
  enabled: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(true))),
  preferences: LiveVoicePreferences,
});
export type LiveVoiceConfiguration = typeof LiveVoiceConfiguration.Type;
export const LiveVoiceSettingsInput = Schema.Struct({
  preferences: Schema.optionalKey(LiveVoicePreferences),
  enabled: Schema.optionalKey(Schema.Boolean),
});
export type LiveVoiceSettingsInput = typeof LiveVoiceSettingsInput.Type;

/** The engine to use, with the chosen model and voice, or the engine's first when it does not offer them. */
export const liveVoiceEngineChoice = (preferences: LiveVoicePreferences) => {
  const engine = LIVE_VOICE_ENGINES[preferences.engine];
  const models: ReadonlyArray<string> = engine.models;
  const voices: ReadonlyArray<string> = engine.voices;
  return {
    engine,
    model: models.includes(preferences.model) ? preferences.model : engine.models[0],
    voice: voices.includes(preferences.voice) ? preferences.voice : engine.voices[0],
  };
};
