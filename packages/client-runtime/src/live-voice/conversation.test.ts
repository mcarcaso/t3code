import { LiveVoiceError, ThreadId } from "@t3tools/contracts";
import * as Redacted from "effect/Redacted";
import { mFallback } from "gt-i18n";
import { expect, it, vi } from "vite-plus/test";
import {
  VoiceConversation,
  fitVoiceConversationRecord,
  type VoiceConversationDependencies,
} from "./conversation.ts";
import { openaiRealtimeVoice } from "./openai.ts";
import type { LiveVoiceConnectOptions } from "./types.ts";

const GRANT = {
  _tag: "openai",
  token: Redacted.make("ephemeral"),
  model: "gpt-realtime-2.1",
  voice: "marin",
} as const;

function setup() {
  const connection = {
    setMuted: vi.fn(),
    setSpeakerMuted: vi.fn(),
    addHistory: vi.fn(),
    requestResponse: vi.fn(),
    submitToolResult: vi.fn(),
    close: vi.fn(),
  };
  let callbacks: LiveVoiceConnectOptions | null = null;
  const connect = vi.spyOn(openaiRealtimeVoice, "connect").mockImplementation(async (options) => {
    callbacks = options;
    options.onOpen();
    return connection;
  });
  let session = 0;
  const dependencies: VoiceConversationDependencies = {
    newId: () => `session-${++session}`,
    bootstrap: vi.fn(async () => ({
      grant: GRANT,
      instructions: "Test",
      history: [{ role: "user" as const, text: "Prior chat context" }],
    })),
    createAudio: vi.fn(),
    createTask: vi.fn(async (id) => ({ id, status: "queued" as const, result: null })),
    getTask: vi.fn(async (id) => ({
      id,
      status: "completed" as const,
      result: "The requested report is ready.",
    })),
    finish: vi.fn(async () => {}),
    checkpoint: vi.fn(),
    clearCheckpoint: vi.fn(),
  };
  const conversation = new VoiceConversation(dependencies);
  return {
    conversation,
    connection,
    dependencies,
    connect,
    event: (event: Parameters<LiveVoiceConnectOptions["onEvent"]>[0]) => {
      if (!callbacks) throw new Error("Voice connection has not started.");
      callbacks.onEvent(event);
    },
  };
}

it("keeps voice conversation open while agent work runs and announces a result only at a quiet opening", async () => {
  vi.useFakeTimers();
  const test = setup();
  try {
    await test.conversation.start();
    expect(test.connect).toHaveBeenCalledWith(
      expect.objectContaining({ grant: GRANT, instructions: "Test" }),
    );
    expect(test.connection.addHistory).toHaveBeenCalledWith([
      { role: "user", text: "Prior chat context" },
    ]);
    test.event({ type: "transcript", role: "user", text: "Research this for me" });
    const call = {
      type: "tool_call",
      name: "start_task",
      callId: "call-1",
      input: { request: "Research this for me" },
    } as const;
    test.event(call);
    test.event(call);
    await vi.advanceTimersByTimeAsync(0);
    expect(test.dependencies.createTask).toHaveBeenCalledTimes(1);
    expect(test.connection.submitToolResult).toHaveBeenCalledWith(
      "call-1",
      expect.objectContaining({
        id: "session-1:call-1",
        message: expect.stringContaining("working on this"),
      }),
      expect.stringContaining("Do not mention a queue"),
    );
    expect(test.conversation.snapshot().phase).toBe("listening");
    test.event({ type: "speech_activity", role: "user", active: true });
    await vi.advanceTimersByTimeAsync(999);
    expect(test.dependencies.getTask).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(test.conversation.snapshot().tasks[0]?.status).toBe("completed");
    expect(test.conversation.snapshot().tasks[0]?.afterTurnId).toBe(1);
    await vi.advanceTimersByTimeAsync(3000);
    expect(test.connection.requestResponse).not.toHaveBeenCalled();
    test.event({ type: "speech_activity", role: "user", active: false });
    await vi.advanceTimersByTimeAsync(2500);
    expect(test.connection.requestResponse).toHaveBeenCalledTimes(1);
    expect(test.connection.addHistory).toHaveBeenCalledWith([
      { role: "system", text: expect.stringContaining("The requested report is ready.") },
    ]);
    expect(test.connection.requestResponse).toHaveBeenCalledWith(
      expect.stringContaining("Use the final results already provided in context"),
    );
    expect(test.connection.requestResponse.mock.calls[0]?.[0]).not.toContain(
      "The requested report is ready.",
    );
    await test.conversation.hangUp();
    expect(test.dependencies.finish).toHaveBeenCalledWith(
      "session-1",
      "User: Research this for me",
      expect.objectContaining({
        id: "session-1",
        tasks: [
          expect.objectContaining({
            question: "Research this for me",
            status: "completed",
            afterTurnId: 1,
          }),
        ],
      }),
    );
    await vi.advanceTimersByTimeAsync(10000);
    expect(test.dependencies.getTask).toHaveBeenCalledTimes(1);
    expect(test.connection.close).toHaveBeenCalledTimes(1);
  } finally {
    await test.conversation.hangUp();
    test.connect.mockRestore();
    vi.useRealTimers();
  }
});

