import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Clapperboard, FolderOpen, Moon, PanelLeftOpen, Sparkles, Sun, Trash2 } from "lucide-react";
import { ClipCard } from "@/components/ClipCard";
import { ClipdotLogo } from "@/components/ClipdotLogo";
import {
  ClipEditorDialog,
  type ClipEditPayload,
  type EditorTab,
  type ThumbnailGeneratePayload,
} from "@/components/ClipEditorDialog";
import { HeroWorkspace } from "@/components/HeroWorkspace";
import { ManualStudioDrawer } from "@/components/ManualStudioDrawer";
import { FACE_CORNER_COORDS, Sidebar, type FaceCornerPreset } from "@/components/Sidebar";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Separator } from "@/components/ui/separator";
import type {
  ActiveVideoMeta,
  AiProvider,
  BootstrapResponse,
  ClipJobGroup,
  LayoutMode,
  LocalVideoInfo,
  RenderedClip,
  SourceType,
  ThemeMode,
  UsageStats,
} from "@/types";

function getInitialTheme(): ThemeMode {
  try {
    const saved = localStorage.getItem("clipdot-theme");
    if (saved === "dark" || saved === "light") return saved;
  } catch {
    // ignore storage errors
  }
  return "light";
}

export function App() {
  const [bootstrap, setBootstrap] = useState<BootstrapResponse | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [sidebarOpen, setSidebarOpen] = useState(true);
  const [theme, setTheme] = useState<ThemeMode>(getInitialTheme);

  // User controls
  const [sourceType, setSourceType] = useState<SourceType>("youtube");
  const [url, setUrl] = useState("");
  const [localVideo, setLocalVideo] = useState<LocalVideoInfo | null>(null);
  const [uploadingLocalVideo, setUploadingLocalVideo] = useState(false);
  const [promptPreset, setPromptPreset] = useState("general");
  const [customPrompt, setCustomPrompt] = useState("");
  const [aiProvider, setAiProvider] = useState<AiProvider>("ollama");
  const [ollamaModel, setOllamaModel] = useState("qwen2.5:3b");
  const [layoutMode, setLayoutMode] = useState<LayoutMode>("fill");
  const [faceCorner, setFaceCorner] = useState<FaceCornerPreset>("top-right");
  const [clipCount, setClipCount] = useState(3);
  const [durationRange, setDurationRange] = useState<[number, number]>([30, 60]);
  const [whisperModel, setWhisperModel] = useState("base");
  const [captionPreset, setCaptionPreset] = useState("TikTok Classic (Yellow Highlight)");
  const [geminiModel, setGeminiModel] = useState("gemini-3.8-flash");
  const [autoCleanTemp, setAutoCleanTemp] = useState(true);

  // Active pipeline & stopwatch state
  const [activeJobId, setActiveJobId] = useState<string | null>(null);
  const [isRunning, setIsRunning] = useState(false);
  const [isCancelling, setIsCancelling] = useState(false);
  const [activeStage, setActiveStage] = useState(0);
  const [stageLabel, setStageLabel] = useState("");
  const [elapsedSeconds, setElapsedSeconds] = useState(0);
  const [lastRunElapsed, setLastRunElapsed] = useState<number | null>(null);
  const [activeMeta, setActiveMeta] = useState<ActiveVideoMeta | null>(null);
  const [logs, setLogs] = useState<string[]>([]);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [statusNotice, setStatusNotice] = useState<string | null>(null);
  const [liveClips, setLiveClips] = useState<RenderedClip[]>([]);
  const [selectedJobSlug, setSelectedJobSlug] = useState<string | null>(null);

  // Clip editor modal, slide-in Manual Studio drawer & batch delete confirm
  const [editingClip, setEditingClip] = useState<RenderedClip | null>(null);
  const [editingTab, setEditingTab] = useState<EditorTab>("overlays");
  const [manualStudioOpen, setManualStudioOpen] = useState(false);
  const [manualStudioClip, setManualStudioClip] = useState<RenderedClip | null>(null);
  const [confirmDeleteBatch, setConfirmDeleteBatch] = useState(false);

  const eventSourceRef = useRef<EventSource | null>(null);
  const runStartRef = useRef<number>(0);

  // Apply Dark/Light class + sync native Windows 11 title bar color via pywebview bridge
  useEffect(() => {
    document.documentElement.classList.toggle("dark", theme === "dark");
    try {
      localStorage.setItem("clipdot-theme", theme);
    } catch {
      // ignore
    }

    const syncTitlebar = () => {
      window.pywebview?.api?.set_titlebar_theme?.(theme).catch(() => {});
    };
    syncTitlebar();
    window.addEventListener("pywebviewready", syncTitlebar);
    return () => window.removeEventListener("pywebviewready", syncTitlebar);
  }, [theme]);

  // Live stopwatch interval while pipeline is running
  useEffect(() => {
    if (!isRunning) return;
    runStartRef.current = Date.now();
    setElapsedSeconds(0);
    const id = window.setInterval(() => {
      setElapsedSeconds(Math.floor((Date.now() - runStartRef.current) / 1000));
    }, 500);
    return () => window.clearInterval(id);
  }, [isRunning]);

  const fetchBootstrap = useCallback(async () => {
    try {
      const res = await fetch("/api/bootstrap");
      if (!res.ok) throw new Error(`Backend responded with ${res.status}`);
      const data: BootstrapResponse = await res.json();
      setBootstrap(data);
      setAiProvider(data.config.default_ai_provider);
      setOllamaModel(data.config.default_ollama_model);
      setLayoutMode(data.config.default_layout_mode || "fill");
      setClipCount(data.config.default_clip_count);
      setDurationRange([data.config.default_min_duration, data.config.default_max_duration]);
      setWhisperModel(data.config.default_whisper_model);
      setCaptionPreset(data.config.default_caption_preset);
      setGeminiModel(data.config.default_gemini_model);
      setPromptPreset(data.config.default_prompt_preset || "general");
      if (data.recent_jobs.length > 0) {
        setSelectedJobSlug((prev) => prev ?? data.recent_jobs[0].video_slug);
      }
      setLoadError(null);
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : "Failed to connect to Clipdot backend.");
    }
  }, []);

  useEffect(() => {
    fetchBootstrap();
    return () => {
      eventSourceRef.current?.close();
    };
  }, [fetchBootstrap]);

  function toggleTheme() {
    setTheme((prev) => (prev === "dark" ? "light" : "dark"));
  }

  async function handleSaveApiKey(apiKey: string) {
    const res = await fetch("/api/config/api-key", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ api_key: apiKey }),
    });
    if (!res.ok) return;
    const data = await res.json();
    setBootstrap((prev) =>
      prev
        ? {
            ...prev,
            api_key_configured: data.api_key_configured,
            api_key_masked: data.api_key_masked,
          }
        : prev
    );
  }

  async function handleUploadCookies(file: File) {
    const form = new FormData();
    form.append("file", file);
    const res = await fetch("/api/config/cookies", { method: "POST", body: form });
    if (!res.ok) return;
    setBootstrap((prev) => (prev ? { ...prev, cookies_active: true } : prev));
  }

  async function handleDeleteCookies() {
    const res = await fetch("/api/config/cookies", { method: "DELETE" });
    if (!res.ok) return;
    setBootstrap((prev) => (prev ? { ...prev, cookies_active: false } : prev));
  }

  async function handleClearTemp() {
    const res = await fetch("/api/cache/clear", { method: "POST" });
    if (!res.ok) return;
    const data = await res.json();
    setBootstrap((prev) => (prev ? { ...prev, temp_items_count: data.temp_items_count } : prev));
  }

  async function handleRefreshHardware() {
    const res = await fetch("/api/hardware/refresh", { method: "POST" });
    if (!res.ok) return;
    const data = await res.json();
    setBootstrap((prev) => (prev ? { ...prev, hardware: data.hardware } : prev));
  }

  async function handleRefreshOllama() {
    const res = await fetch("/api/ollama/status");
    if (!res.ok) return;
    const data = await res.json();
    setBootstrap((prev) => (prev ? { ...prev, ollama: data.ollama } : prev));
    if (data.ollama?.models?.length > 0 && !data.ollama.models.includes(ollamaModel)) {
      setOllamaModel(data.ollama.models[0]);
    }
  }

  async function handlePullOllamaModel(modelName: string) {
    const res = await fetch("/api/ollama/pull", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ model: modelName }),
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      throw new Error(err.detail || `Failed to pull ${modelName}`);
    }
    const data = await res.json();
    setBootstrap((prev) => (prev ? { ...prev, ollama: data.ollama } : prev));
    setOllamaModel(modelName);
  }

  async function handleOpenOutputFolder(videoSlug?: string) {
    await fetch("/api/system/open-folder", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ video_slug: videoSlug ?? null }),
    }).catch(() => {});
  }

  async function handleDeleteClip(clip: RenderedClip) {
    const res = await fetch(
      `/api/clips/${encodeURIComponent(clip.video_slug)}/${clip.index}`,
      { method: "DELETE" }
    );
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      setErrorMessage(err.detail || "Failed to delete clip.");
      return;
    }
    const data = await res.json();
    setBootstrap((prev) =>
      prev
        ? {
            ...prev,
            recent_jobs: data.recent_jobs,
            usage: data.usage ?? prev.usage,
          }
        : prev
    );
  }

  async function handleDeleteJobGroup(slug: string) {
    const res = await fetch(`/api/jobs/${encodeURIComponent(slug)}`, { method: "DELETE" });
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      setErrorMessage(err.detail || "Failed to delete clip batch.");
      return;
    }
    const data = await res.json();
    setConfirmDeleteBatch(false);
    setBootstrap((prev) =>
      prev
        ? {
            ...prev,
            recent_jobs: data.recent_jobs,
            usage: data.usage ?? prev.usage,
          }
        : prev
    );
    setSelectedJobSlug(data.recent_jobs?.[0]?.video_slug ?? null);
  }

  async function handleSaveClipEdits(clip: RenderedClip, payload: ClipEditPayload) {
    const res = await fetch(
      `/api/clips/${encodeURIComponent(clip.video_slug)}/${clip.index}`,
      {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      }
    );
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      throw new Error(err.detail || `Failed to update clip (${res.status})`);
    }
    const data = await res.json();
    setBootstrap((prev) =>
      prev
        ? {
            ...prev,
            recent_jobs: data.recent_jobs,
          }
        : prev
    );
    if (data.clip) {
      setEditingClip((prev) =>
        prev && prev.video_slug === data.clip.video_slug && prev.index === data.clip.index
          ? (data.clip as RenderedClip)
          : prev
      );
      setManualStudioClip((prev) =>
        prev && prev.video_slug === data.clip.video_slug && prev.index === data.clip.index
          ? (data.clip as RenderedClip)
          : prev
      );
    }
  }

  async function handleExportClip(clip: RenderedClip): Promise<RenderedClip> {
    const res = await fetch(
      `/api/clips/${encodeURIComponent(clip.video_slug)}/${clip.index}/export`,
      { method: "POST" }
    );
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      throw new Error(err.detail || `Failed to export clip (${res.status})`);
    }
    const data = await res.json();
    setBootstrap((prev) =>
      prev
        ? {
            ...prev,
            recent_jobs: data.recent_jobs,
          }
        : prev
    );
    return data.clip as RenderedClip;
  }

  async function handleGenerateThumbnail(
    clip: RenderedClip,
    payload: ThumbnailGeneratePayload
  ): Promise<RenderedClip> {
    const res = await fetch(
      `/api/clips/${encodeURIComponent(clip.video_slug)}/${clip.index}/thumbnail`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      }
    );
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      throw new Error(err.detail || `Failed to generate thumbnail (${res.status})`);
    }
    const data = await res.json();
    const updatedClip = data.clip as RenderedClip;
    setBootstrap((prev) =>
      prev
        ? {
            ...prev,
            recent_jobs: data.recent_jobs,
          }
        : prev
    );
    setEditingClip((prev) =>
      prev && prev.video_slug === updatedClip.video_slug && prev.index === updatedClip.index
        ? updatedClip
        : prev
    );
    setManualStudioClip((prev) =>
      prev && prev.video_slug === updatedClip.video_slug && prev.index === updatedClip.index
        ? updatedClip
        : prev
    );
    return updatedClip;
  }

  async function handleCancelJob() {
    if (!activeJobId) return;
    setIsCancelling(true);
    try {
      await fetch(`/api/jobs/${encodeURIComponent(activeJobId)}/cancel`, { method: "POST" });
    } catch {
      // ignore network error; SSE stream will close cleanly
    }
  }

  async function handlePickLocalVideo() {
    const picker = window.pywebview?.api?.pick_local_video;
    if (!picker) return;
    setUploadingLocalVideo(true);
    setErrorMessage(null);
    try {
      const picked = await picker();
      if (!picked || picked.cancelled) return;
      if (!picked.selected || !picked.path) {
        throw new Error(picked.error || "Could not select local video.");
      }
      const res = await fetch("/api/local-videos/inspect", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ path: picked.path }),
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(err.detail || `Failed to inspect local video (${res.status})`);
      }
      const data = await res.json();
      setLocalVideo(data.video as LocalVideoInfo);
      setSourceType("local_file");
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : "Failed to load local video.");
    } finally {
      setUploadingLocalVideo(false);
    }
  }

  async function handleUploadLocalVideoFile(file: File) {
    setUploadingLocalVideo(true);
    setErrorMessage(null);
    try {
      const form = new FormData();
      form.append("file", file);
      const res = await fetch("/api/local-videos/upload", {
        method: "POST",
        body: form,
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(err.detail || `Failed to upload local video (${res.status})`);
      }
      const data = await res.json();
      setLocalVideo(data.video as LocalVideoInfo);
      setSourceType("local_file");
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : "Failed to upload local video.");
    } finally {
      setUploadingLocalVideo(false);
    }
  }

  async function handleGenerate() {
    if (!bootstrap) return;
    const cleaned = url.trim();
    if (sourceType === "local_file") {
      if (!localVideo?.path) {
        setErrorMessage("Please choose or drop a local video file first.");
        return;
      }
    } else {
      if (!cleaned || !(cleaned.startsWith("http://") || cleaned.startsWith("https://"))) {
        setErrorMessage("Please paste a valid YouTube URL starting with https://");
        return;
      }
    }
    if (aiProvider === "gemini" && !bootstrap.api_key_configured) {
      setErrorMessage(
        "Please enter your Gemini API key in the sidebar, or switch AI Engine to Ollama or Offline."
      );
      return;
    }
    if (aiProvider === "ollama" && !bootstrap.ollama.available) {
      setErrorMessage(
        "Local Ollama server is not running. Start Ollama, or switch AI Engine to Offline mode in the sidebar."
      );
      return;
    }

    eventSourceRef.current?.close();
    setErrorMessage(null);
    setStatusNotice(null);
    setLastRunElapsed(null);
    setLogs([]);
    setLiveClips([]);
    setActiveMeta(null);
    setActiveStage(1);
    setStageLabel("Starting pipeline...");
    setIsCancelling(false);
    setIsRunning(true);

    const cornerCoords = FACE_CORNER_COORDS[faceCorner];

    try {
      const res = await fetch("/api/jobs", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          source_type: sourceType,
          url: sourceType === "youtube" ? cleaned : "",
          local_file_path: sourceType === "local_file" ? localVideo?.path ?? null : null,
          ai_provider: aiProvider,
          ollama_model: ollamaModel,
          gemini_model: geminiModel,
          layout_mode: layoutMode,
          face_x: cornerCoords.x,
          face_y: cornerCoords.y,
          clip_count: clipCount,
          min_duration: durationRange[0],
          max_duration: durationRange[1],
          whisper_model: whisperModel,
          caption_preset: captionPreset,
          prompt_preset: promptPreset,
          custom_prompt: customPrompt.trim(),
          auto_clean_temp: autoCleanTemp,
        }),
      });

      if (!res.ok) {
        const errBody = await res.json().catch(() => ({}));
        throw new Error(errBody.detail || `Failed to start job (${res.status})`);
      }

      const { job_id } = await res.json();
      setActiveJobId(job_id);
      const es = new EventSource(`/api/jobs/${job_id}/events`);
      eventSourceRef.current = es;

      es.addEventListener("stage", (ev) => {
        const data = JSON.parse((ev as MessageEvent).data);
        setActiveStage(data.stage);
        setStageLabel(data.label);
        if (data.detail) {
          setLogs((prev) => [...prev, data.detail]);
        }
      });

      es.addEventListener("meta", (ev) => {
        const data: ActiveVideoMeta = JSON.parse((ev as MessageEvent).data);
        setActiveMeta(data);
      });

      es.addEventListener("log", (ev) => {
        const data = JSON.parse((ev as MessageEvent).data);
        if (data.message) {
          setLogs((prev) => [...prev, data.message]);
        }
      });

      es.addEventListener("usage", (ev) => {
        const data: UsageStats = JSON.parse((ev as MessageEvent).data);
        setBootstrap((prev) => (prev ? { ...prev, usage: data } : prev));
      });

      es.addEventListener("clip_done", (ev) => {
        const data = JSON.parse((ev as MessageEvent).data);
        if (data.clip) {
          setLiveClips((prev) => [...prev, data.clip]);
        }
      });

      es.addEventListener("complete", (ev) => {
        const data = JSON.parse((ev as MessageEvent).data);
        const completedJob: ClipJobGroup = data.job;
        const finalSecs =
          typeof data.elapsed_seconds === "number"
            ? Math.round(data.elapsed_seconds)
            : Math.floor((Date.now() - runStartRef.current) / 1000);
        setBootstrap((prev) => {
          if (!prev) return prev;
          const filtered = prev.recent_jobs.filter((j) => j.video_slug !== completedJob.video_slug);
          return {
            ...prev,
            usage: data.usage ?? prev.usage,
            temp_items_count: data.temp_items_count ?? prev.temp_items_count,
            recent_jobs: [completedJob, ...filtered],
          };
        });
        setSelectedJobSlug(completedJob.video_slug);
        setLiveClips([]);
        setActiveStage(6);
        setLastRunElapsed(finalSecs);
        setStageLabel(`Done — ${completedJob.clips.length} clips ready`);
        setIsRunning(false);
        setIsCancelling(false);
        setActiveJobId(null);
        es.close();
      });

      es.addEventListener("cancelled", (ev) => {
        const data = JSON.parse((ev as MessageEvent).data);
        setStatusNotice(
          `Generation cancelled after ${Math.round(data.elapsed_seconds ?? 0)}s — ready for your adjustments.`
        );
        setActiveStage(0);
        setLiveClips([]);
        setIsRunning(false);
        setIsCancelling(false);
        setActiveJobId(null);
        es.close();
      });

      es.addEventListener("error", (ev) => {
        const raw = (ev as MessageEvent).data;
        if (raw) {
          try {
            const parsed = JSON.parse(raw);
            setErrorMessage(parsed.message || "Pipeline failed.");
          } catch {
            setErrorMessage("Pipeline failed.");
          }
        } else {
          setErrorMessage("Lost connection to pipeline stream.");
        }
        setIsRunning(false);
        setIsCancelling(false);
        setActiveJobId(null);
        es.close();
      });
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : "Failed to start pipeline.");
      setIsRunning(false);
      setIsCancelling(false);
      setActiveJobId(null);
    }
  }

  const recentJobs = bootstrap?.recent_jobs ?? [];

  const activeJobGroup = useMemo(() => {
    if (!recentJobs.length) return null;
    if (selectedJobSlug) {
      const found = recentJobs.find((j) => j.video_slug === selectedJobSlug);
      if (found) return found;
    }
    return recentJobs[0];
  }, [recentJobs, selectedJobSlug]);

  const displayedClips: RenderedClip[] = liveClips.length > 0 ? liveClips : activeJobGroup?.clips ?? [];

  if (loadError) {
    return (
      <div className="min-h-screen flex items-center justify-center p-6">
        <div className="surface-elevated rounded-[24px] p-6 max-w-md w-full space-y-3 text-center">
          <p className="text-sm font-semibold text-foreground">Unable to reach Clipdot backend</p>
          <p className="text-xs text-muted-foreground">{loadError}</p>
        </div>
      </div>
    );
  }

  if (!bootstrap) {
    return (
      <div className="min-h-screen flex items-center justify-center p-6">
        <div className="surface-glass rounded-2xl px-5 py-3 text-xs text-muted-foreground flex items-center gap-2.5">
          <ClipdotLogo className="h-4 w-4 text-foreground" />
          Loading Clipdot studio...
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen w-full flex flex-col lg:flex-row items-stretch">
      {/* LEFT COLLAPSIBLE SIDEBAR (JetBrains Mono only here) */}
      {sidebarOpen && (
        <Sidebar
          config={bootstrap.config}
          hardware={bootstrap.hardware}
          ollama={bootstrap.ollama}
          usage={bootstrap.usage}
          theme={theme}
          onToggleTheme={toggleTheme}
          isRunning={isRunning}
          activeStage={activeStage}
          elapsedSeconds={elapsedSeconds}
          lastRunElapsed={lastRunElapsed}
          onCloseSidebar={() => setSidebarOpen(false)}
          layoutMode={layoutMode}
          onLayoutModeChange={setLayoutMode}
          faceCorner={faceCorner}
          onFaceCornerChange={setFaceCorner}
          clipCount={clipCount}
          onClipCountChange={setClipCount}
          durationRange={durationRange}
          onDurationRangeChange={setDurationRange}
          whisperModel={whisperModel}
          onWhisperModelChange={setWhisperModel}
          captionPreset={captionPreset}
          onCaptionPresetChange={setCaptionPreset}
          autoCleanTemp={autoCleanTemp}
          onAutoCleanTempChange={setAutoCleanTemp}
          tempItemsCount={bootstrap.temp_items_count}
          onClearTemp={handleClearTemp}
          cookiesActive={bootstrap.cookies_active}
          onUploadCookies={handleUploadCookies}
          onDeleteCookies={handleDeleteCookies}
          aiProvider={aiProvider}
          onAiProviderChange={setAiProvider}
          ollamaModel={ollamaModel}
          onOllamaModelChange={setOllamaModel}
          onRefreshOllama={handleRefreshOllama}
          onPullOllamaModel={handlePullOllamaModel}
          apiKeyConfigured={bootstrap.api_key_configured}
          apiKeyMasked={bootstrap.api_key_masked}
          geminiModel={geminiModel}
          onGeminiModelChange={setGeminiModel}
          onSaveApiKey={handleSaveApiKey}
          onRefreshHardware={handleRefreshHardware}
        />
      )}

      {/* RIGHT MAIN WORKSPACE (Inter font, centered between sidebar and right screen edge) */}
      <div className="flex-1 min-w-0 w-full px-5 py-5 sm:px-8 lg:px-10 lg:py-7 flex flex-col items-center">
        {/* Compact floating expand-sidebar + theme trigger when sidebar is collapsed */}
        {!sidebarOpen && (
          <div className="w-full max-w-[1040px] mb-4 flex items-center justify-between">
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => setSidebarOpen(true)}
              className="rounded-xl gap-2 h-9 px-3 text-xs"
            >
              <PanelLeftOpen className="h-3.5 w-3.5" />
              <ClipdotLogo className="h-4 w-4 text-foreground" />
              <span>Open Sidebar</span>
            </Button>

            <Button
              type="button"
              variant="outline"
              size="icon"
              onClick={toggleTheme}
              className="h-9 w-9 rounded-xl"
              title={theme === "dark" ? "Switch to Light Mode" : "Switch to Dark Mode"}
            >
              {theme === "dark" ? <Sun className="h-4 w-4" /> : <Moon className="h-4 w-4" />}
            </Button>
          </div>
        )}

        <main className="w-full max-w-[1040px] flex flex-col gap-7">
          {/* TOP HERO / URL & LOCAL VIDEO INPUT + PIPELINE CARD */}
          <HeroWorkspace
            sourceType={sourceType}
            onSourceTypeChange={(nextMode) => {
              setSourceType(nextMode);
              setErrorMessage(null);
            }}
            url={url}
            onUrlChange={setUrl}
            localVideo={localVideo}
            uploadingLocalVideo={uploadingLocalVideo}
            proLocalUploadEnabled={Boolean(
              bootstrap.entitlements?.pro_features?.pro_local_video_upload?.enabled ?? true
            )}
            onPickLocalVideo={handlePickLocalVideo}
            onUploadLocalVideoFile={handleUploadLocalVideoFile}
            onClearLocalVideo={() => setLocalVideo(null)}
            promptPresets={bootstrap.config.prompt_presets || []}
            promptPreset={promptPreset}
            onPromptPresetChange={setPromptPreset}
            customPrompt={customPrompt}
            onCustomPromptChange={setCustomPrompt}
            maxCustomPromptLength={bootstrap.config.max_custom_prompt_length || 600}
            proCustomPromptsEnabled={Boolean(
              bootstrap.entitlements?.pro_features?.pro_custom_prompts?.enabled ?? true
            )}
            onGenerate={handleGenerate}
            onCancel={handleCancelJob}
            isRunning={isRunning}
            isCancelling={isCancelling}
            activeStage={activeStage}
            stageLabel={stageLabel}
            elapsedSeconds={elapsedSeconds}
            lastRunElapsed={lastRunElapsed}
            activeMeta={activeMeta}
            logs={logs}
            errorMessage={errorMessage}
            statusNotice={statusNotice}
            hardware={bootstrap.hardware}
            aiProvider={aiProvider}
            apiKeyConfigured={bootstrap.api_key_configured}
          />

          {/* RECENT GENERATED CLIPS SECTION */}
          <section className="flex flex-col gap-4">
            <div className="flex flex-wrap items-center justify-between gap-3 px-1">
              <div className="flex items-center gap-2.5">
                <h2 className="text-[15px] font-semibold tracking-[-0.02em] text-foreground">
                  Recent Generated Clips
                </h2>
                {displayedClips.length > 0 && (
                  <Badge variant="secondary" className="text-[11px] tabular-nums">
                    {displayedClips.length} {displayedClips.length === 1 ? "short" : "shorts"}
                  </Badge>
                )}
              </div>

              {activeJobGroup && liveClips.length === 0 && (
                <div className="flex items-center gap-2.5 min-w-0">
                  <button
                    type="button"
                    onClick={() => handleOpenOutputFolder(activeJobGroup.video_slug)}
                    className="inline-flex items-center gap-1.5 text-xs text-muted-foreground hover:text-foreground transition-colors min-w-0 max-w-[260px] cursor-pointer"
                    title={`Open folder in Explorer: ${activeJobGroup.output_folder}`}
                  >
                    <FolderOpen className="h-3.5 w-3.5 shrink-0" />
                    <span className="truncate">output/{activeJobGroup.video_slug}</span>
                  </button>

                  {confirmDeleteBatch ? (
                    <div className="flex items-center gap-1">
                      <Button
                        type="button"
                        size="sm"
                        variant="destructive"
                        className="h-7 px-2.5 text-[11px] rounded-lg"
                        onClick={() => handleDeleteJobGroup(activeJobGroup.video_slug)}
                      >
                        Delete folder
                      </Button>
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        className="h-7 px-2 text-[11px] rounded-lg"
                        onClick={() => setConfirmDeleteBatch(false)}
                      >
                        Cancel
                      </Button>
                    </div>
                  ) : (
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      className="h-7 px-2 text-[11px] text-muted-foreground hover:text-destructive"
                      onClick={() => setConfirmDeleteBatch(true)}
                      disabled={isRunning}
                      title="Delete all clips in this video group"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                      Clear group
                    </Button>
                  )}
                </div>
              )}
            </div>

            <Separator />

            {/* Job selector pills if user has multiple rendered videos in output/ */}
            {recentJobs.length > 1 && liveClips.length === 0 && (
              <div className="flex flex-wrap gap-1.5">
                {recentJobs.map((job) => {
                  const selected = job.video_slug === activeJobGroup?.video_slug;
                  return (
                    <button
                      key={job.video_slug}
                      type="button"
                      onClick={() => {
                        setSelectedJobSlug(job.video_slug);
                        setConfirmDeleteBatch(false);
                      }}
                      className={`rounded-full px-3.5 py-1.5 text-xs transition-all cursor-pointer truncate max-w-[260px] ${
                        selected
                          ? "bg-primary text-primary-foreground font-medium shadow-[0_1px_3px_rgba(0,0,0,0.2)]"
                          : "micro-pill text-muted-foreground hover:text-foreground"
                      }`}
                    >
                      {job.video_title}
                    </button>
                  );
                })}
              </div>
            )}

            {/* Clips Bento Grid */}
            {displayedClips.length > 0 ? (
              <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-5">
                {displayedClips.map((clip) => (
                  <ClipCard
                    key={`${clip.video_slug}_${clip.index}_${clip.filename}`}
                    clip={clip}
                    captionPresets={bootstrap.config.caption_presets}
                    onEdit={(c, tab) => {
                      setEditingTab(tab ?? "overlays");
                      setEditingClip(c);
                    }}
                    onDelete={handleDeleteClip}
                    onExport={handleExportClip}
                    disableActions={isRunning}
                  />
                ))}
              </div>
            ) : (
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-5 max-w-2xl">
                {[1, 2].map((slot) => (
                  <div
                    key={slot}
                    className="surface-glass rounded-[24px] p-3 flex flex-col gap-3 opacity-85"
                  >
                    <div className="surface-tray rounded-[18px] aspect-[9/12] flex flex-col items-center justify-center p-6 text-center gap-2.5">
                      <div className="h-10 w-10 rounded-2xl bg-card/85 border border-border flex items-center justify-center shadow-[0_1px_3px_rgba(0,0,0,0.08)]">
                        {slot === 1 ? (
                          <Clapperboard className="h-4 w-4 text-muted-foreground" />
                        ) : (
                          <Sparkles className="h-4 w-4 text-muted-foreground" />
                        )}
                      </div>
                      <p className="text-xs font-semibold text-foreground/80">
                        {slot === 1 ? "9:16 & Split-Screen Ready" : "Non-Destructive Crop Studio"}
                      </p>
                      <p className="text-xs leading-relaxed text-muted-foreground max-w-[205px]">
                        {slot === 1
                          ? "Paste a YouTube link above to cut viral moments locally in 9:16 or streamer split-screen."
                          : "Edit crop, facecam layers, and duration anytime without re-running AI."}
                      </p>
                    </div>
                    <div className="px-2 pb-1 flex items-center justify-between text-[11px] text-muted-foreground/70">
                      <span>#0{slot} · ready</span>
                      <span>1080×1920</span>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </section>
        </main>
      </div>

      {/* CapCut-Style Studio Modal (Timeline Clip Insertion, Hook Banner, Caption Studio, Thumbnail Studio, Framing & Trim) */}
      <ClipEditorDialog
        clip={editingClip}
        videoDuration={activeJobGroup?.video_duration ?? 0}
        captionPresets={bootstrap.config.caption_presets}
        allJobs={bootstrap.recent_jobs}
        initialTab={editingTab}
        open={editingClip !== null}
        onOpenChange={(open) => {
          if (!open) setEditingClip(null);
        }}
        onSave={handleSaveClipEdits}
        onGenerateThumbnail={handleGenerateThumbnail}
      />

      {/* Right-Edge Gradient Pull-Curtain & Full-Screen Slide-In Manual Studio */}
      <ManualStudioDrawer
        open={manualStudioOpen}
        onOpenChange={setManualStudioOpen}
        activeClip={manualStudioClip}
        onActiveClipChange={setManualStudioClip}
        allJobs={bootstrap.recent_jobs}
        captionPresets={bootstrap.config.caption_presets}
        defaultLayoutMode={layoutMode}
        defaultWhisperModel={whisperModel}
        defaultCaptionPreset={captionPreset}
        proEnabled={Boolean(
          bootstrap.entitlements?.pro_features?.pro_local_video_upload?.enabled ?? true
        )}
        disabled={editingClip !== null}
        onImportComplete={(_importedClip, videoSlug, updatedRecentJobs) => {
          setBootstrap((prev) => (prev ? { ...prev, recent_jobs: updatedRecentJobs } : prev));
          setSelectedJobSlug(videoSlug);
        }}
        onSaveClip={handleSaveClipEdits}
        onGenerateThumbnail={handleGenerateThumbnail}
      />
    </div>
  );
}

export default App;
