import {
  Fragment,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ClipboardEvent,
  type KeyboardEvent,
  type SubmitEvent,
} from "react";
import { invoke, isTauri } from "@tauri-apps/api/core";
import { open } from "@tauri-apps/plugin-dialog";
import { useTranslation } from "react-i18next";
import {
  currentLocale,
  errorMessage,
  message,
  renderMessage,
  type Message,
} from "./i18n";
import { Icon } from "./Icon";
import {
  loadInstructionPresets,
  storeInstructionPresets,
  type InstructionPreset,
} from "./instruction-presets";
import {
  InstructionPresetSettings,
  type PresetDraft,
} from "./InstructionPresetSettings";
import { InstructionsField } from "./InstructionsField";
import {
  chooseParts,
  inspectMedia,
  partLabel,
  presentVideo,
  sourceValue,
  type MediaInfo,
} from "./media";
import { ModelSettings, type ModelSettingsValue } from "./ModelSettings";
import {
  validateModelConnection,
  type ModelConnection,
  type ModelPurpose,
} from "./models";
import { outputLanguages } from "./output-language";
import { SettingsPage } from "./SettingsPage";
import { TaskList } from "./TaskList";
import {
  TaskQueue,
  type PromptFile,
  type Task,
  type TaskDraft,
  type TaskRecovery,
  type OutputFormat,
} from "./tasks";
import {
  isLocalAudio,
  localMediaExtensions,
  parseVideoLink,
  type VideoSource,
} from "./video-source";
import logoUrl from "../design/lectavia-logo.svg";
import "./App.css";

type SourceMode = "link" | "local";
type FolderStatus = "unselected" | "checking" | "ready" | "error";
type SettingsEntry =
  | { kind: "general" }
  | { kind: "audioChunk"; onRetry: () => Promise<void> }
  | {
      kind: "models";
      purpose?: ModelPurpose;
      onRetry?: () => Promise<void>;
    }
  | { kind: "presets"; draft: PresetDraft };

const desktop = isTauri();
const FOLDER_STORAGE_KEY = "lectavia.output-directory";
const queue = new TaskQueue();
const modelPurposes = ["asr", "llm"] as const;

function modelReady(connection?: ModelConnection) {
  if (!connection) return false;
  const errors = validateModelConnection(connection);
  return !errors.baseUrl && !errors.apiKey && !errors.model;
}

function rememberedFolder(): string {
  try {
    return localStorage.getItem(FOLDER_STORAGE_KEY) ?? "";
  } catch {
    return "";
  }
}

function rememberFolder(path: string): void {
  try {
    localStorage.setItem(FOLDER_STORAGE_KEY, path);
  } catch {
    // The selected directory still works when storage is unavailable.
  }
}

