export interface HardwareInfo {
  ffmpeg_available: boolean;
  ffmpeg_path: string | null;
  ffmpeg_version: string | null;
  nvenc_available: boolean;
  video_encoder: "h264_nvenc" | "libx264";
  encoder_badge: string;
  whisper_device: "cuda" | "cpu";
  whisper_compute_type: string;
  whisper_badge: string;
  gpu_name: string | null;
  diagnostics: string[];
  ffmpeg_install_hint: string;
}

export interface CaptionPresetInfo {
  name: string;
  description: string;
  font_name?: string;
  primary_color_hex: string;
  highlight_color_hex: string;
  outline_color_hex?: string;
  shadow_color_hex?: string;
  outline_width?: number;
  shadow_depth?: number;
  uppercase: boolean;
  active_word_highlight: boolean;
  bold?: boolean;
  italic?: boolean;
  box_enabled?: boolean;
  box_color_hex?: string;
  box_opacity?: number;
  box_radius?: number;
  letter_spacing?: number;
  text_case?: TextCase;
}

export interface PromptPresetInfo {
  id: string;
  label: string;
  short_description: string;
  tier: "free" | "pro";
  placeholder_example: string;
}

export interface ProFeatureEntitlement {
  key: string;
  name: string;
  version: string;
  description: string;
  enabled: boolean;
}

export interface EntitlementsInfo {
  tier: "free" | "pro";
  pro_preview_unlocked: boolean;
  free_features: string[];
  pro_features: Record<string, ProFeatureEntitlement>;
}

export type AiProvider = "ollama" | "offline" | "gemini";
export type SourceType = "youtube" | "local_file";
export type LayoutMode = "fill" | "split" | "wide" | "uncropped";
export type BgMode = "blur" | "color";
export type TextCase = "upper" | "normal" | "lower";
export type TrackMode = "object" | "head";
export type TrackAnchorOffset = "center" | "above" | "below" | "keep";
export type HookStyle = "pill" | "dark" | "highlight" | "bold";
export type ShapeKind = "rect" | "rounded" | "ellipse";
export type TransitionType =
  | "none"
  | "fade"
  | "fadeblack"
  | "fadewhite"
  | "slideleft"
  | "slideright"
  | "wipeleft"
  | "smoothleft";
export type ThemeMode = "light" | "dark";

export interface WordCue {
  word: string;
  start: number;
  end: number;
}

export interface OverlayKeyframe {
  t: number;
  x: number;
  y: number;
  scale: number;
}

export interface CaptionStyleOverride {
  font_name?: string;
  primary_color_hex?: string;
  highlight_color_hex?: string;
  outline_color_hex?: string;
  shadow_color_hex?: string;
  outline_width?: number;
  shadow_depth?: number;
  bold?: boolean;
  italic?: boolean;
  text_case?: TextCase;
  active_word_highlight?: boolean;
  box_enabled?: boolean;
  box_color_hex?: string;
  box_opacity?: number;
  box_radius?: number;
  letter_spacing?: number;
  position_x?: number;
}

export interface HookTrackItem {
  id: string;
  text: string;
  start_seconds: number;
  end_seconds: number;
  style: HookStyle;
  x?: number;
  y: number;
  scale: number;
  keyframes?: OverlayKeyframe[];
}

export interface CaptionTrackItem {
  id: string;
  text: string;
  start_seconds: number;
  end_seconds: number;
  words?: WordCue[];
  x?: number | null;
  y?: number | null;
  scale?: number | null;
  segment_id?: string | null;
  keyframes?: OverlayKeyframe[];
}

export interface AudioTrackItem {
  id: string;
  label: string;
  source_filename: string;
  media_url?: string;
  duration: number;
  start_seconds: number;
  end_seconds: number;
  trim_start: number;
  volume: number;
  fade_in: number;
  fade_out: number;
  muted: boolean;
  beats?: number[];
}