it("preserves a failed transcript handoff for idempotent retry and uses a new id for the next call", async () => {
  const test = setup();
  const finish = vi.mocked(test.dependencies.finish);
  finish.mockRejectedValueOnce(new Error("Disconnected"));
  try {
    await test.conversation.start();
    test.event({ type: "transcript", role: "user", text: "Remember our discussion" });
    await test.conversation.hangUp();
    expect(test.conversation.snapshot()).toMatchObject({ phase: "error", unsaved: true });
    await test.conversation.saveTranscript();
    expect(finish.mock.calls).toEqual([
      [
        "session-1",
        "User: Remember our discussion",
        {
          id: "session-1",
          turns: [{ id: 1, role: "user", text: "Remember our discussion" }],
          tasks: [],
        },
      ],
      [
        "session-1",
        "User: Remember our discussion",
        {
          id: "session-1",
          turns: [{ id: 1, role: "user", text: "Remember our discussion" }],
          tasks: [],
        },
      ],
    ]);
    await test.conversation.start();
    test.event({ type: "transcript", role: "assistant", text: "Second conversation" });
    await test.conversation.hangUp();
    expect(finish).toHaveBeenLastCalledWith("session-2", "Voice companion: Second conversation", {
      id: "session-2",
      turns: [{ id: 1, role: "assistant", text: "Second conversation" }],
      tasks: [],
    });
    // A save that keeps failing, such as one for a deleted chat, can be given up.
    finish.mockRejectedValue(new Error("Chat deleted"));
    await test.conversation.start();
    test.event({ type: "transcript", role: "user", text: "Lost" });
    await test.conversation.hangUp();
    expect(test.conversation.snapshot()).toMatchObject({ phase: "error", unsaved: true });
    test.conversation.discardTranscript();
    expect(test.dependencies.clearCheckpoint).toHaveBeenCalledOnce();
    expect(test.conversation.snapshot()).toMatchObject({
      phase: "idle",
      unsaved: false,
      error: null,
    });
    finish.mockResolvedValue();
    await test.conversation.start();
    expect(test.conversation.snapshot().phase).toBe("listening");
  } finally {
    await test.conversation.hangUp();
    test.connect.mockRestore();
  }
});

it("saves a handoff that returns while the call is hanging up", async () => {
  const test = setup();
  const pending =
    Promise.withResolvers<Awaited<ReturnType<VoiceConversationDependencies["createTask"]>>>();
  vi.mocked(test.dependencies.createTask).mockReturnValueOnce(pending.promise);
  try {
    await test.conversation.start();
    test.event({ type: "transcript", role: "user", text: "Check the build" });
    test.event({
      type: "tool_call",
      name: "start_task",
      callId: "check",
      input: { request: "Check the build" },
    });
    const ending = test.conversation.hangUp();
    expect(test.dependencies.finish).not.toHaveBeenCalled();
    pending.resolve({
      id: "session-1:check",
      status: "running",
      result: null,
      sideChat: true,
      threadId: ThreadId.make("side-chat"),
    });
    await ending;
    expect(test.dependencies.finish).toHaveBeenCalledWith(
      "session-1",
      "User: Check the build",
      expect.objectContaining({
        tasks: [
          expect.objectContaining({
            id: "session-1:check",
            threadId: ThreadId.make("side-chat"),
            status: "running",
          }),
        ],
      }),
    );
  } finally {
    await test.conversation.hangUp();
    test.connect.mockRestore();
  }
});

