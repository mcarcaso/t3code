// @effect-diagnostics globalTimers:off globalDate:off - bounds the socket handshake and tracks queued audio playback.
import { LIVE_VOICE_ENGINES } from "@t3tools/contracts";
import * as Redacted from "effect/Redacted";
import { mFallback, msg } from "gt-i18n";
import type { LiveVoiceEngine } from "./types.ts";

const PROVIDER = LIVE_VOICE_ENGINES.openai.name;

interface RealtimeItem {
  id?: string;
  type?: string;
  role?: string;
  name?: string;
  call_id?: string;
  arguments?: string;
  status?: string;
}

interface RealtimeMessage {
  type: string;
  item_id?: string;
  content_index?: number;
  delta?: string;
  transcript?: string;
  item?: RealtimeItem;
  response?: { status?: string; output?: RealtimeItem[] };
  error?: { code?: string; event_id?: string };
}

/** Client events whose rejection leaves the session usable, such as a response racing server VAD. */
const OPTIONAL_EVENT_PREFIX = "optional_";

/** Decoded arguments, or null when the model sent malformed JSON. */
const toolInput = (json: string | undefined): unknown => {
  try {
    return JSON.parse(json ?? "{}");
  } catch {
    return null;
  }
};

export const openaiRealtimeVoice: LiveVoiceEngine<"openai"> = {
  async connect(options) {
    const { grant } = options;
    let socket: WebSocket | undefined;
    let ready = false;
    let closed = false;
    let microphoneMuted = false;
    let speakerMuted = false;
    let responseActive = false;
    const pending: unknown[] = [];
    const responseRequests: string[] = [];
    const optionalRequests = new Map<string, string | null>();
    let optionalEventCount = 0;
    /** Tags a client event so an error about it does not end the call; keeps a response's instructions to retry. */
    const optionalEventId = (instructions: string | null) => {
      const id = `${OPTIONAL_EVENT_PREFIX}${++optionalEventCount}`;
      optionalRequests.set(id, instructions);
      if (optionalRequests.size > 32)
        optionalRequests.delete(optionalRequests.keys().next().value!);
      return id;
    };
    const transcripts = new Map<string, { text: string; turnIndex: number }>();
    let nextTurnIndex = 0;
    const transcriptFor = (role: "user" | "assistant", itemId: string = role) => {
      const id = `${role}:${itemId}`;
      let entry = transcripts.get(id);
      if (!entry) {
        entry = { text: "", turnIndex: ++nextTurnIndex };
        transcripts.set(id, entry);
      }
      return { id, entry };
    };
    const emitTranscript = (role: "user" | "assistant", event: RealtimeMessage, final: boolean) => {
      const { id, entry } = transcriptFor(role, event.item_id);
      entry.text = event.transcript || entry.text + (event.delta ?? "");
      if (entry.text)
        options.onEvent({
          type: "transcript",
          role,
          text: entry.text,
          turnIndex: entry.turnIndex,
          final,
        });
      if (final) transcripts.delete(id);
    };
    let playbackItem: {
      id: string;
      contentIndex: number;
      startedAt: number;
      duration: number;
    } | null = null;
    let playbackTimer: ReturnType<typeof setTimeout> | undefined;
    let connectionTimer: ReturnType<typeof setTimeout> | undefined;
    const tools = new Set<string>();
    const send = (value: unknown) => {
      if (closed) return;
      if (socket?.readyState === WebSocket.OPEN && ready) socket.send(JSON.stringify(value));
      else pending.push(value);
    };
    const requestResponse = (instructions: string) => {
      if (responseActive || playbackItem !== null) {
        responseRequests.push(instructions);
        return;
      }
      responseActive = true;
      send({
        type: "response.create",
        event_id: optionalEventId(instructions),
        response: instructions
          ? { instructions: `${options.instructions}\n\n${instructions}` }
          : {},
      });
    };
    const flushResponses = () => {
      if (!responseActive && playbackItem === null && responseRequests.length)
        requestResponse(responseRequests.splice(0).join("\n"));
    };
    const stopPlayback = () => {
      clearTimeout(playbackTimer);
      audio.interrupt();
      options.onEvent({ type: "speech_activity", role: "assistant", active: false });
    };
    const audio = await options.createAudio(
      (base64Pcm) => {
        if (microphoneMuted || !ready || closed) return;
        send({ type: "input_audio_buffer.append", audio: base64Pcm });
      },
      { encoding: "pcm16le", channels: 1, inputSampleRate: 24_000, outputSampleRate: 24_000 },
      options.signal,
      options.onError,
    );
    const close = () => {
      if (closed) return;
      closed = true;
      clearTimeout(connectionTimer);
      clearTimeout(playbackTimer);
      options.signal.removeEventListener("abort", close);
      audio.close();
      socket?.close();
    };
    if (options.signal.aborted) {
      close();
      throw new Error("Voice session cancelled");
    }
    try {
      socket = new WebSocket(
        `wss://api.openai.com/v1/realtime?model=${encodeURIComponent(grant.model)}`,
        ["realtime", `openai-insecure-api-key.${Redacted.value(grant.token)}`],
      );
    } catch {
      close();
      const message = msg`Could not connect to ${{ provider: PROVIDER }} voice`;
      // The cause keeps the provider value so the UI can show this in the reader's language.
      throw new Error(mFallback(message), { cause: message });
    }
    options.signal.addEventListener("abort", close, { once: true });
    connectionTimer = setTimeout(() => {
      if (ready || closed) return;
      close();
      options.onError(msg`${{ provider: PROVIDER }} voice did not finish connecting`);
    }, 15_000);
    socket.onopen = () => {
      socket?.send(
        JSON.stringify({
          type: "session.update",
          session: {
            type: "realtime",
            output_modalities: ["audio"],
            instructions: options.instructions,
            audio: {
              input: {
                format: { type: "audio/pcm", rate: 24_000 },
                transcription: {
                  model: "gpt-4o-mini-transcribe",
                  // Without a language, stray noise can come back as words in another one.
                  ...(grant.transcriptionLanguage === undefined
                    ? {}
                    : { language: grant.transcriptionLanguage }),
                },
                // Waits for a finished thought, so short noises are not taken as a turn.
                turn_detection: {
                  type: "semantic_vad",
                  eagerness: "low",
                  create_response: true,
                  interrupt_response: true,
                },
                noise_reduction: { type: "near_field" },
              },
              output: {
                format: { type: "audio/pcm", rate: 24_000 },
                voice: grant.voice,
              },
            },
            tools: options.tools.map((tool) => ({ type: "function", ...tool })),
            tool_choice: "auto",
          },
        }),
      );
    };
    socket.onmessage = (raw) => {
      if (closed || typeof raw.data !== "string") return;
      let event: RealtimeMessage;
      try {
        event = JSON.parse(raw.data) as RealtimeMessage;
      } catch {
        return;
      }
      switch (event.type) {
        case "session.updated":
          if (ready) break;
          clearTimeout(connectionTimer);
          ready = true;
          for (const value of pending.splice(0)) send(value);
          options.onOpen();
          break;
        case "input_audio_buffer.speech_started": {
          stopPlayback();
          if (playbackItem) {
            send({
              type: "conversation.item.truncate",
              event_id: optionalEventId(null),
              item_id: playbackItem.id,
              content_index: playbackItem.contentIndex,
              audio_end_ms: Math.max(
                0,
                Math.floor(Math.min(playbackItem.duration, Date.now() - playbackItem.startedAt)),
              ),
            });
            playbackItem = null;
          }
          options.onEvent({ type: "speech_activity", role: "user", active: true });
          options.onEvent({ type: "listening" });
          break;
        }
        case "input_audio_buffer.speech_stopped":
          if (event.item_id) transcriptFor("user", event.item_id);
          options.onEvent({ type: "speech_activity", role: "user", active: false });
          break;
        case "response.output_item.added":
          if (event.item?.role === "assistant" && event.item.id)
            transcriptFor("assistant", event.item.id);
          break;
        case "conversation.item.input_audio_transcription.delta":
          emitTranscript("user", event, false);
          break;
        case "conversation.item.input_audio_transcription.completed":
        case "conversation.item.input_audio_transcription.failed":
          emitTranscript("user", event, true);
          break;
        case "response.created":
          responseActive = true;
          break;
        case "response.audio_transcript.delta":
        case "response.output_audio_transcript.delta":
          emitTranscript("assistant", event, false);
          break;
        case "response.audio_transcript.done":
        case "response.output_audio_transcript.done":
          emitTranscript("assistant", event, true);
          break;
        case "response.audio.delta":
        case "response.output_audio.delta": {
          if (!event.delta || speakerMuted) break;
          if (!playbackItem || playbackItem.id !== event.item_id)
            playbackItem = {
              id: event.item_id ?? "",
              contentIndex: event.content_index ?? 0,
              startedAt: Date.now(),
              duration: 0,
            };
          const padding = event.delta.endsWith("==") ? 2 : event.delta.endsWith("=") ? 1 : 0;
          playbackItem.duration += (((event.delta.length * 3) / 4 - padding) / 2 / 24_000) * 1000;
          options.onEvent({ type: "speaking" });
          options.onEvent({ type: "speech_activity", role: "assistant", active: true });
          void audio.play(event.delta).catch(() => {
            if (!closed) {
              close();
              options.onError(msg`${{ provider: PROVIDER }} voice audio playback failed`);
            }
          });
          clearTimeout(playbackTimer);
          playbackTimer = setTimeout(
            () => {
              playbackItem = null;
              options.onEvent({ type: "speech_activity", role: "assistant", active: false });
              options.onEvent({ type: "listening" });
              flushResponses();
            },
            Math.max(0, playbackItem.startedAt + playbackItem.duration - Date.now()),
          );
          break;
        }
        case "response.done":
          responseActive = false;
          if (event.response?.status === "failed") {
            close();
            options.onError(
              msg`${{ provider: PROVIDER }} voice response failed. Check your account balance and model access.`,
            );
            break;
          }
          // Streaming "done" events also arrive for interrupted responses. Dispatch only
          // the completed response's final function calls.
          if (event.response?.status === "completed") {
            for (const item of event.response.output ?? []) {
              if (
                item.type !== "function_call" ||
                item.status === "incomplete" ||
                !item.call_id ||
                !item.name ||
                tools.has(item.call_id)
              )
                continue;
              tools.add(item.call_id);
              options.onEvent({
                type: "tool_call",
                callId: item.call_id,
                name: item.name,
                input: toolInput(item.arguments),
              });
            }
          }
          flushResponses();
          break;
        case "error": {
          const eventId = event.error?.event_id;
          if (
            eventId?.startsWith(OPTIONAL_EVENT_PREFIX) &&
            event.error?.code !== "insufficient_quota"
          ) {
            const instructions = optionalRequests.get(eventId);
            optionalRequests.delete(eventId);
            if (instructions !== undefined && instructions !== null) {
              if (event.error?.code === "conversation_already_has_active_response") {
                responseRequests.unshift(instructions);
              } else {
                responseActive = false;
                flushResponses();
              }
            }
            break;
          }
          close();
          options.onError(
            event.error?.code === "insufficient_quota"
              ? msg`${{ provider: PROVIDER }} voice quota exceeded. Check your API account balance.`
              : msg`${{ provider: PROVIDER }} voice request failed. Check your API key, model access and connection.`,
          );
          break;
        }
      }
    };
    socket.onerror = () => {
      if (!closed) {
        close();
        options.onError(msg`${{ provider: PROVIDER }} voice connection failed`);
      }
    };
    socket.onclose = () => {
      if (!closed) {
        close();
        options.onError(
          msg`${{ provider: PROVIDER }} voice connection closed. Start a new conversation to reconnect.`,
        );
      }
    };
    return {
      setMuted(muted) {
        const wasMuted = microphoneMuted;
        microphoneMuted = muted;
        void Promise.resolve(audio.setMuted(muted)).catch(() => {
          if (!closed) {
            close();
            options.onError(msg("Could not change the microphone state"));
          }
        });
        if (muted) {
          // Keep speech already sent. Silence lets server VAD finish that turn;
          // clearing the buffer here discarded words spoken just before mute.
          if (!wasMuted && ready && !closed)
            send({ type: "input_audio_buffer.append", audio: "A".repeat(64_000) });
          options.onEvent({ type: "speech_activity", role: "user", active: false });
        }
      },
      setSpeakerMuted(muted) {
        speakerMuted = muted;
        if (muted) {
          stopPlayback();
          playbackItem = null;
          flushResponses();
        }
      },
      addHistory(turns) {
        for (const turn of turns)
          send({
            type: "conversation.item.create",
            item: {
              type: "message",
              role: turn.role,
              content: [
                {
                  type: turn.role === "assistant" ? "output_text" : "input_text",
                  text: turn.text,
                },
              ],
            },
          });
      },
      requestResponse,
      submitToolResult(callId, result, reply) {
        send({
          type: "conversation.item.create",
          item: { type: "function_call_output", call_id: callId, output: JSON.stringify(result) },
        });
        if (reply !== null) requestResponse(reply);
      },
      close,
    };
  },
};
