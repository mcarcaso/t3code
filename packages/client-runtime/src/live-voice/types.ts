import type { LiveVoiceEngineId, LiveVoiceGrant, LiveVoiceTool } from "@t3tools/contracts";
import type { Msg } from "gt-i18n";

export interface LiveVoiceTurn {
  role: "user" | "assistant" | "system";
  text: string;
}

export type LiveVoiceEvent =
  | { type: "listening" }
  | { type: "speaking" }
  /** Starts and stops of each side's speech; announcements wait for both to be quiet. */
  | { type: "speech_activity"; role: "user" | "assistant"; active: boolean }
  /** The whole turn so far each time; `final: false` replaces it on the next update. */
  | {
      type: "transcript";
      role: "user" | "assistant";
      text: string;
      final?: boolean;
      turnIndex?: number;
    }
  /** Emit each call once; `input` is the decoded arguments object. */
  | { type: "tool_call"; name: string; callId: string; input: unknown };

export interface LiveVoiceSession {
  setMuted(muted: boolean): void;
  setSpeakerMuted(muted: boolean): void;
  /** Context only: earlier chat turns, or `system` notes such as task results. Must not trigger a reply. */
  addHistory(turns: LiveVoiceTurn[]): void;
  /** Speak now, with these extra instructions for this reply; waits for a reply in progress. */
  requestResponse(instructions: string): void;
  /** Answers a tool call, then replies with these instructions, or stays quiet with null. */
  submitToolResult(callId: string, result: unknown, reply: string | null): void;
  close(): void;
}

export interface LiveVoiceConnectOptions<G extends LiveVoiceGrant = LiveVoiceGrant> {
  readonly grant: G;
  readonly instructions: string;
  readonly tools: ReadonlyArray<LiveVoiceTool>;
  /** Streams microphone and speaker PCM on this platform. */
  readonly createAudio: LiveVoiceAudioFactory;
  readonly signal: AbortSignal;
  readonly onEvent: (event: LiveVoiceEvent) => void;
  /** The session can take history and tool results; the call is live. */
  readonly onOpen: () => void;
  /** The call ended and cannot continue. */
  readonly onError: (message: string | Msg) => void;
}

/**
 * A live voice provider. It owns its wire protocol and audio format and reports neutral events;
 * the conversation handles tools, tasks and saving. Register it with its server adapter in
 * `liveVoiceEngines`.
 */
export interface LiveVoiceEngine<K extends LiveVoiceEngineId> {
  connect(
    options: LiveVoiceConnectOptions<Extract<LiveVoiceGrant, { _tag: K }>>,
  ): Promise<LiveVoiceSession>;
}

/** Mono signed PCM16 little-endian, base64 encoded; sample rates are negotiated per session. */
export interface LiveVoiceAudioConfig {
  readonly encoding: "pcm16le";
  readonly channels: 1;
  readonly inputSampleRate: number;
  readonly outputSampleRate: number;
}

export type LiveVoiceAudioFactory = (
  onInput: (base64Pcm: string) => void,
  config: LiveVoiceAudioConfig,
  signal: AbortSignal,
  onError: (message: string | Msg) => void,
) => Promise<LiveVoiceAudioTransport>;

export interface LiveVoiceAudioTransport {
  setMuted(muted: boolean): void | Promise<void>;
  play(base64Pcm: string): Promise<void>;
  interrupt(): void;
  close(): void;
}
