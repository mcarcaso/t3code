import { voiceConversationTimeline } from "@t3tools/client-runtime/live-voice";
import { EnvironmentId, type VoiceConversationRecord } from "@t3tools/contracts";
import { useEffect, useCallback, useRef, useState, useSyncExternalStore } from "react";
import { useEnvironmentServerConfig } from "../../state/entities";
import { useFocusEffect } from "@react-navigation/native";
import { msg, T, useGT, useMessages, Var, type Msg } from "gt-react-native";
import { Pressable, ScrollView, View, type ScrollViewInstance } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { liveVoiceSession } from "@t3tools/client-runtime/live-voice";
import { AppText as Text } from "../../components/ui/AppText";
import { useScaledTextRole } from "../settings/appearance/useScaledTextRole";
import { SymbolView } from "../../components/ui/AppSymbol";
import { ComposerActionButton } from "../../components/ComposerToolbar";
import { KeyboardStickyView } from "react-native-keyboard-controller";
import type { MenuAction } from "@react-native-menu/menu";
import { useAudioInput } from "react-native-audio-api";
import { Menu } from "../../components/ui/Menu";

/** Picks the call's microphone; mounted only during a call, and shown only with a choice. */
function LiveVoiceMicrophoneMenu() {
  const gt = useGT();
  const { availableInputs, currentInput, selectInput } = useAudioInput();
  if (availableInputs.length < 2) return null;
  const actions: MenuAction[] = [
    { id: "default", title: gt`System default`, state: currentInput === null ? "on" : "off" },
    ...availableInputs.map((device): MenuAction => ({
      id: device.id,
      title: device.name,
      state: currentInput?.id === device.id ? "on" : "off",
    })),
  ];
  return (
    <Menu
      actions={actions}
      onPressAction={({ nativeEvent }) => {
        const device = availableInputs.find((input) => input.id === nativeEvent.event);
        void selectInput(device ?? "default").catch(() => {});
      }}
    >
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={gt`Choose microphone`}
        className="py-3 pr-2"
      >
        <SymbolView name="chevron.down" size={14} />
      </Pressable>
    </Menu>
  );
}

const visibleComposers = new Map<symbol, string>();
const visibilityListeners = new Set<() => void>();
const composerVisibility = {
  subscribe(listener: () => void) {
    visibilityListeners.add(listener);
    return () => {
      visibilityListeners.delete(listener);
    };
  },
  snapshot: () => [...visibleComposers.values()].at(-1) ?? null,
};
function notifyVisibility() {
  for (const listener of visibilityListeners) listener();
}

export function useVoiceCallInProgress() {
  return useSyncExternalStore(liveVoiceSession.subscribe, () => {
    const phase = liveVoiceSession.snapshot().state?.phase;
    return phase === "connecting" || phase === "listening" || phase === "speaking";
  });
}

export function useVoiceModeActive(environmentId: string, threadId: string) {
  return useSyncExternalStore(liveVoiceSession.subscribe, () => {
    const { session, state } = liveVoiceSession.snapshot();
    return (
      session?.environmentId === environmentId &&
      session.threadId === threadId &&
      state !== null &&
      ["connecting", "listening", "speaking", "saving"].includes(state.phase)
    );
  });
}

export function InlineLiveVoiceControls(props: {
  environmentId: string;
  threadId: string;
  composer?: boolean;
}) {
  const key = JSON.stringify([props.environmentId, props.threadId]);
  useFocusEffect(
    useCallback(() => {
      const registration = Symbol();
      visibleComposers.set(registration, key);
      notifyVisibility();
      return () => {
        visibleComposers.delete(registration);
        notifyVisibility();
      };
    }, [key]),
  );
  return <LiveVoiceControls inlineThreadKey={key} composer={props.composer} />;
}

