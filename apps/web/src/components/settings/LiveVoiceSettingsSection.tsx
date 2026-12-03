import { useEffect, useRef, useState } from "react";
import * as Option from "effect/Option";
import {
  AuthSettingsWriteScope,
  CLOUD_SPEECH_PROVIDER_NAMES,
  LIVE_VOICE_ENGINES,
  liveVoiceEngineChoice,
  type LiveVoiceConfiguration,
  type LiveVoiceEngineId,
  type LiveVoicePreferences,
} from "@t3tools/contracts";
import {
  getLiveVoiceConfiguration,
  updateLiveVoiceSettings,
} from "@t3tools/client-runtime/voice-input";
import type { EnvironmentPresentation } from "../../state/environments";
import { usePreparedConnection, useEnvironmentScope } from "../../state/session";
import { runEnvironmentSpeech } from "../../speech/runEnvironmentSpeech";
import { SettingsSection, SettingsRow } from "./settingsLayout";
import { CloudVoiceConfiguration } from "./CloudVoiceConfiguration";
import { Button } from "../ui/button";
import {
  Dialog,
  DialogDescription,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { Switch } from "../ui/switch";
import { Input } from "../ui/input";
import { Textarea } from "../ui/textarea";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { msg, T, useGT, useMessages } from "gt-react";

const SAVE_FAILED = msg("Could not save live voice settings. Check the connection and retry.");
const ENGINE_IDS = Object.keys(LIVE_VOICE_ENGINES) as LiveVoiceEngineId[];

export function LiveVoiceSettingsSection({
  environment,
  showEnvironment = false,
}: {
  environment: Pick<EnvironmentPresentation, "environmentId" | "label" | "serverConfig">;
  showEnvironment?: boolean;
}) {
  const { environmentId, label } = environment;
  const gt = useGT();
  const messages = useMessages();
  const prepared = Option.getOrNull(usePreparedConnection(environmentId));
  const canWrite = useEnvironmentScope(environmentId, AuthSettingsWriteScope);
  const [configuration, setConfiguration] = useState<LiveVoiceConfiguration | null>(null);
  // The last configuration the environment accepted; failed saves return to it.
  const saved = useRef<LiveVoiceConfiguration | null>(null);
  const [managingKey, setManagingKey] = useState(false);
  // Holds a msg() string, resolved where it renders so a language switch updates it.
  const [message, setMessage] = useState<string | null>(null);
  const [showSettings, setShowSettings] = useState(false);
  const [settingEnabled, setSettingEnabled] = useState(false);
  const accept = (value: LiveVoiceConfiguration) => {
    saved.current = value;
    setConfiguration(value);
  };
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- reads the environment's voice settings when it connects
  useEffect(() => {
    if (!prepared) return;
    let cancelled = false;
    void runEnvironmentSpeech(getLiveVoiceConfiguration(prepared))
      .then((value) => {
        if (cancelled) return;
        saved.current = value;
        setConfiguration(value);
      })
      .catch(() => {
        if (!cancelled) setMessage(msg("Could not load live voice settings."));
      });
    return () => {
      cancelled = true;
    };
  }, [prepared, saved]);
  const persist = async (preferences: LiveVoicePreferences) => {
    const previous = saved.current;
    if (!prepared || !previous || !canWrite) return;
    setConfiguration({ ...previous, preferences });
    setMessage(null);
    try {
      await runEnvironmentSpeech(updateLiveVoiceSettings(prepared, { preferences }));
      accept(await runEnvironmentSpeech(getLiveVoiceConfiguration(prepared)));
    } catch {
      setConfiguration(previous);
      setMessage(SAVE_FAILED);
    }
  };
  const closeKey = async () => {
    setManagingKey(false);
    if (!prepared) return;
    try {
      accept(await runEnvironmentSpeech(getLiveVoiceConfiguration(prepared)));
    } catch {
      setMessage(msg("Could not load live voice settings."));
    }
  };
  const title = showEnvironment ? gt`Voice mode · ${{ label }}` : gt`Voice mode`;
  const rowId = `live-voice-${environmentId}`;
  if (!configuration)
    return (
      <SettingsRow
        id={rowId}
        title={title}
        description={
          message
            ? messages(message)
            : prepared
              ? gt`Loading…`
              : gt`Connect this environment to configure live voice.`
        }
      />
    );
  const { configured, preferences } = configuration;
  const enabled = environment.serverConfig?.settings.liveVoiceEnabled ?? configuration.enabled;
  const changeEnabled = async (next: boolean) => {
    if (!prepared || !canWrite || !configured || settingEnabled) return;
    setSettingEnabled(true);
    setMessage(null);
    try {
      await runEnvironmentSpeech(updateLiveVoiceSettings(prepared, { enabled: next }));
      accept(await runEnvironmentSpeech(getLiveVoiceConfiguration(prepared)));
    } catch {
      setMessage(SAVE_FAILED);
    }
    setSettingEnabled(false);
  };
  const choice = liveVoiceEngineChoice(preferences);
  const { engine } = choice;
  const company = CLOUD_SPEECH_PROVIDER_NAMES[engine.credential];
  const disabled = !canWrite;
  const voiceLabel = gt({ context: "setting: the assistant's spoken voice" })`Voice`;
  const editPreferences = (
    next: Partial<Pick<LiveVoicePreferences, "language" | "instructions">>,
  ) => setConfiguration({ ...configuration, preferences: { ...preferences, ...next } });
  // Leaving a text field saves its edit; an emptied language is discarded instead.
  const commitText = () => {
    const previous = saved.current;
    if (!previous) return;
    if (!preferences.language.trim()) setConfiguration(previous);
    else if (
      preferences.language !== previous.preferences.language ||
      preferences.instructions !== previous.preferences.instructions
    )
      void persist(preferences);
  };
  return (
    <>
      <SettingsRow
        id={rowId}
        title={title}
        description={
          configured
            ? gt`Talk to a voice assistant while your coding agent works.`
            : gt`Add a voice provider to enable voice mode.`
        }
        status={
          <>
            <Button
              size="xs"
              variant="link"
              disabled={!canWrite}
              onClick={() => (configured ? setShowSettings(true) : setManagingKey(true))}
            >
              {configured ? gt`Voice settings` : gt`Set up voice mode`}
            </Button>
            {message && !showSettings && <span role="status">{messages(message)}</span>}
          </>
        }
        control={
          <Switch
            aria-label={title}
            checked={configured && enabled}
            disabled={disabled || !configured || settingEnabled}
            onCheckedChange={(next) => void changeEnabled(next)}
          />
        }
      />
      <Dialog open={showSettings} onOpenChange={setShowSettings}>
        <DialogPopup className="max-w-2xl">
          <DialogHeader>
            <DialogTitle>{gt`Voice settings`}</DialogTitle>
            <DialogDescription>{label}</DialogDescription>
          </DialogHeader>
          <DialogPanel>
            <SettingsSection title={label} hideTitle>
              <SettingsRow
                title={gt`Voice assistant`}
                description={gt`${{ provider: engine.name }} · Independent of the chat's selected agent.`}
                control={
                  ENGINE_IDS.length > 1 && (
                    <Select
                      value={preferences.engine}
                      disabled={disabled}
                      onValueChange={(id) => {
                        if (!id) return;
                        const next = LIVE_VOICE_ENGINES[id];
                        void persist({
                          ...preferences,
                          engine: id,
                          model: next.models[0],
                          voice: next.voices[0],
                        });
                      }}
                    >
                      <SelectTrigger aria-label={gt`Voice provider`}>
                        <SelectValue>{engine.name}</SelectValue>
                      </SelectTrigger>
                      <SelectPopup>
                        {ENGINE_IDS.map((id) => (
                          <SelectItem key={id} value={id}>
                            {LIVE_VOICE_ENGINES[id].name}
                          </SelectItem>
                        ))}
                      </SelectPopup>
                    </Select>
                  )
                }
              />
              {(["model", "voice"] as const).map((field) => (
                <SettingsRow
                  key={field}
                  title={field === "model" ? gt`Voice model` : voiceLabel}
                  control={
                    <Select
                      value={choice[field]}
                      disabled={disabled}
                      onValueChange={(value) => {
                        if (value) void persist({ ...preferences, [field]: value });
                      }}
                    >
                      <SelectTrigger aria-label={field === "model" ? gt`Voice model` : voiceLabel}>
                        <SelectValue>{choice[field]}</SelectValue>
                      </SelectTrigger>
                      <SelectPopup>
                        {(field === "model" ? engine.models : engine.voices).map((value) => (
                          <SelectItem key={value} value={value}>
                            {value}
                          </SelectItem>
                        ))}
                      </SelectPopup>
                    </Select>
                  }
                />
              ))}
              <SettingsRow
                title={gt`${{ company }} API key`}
                description={configured ? gt`Saved` : gt`Not set`}
                control={
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={disabled}
                    onClick={() => setManagingKey(true)}
                  >
                    {gt`Manage key`}
                  </Button>
                }
              />
              <div className="grid gap-4 p-4">
                <label className="grid gap-2">
                  <span>
                    <T>Spoken response language</T>
                  </span>
                  <Input
                    aria-label={gt`Spoken response language`}
                    disabled={disabled}
                    maxLength={80}
                    value={preferences.language}
                    onChange={(event) => editPreferences({ language: event.target.value })}
                    onBlur={commitText}
                  />
                </label>
                <p className="text-sm text-muted-foreground">
                  <T>
                    Replies stay in this language even when a short word is heard in another
                    language.
                  </T>
                </p>
                <label className="grid gap-2">
                  <span>
                    <T>Additional instructions</T>
                  </span>
                  <Textarea
                    aria-label={gt`Additional voice instructions`}
                    disabled={disabled}
                    maxLength={4000}
                    value={preferences.instructions}
                    placeholder={gt`Tone, pronunciation or other preferences`}
                    onChange={(event) => editPreferences({ instructions: event.target.value })}
                    onBlur={commitText}
                  />
                </label>
                {message && <p role="status">{messages(message)}</p>}
                <p className="text-xs text-muted-foreground">
                  <T>
                    Changes apply to the next voice conversation. API billing is separate from your
                    chat subscription.
                  </T>
                </p>
              </div>
            </SettingsSection>
          </DialogPanel>
        </DialogPopup>
      </Dialog>
      {managingKey && (
        <CloudVoiceConfiguration
          environment={environment}
          provider={engine.credential}
          active={false}
          keyOnly
          {...(!configured && { enableLiveVoice: true as const })}
          close={() => void closeKey()}
        />
      )}
    </>
  );
}
