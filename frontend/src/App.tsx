import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Clapperboard, FolderOpen, PanelLeftOpen, Sparkles, Trash2 } from "lucide-react";
import { ClipCard } from "@/components/ClipCard";
import { ClipdotLogo } from "@/components/ClipdotLogo";
import { ClipEditorDialog, type ClipEditPayload } from "@/components/ClipEditorDialog";
import { HeroWorkspace } from "@/components/HeroWorkspace";
import { Sidebar } from "@/components/Sidebar";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Separator } from "@/components/ui/separator";
import type {
  ActiveVideoMeta,
  AiProvider,
  BootstrapResponse,
  ClipJobGroup,
  RenderedClip,
  UsageStats,
} from "@/types";

export function App() {
  const [bootstrap, setBootstrap] = useState<BootstrapResponse | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [sidebarOpen, setSidebarOpen] = useState(true);

  // User controls
  const [url, setUrl] = useState("");
  const [aiProvider, setAiProvider] = useState<AiProvider>("ollama");
  const [ollamaModel, setOllamaModel] = useState("qwen2.5:3b");
  const [clipCount, setClipCount] = useState(3);
  const [durationRange, setDurationRange] = useState<[number, number]>([30, 60]);
  const [whisperModel, setWhisperModel] = useState("base");
  const [captionPreset, setCaptionPreset] = useState("TikTok Classic (Yellow Highlight)");
  const [geminiModel, setGeminiModel] = useState("gemini-3.8-flash");
  const [autoCleanTemp, setAutoCleanTemp] = useState(true);

  // Active pipeline state
  const [isRunning, setIsRunning] = useState(false);
  const [activeStage, setActiveStage] = useState(0);
  const [stageLabel, setStageLabel] = useState("");
  const [activeMeta, setActiveMeta] = useState<ActiveVideoMeta | null>(null);
  const [logs, setLogs] = useState<string[]>([]);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [liveClips, setLiveClips] = useState<RenderedClip[]>([]);
  const [selectedJobSlug, setSelectedJobSlug] = useState<string | null>(null);

  // Clip editor modal & batch delete confirm
  const [editingClip, setEditingClip] = useState<RenderedClip | null>(null);
  const [confirmDeleteBatch, setConfirmDeleteBatch] = useState(false);

  const eventSourceRef = useRef<EventSource | null>(null);

  const fetchBootstrap = useCallback(async () => {
    try {
      const res = await fetch("/api/bootstrap");
      if (!res.ok) throw new Error(`Backend responded with ${res.status}`);
      const data: BootstrapResponse = await res.json();
      setBootstrap(data);
      setAiProvider(data.config.default_ai_provider);
      setOllamaModel(data.config.default_ollama_model);
      setClipCount(data.config.default_clip_count);
      setDurationRange([data.config.default_min_duration, data.config.default_max_duration]);
      setWhisperModel(data.config.default_whisper_model);
      setCaptionPreset(data.config.default_caption_preset);
      setGeminiModel(data.config.default_gemini_model);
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
  }

  async function handleGenerate() {
    if (!bootstrap) return;
    const cleaned = url.trim();
    if (!cleaned || !(cleaned.startsWith("http://") || cleaned.startsWith("https://"))) {
      setErrorMessage("Please paste a valid YouTube URL starting with https://");
      return;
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
    setLogs([]);
    setLiveClips([]);
    setActiveMeta(null);
    setActiveStage(1);
    setStageLabel("Starting pipeline...");
    setIsRunning(true);

    try {
      const res = await fetch("/api/jobs", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          url: cleaned,
          ai_provider: aiProvider,
          ollama_model: ollamaModel,
          gemini_model: geminiModel,
          clip_count: clipCount,
          min_duration: durationRange[0],
          max_duration: durationRange[1],
          whisper_model: whisperModel,
          caption_preset: captionPreset,
          auto_clean_temp: autoCleanTemp,
        }),
      });

      if (!res.ok) {
        const errBody = await res.json().catch(() => ({}));
        throw new Error(errBody.detail || `Failed to start job (${res.status})`);
      }

      const { job_id } = await res.json();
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
        setStageLabel(`Done — ${completedJob.clips.length} vertical clips ready`);
        setIsRunning(false);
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
        es.close();
      });
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : "Failed to start pipeline.");
      setIsRunning(false);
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
          <p className="text-sm font-semibold text-[#494949]">Unable to reach Clipdot backend</p>
          <p className="text-xs text-[#494949]/65">{loadError}</p>
        </div>
      </div>
    );
  }

  if (!bootstrap) {
    return (
      <div className="min-h-screen flex items-center justify-center p-6">
        <div className="surface-glass rounded-2xl px-5 py-3 text-xs text-[#494949]/70 flex items-center gap-2.5">
          <ClipdotLogo className="h-4 w-4 text-[#494949]" />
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
          isRunning={isRunning}
          activeStage={activeStage}
          onCloseSidebar={() => setSidebarOpen(false)}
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
        {/* Compact floating expand-sidebar trigger when sidebar is collapsed */}
        {!sidebarOpen && (
          <div className="w-full max-w-[1040px] mb-4 flex items-center justify-start">
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => setSidebarOpen(true)}
              className="rounded-xl gap-2 h-9 px-3 text-xs"
            >
              <PanelLeftOpen className="h-3.5 w-3.5" />
              <ClipdotLogo className="h-4 w-4 text-[#494949]" />
              <span>Open Sidebar</span>
            </Button>
          </div>
        )}

        <main className="w-full max-w-[1040px] flex flex-col gap-7">
          {/* TOP HERO / URL INPUT & PIPELINE CARD */}
          <HeroWorkspace
            url={url}
            onUrlChange={setUrl}
            onGenerate={handleGenerate}
            isRunning={isRunning}
            activeStage={activeStage}
            stageLabel={stageLabel}
            activeMeta={activeMeta}
            logs={logs}
            errorMessage={errorMessage}
            hardware={bootstrap.hardware}
            aiProvider={aiProvider}
            apiKeyConfigured={bootstrap.api_key_configured}
          />

          {/* RECENT GENERATED CLIPS SECTION */}
          <section className="flex flex-col gap-4">
            <div className="flex flex-wrap items-center justify-between gap-3 px-1">
              <div className="flex items-center gap-2.5">
                <h2 className="text-[15px] font-semibold tracking-[-0.02em] text-[#494949]">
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
                    className="inline-flex items-center gap-1.5 text-xs text-[#494949]/62 hover:text-[#494949] transition-colors min-w-0 max-w-[260px] cursor-pointer"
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
                      className="h-7 px-2 text-[11px] text-[#494949]/55 hover:text-[#9F3A38]"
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
                          ? "bg-[#494949] text-[#FFFDF6] font-medium shadow-[0_1px_3px_rgba(45,42,35,0.2)]"
                          : "micro-pill text-[#494949]/72 hover:text-[#494949]"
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
                    onEdit={setEditingClip}
                    onDelete={handleDeleteClip}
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
                      <div className="h-10 w-10 rounded-2xl bg-[#FFFDF6]/80 border border-[#494949]/10 flex items-center justify-center shadow-[0_1px_3px_rgba(73,68,56,0.08)]">
                        {slot === 1 ? (
                          <Clapperboard className="h-4 w-4 text-[#494949]/55" />
                        ) : (
                          <Sparkles className="h-4 w-4 text-[#494949]/55" />
                        )}
                      </div>
                      <p className="text-xs font-semibold text-[#494949]/75">
                        {slot === 1 ? "9:16 Vertical Preview" : "Animated .ass Captions"}
                      </p>
                      <p className="text-xs leading-relaxed text-[#494949]/50 max-w-[200px]">
                        {slot === 1
                          ? "Paste a YouTube link above to cut and crop viral moments locally."
                          : "Generated shorts appear here with edit, crop, delete, and MP4 download."}
                      </p>
                    </div>
                    <div className="px-2 pb-1 flex items-center justify-between text-[11px] text-[#494949]/42">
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

      {/* Interactive Edit Clip Modal (Title, Description, Duration & Crop) */}
      <ClipEditorDialog
        clip={editingClip}
        videoDuration={activeJobGroup?.video_duration ?? 0}
        open={editingClip !== null}
        onOpenChange={(open) => {
          if (!open) setEditingClip(null);
        }}
        onSave={handleSaveClipEdits}
      />
    </div>
  );
}

export default App;