export function LiveVoiceControls({
  inlineThreadKey,
  composer = false,
}: { inlineThreadKey?: string; composer?: boolean | undefined } = {}) {
  const gt = useGT();
  const messages = useMessages();
  const { session, state } = useSyncExternalStore(
    liveVoiceSession.subscribe,
    liveVoiceSession.snapshot,
  );
  const insets = useSafeAreaInsets();
  const visibleThreadKey = useSyncExternalStore(
    composerVisibility.subscribe,
    composerVisibility.snapshot,
  );
  const enabled =
    useEnvironmentServerConfig(session ? EnvironmentId.make(session.environmentId) : null)?.settings
      .liveVoiceEnabled !== false;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- ends the external audio session when a device disables voice on this environment
  useEffect(() => {
    if (!enabled && session) void session.conversation.hangUp();
  }, [enabled, session]);
  if (!session || !state) return null;
  if (state.phase === "idle" && !state.unsaved) return null;
  if (inlineThreadKey ? inlineThreadKey !== visibleThreadKey : visibleThreadKey !== null)
    return null;
  const ControlsContainer = inlineThreadKey ? View : KeyboardStickyView;
  const live = state.phase === "listening" || state.phase === "speaking";
  const stopped = state.phase === "error";
  return (
    <ControlsContainer
      pointerEvents="box-none"
      style={
        inlineThreadKey
          ? composer
            ? { width: "100%" }
            : { alignItems: "flex-end", paddingTop: 8, paddingBottom: 12 }
          : { position: "absolute", bottom: insets.bottom + 80, right: 16 }
      }
    >
      <View
        className={
          composer
            ? "w-full flex-row items-center rounded-full border border-border bg-card px-3 py-2"
            : "flex-row items-center rounded-full border border-border bg-card p-1"
        }
      >
        <Text
          accessibilityLiveRegion="polite"
          className={composer ? "min-w-0 flex-1 px-2 text-sm" : "px-2 text-xs"}
        >
          {state.phase === "connecting"
            ? gt`Connecting…`
            : state.phase === "saving"
              ? gt`Saving…`
              : state.phase === "error"
                ? gt`Voice stopped`
                : state.muted
                  ? gt`Mic muted`
                  : state.phase === "speaking"
                    ? gt({ context: "voice assistant status" })`Speaking`
                    : gt({ context: "voice assistant status" })`Listening`}
        </Text>
        {live && (
          <>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={state.muted ? gt`Unmute microphone` : gt`Mute microphone`}
              accessibilityState={{ selected: state.muted }}
              onPress={() => session.conversation.toggleMute()}
              className="p-3"
            >
              <SymbolView name={state.muted ? "mic.slash" : "mic"} size={20} />
            </Pressable>
            <LiveVoiceMicrophoneMenu />
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={state.speakerMuted ? gt`Unmute speaker` : gt`Mute speaker`}
              accessibilityState={{ selected: state.speakerMuted }}
              onPress={() => session.conversation.toggleSpeakerMute()}
              className="p-3"
            >
              <SymbolView
                name={state.speakerMuted ? "speaker.slash" : "speaker.wave.2"}
                size={20}
              />
            </Pressable>
          </>
        )}
        {(live || state.phase === "connecting") && (
          <ComposerActionButton
            accessibilityLabel={gt`Stop voice conversation`}
            icon="stop.fill"
            variant="danger"
            onPress={() => void session.conversation.hangUp()}
          />
        )}
        {stopped && !state.unsaved && (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={gt`Dismiss`}
            onPress={() => void session.conversation.hangUp()}
            className="p-3"
          >
            <SymbolView name="xmark" size={20} />
          </Pressable>
        )}
      </View>
      {state.error && (
        <Text accessibilityRole="alert" className="max-w-64 text-xs">
          {messages(state.error)}
        </Text>
      )}
      {stopped && state.unsaved && (
        <View className="flex-row gap-4">
          <Pressable
            accessibilityRole="button"
            onPress={() => void session.conversation.saveTranscript()}
          >
            <Text>
              <T>Save transcript</T>
            </Text>
          </Pressable>
          <Pressable
            accessibilityRole="button"
            onPress={() => session.conversation.discardTranscript()}
          >
            <Text>
              <T>Discard</T>
            </Text>
          </Pressable>
        </View>
      )}
    </ControlsContainer>
  );
}

export function useActiveVoiceConversationId(environmentId: string, threadId: string) {
  return useSyncExternalStore(liveVoiceSession.subscribe, () => {
    const { session, state } = liveVoiceSession.snapshot();
    return session?.environmentId === environmentId &&
      session.threadId === threadId &&
      state &&
      (state.error !== null ||
        state.transcript.length > 0 ||
        state.unsaved ||
        ["connecting", "listening", "speaking", "saving"].includes(state.phase))
      ? session.conversation.id()
      : null;
  });
}

export function ActiveVoiceConversationCard({
  environmentId,
  threadId,
}: {
  environmentId: string;
  threadId: string;
}) {
  const messages = useMessages();
  const { session, state } = useSyncExternalStore(
    liveVoiceSession.subscribe,
    liveVoiceSession.snapshot,
  );
  if (
    !session ||
    !state ||
    session.environmentId !== environmentId ||
    session.threadId !== threadId
  )
    return null;
  return (
    <VoiceConversationCard
      conversation={{ id: session.conversation.id(), turns: state.transcript, tasks: state.tasks }}
      active={["connecting", "listening", "speaking"].includes(state.phase)}
      error={state.error && messages(state.error)}
      status={
        state.phase === "idle" && !state.unsaved
          ? "saved"
          : state.phase === "saving"
            ? "saving"
            : state.phase === "connecting"
              ? "connecting"
              : state.phase === "error"
                ? "stopped"
                : "live"
      }
    />
  );
}

type VoiceConversationStatus = "saved" | "saving" | "connecting" | "stopped" | "live";

const conversationStatusLabels: Record<VoiceConversationStatus, string | Msg> = {
  saved: msg({ context: "voice conversation status" })`Saved`,
  saving: msg("Saving…"),
  connecting: msg("Connecting…"),
  stopped: msg({ context: "voice conversation status" })`Stopped`,
  live: msg({ context: "voice conversation status" })`Live`,
};