it("checkpoints overlapping transcriptions in their spoken order", async () => {
  const test = setup();
  try {
    await test.conversation.start();
    test.event({ type: "transcript", role: "user", turnIndex: 1, text: "First", final: false });
    test.event({ type: "transcript", role: "user", turnIndex: 2, text: "Second", final: false });
    test.event({
      type: "transcript",
      role: "user",
      turnIndex: 2,
      text: "Second request",
      final: true,
    });
    test.event({
      type: "transcript",
      role: "user",
      turnIndex: 1,
      text: "First request",
      final: true,
    });
    expect(test.dependencies.checkpoint).toHaveBeenLastCalledWith(
      "session-1",
      "User: First request\n\nUser: Second request",
      expect.objectContaining({
        turns: [
          { id: 1, role: "user", text: "First request" },
          { id: 2, role: "user", text: "Second request" },
        ],
      }),
    );
  } finally {
    await test.conversation.hangUp();
    test.connect.mockRestore();
  }
});

it("does not allocate a microphone or socket after hangup during bootstrap", async () => {
  const test = setup();
  let resolve!: (value: Awaited<ReturnType<VoiceConversationDependencies["bootstrap"]>>) => void;
  vi.mocked(test.dependencies.bootstrap).mockImplementation(
    () =>
      new Promise((done) => {
        resolve = done;
      }),
  );
  try {
    const starting = test.conversation.start();
    await test.conversation.hangUp();
    resolve({ grant: GRANT, instructions: "Test", history: [] });
    await starting;
    expect(test.connect).not.toHaveBeenCalled();
    expect(test.dependencies.createAudio).not.toHaveBeenCalled();
    expect(test.conversation.snapshot().phase).toBe("idle");
  } finally {
    test.connect.mockRestore();
  }
});

it("streams each voice message in place and mutes microphone and speaker independently", async () => {
  const test = setup();
  try {
    await test.conversation.start();
    test.event({ type: "transcript", role: "user", text: "Hello", final: false });
    const id = test.conversation.snapshot().transcript[0]?.id;
    test.event({ type: "transcript", role: "user", text: "Hello there", final: false });
    expect(test.conversation.snapshot().transcript).toEqual([
      { id, role: "user", text: "Hello there" },
    ]);
    test.event({ type: "transcript", role: "assistant", text: "Hi", final: false });
    test.event({ type: "transcript", role: "user", text: "Hello there", final: true });
    test.event({ type: "transcript", role: "assistant", text: "Hi boss", final: true });
    expect(test.conversation.snapshot().transcript).toHaveLength(2);
    test.conversation.toggleSpeakerMute();
    expect(test.connection.setSpeakerMuted).toHaveBeenCalledWith(true);
    expect(test.connection.setMuted).not.toHaveBeenCalled();
    test.conversation.toggleMute();
    expect(test.conversation.snapshot()).toMatchObject({ muted: true, speakerMuted: true });
    test.conversation.toggleSpeakerMute();
    expect(test.conversation.snapshot()).toMatchObject({ muted: true, speakerMuted: false });
    await test.conversation.hangUp();
    expect(test.dependencies.finish).toHaveBeenCalledWith(
      "session-1",
      "User: Hello there\n\nVoice companion: Hi boss",
      {
        id: "session-1",
        turns: [
          { id: 1, role: "user", text: "Hello there" },
          { id: 2, role: "assistant", text: "Hi boss" },
        ],
        tasks: [],
      },
    );
  } finally {
    await test.conversation.hangUp();
    test.connect.mockRestore();
  }
});

it("keeps a voice session alive when chat subscribers navigate away and prevents duplicate starts", async () => {
  const { liveVoiceSession } = await import("./session.ts");
  const test = setup();
  try {
    const first = liveVoiceSession.start("environment", "thread", test.dependencies);
    const second = liveVoiceSession.start("environment", "thread", test.dependencies);
    await Promise.all([first, second]);
    const listener = vi.fn();
    const unsubscribe = liveVoiceSession.subscribe(listener);
    const session = liveVoiceSession.current();
    const listeningSnapshot = liveVoiceSession.snapshot();
    expect(listeningSnapshot).toMatchObject({ state: { phase: "listening" } });
    unsubscribe();
    expect(session?.conversation.snapshot().phase).toBe("listening");
    expect(test.connection.close).not.toHaveBeenCalled();
    expect(test.connect).toHaveBeenCalledTimes(1);
    test.event({ type: "transcript", role: "user", text: "Still here", final: false });
    expect(liveVoiceSession.snapshot()).not.toBe(listeningSnapshot);
    expect(liveVoiceSession.snapshot()).toMatchObject({
      state: { transcript: [{ text: "Still here" }] },
    });
    expect(liveVoiceSession.current()?.conversation.snapshot().transcript[0]?.text).toBe(
      "Still here",
    );
    await session?.conversation.hangUp();
    expect(test.dependencies.finish).toHaveBeenCalledTimes(1);
  } finally {
    await liveVoiceSession.current()?.conversation.hangUp();
    test.connect.mockRestore();
  }
});

