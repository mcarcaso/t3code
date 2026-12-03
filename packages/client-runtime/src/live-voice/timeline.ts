import type { VoiceConversationRecord } from "@t3tools/contracts";

type VoiceConversationEntry =
  | { type: "turn"; turn: VoiceConversationRecord["turns"][number] }
  | { type: "task"; task: VoiceConversationRecord["tasks"][number] };

export function voiceConversationTimeline(
  conversation: VoiceConversationRecord,
): VoiceConversationEntry[] {
  const tasksByTurn = new Map<number, VoiceConversationRecord["tasks"][number][]>();
  const turnIds = new Set(
    conversation.turns.flatMap((turn) => (turn.id === undefined ? [] : [turn.id])),
  );
  const unanchored: VoiceConversationRecord["tasks"][number][] = [];
  for (const task of conversation.tasks) {
    if (
      task.afterTurnId === undefined ||
      (task.afterTurnId !== 0 && !turnIds.has(task.afterTurnId))
    ) {
      unanchored.push(task);
      continue;
    }
    const tasks = tasksByTurn.get(task.afterTurnId) ?? [];
    tasks.push(task);
    tasksByTurn.set(task.afterTurnId, tasks);
  }
  const entries: VoiceConversationEntry[] = [];
  const appendTasks = (tasks: ReadonlyArray<VoiceConversationRecord["tasks"][number]>) => {
    for (const task of tasks) entries.push({ type: "task", task });
  };
  appendTasks(tasksByTurn.get(0) ?? []);
  for (const turn of conversation.turns) {
    entries.push({ type: "turn", turn });
    if (turn.id !== undefined) appendTasks(tasksByTurn.get(turn.id) ?? []);
  }
  appendTasks(unanchored);
  return entries;
}
