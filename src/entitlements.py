"""Feature tier definitions separating the Free Tier baseline from Pro/Subscription features."""

from __future__ import annotations

import os
from dataclasses import dataclass
from typing import Literal

PlanTier = Literal["free", "pro"]

# All features shipped up through the initial v1.0 baseline belong to the Free Tier.
FREE_TIER_FEATURES: tuple[str, ...] = (
    "youtube_url_clipping",
    "local_ollama_default_prompt",
    "offline_heatmap_clipping",
    "gemini_byok_default_prompt",
    "whisper_local_captions",
    "layout_fill_split_wide_draft",
    "instant_non_destructive_crop",
    "dark_mode_and_titlebar_sync",
    "cancel_and_stopwatch",
)


@dataclass(frozen=True)
class ProFeatureSpec:
    """Metadata describing a Pro / Subscription-tier capability."""

    key: str
    name: str
    version: str
    description: str


PRO_FEATURES: dict[str, ProFeatureSpec] = {
    "pro_custom_prompts": ProFeatureSpec(
        key="pro_custom_prompts",
        name="Custom Prompts & Scenario Presets",
        version="v1",
        description="Premade video scenario presets, custom AI clipping instructions, and interactive prompting guide.",
    ),
    "pro_hook_and_caption_studio": ProFeatureSpec(
        key="pro_hook_and_caption_studio",
        name="AI Top Hook Banner & Live Caption Studio",
        version="v1",
        description="AI-generated top hook titles, instant non-destructive caption style switching, and live repositioning.",
    ),
    "pro_thumbnail_studio": ProFeatureSpec(
        key="pro_thumbnail_studio",
        name="Thumbnail Studio & Frame Picker",
        version="v1",
        description="Pick any exact video frame via filmstrip scrubber and generate styled 1080x1920 cover thumbnails.",
    ),
    "pro_timeline_stitch_editor": ProFeatureSpec(
        key="pro_timeline_stitch_editor",
        name="CapCut-Style Timeline & Clip Insertion",
        version="v1",
        description="Insert local or library clips before/after generated shorts with instant zero-render timeline editing.",
    ),
    "pro_shape_tracking": ProFeatureSpec(
        key="pro_shape_tracking",
        name="Keyframed Shapes & Object Tracking",
        version="v1",
        description="Add customizable colored shapes with keyframes and lightweight automatic area tracking.",
    ),
    "pro_local_video_upload": ProFeatureSpec(
        key="pro_local_video_upload",
        name="Local Video Upload",
        version="v1",
        description="Import local MP4/MKV/MOV/WebM recordings and VODs directly into the AI clipping pipeline.",
    ),
}


def get_active_tier() -> PlanTier:
    """
    Return the active subscription tier for the current session.

    Defaults to `"pro"` for local development/preview builds until billing & license
    verification are enabled; setting `CLIPDOT_TIER=free` simulates Free-tier gating.
    """
    raw = os.environ.get("CLIPDOT_TIER", "pro").strip().lower()
    return "free" if raw == "free" else "pro"


def has_feature(feature_key: str) -> bool:
    """Return True if the active tier grants access to `feature_key`."""
    if feature_key in FREE_TIER_FEATURES:
        return True
    if feature_key in PRO_FEATURES:
        return get_active_tier() == "pro"
    return False


def get_entitlements_payload() -> dict[str, object]:
    """Serialize active tier and unlocked Pro features for `/api/bootstrap`."""
    tier = get_active_tier()
    return {
        "tier": tier,
        "pro_preview_unlocked": tier == "pro",
        "free_features": list(FREE_TIER_FEATURES),
        "pro_features": {
            key: {
                "key": spec.key,
                "name": spec.name,
                "version": spec.version,
                "description": spec.description,
                "enabled": has_feature(key),
            }
            for key, spec in PRO_FEATURES.items()
        },
    }