it("retries a temporary task status failure and still announces the result", async () => {
  vi.useFakeTimers();
  const test = setup();
  vi.mocked(test.dependencies.getTask).mockRejectedValueOnce(new Error("Network unavailable"));
  try {
    await test.conversation.start();
    test.event({
      type: "tool_call",
      name: "start_task",
      callId: "retry-call",
      input: { request: "Check memory usage" },
    });
    await vi.advanceTimersByTimeAsync(1000);
    expect(test.dependencies.getTask).toHaveBeenCalledTimes(1);
    expect(test.conversation.snapshot().tasks[0]?.status).toBe("queued");
    await vi.advanceTimersByTimeAsync(3500);
    expect(test.dependencies.getTask).toHaveBeenCalledTimes(2);
    expect(test.connection.addHistory).toHaveBeenCalledWith([
      { role: "system", text: expect.stringContaining("The requested report is ready.") },
    ]);
    expect(test.connection.requestResponse).toHaveBeenCalledWith(
      expect.stringContaining("Use the final results already provided in context"),
    );
    expect(test.connection.requestResponse.mock.calls[0]?.[0]).not.toContain(
      "The requested report is ready.",
    );
    await test.conversation.hangUp();
    await vi.advanceTimersByTimeAsync(5000);
    expect(test.dependencies.getTask).toHaveBeenCalledTimes(2);
  } finally {
    test.connect.mockRestore();
    vi.useRealTimers();
  }
});

it("announces all results that arrived during the same spoken turn together", async () => {
  vi.useFakeTimers();
  const test = setup();
  try {
    await test.conversation.start();
    for (const callId of ["first", "second"]) {
      // Each request is its own utterance; the user is speaking again when results arrive.
      test.event({ type: "speech_activity", role: "user", active: false });
      test.event({ type: "speech_activity", role: "user", active: true });
      test.event({
        type: "tool_call",
        name: "start_task",
        callId,
        input: { request: "Check memory usage" },
      });
    }
    await vi.advanceTimersByTimeAsync(1000);
    expect(test.dependencies.getTask).toHaveBeenCalledTimes(2);
    test.event({ type: "speech_activity", role: "user", active: false });
    await vi.advanceTimersByTimeAsync(2500);
    expect(test.connection.requestResponse).toHaveBeenCalledTimes(1);
    const prompt = test.connection.requestResponse.mock.calls[0]?.[0];
    expect(prompt).toContain("session-1:first");
    expect(prompt).toContain("session-1:second");
    await test.conversation.hangUp();
  } finally {
    test.connect.mockRestore();
    vi.useRealTimers();
  }
});

it("shares one agent task across different tool call IDs for the same spoken turn", async () => {
  vi.useFakeTimers();
  const test = setup();
  try {
    await test.conversation.start();
    const speak = () => {
      test.event({ type: "speech_activity", role: "user", active: true });
      test.event({ type: "speech_activity", role: "user", active: false });
    };
    const request = (callId: string, question: string) =>
      test.event({
        type: "tool_call",
        name: "start_task",
        callId,
        input: { request: question },
      });
    speak();
    request("first", "What is RAM usage at right now?");
    test.event({
      type: "transcript",
      role: "user",
      text: "What is RAM usage at right now?",
      final: true,
    });
    request("duplicate", "Determine the current RAM usage on the computer.");
    await vi.advanceTimersByTimeAsync(0);
    expect(test.dependencies.createTask).toHaveBeenCalledTimes(1);
    expect(test.conversation.snapshot().tasks).toHaveLength(1);
    expect(test.connection.submitToolResult).toHaveBeenCalledWith(
      "duplicate",
      expect.objectContaining({ id: "session-1:first", deduplicated: true }),
      expect.any(String),
    );
    await vi.advanceTimersByTimeAsync(1000);
    expect(test.dependencies.getTask).toHaveBeenCalledTimes(1);
    // The next request's tool call can arrive before its transcript.
    speak();
    request("new-turn", "Check disk usage now.");
    await vi.advanceTimersByTimeAsync(0);
    expect(test.dependencies.createTask).toHaveBeenCalledTimes(2);
    await test.conversation.hangUp();
  } finally {
    test.connect.mockRestore();
    vi.useRealTimers();
  }
});