const taskStatusLabels = {
  queued: msg({ context: "voice agent task status" })`Queued`,
  running: msg({ context: "voice agent task status" })`Working`,
  waiting: msg({ context: "voice agent task status" })`Waiting`,
  completed: msg({ context: "voice agent task status" })`Completed`,
  failed: msg({ context: "voice agent task status" })`Failed`,
};

export function VoiceConversationCard({
  conversation,
  status = "saved",
  error = null,
  active = false,
}: {
  conversation: VoiceConversationRecord;
  status?: VoiceConversationStatus;
  error?: string | null;
  active?: boolean;
}) {
  const expansionKey = `${conversation.id}:${active ? "live" : "ended"}`;
  const [expansion, setExpansion] = useState<{ key: string; value: boolean } | null>(null);
  const expanded = expansion?.key === expansionKey ? expansion.value : active;
  const toggleExpanded = () => setExpansion({ key: expansionKey, value: !expanded });
  const scroll = useRef<ScrollViewInstance>(null);
  const following = useRef(true);
  const bodyStyle = useScaledTextRole("body");
  const gt = useGT();
  const messages = useMessages();
  const statusLabel = messages(conversationStatusLabels[status]);
  return (
    <View className="my-2 overflow-hidden rounded-2xl border border-border bg-card">
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={gt`Voice conversation`}
        accessibilityState={{ expanded }}
        onPress={toggleExpanded}
        className="flex-row items-center justify-between px-4 py-3"
      >
        <Text className="font-t3-medium">
          <T>Voice conversation</T>
        </Text>
        <Text className="text-xs text-foreground-muted">
          {
            // A live call shows its status in the body, so the header only toggles.
            active
              ? expanded
                ? gt`Hide`
                : gt`Show`
              : expanded
                ? gt`${{ status: statusLabel }} · Hide`
                : gt`${{ status: statusLabel }} · Show`
          }
        </Text>
      </Pressable>
      {error && (
        <Text accessibilityRole="alert" selectable className="px-4 pb-3 text-sm">
          <T>
            Voice stopped: <Var>{error}</Var>
          </T>
        </Text>
      )}
      {expanded && (
        <ScrollView
          ref={scroll}
          nestedScrollEnabled
          style={{ height: 320 }}
          contentContainerStyle={{ paddingHorizontal: 12, paddingBottom: 12, gap: 10 }}
          onScroll={(event) => {
            const { contentOffset, contentSize, layoutMeasurement } = event.nativeEvent;
            following.current =
              contentSize.height - contentOffset.y - layoutMeasurement.height < 40;
          }}
          scrollEventThrottle={100}
          onContentSizeChange={() => {
            if (following.current) scroll.current?.scrollToEnd({ animated: false });
          }}
        >
          {conversation.turns.length === 0 && (
            <Text className="text-sm text-foreground-muted">
              {status === "connecting" ? gt`Connecting…` : gt`Listening…`}
            </Text>
          )}
          {voiceConversationTimeline(conversation).map((entry) => {
            if (entry.type === "turn") {
              const line = entry.turn;
              return (
                <View
                  key={`turn:${line.id ?? line.text}`}
                  className={line.role === "user" ? "items-end" : "items-start"}
                >
                  <View
                    className={
                      line.role === "user"
                        ? "max-w-[90%] rounded-xl bg-card-alt px-3 py-2"
                        : "px-1 py-1"
                    }
                  >
                    <Text selectable style={bodyStyle}>
                      {line.text}
                    </Text>
                  </View>
                </View>
              );
            }
            const task = entry.task;
            return (
              <View
                key={`task:${task.id}`}
                className="gap-1 rounded-xl border border-border bg-card-alt p-3"
              >
                <Text className="text-xs font-t3-medium">
                  {(() => {
                    const taskStatus =
                      status === "saved" && !["completed", "failed"].includes(task.status)
                        ? gt({ context: "voice agent task status" })`Sent`
                        : messages(taskStatusLabels[task.status]);
                    if (task.sideChat) return gt`↗ Side chat · ${{ status: taskStatus }}`;
                    if (task.joined) return gt`↗ Added to task · ${{ status: taskStatus }}`;
                    return gt`↗ Chat agent · ${{ status: taskStatus }}`;
                  })()}
                </Text>
                <Text selectable style={bodyStyle}>
                  {task.question ?? gt`Agent request`}
                </Text>
                {task.result && (
                  <Text selectable className="text-sm text-foreground-muted">
                    {task.result}
                  </Text>
                )}
              </View>
            );
          })}
        </ScrollView>
      )}
    </View>
  );
}

export function VoiceAgentRequestCard({ question }: { question: string }) {
  return (
    <View className="my-2 gap-1 rounded-xl border border-border bg-card-alt p-3">
      <Text className="text-xs font-t3-medium text-foreground-muted">
        <T>↗ From voice · Chat agent request</T>
      </Text>
      <Text selectable>{question}</Text>
    </View>
  );
}