export interface ShapeKeyframe {
  t: number;
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface ShapeTrackItem {
  id: string;
  label: string;
  shape: ShapeKind;
  start_seconds: number;
  end_seconds: number;
  x: number;
  y: number;
  width: number;
  height: number;
  color: string;
  opacity: number;
  border_color: string;
  border_width: number;
  corner_radius: number;
  keyframes: ShapeKeyframe[];
}

export interface TimelineSegment {
  id: string;
  kind: "main" | "attachment" | "library_clip" | "source_range";
  label: string;
  source_filename?: string | null;
  source_video_slug?: string | null;
  source_clip_index?: number | null;
  duration: number;
  trim_start: number;
  trim_end: number;
  fit_mode: "cover" | "contain";
  muted: boolean;
  volume?: number;
  crop_zoom?: number;
  crop_x?: number;
  crop_y?: number;
  transition_type?: TransitionType;
  transition_duration?: number;
  gap_before?: number;
  media_url?: string;
  thumb_url?: string;
}

export interface OllamaStatus {
  available: boolean;
  installed: boolean;
  base_url: string;
  models: string[];
  recommended_models: string[];
  error: string | null;
}

export interface AppConfig {
  ai_providers: AiProvider[];
  default_ai_provider: AiProvider;
  layout_modes: LayoutMode[];
  default_layout_mode: LayoutMode;
  default_ollama_model: string;
  recommended_ollama_models: string[];
  gemini_models: string[];
  default_gemini_model: string;
  whisper_models: string[];
  default_whisper_model: string;
  caption_presets: CaptionPresetInfo[];
  caption_fonts?: string[];
  default_caption_preset: string;
  prompt_presets: PromptPresetInfo[];
  default_prompt_preset: string;
  max_custom_prompt_length: number;
  min_clip_count: number;
  max_clip_count: number;
  default_clip_count: number;
  default_min_duration: number;
  default_max_duration: number;
}

export interface UsageStats {
  date: string;
  requests_today: number;
  prompt_tokens_today: number;
  output_tokens_today: number;
  total_tokens_today: number;
  total_tokens_all_time: number;
  clips_generated_today: number;
  total_clips_generated: number;
  last_model_used: string;
}

export interface RenderedClip {
  index: number;
  clip_title: string;
  start_seconds: number;
  end_seconds: number;
  start_label: string;
  end_label: string;
  virality_score: number;
  reason: string;
  file_path: string;
  filename: string;
  video_slug: string;
  size_mb: number;
  media_url: string;
  download_url: string;
  word_count: number;
  encoder_used: string;
  whisper_device_used: string;
  layout_mode: LayoutMode;
  crop_zoom: number;
  crop_x: number;
  crop_y: number;
  bg_mode?: BgMode;
  bg_color?: string;
  bg_blur?: number;
  split_ratio: number;
  face_x: number;
  face_y: number;
  face_zoom: number;
  game_x: number;
  game_y: number;
  game_zoom: number;
  hook_enabled: boolean;
  hook_text: string;
  hook_style: HookStyle;
  hook_y: number;
  hook_scale: number;
  caption_enabled: boolean;
  caption_preset: string;
  caption_position_y: number;
  caption_scale: number;
  caption_style?: CaptionStyleOverride | null;
  thumbnail_url?: string | null;
  thumbnail_download_url?: string | null;
  thumbnail_filename?: string | null;
  thumbnail_time?: number;
  thumbnail_text_enabled?: boolean;
  thumbnail_text?: string;
  thumbnail_style?: HookStyle;
  thumbnail_y?: number;
  thumbnail_scale?: number;
  thumbnail_vibrancy?: boolean;
  thumbnail_zoom?: number;
  thumbnail_crop_x?: number;
  thumbnail_crop_y?: number;
  timeline_segments?: TimelineSegment[];
  hook_items?: HookTrackItem[] | null;
  caption_items?: CaptionTrackItem[] | null;
  audio_items?: AudioTrackItem[] | null;
  shape_items?: ShapeTrackItem[] | null;
  total_timeline_duration?: number;
  inserted_clip_count?: number;
  has_raw_workspace: boolean;
  render_dirty?: boolean;
  raw_video_url?: string | null;
  words_url?: string | null;
}

export interface ClipJobGroup {
  video_slug: string;
  output_folder: string;
  video_title: string;
  video_url: string;
  video_duration: number;
  caption_preset: string;
  whisper_model: string;
  created_at: number;
  clips: RenderedClip[];
}

export interface BootstrapResponse {
  hardware: HardwareInfo;
  ollama: OllamaStatus;
  config: AppConfig;
  entitlements: EntitlementsInfo;
  api_key_configured: boolean;
  api_key_masked: string;
  cookies_active: boolean;
  temp_items_count: number;
  usage: UsageStats;
  recent_jobs: ClipJobGroup[];
  output_root: string;
}

export interface ActiveVideoMeta {
  title: string;
  duration: number;
  duration_label: string;
  thumbnail_url: string | null;
  transcript_blocks: number;
  transcript_source: string;
  heatmap_peaks: number;
}

export interface LocalVideoInfo {
  path: string;
  filename: string;
  title: string;
  duration: number;
  duration_label: string;
  width: number;
  height: number;
  size_mb: number;
  has_sidecar_captions: boolean;
  uploaded: boolean;
}