it("injects and announces a completed task only once when duplicate status watchers finish", async () => {
  vi.useFakeTimers();
  const test = setup();
  vi.mocked(test.dependencies.createTask).mockResolvedValue({
    id: "shared-task",
    status: "queued",
    result: null,
  });
  try {
    await test.conversation.start();
    for (const callId of ["first", "second"]) {
      test.event({ type: "speech_activity", role: "user", active: true });
      test.event({ type: "speech_activity", role: "user", active: false });
      test.event({
        type: "tool_call",
        name: "start_task",
        callId,
        input: { request: "Check memory" },
      });
    }
    await vi.advanceTimersByTimeAsync(3500);
    expect(test.dependencies.getTask).toHaveBeenCalledTimes(2);
    expect(
      test.connection.addHistory.mock.calls.filter(([turns]) =>
        turns.some((turn: { text: string }) => turn.text.includes("Final response:")),
      ),
    ).toHaveLength(1);
    expect(test.connection.requestResponse).toHaveBeenCalledTimes(1);
    test.event({ type: "speech_activity", role: "assistant", active: true });
    test.event({ type: "speech_activity", role: "assistant", active: false });
    await vi.advanceTimersByTimeAsync(5000);
    expect(test.connection.requestResponse).toHaveBeenCalledTimes(1);
    await test.conversation.hangUp();
  } finally {
    test.connect.mockRestore();
    vi.useRealTimers();
  }
});

it("starts new work and adds to a running task through separate tools", async () => {
  vi.useFakeTimers();
  const test = setup();
  vi.mocked(test.dependencies.createTask).mockImplementation(async (id, _question, _t, options) =>
    options?.mode === "add"
      ? {
          id,
          status: "running",
          result: null,
          threadId: options.targetThreadId,
          runId: "run-side",
          joined: true,
        }
      : {
          id,
          status: "queued",
          result: null,
          threadId: "side-1" as never,
          sideChat: true,
          runId: "run-side",
        },
  );
  vi.mocked(test.dependencies.getTask).mockImplementation(async (id, _signal, threadId) => ({
    id,
    status: "completed",
    result: "Both parts are done.",
    ...(threadId === undefined ? {} : { threadId }),
    runId: "run-side",
  }));
  try {
    await test.conversation.start();
    const turn = (callId: string, name: string, args: object) => {
      test.event({ type: "speech_activity", role: "user", active: true });
      test.event({ type: "speech_activity", role: "user", active: false });
      test.event({ type: "tool_call", name, callId, input: args });
    };
    turn("start", "start_task", { request: "Research the pricing pages" });
    await vi.advanceTimersByTimeAsync(0);
    expect(test.dependencies.createTask).toHaveBeenLastCalledWith(
      "session-1:start",
      "Research the pricing pages",
      expect.any(String),
      { mode: "start" },
    );
    expect(test.connection.submitToolResult).toHaveBeenLastCalledWith(
      "start",
      expect.objectContaining({ message: expect.stringContaining("side chat") }),
      expect.any(String),
    );
    turn("unknown", "add_to_task", { instruction: "Also check Europe", task_id: "nope" });
    await vi.advanceTimersByTimeAsync(0);
    expect(test.dependencies.createTask).toHaveBeenCalledTimes(1);
    expect(test.connection.submitToolResult).toHaveBeenLastCalledWith(
      "unknown",
      expect.objectContaining({ error: expect.stringContaining("no task with id nope") }),
      "",
    );
    turn("add", "add_to_task", { instruction: "Also check Europe", task_id: "session-1:start" });
    await vi.advanceTimersByTimeAsync(0);
    expect(test.dependencies.createTask).toHaveBeenLastCalledWith(
      "session-1:add",
      "Also check Europe",
      expect.any(String),
      { mode: "add", targetThreadId: "side-1" },
    );
    expect(test.connection.submitToolResult).toHaveBeenLastCalledWith(
      "add",
      expect.objectContaining({
        message: expect.stringContaining("Added to the work in progress"),
      }),
      expect.any(String),
    );
    expect(
      test.conversation.snapshot().tasks.map(({ sideChat, joined }) => ({ sideChat, joined })),
    ).toEqual([
      { sideChat: true, joined: undefined },
      { sideChat: undefined, joined: true },
    ]);
    await vi.advanceTimersByTimeAsync(1000);
    expect(test.dependencies.getTask).toHaveBeenCalledWith(
      "session-1:start",
      expect.anything(),
      "side-1",
    );
    await vi.advanceTimersByTimeAsync(3500);
    // Both requests finished in the same run, so its result is passed on and announced once.
    expect(
      test.connection.addHistory.mock.calls.filter(([turns]) =>
        turns.some((entry: { text: string }) => entry.text.includes("Final response:")),
      ),
    ).toHaveLength(1);
    expect(test.connection.requestResponse).toHaveBeenCalledTimes(1);
    await test.conversation.hangUp();
  } finally {
    test.connect.mockRestore();
    vi.useRealTimers();
  }
});

