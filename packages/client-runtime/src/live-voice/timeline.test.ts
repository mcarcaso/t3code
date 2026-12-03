import { expect, it } from "vite-plus/test";
import type { VoiceConversationRecord } from "@t3tools/contracts";
import { voiceConversationTimeline } from "./timeline.ts";

const conversation: VoiceConversationRecord = {
  id: "voice",
  turns: [
    { id: 1, role: "user", text: "Check memory" },
    { id: 2, role: "assistant", text: "Queued" },
    { id: 3, role: "user", text: "Meanwhile, let's talk" },
  ],
  tasks: [
    { id: "task", question: "Check memory", afterTurnId: 1, status: "running", result: null },
  ],
};
const order = (value: VoiceConversationRecord) =>
  voiceConversationTimeline(value).map((entry) =>
    entry.type === "turn" ? `turn:${entry.turn.id}` : `task:${entry.task.id}`,
  );

it("keeps an agent request at its original point as speech and task updates continue", () => {
  expect(order(conversation)).toEqual(["turn:1", "task:task", "turn:2", "turn:3"]);
  expect(
    order({
      ...conversation,
      turns: [...conversation.turns, { id: 4, role: "assistant", text: "Of course" }],
      tasks: [{ ...conversation.tasks[0]!, status: "completed", result: "Memory checked" }],
    }),
  ).toEqual(["turn:1", "task:task", "turn:2", "turn:3", "turn:4"]);
});

it("handles requests before the first transcript and saved conversations without anchors", () => {
  expect(
    order({
      ...conversation,
      tasks: [
        { ...conversation.tasks[0]!, id: "early", afterTurnId: 0 },
        { id: "legacy", status: "completed", result: "Done" },
        { ...conversation.tasks[0]!, id: "missing", afterTurnId: 99 },
      ],
    }),
  ).toEqual(["task:early", "turn:1", "turn:2", "turn:3", "task:legacy", "task:missing"]);
});