export default function App({
  initialSettings,
  settingsError,
}: {
  initialSettings: ModelSettingsValue | null;
  settingsError?: Message;
}) {
  const { t } = useTranslation();
  const locale = currentLocale();
  const [sourceMode, setSourceMode] = useState<SourceMode>("link");
  const [focusedSourceTab, setFocusedSourceTab] = useState<SourceMode>();
  const [link, setLink] = useState("");
  const [media, setMedia] = useState<MediaInfo | null>(null);
  const [selectedParts, setSelectedParts] = useState<string[]>([]);
  const [previewing, setPreviewing] = useState(false);
  const [sourceError, setSourceError] = useState<Message>();
  const [formError, setFormError] = useState(settingsError);
  const [folder, setFolder] = useState("");
  const [folderStatus, setFolderStatus] = useState<FolderStatus>(
    desktop ? "checking" : "unselected",
  );
  const [folderError, setFolderError] = useState<Message>();
  const [format, setFormat] = useState<OutputFormat>("md");
  const [outputLanguage, setOutputLanguage] = useState("application");
  const [draftInstructions, setDraftInstructions] = useState("");
  const [importedPrompt, setImportedPrompt] = useState<PromptFile | null>(null);
  const [presets, setPresets] = useState(loadInstructionPresets);
  const [presetId, setPresetId] = useState("");
  const [instructionsError, setInstructionsError] = useState<Message>();
  const [settings, setSettings] = useState(initialSettings);
  const [settingsEntry, setSettingsEntry] = useState<SettingsEntry>();
  const [savingModels, setSavingModels] = useState(false);
  const [queueing, setQueueing] = useState(false);
  const composer = useRef<HTMLElement>(null);
  const returnFocus = useRef<() => void>(undefined);
  const restoreDialog = useRef<HTMLDialogElement>(null);
  const pendingRestore = useRef<TaskDraft>(undefined);
  const workspaceRevision = useRef(0);
  const linkInput = useRef<HTMLInputElement>(null);
  const requestId = useRef(0);
  const previewKey = useRef("");
  const settingsOpen = settingsEntry !== undefined;
  const modelEntry =
    settingsEntry?.kind === "models" ? settingsEntry : undefined;
  const presetEntry =
    settingsEntry?.kind === "presets" ? settingsEntry : undefined;
  const preset = presets.find((entry) => entry.id === presetId);
  const prompt = preset ? preset.prompt : importedPrompt;
  const instructions = prompt
    ? ""
    : (preset?.instructions ?? draftInstructions);
  const canSavePreset = Boolean(
    !preset && (prompt?.content ?? instructions).trim(),
  );
  const selected = new Set(selectedParts);
  const localMedia = media?.source.kind === "local";
  const localAudio =
    media?.source.kind === "local" && isLocalAudio(media.source.path);
  const folderReady = folderStatus === "ready" && Boolean(folder);
  const modelReadiness = {
    asr: modelReady(settings?.asr),
    llm: modelReady(settings?.llm),
  };
  const modelsReady = modelReadiness.asr && modelReadiness.llm;
  const canGenerate = Boolean(
    desktop &&
    !previewing &&
    !queueing &&
    media &&
    selected.size &&
    folderReady &&
    modelsReady,
  );

  const missing: string[] = [];
  if (!media) {
    missing.push(
      t(
        sourceError
          ? sourceMode === "link"
            ? "workspace.need.checkLink"
            : "workspace.need.reselectFile"
          : sourceMode === "link" && link.trim()
            ? "workspace.need.parse"
            : "workspace.need.source",
      ),
    );
  } else if (selected.size === 0) {
    missing.push(t("workspace.need.parts"));
  }
  if (!folderReady && folderStatus !== "checking") {
    missing.push(t("workspace.need.folder"));
  }

  const nextStep =
    desktop && !previewing && !queueing && missing.length > 0
      ? t("workspace.next", {
          steps: new Intl.ListFormat(locale).format(missing),
        })
      : undefined;

  useLayoutEffect(() => {
    if (settingsOpen) return;
    const focus = returnFocus.current;
    returnFocus.current = undefined;
    focus?.();
  }, [settingsOpen]);

  useEffect(() => {
    if (!desktop) return;

    const previous = rememberedFolder();
    if (!previous) {
      setFolderStatus("unselected");
      return;
    }

    let active = true;
    const revision = workspaceRevision.current;
    async function restoreFolder() {
      try {
        await invoke("validate_output_directory", { directory: previous });
        if (!active || revision !== workspaceRevision.current) return;
        setFolder(previous);
        setFolderStatus("ready");
      } catch {
        if (!active || revision !== workspaceRevision.current) return;
        setFolderStatus("error");
        setFolderError(message("error.unavailableFolder"));
      }
    }

    void restoreFolder();
    return () => {
      active = false;
    };
  }, []);

  function clearPreview() {
    requestId.current += 1;
    previewKey.current = "";
    setPreviewing(false);
    setMedia(null);
    setSelectedParts([]);
    setSourceError(undefined);
  }

  async function preview(source: VideoSource, partNumbers?: number[] | null) {
    const key = sourceValue(source);
    if (previewKey.current === key && partNumbers === undefined) return;

    clearPreview();
    setFormError(undefined);
    const id = requestId.current;
    previewKey.current = key;
    setPreviewing(true);

    try {
      const info = await inspectMedia(source);
      if (id !== requestId.current) return;
      setMedia(info);
      setSelectedParts(chooseParts(info, partNumbers));
    } catch (error) {
      if (id !== requestId.current) return;
      previewKey.current = "";
      setSourceError(errorMessage(error));
    } finally {
      if (id === requestId.current) setPreviewing(false);
    }
  }

  function previewLink(value: string) {
    if (!value.trim()) return;

    const source = parseVideoLink(value);
    if (!source) {
      setSourceError(message("error.invalidVideoLink"));
      return;
    }
    void preview(source);
  }

  function changeLink(value: string) {
    setLink(value);
    clearPreview();
  }

  function pasteLink(event: ClipboardEvent<HTMLInputElement>) {
    const value = event.clipboardData.getData("text");
    const source = parseVideoLink(value);
    if (!source) return;

    event.preventDefault();
    setLink(value);
    void preview(source);
  }

  function submitLink(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    previewLink(link);
  }

  function switchSource(mode: SourceMode) {
    if (mode === sourceMode) return;
    setSourceMode(mode);
    setLink("");
    clearPreview();
    setFormError(undefined);
  }

  function navigateSourceTabs(event: KeyboardEvent<HTMLDivElement>) {
    const tabs = Array.from(
      event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="tab"]'),
    );
    const current = tabs.findIndex((tab) => tab === event.target);
    if (current < 0) return;

    const previous = (current + tabs.length - 1) % tabs.length;
    const next = (current + 1) % tabs.length;
    const keyTargets: Record<string, number> = {
      ArrowLeft: previous,
      ArrowRight: next,
      Home: 0,
      End: tabs.length - 1,
    };
    const target = tabs[keyTargets[event.key]];
    if (!target) return;

    event.preventDefault();
    target.focus();
  }

  async function chooseLocalMedia() {
    const revision = workspaceRevision.current;
    try {
      const path = await open({
        title: t("media.fileDialog"),
        multiple: false,
        filters: [
          {
            name: t("media.fileFilter"),
            extensions: localMediaExtensions,
          },
        ],
      });

      if (path && revision === workspaceRevision.current) {
        setLink("");
        void preview({ kind: "local", path });
      }
    } catch {
      if (revision !== workspaceRevision.current) return;
      setSourceError(message("error.openMediaDialog"));
    }
  }

  async function chooseFolder() {
    const revision = workspaceRevision.current;
    try {
      const path = await open({
        title: t("output.chooseDialog"),
        directory: true,
        multiple: false,
        defaultPath: folder || undefined,
      });
      if (!path || revision !== workspaceRevision.current) return;

      setFormError(undefined);
      setFolderError(undefined);
      setFolderStatus("checking");
      try {
        await invoke("validate_output_directory", { directory: path });
        if (revision !== workspaceRevision.current) return;
        setFolder(path);
        setFolderStatus("ready");
        rememberFolder(path);
      } catch (error) {
        if (revision !== workspaceRevision.current) return;
        setFolderStatus(folderStatus);
        setFolderError(
          message("error.chooseAnotherFolder", { cause: errorMessage(error) }),
        );
      }
    } catch {
      if (revision !== workspaceRevision.current) return;
      setFolderError(message("error.openFolderDialog"));
    }
  }

  function pickPromptFile() {
    return invoke<PromptFile | null>("choose_prompt_file", {
      title: t("output.promptDialog"),
      filterName: t("common.markdownFilter"),
    });
  }

  async function choosePrompt() {
    const revision = workspaceRevision.current;
    setInstructionsError(undefined);
    try {
      const file = await pickPromptFile();
      if (file && revision === workspaceRevision.current) {
        setImportedPrompt(file);
        setPresetId("");
      }
    } catch (error) {
      if (revision !== workspaceRevision.current) return;
      setInstructionsError(errorMessage(error));
    }
  }

  function changeInstructions(text: string) {
    setDraftInstructions(text);
    setImportedPrompt(null);
    setPresetId("");
    setInstructionsError(undefined);
  }

  function removePrompt() {
    setImportedPrompt(null);
    setPresetId("");
    setInstructionsError(undefined);
  }

  function updatePresets(next: InstructionPreset[]) {
    storeInstructionPresets(next);
    setPresets(next);
    setPresetId((id) => (next.some((entry) => entry.id === id) ? id : ""));
  }

  function openSettings(entry: SettingsEntry, focus: () => void) {
    returnFocus.current = focus;
    setSettingsEntry(entry);
  }

  function closeSettings() {
    setSettingsEntry(undefined);
  }

  function savePreset(focusEditor: () => void) {
    if (!canSavePreset) return;
    setInstructionsError(undefined);
    openSettings(
      { kind: "presets", draft: { instructions, prompt } },
      focusEditor,
    );
  }

  async function saveModelSettings(next: ModelSettingsValue) {
    setSavingModels(true);
    try {
      if (desktop) {
        await invoke("save_model_settings", { settings: next });
      }
      setSettings(next);
      setFormError(undefined);
    } finally {
      setSavingModels(false);
    }
  }

  function removeVideo() {
    setLink("");
    clearPreview();
    if (sourceMode === "link") linkInput.current?.focus();
  }

  function restoreRequest({ request, prompt_name, video }: TaskDraft) {
    workspaceRevision.current += 1;

    const source = parseVideoLink(request.video) ?? {
      kind: "local",
      path: request.video,
    };
    setSourceMode(source.kind === "local" ? "local" : "link");
    setLink(source.kind === "local" ? "" : request.video);
    if (video) {
      clearPreview();
      const media = presentVideo(video, source);
      previewKey.current = sourceValue(source);
      setMedia(media);
      setSelectedParts(chooseParts(media, request.parts));
    } else {
      void preview(source, request.parts);
    }
    const text = request.instructions ?? "";
    setDraftInstructions(prompt_name ? "" : text);
    setImportedPrompt(
      prompt_name ? { name: prompt_name, content: text } : null,
    );
    setPresetId("");
    setInstructionsError(undefined);
    setFolder(request.output_directory);
    setFolderStatus("ready");
    setFolderError(undefined);
    setFormat(request.format ?? "md");
    setOutputLanguage(request.output_language ?? "application");
    setFormError(undefined);
    composer.current?.focus();
  }

  async function restoreTask(taskId: string) {
    let draft: TaskDraft;
    try {
      draft = await queue.getRequest(taskId);
    } catch (error) {
      setFormError(errorMessage(error));
      return;
    }

    if (
      link.trim() ||
      media ||
      draftInstructions.trim() ||
      importedPrompt ||
      presetId ||
      format !== "md" ||
      outputLanguage !== "application" ||
      (folder && folder !== draft.request.output_directory)
    ) {
      const dialog = restoreDialog.current;
      if (dialog && !dialog.open) {
        pendingRestore.current = draft;
        dialog.returnValue = "";
        dialog.showModal();
      }
      return;
    }

    restoreRequest(draft);
  }

  function finishRestore(dialog: HTMLDialogElement) {
    if (dialog.open) return;
    const draft = pendingRestore.current;
    const confirmed = dialog.returnValue === "restore";
    pendingRestore.current = undefined;
    dialog.returnValue = "";

    if (confirmed && draft) restoreRequest(draft);
  }

  async function recoverTask(
    task: Task,
    action: TaskRecovery,
    onRetried: () => void,
  ) {
    async function retryAfterSaving() {
      try {
        await queue.retry(task.id);
      } catch (error) {
        setFormError(errorMessage(error));
      }
    }

    if (action === "audioChunk") {
      openSettings(
        { kind: "audioChunk", onRetry: retryAfterSaving },
        onRetried,
      );
      return;
    }
    if (action !== "outputDirectory") {
      openSettings(
        {
          kind: "models",
          purpose: action,
          onRetry: retryAfterSaving,
        },
        onRetried,
      );
      return;
    }

    let path: string | null;
    try {
      path = await open({
        title: t("output.chooseDialog"),
        directory: true,
        multiple: false,
        defaultPath: folderReady ? folder : undefined,
      });
    } catch {
      throw message("error.openFolderDialog");
    }
    if (!path) return;

    const directory = await invoke<string>("validate_output_directory", {
      directory: path,
    });
    if (await queue.retry(task.id, { outputDirectory: directory })) onRetried();
  }

  async function generate() {
    if (!canGenerate || !media) return;

    const revision = workspaceRevision.current;
    setFormError(undefined);
    setFolderError(undefined);
    setQueueing(true);
    try {
      const parts = media.parts.flatMap((part) =>
        selected.has(part.id) && part.number !== undefined ? [part.number] : [],
      );
      await queue.enqueue(
        {
          request_id: crypto.randomUUID(),
          video: sourceValue(media.source),
          parts: parts.length ? parts : undefined,
          output_directory: folder,
          locale,
          output_language:
            outputLanguage === "application" ? locale : outputLanguage,
          format,
          instructions: (prompt?.content ?? instructions).trim() || undefined,
        },
        prompt?.name,
      );
      if (revision === workspaceRevision.current) rememberFolder(folder);
    } catch (error) {
      if (revision !== workspaceRevision.current) return;
      setFormError(message("error.generation", { cause: errorMessage(error) }));
    } finally {
      setQueueing(false);
    }
  }

  return (
    <>
      <header className="top-bar">
        <div className="app-width app-header">
          <h1 className="brand">
            <span className="brand-mark" aria-hidden="true">
              <img src={logoUrl} alt="" />
            </span>
            Lectavia
          </h1>
          <button
            type="button"
            className="settings-navigation"
            disabled={savingModels}
            onClick={(event) => {
              if (settingsOpen) {
                closeSettings();
              } else {
                const button = event.currentTarget;
                openSettings({ kind: "general" }, () => button.focus());
              }
            }}
          >
            <Icon name={settingsOpen ? "back" : "settings"} />
            {t(settingsOpen ? "settings.backToWorkspace" : "settings.title")}
          </button>
        </div>
      </header>
      {settingsOpen && (
        <SettingsPage
          focusTitle={settingsEntry.kind === "general"}
          onAudioChunkSaved={
            settingsEntry.kind === "audioChunk"
              ? () => {
                  void settingsEntry.onRetry();
                  closeSettings();
                }
              : undefined
          }
        >
          <ModelSettings
            value={settings}
            saving={savingModels}
            focusOnOpen={Boolean(modelEntry)}
            purpose={modelEntry?.purpose}
            retryAfterSave={Boolean(modelEntry?.onRetry)}
            onSave={saveModelSettings}
            onSaved={
              modelEntry
                ? () => {
                    void modelEntry.onRetry?.();
                    closeSettings();
                  }
                : undefined
            }
            onCancel={modelEntry ? closeSettings : undefined}
          />
          <InstructionPresetSettings
            presets={presets}
            onChange={updatePresets}
            onPickFile={desktop ? pickPromptFile : undefined}
            saveDraft={
              presetEntry && {
                draft: presetEntry.draft,
                onSaved: (id) => {
                  setPresetId(id);
                  closeSettings();
                },
                onCancel: closeSettings,
              }
            }
          />
        </SettingsPage>
      )}
      <main className="app-width app-main" hidden={settingsOpen}>
        {!desktop && <p className="notice">{t("workspace.desktopRequired")}</p>}
        <div className="workspace">
          <section
            ref={composer}
            tabIndex={-1}
            className="composer"
            aria-label={t("workspace.label")}
          >
            <div className="composer-body">
              <section
                className="source-section"
                aria-labelledby="input-heading"
              >
                <header className="source-heading">
                  <h2 id="input-heading">{t("media.choose")}</h2>
                  <div
                    className="source-tabs"
                    role="tablist"
                    aria-label={t("media.source")}
                    onKeyDown={navigateSourceTabs}
                    onBlur={(event) => {
                      if (!event.currentTarget.contains(event.relatedTarget)) {
                        setFocusedSourceTab(undefined);
                      }
                    }}
                  >
                    <button
                      id="link-tab"
                      type="button"
                      role="tab"
                      aria-selected={sourceMode === "link"}
                      aria-controls="source-panel"
                      tabIndex={
                        (focusedSourceTab ?? sourceMode) === "link" ? 0 : -1
                      }
                      data-active={sourceMode === "link"}
                      onFocus={() => setFocusedSourceTab("link")}
                      onClick={() => switchSource("link")}
                    >
                      <Icon name="link" />
                      {t("media.linkTab")}
                    </button>
                    <button
                      id="local-tab"
                      type="button"
                      role="tab"
                      aria-selected={sourceMode === "local"}
                      aria-controls="source-panel"
                      tabIndex={
                        (focusedSourceTab ?? sourceMode) === "local" ? 0 : -1
                      }
                      data-active={sourceMode === "local"}
                      onFocus={() => setFocusedSourceTab("local")}
                      onClick={() => switchSource("local")}
                    >
                      <Icon name="folder" />
                      {t("media.localTab")}
                    </button>
                  </div>
                </header>
                <div className="source-controls">
                  <div
                    id="source-panel"
                    className="source-panel"
                    role="tabpanel"
                    aria-labelledby={
                      sourceMode === "link" ? "link-tab" : "local-tab"
                    }
                  >
                    {sourceMode === "link" ? (
                      <form onSubmit={submitLink} noValidate>
                        <label className="source-label" htmlFor="video-url">
                          {t("media.linkLabel")}
                        </label>
                        <div className="link-row">
                          <div className="link-field">
                            <Icon name="link" />
                            <input
                              ref={linkInput}
                              id="video-url"
                              name="video-url"
                              type="url"
                              autoCapitalize="none"
                              autoCorrect="off"
                              spellCheck={false}
                              placeholder={t("media.linkPlaceholder")}
                              value={link}
                              disabled={!desktop}
                              aria-invalid={Boolean(link && sourceError)}
                              aria-describedby={
                                link && sourceError ? "source-error" : undefined
                              }
                              onBlur={() => previewLink(link)}
                              onPaste={pasteLink}
                              onChange={(event) =>
                                changeLink(event.target.value)
                              }
                            />
                          </div>
                          <button
                            type="submit"
                            className="parse-button"
                            disabled={!desktop || !link.trim() || previewing}
                          >
                            {t(
                              previewing ? "media.inspecting" : "media.inspect",
                            )}
                          </button>
                        </div>
                      </form>
                    ) : (
                      <button
                        type="button"
                        className="local-picker"
                        onClick={chooseLocalMedia}
                        disabled={!desktop}
                      >
                        <span className="local-picker-icon">
                          <Icon name="folder" />
                        </span>
                        <span className="local-picker-copy">
                          <strong>
                            {t(
                              localMedia
                                ? "media.reselectFile"
                                : "media.chooseFile",
                            )}
                          </strong>
                          <small>{t("media.formats")}</small>
                        </span>
                        <Icon name="arrow" />
                      </button>
                    )}
                  </div>
                  {previewing && (
                    <div
                      className="media media-loading media-heading enter"
                      role="status"
                    >
                      <span className="media-fallback" aria-hidden="true" />
                      <div className="media-title">
                        <p className="muted">{t("media.loading")}</p>
                        <span className="skeleton-line" aria-hidden="true" />
                      </div>
                    </div>
                  )}
                  {sourceError && (
                    <p id="source-error" className="error" role="alert">
                      {renderMessage(t, sourceError)}
                    </p>
                  )}
                  {media && (
                    <div className="media enter" key={previewKey.current}>
                      <div className="media-heading">
                        {media.thumbnail && (
                          <img
                            src={media.thumbnail}
                            alt=""
                            referrerPolicy="no-referrer"
                          />
                        )}
                        {!media.thumbnail && (
                          <span className="media-fallback">
                            <Icon name={localAudio ? "waveform" : "video"} />
                          </span>
                        )}
                        <div className="media-title">
                          <p className="media-ready">
                            <Icon name="check" />
                            {t("media.ready")}
                          </p>
                          <h3>
                            {media.sourceUrl ? (
                              <a
                                className="media-link"
                                href={media.sourceUrl}
                                target="_blank"
                                rel="noopener noreferrer"
                                title={t("media.openInBrowser")}
                              >
                                {media.title}
                              </a>
                            ) : (
                              media.title
                            )}
                          </h3>
                          <p className="muted">
                            {media.uploader ??
                              (localMedia
                                ? t(
                                    localAudio
                                      ? "media.localAudio"
                                      : "media.localVideo",
                                  )
                                : t("media.partsCount", {
                                    count: media.parts.length,
                                  }))}
                          </p>
                        </div>
                        <button
                          type="button"
                          className="quiet icon-button"
                          aria-label={t("media.remove")}
                          title={t("media.remove")}
                          onClick={removeVideo}
                        >
                          <Icon name="close" />
                        </button>
                      </div>
                      {media.multipart && (
                        <fieldset className="parts">
                          <legend>{t("media.selectParts")}</legend>
                          <div className="parts-heading">
                            <p className="muted" role="status">
                              {t("media.selected", {
                                selected: selected.size,
                                total: media.parts.length,
                              })}
                            </p>
                            <button
                              type="button"
                              className="quiet"
                              onClick={() =>
                                setSelectedParts(
                                  selected.size === media.parts.length
                                    ? []
                                    : media.parts.map((part) => part.id),
                                )
                              }
                            >
                              {t(
                                selected.size === media.parts.length
                                  ? "media.deselectAll"
                                  : "media.selectAll",
                              )}
                            </button>
                          </div>
                          <div className="parts-list">
                            {media.parts.map((part) => (
                              <label className="checkbox" key={part.id}>
                                <input
                                  type="checkbox"
                                  checked={selected.has(part.id)}
                                  onChange={(event) => {
                                    const checked = event.target.checked;
                                    setSelectedParts((current) =>
                                      checked
                                        ? [...current, part.id]
                                        : current.filter(
                                            (id) => id !== part.id,
                                          ),
                                    );
                                  }}
                                />
                                {partLabel(part, t)}
                              </label>
                            ))}
                          </div>
                        </fieldset>
                      )}
                    </div>
                  )}
                </div>
              </section>
              <section
                className="output-section"
                aria-labelledby="output-heading"
              >
                <h2 id="output-heading" className="section-heading">
                  <Icon name="document" />
                  {t("output.settings")}
                </h2>
                <div className="output-fields">
                  <InstructionsField
                    presets={presets}
                    presetId={presetId}
                    instructions={instructions}
                    prompt={prompt}
                    error={instructionsError}
                    canSavePreset={canSavePreset}
                    canImport={desktop}
                    onSelectPreset={(id) => {
                      setPresetId(id);
                      setInstructionsError(undefined);
                    }}
                    onChange={changeInstructions}
                    onSavePreset={savePreset}
                    onImport={choosePrompt}
                    onRemovePrompt={removePrompt}
                  />
                  <div className="options">
                    <div
                      className="option"
                      role="group"
                      aria-labelledby="output-folder-label"
                    >
                      <span className="option-label" id="output-folder-label">
                        {t("output.location")}
                      </span>
                      <div className="directory-choice">
                        {folder && (
                          <p
                            className="directory-path"
                            id="output-folder-path"
                            title={folder}
                          >
                            <Icon name="folder" />
                            <span>{folder}</span>
                          </p>
                        )}
                        <button
                          type="button"
                          aria-describedby={
                            folder ? "output-folder-path" : undefined
                          }
                          onClick={chooseFolder}
                          disabled={
                            !desktop || folderStatus === "checking" || queueing
                          }
                        >
                          {t(
                            folderStatus === "checking"
                              ? "output.checkingFolder"
                              : folder
                                ? "output.changeLocation"
                                : "output.chooseFolder",
                          )}
                        </button>
                      </div>
                      {folderError && (
                        <p className="error field-error" role="alert">
                          {renderMessage(t, folderError)}
                        </p>
                      )}
                    </div>
                    <div className="option">
                      <label htmlFor="output-language">
                        {t("output.language")}
                      </label>
                      <select
                        name="output-language"
                        id="output-language"
                        value={outputLanguage}
                        onChange={(event) =>
                          setOutputLanguage(event.target.value)
                        }
                      >
                        <option value="application">
                          {t("output.followApplicationLanguage")}
                        </option>
                        {outputLanguages.map((language) => (
                          <option key={language} value={language}>
                            {t(`outputLanguage.${language}`)}
                          </option>
                        ))}
                        {outputLanguage !== "application" &&
                          !outputLanguages.some(
                            (language) => language === outputLanguage,
                          ) && (
                            <option value={outputLanguage}>
                              {outputLanguage}
                            </option>
                          )}
                      </select>
                    </div>
                    <div className="option">
                      <label htmlFor="output-format">
                        {t("output.format")}
                      </label>
                      <select
                        name="output-format"
                        id="output-format"
                        value={format}
                        onChange={(event) =>
                          setFormat(event.target.value === "txt" ? "txt" : "md")
                        }
                      >
                        <option value="md">{t("common.markdown")}</option>
                        <option value="txt">{t("common.plainText")}</option>
                      </select>
                    </div>
                  </div>
                </div>
              </section>
            </div>
            <section className="action-panel" aria-label={t("output.generate")}>
              {formError && (
                <p className="error" role="alert">
                  {renderMessage(t, formError)}
                </p>
              )}
              {(settings || nextStep || desktop) && (
                <div className="action-details">
                  {desktop && (
                    <dl className="model-summary" id="workspace-model-status">
                      {modelPurposes.map((purpose) => (
                        <Fragment key={purpose}>
                          <dt>{t(`model.purpose.${purpose}`)}</dt>
                          <dd>
                            {modelReadiness[purpose] ? (
                              <code>{settings?.[purpose].model}</code>
                            ) : (
                              <button
                                type="button"
                                className="quiet readiness-action"
                                aria-label={t("workspace.configureModel", {
                                  purpose: t(`model.purpose.${purpose}`),
                                })}
                                onClick={(event) => {
                                  const button = event.currentTarget;
                                  openSettings(
                                    { kind: "models", purpose },
                                    () => {
                                      if (button.isConnected) button.focus();
                                      else composer.current?.focus();
                                    },
                                  );
                                }}
                              >
                                {t("workspace.setupModel")}
                              </button>
                            )}
                          </dd>
                        </Fragment>
                      ))}
                    </dl>
                  )}
                  {nextStep && (
                    <div className="readiness">
                      <Icon name="warning" />
                      <p id="next-step" role="status">
                        {nextStep}
                      </p>
                    </div>
                  )}
                </div>
              )}
              <button
                type="button"
                className="primary generate"
                disabled={!canGenerate && !queueing}
                aria-disabled={queueing || undefined}
                aria-describedby={
                  [
                    nextStep && "next-step",
                    desktop && !modelsReady && "workspace-model-status",
                  ]
                    .filter(Boolean)
                    .join(" ") || undefined
                }
                onClick={() => void generate()}
              >
                <span>
                  {t(queueing ? "output.queueing" : "output.generate")}
                </span>
                <Icon name="arrow" />
              </button>
            </section>
          </section>
          <TaskList
            queue={queue}
            onRestore={restoreTask}
            onRecover={recoverTask}
          />
        </div>
      </main>
      <dialog
        ref={restoreDialog}
        className="settings-dialog confirmation-dialog"
        aria-labelledby="restore-title"
        aria-describedby="restore-description"
        onClose={(event) => finishRestore(event.currentTarget)}
      >
        <form method="dialog" className="settings-form">
          <header className="settings-header">
            <div>
              <h2 id="restore-title">{t("restore.title")}</h2>
              <p id="restore-description" className="muted">
                {t("restore.description")}
              </p>
            </div>
          </header>
          <div className="settings-footer">
            <div className="actions settings-actions">
              <button type="submit" value="cancel" autoFocus>
                {t("common.cancel")}
              </button>
              <button type="submit" value="restore" className="primary">
                {t("restore.confirm")}
              </button>
            </div>
          </div>
        </form>
      </dialog>
    </>
  );
}