it("fits a long conversation into one save, keeping its newest turns and their tasks", () => {
  const turns = Array.from({ length: 400 }, (_, index) => ({
    id: index + 1,
    role: "user" as const,
    text: `${index + 1} ${"é".repeat(2_000)}`,
  }));
  const fitted = fitVoiceConversationRecord({
    id: "long",
    turns,
    tasks: [
      { id: "early", afterTurnId: 2, status: "completed", result: "Early" },
      { id: "late", afterTurnId: 399, status: "completed", result: "x".repeat(10_000) },
    ],
  });
  expect(new TextEncoder().encode(JSON.stringify(fitted)).length).toBeLessThanOrEqual(256 * 1024);
  expect(fitted.turns.at(-1)).toBe(turns.at(-1));
  expect(fitted.turns.length).toBeLessThan(turns.length);
  expect(fitted.tasks.map((task) => task.id)).toEqual(["late"]);
  expect(fitted.tasks[0]!.result).toHaveLength(4_001);
});

it("dismisses a call that never started without muting or claiming a save", async () => {
  const test = setup();
  vi.mocked(test.dependencies.bootstrap).mockRejectedValueOnce(
    new LiveVoiceError({ reason: "rejected-key", engine: "openai" }),
  );
  try {
    await test.conversation.start();
    expect(test.connect).not.toHaveBeenCalled();
    expect(test.conversation.snapshot()).toMatchObject({ phase: "error", unsaved: false });
    expect(mFallback(test.conversation.snapshot().error!)).toBe(
      "OpenAI rejected this API key. Update it in Settings → Labs → Voice mode.",
    );
    test.conversation.toggleMute();
    test.conversation.toggleSpeakerMute();
    expect(test.conversation.snapshot()).toMatchObject({ muted: false, speakerMuted: false });
    await test.conversation.hangUp();
    expect(test.conversation.snapshot()).toMatchObject({ phase: "idle", error: null });
    expect(test.dependencies.finish).not.toHaveBeenCalled();
  } finally {
    test.connect.mockRestore();
  }
});

it("confirms a handoff once: silently when the model already said it is on it", async () => {
  vi.useFakeTimers();
  const test = setup();
  try {
    await test.conversation.start();
    test.event({ type: "speech_activity", role: "user", active: true });
    test.event({ type: "speech_activity", role: "user", active: false });
    test.event({ type: "transcript", role: "assistant", text: "Let me check that." });
    test.event({ type: "tool_call", name: "start_task", callId: "said", input: { request: "A" } });
    await vi.advanceTimersByTimeAsync(0);
    expect(test.connection.submitToolResult).toHaveBeenLastCalledWith(
      "said",
      expect.objectContaining({ id: "session-1:said" }),
      null,
    );
    test.event({ type: "speech_activity", role: "user", active: true });
    test.event({ type: "speech_activity", role: "user", active: false });
    test.event({ type: "tool_call", name: "start_task", callId: "quiet", input: { request: "B" } });
    await vi.advanceTimersByTimeAsync(0);
    expect(test.connection.submitToolResult).toHaveBeenLastCalledWith(
      "quiet",
      expect.objectContaining({ id: "session-1:quiet" }),
      expect.stringContaining("on it"),
    );
  } finally {
    vi.useRealTimers();
    test.connect.mockRestore();
  }
});
