import * as Redacted from "effect/Redacted";
import { mFallback } from "gt-i18n";
import { expect, it, vi } from "vite-plus/test";
import { openaiRealtimeVoice } from "./openai.ts";
import type { LiveVoiceConnectOptions } from "./types.ts";

it("maps OpenAI Realtime audio, transcripts and agent calls through the common session interface", async () => {
  vi.useFakeTimers();
  class Socket {
    static OPEN = 1;
    static current: Socket;
    readyState = 1;
    onopen: (() => void) | null = null;
    onmessage: ((event: { data: string }) => void) | null = null;
    onerror: (() => void) | null = null;
    onclose: (() => void) | null = null;
    send = vi.fn();
    close = vi.fn();
    readonly url: string;
    readonly protocols: string[];
    constructor(url: string, protocols: string[]) {
      this.url = url;
      this.protocols = protocols;
      Socket.current = this;
    }
  }
  vi.stubGlobal("WebSocket", Socket);
  const audio = {
    setMuted: vi.fn(),
    play: vi.fn(async () => {}),
    interrupt: vi.fn(),
    close: vi.fn(),
  };
  const createAudio = vi.fn<LiveVoiceConnectOptions["createAudio"]>(async () => audio);
  const onOpen = vi.fn();
  const onEvent = vi.fn();
  const onError = vi.fn();
  const abort = new AbortController();
  try {
    const session = await openaiRealtimeVoice.connect({
      grant: {
        _tag: "openai",
        token: Redacted.make("ephemeral-fixture"),
        model: "gpt-realtime-2.1",
        voice: "marin",
      },
      instructions: "Test",
      tools: [
        {
          name: "start_task",
          description: "Start work",
          parameters: { type: "object", properties: {}, required: [] },
        },
      ],
      signal: abort.signal,
      createAudio,
      onOpen,
      onEvent,
      onError,
    });
    expect(createAudio).toHaveBeenCalledWith(
      expect.any(Function),
      {
        encoding: "pcm16le",
        channels: 1,
        inputSampleRate: 24000,
        outputSampleRate: 24000,
      },
      abort.signal,
      onError,
    );
    const socket = Socket.current;
    const receive = (event: unknown) => socket.onmessage?.({ data: JSON.stringify(event) });
    const sent = () => socket.send.mock.calls.map(([value]) => JSON.parse(value));
    expect(socket.protocols).toEqual(["realtime", "openai-insecure-api-key.ephemeral-fixture"]);
    session.addHistory([{ role: "assistant", text: "Earlier context" }]);
    expect(socket.send).not.toHaveBeenCalled();
    socket.onopen?.();
    expect(sent()[0]).toMatchObject({
      type: "session.update",
      session: { tools: [{ type: "function", name: "start_task" }] },
    });
    receive({ type: "session.updated" });
    expect(onOpen).toHaveBeenCalledTimes(1);
    expect(sent().at(-1)).toMatchObject({
      type: "conversation.item.create",
      item: { role: "assistant" },
    });
    const capture = createAudio.mock.calls[0]![0];
    capture("c3BlZWNo");
    session.setMuted(true);
    expect(sent().at(-1)).toEqual({
      type: "input_audio_buffer.append",
      audio: "A".repeat(64_000),
    });
    expect(sent().some((event) => event.type === "input_audio_buffer.clear")).toBe(false);
    const mutedCount = sent().length;
    capture("AAAA");
    expect(sent()).toHaveLength(mutedCount);
    expect(audio.interrupt).not.toHaveBeenCalled();
    receive({
      type: "response.output_audio.delta",
      item_id: "answer",
      content_index: 0,
      delta: "AAAA",
    });
    expect(audio.play).toHaveBeenCalledWith("AAAA");
    session.setMuted(false);
    capture("AAAA");
    expect(sent().at(-1)).toEqual({ type: "input_audio_buffer.append", audio: "AAAA" });
    session.setSpeakerMuted(true);
    receive({ type: "response.output_audio.delta", item_id: "answer", delta: "AAAA" });
    expect(audio.play).toHaveBeenCalledTimes(1);
    expect(sent().at(-1)).toEqual({ type: "input_audio_buffer.append", audio: "AAAA" });
    receive({
      type: "conversation.item.input_audio_transcription.delta",
      item_id: "user",
      delta: "Check RAM",
    });
    receive({
      type: "conversation.item.input_audio_transcription.completed",
      item_id: "user",
      transcript: "Check RAM",
    });
    expect(onEvent).toHaveBeenCalledWith({
      type: "transcript",
      role: "user",
      text: "Check RAM",
      turnIndex: expect.any(Number),
      final: true,
    });
    receive({ type: "response.created" });
    const tool = {
      type: "response.output_item.done",
      item: {
        type: "function_call",
        name: "start_task",
        call_id: "call-1",
        arguments: '{"question":"Check RAM"}',
      },
    };
    receive({ ...tool.item, type: "response.function_call_arguments.done" });
    receive(tool);
    receive({ type: "response.done", response: { status: "cancelled", output: [tool.item] } });
    expect(onEvent.mock.calls.filter(([event]) => event.type === "tool_call")).toEqual([]);
    receive({ type: "response.created" });
    receive({ type: "response.done", response: { status: "completed", output: [tool.item] } });
    expect(onEvent.mock.calls.filter(([event]) => event.type === "tool_call")).toEqual([
      [
        {
          type: "tool_call",
          name: "start_task",
          callId: "call-1",
          input: { question: "Check RAM" },
        },
      ],
    ]);
    receive({ type: "response.created" });
    session.submitToolResult("call-1", { status: "queued" }, "");
    expect(sent().at(-1)).toMatchObject({
      type: "conversation.item.create",
      item: { type: "function_call_output", call_id: "call-1" },
    });
    receive({
      type: "response.done",
      response: { status: "completed" },
    });
    expect(sent().at(-1)).toEqual({
      type: "response.create",
      event_id: expect.any(String),
      response: {},
    });
    // A result the model already acknowledged goes back without asking for another reply.
    const before = sent().length;
    session.submitToolResult("call-2", { status: "queued" }, null);
    receive({ type: "response.done", response: { status: "completed" } });
    expect(
      sent()
        .slice(before)
        .map((event) => event.type),
    ).toEqual(["conversation.item.create"]);
    receive({ type: "response.output_audio_transcript.delta", delta: "Queued." });
    receive({ type: "response.output_audio_transcript.done", transcript: "Queued." });
    expect(onEvent).toHaveBeenCalledWith({
      type: "transcript",
      role: "assistant",
      text: "Queued.",
      turnIndex: expect.any(Number),
      final: true,
    });
    session.setSpeakerMuted(false);
    receive({
      type: "response.output_audio.delta",
      item_id: "answer-2",
      content_index: 0,
      delta: "AAAA",
    });
    receive({ type: "input_audio_buffer.speech_started" });
    expect(sent().at(-1)).toMatchObject({
      type: "conversation.item.truncate",
      item_id: "answer-2",
      audio_end_ms: 0,
    });
    receive({ type: "response.done", response: { status: "completed" } });
    receive({ type: "response.output_audio.delta", item_id: "answer-3", delta: "AAAA" });
    const beforeFollowUp = sent().length;
    session.requestResponse("Announce the verified result");
    expect(sent()).toHaveLength(beforeFollowUp);
    await vi.advanceTimersByTimeAsync(1);
    const followUp = sent().at(-1);
    expect(followUp).toMatchObject({ type: "response.create" });
    // Server VAD started a response first: the call goes on and the request runs after it.
    receive({
      type: "error",
      error: { code: "conversation_already_has_active_response", event_id: followUp.event_id },
    });
    expect(socket.close).not.toHaveBeenCalled();
    receive({ type: "response.done", response: { status: "completed" } });
    expect(sent().at(-1)).toMatchObject({
      type: "response.create",
      response: { instructions: expect.stringContaining("Announce the verified result") },
    });
    const rejectedResponse = sent().at(-1);
    receive({
      type: "error",
      error: { code: "invalid_request_error", event_id: rejectedResponse.event_id },
    });
    session.requestResponse("Announce the next result");
    expect(sent().at(-1)).toMatchObject({
      type: "response.create",
      response: { instructions: expect.stringContaining("Announce the next result") },
    });
    abort.abort();
    expect(audio.close).toHaveBeenCalledTimes(1);
    expect(socket.close).toHaveBeenCalledTimes(1);
    expect(onError).not.toHaveBeenCalled();
  } finally {
    abort.abort();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  }
});

it("releases microphone and speaker on handshake timeout", async () => {
  vi.useFakeTimers();
  class Socket {
    static OPEN = 1;
    readyState = 0;
    close = vi.fn();
  }
  vi.stubGlobal("WebSocket", Socket);
  const audio = {
    setMuted: vi.fn(),
    play: vi.fn(async () => {}),
    interrupt: vi.fn(),
    close: vi.fn(),
  };
  const onError = vi.fn();
  try {
    await openaiRealtimeVoice.connect({
      grant: { _tag: "openai", token: Redacted.make("ephemeral"), model: "test", voice: "marin" },
      instructions: "Test",
      tools: [],
      signal: new AbortController().signal,
      createAudio: async () => audio,
      onOpen: vi.fn(),
      onEvent: vi.fn(),
      onError,
    });
    await vi.advanceTimersByTimeAsync(15000);
    expect(audio.close).toHaveBeenCalledTimes(1);
    expect(mFallback(onError.mock.calls[0]![0])).toBe("OpenAI voice did not finish connecting");
  } finally {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  }
});
