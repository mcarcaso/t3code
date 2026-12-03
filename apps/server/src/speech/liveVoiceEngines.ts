import {
  LiveVoiceError,
  liveVoiceEngineChoice,
  type LiveVoiceEngineId,
  type LiveVoiceGrant,
  type LiveVoicePreferences,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";
import { HttpClient, HttpClientRequest, HttpClientResponse, FetchHttpClient } from "effect/http";

/** Mints what a client needs for one call, so the engine's API key never leaves the server. */
export interface LiveVoiceEngineAdapter<K extends LiveVoiceEngineId> {
  readonly grant: (input: {
    readonly key: string;
    readonly preferences: LiveVoicePreferences;
  }) => Effect.Effect<Extract<LiveVoiceGrant, { _tag: K }>, LiveVoiceError, HttpClient.HttpClient>;
}

// ISO-639-1 languages the OpenAI transcription models accept.
const OPENAI_TRANSCRIPTION_LANGUAGES = [
  "af",
  "ar",
  "az",
  "be",
  "bg",
  "bs",
  "ca",
  "cs",
  "cy",
  "da",
  "de",
  "el",
  "en",
  "es",
  "et",
  "fa",
  "fi",
  "fr",
  "gl",
  "he",
  "hi",
  "hr",
  "hu",
  "hy",
  "id",
  "is",
  "it",
  "ja",
  "kk",
  "kn",
  "ko",
  "lt",
  "lv",
  "mi",
  "mk",
  "mr",
  "ms",
  "ne",
  "nl",
  "no",
  "pl",
  "pt",
  "ro",
  "ru",
  "sk",
  "sl",
  "sr",
  "sv",
  "sw",
  "ta",
  "th",
  "tl",
  "tr",
  "uk",
  "ur",
  "vi",
  "zh",
];
const englishLanguageNames = new Intl.DisplayNames(["en"], { type: "language" });

/** The transcription code for a spoken language written as a code or a name, if it has one. */
export const transcriptionLanguage = (language: string): string | undefined => {
  const wanted = language.trim().toLowerCase();
  const code = wanted.split(/[-_]/)[0];
  if (code && OPENAI_TRANSCRIPTION_LANGUAGES.includes(code)) return code;
  return OPENAI_TRANSCRIPTION_LANGUAGES.find((candidate) =>
    [
      englishLanguageNames.of(candidate),
      new Intl.DisplayNames([candidate], { type: "language" }).of(candidate),
    ].some((name) => name?.toLowerCase() === wanted),
  );
};

const OpenAISecret = Schema.Struct({ value: Schema.String });

const openai: LiveVoiceEngineAdapter<"openai"> = {
  grant: Effect.fn("LiveVoice.openai.grant")(function* ({ key, preferences }) {
    const failed = (reason: LiveVoiceError["reason"]) =>
      new LiveVoiceError({ reason, engine: "openai" });
    const { model, voice } = liveVoiceEngineChoice(preferences);
    const http = yield* HttpClient.HttpClient;
    const response = yield* http
      .execute(
        HttpClientRequest.post("https://api.openai.com/v1/realtime/client_secrets").pipe(
          HttpClientRequest.bearerToken(Redacted.make(key)),
          HttpClientRequest.bodyJsonUnsafe({
            expires_after: { anchor: "created_at", seconds: 60 },
            session: { type: "realtime", model },
          }),
        ),
      )
      .pipe(
        Effect.provideService(FetchHttpClient.RequestInit, { redirect: "error" }),
        Effect.provideService(HttpClient.TracerPropagationEnabled, false),
        Effect.mapError(() => failed("unavailable")),
      );
    if (response.status === 401) return yield* failed("rejected-key");
    if (response.status === 403) return yield* failed("permission-denied");
    if (response.status < 200 || response.status >= 300) return yield* failed("unavailable");
    const secret = yield* HttpClientResponse.schemaBodyJson(OpenAISecret)(response).pipe(
      Effect.mapError(() => failed("unavailable")),
    );
    const spokenCode = transcriptionLanguage(preferences.language);
    return {
      _tag: "openai" as const,
      token: Redacted.make(secret.value),
      model,
      voice,
      ...(spokenCode ? { transcriptionLanguage: spokenCode } : {}),
    };
  }),
};

/** One adapter per engine in `LIVE_VOICE_ENGINES`; the client side lives in client-runtime's live-voice engines. */
export const liveVoiceEngineAdapters: {
  readonly [K in LiveVoiceEngineId]: LiveVoiceEngineAdapter<K>;
} = { openai };
