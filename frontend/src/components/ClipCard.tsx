import { Clock, Download, Star } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import type { RenderedClip } from "@/types";

interface ClipCardProps {
  clip: RenderedClip;
}

export function ClipCard({ clip }: ClipCardProps) {
  const durationSecs = Math.max(0, Math.round(clip.end_seconds - clip.start_seconds));

  return (
    <article className="surface-clip-card rounded-[24px] p-3 flex flex-col gap-3">
      {/* Inner Nested Rounded Frame (honors double-layered clip card in sketch + modul.so media pills) */}
      <div className="relative rounded-[18px] overflow-hidden bg-[#1e1d1a] border border-[#494949]/12 aspect-[9/14] shadow-[inset_0_1px_3px_rgba(0,0,0,0.25)]">
        <video
          src={clip.media_url}
          controls
          playsInline
          preload="metadata"
          className="h-full w-full object-cover"
        />

        {/* Floating frosted glass pills over top edge */}
        <div className="pointer-events-none absolute top-2.5 left-2.5 right-2.5 flex items-center justify-between gap-2">
          <Badge variant="glass" className="text-[10.5px] font-semibold">
            <Star className="h-3 w-3 fill-[#494949] text-[#494949]" />
            {clip.virality_score}/10
          </Badge>
          <Badge variant="glass" className="text-[10px] tabular-nums">
            <Clock className="h-3 w-3 text-[#494949]/70" />
            {clip.start_label}–{clip.end_label}
          </Badge>
        </div>
      </div>

      {/* Crisp Footer Strip */}
      <div className="px-1.5 pb-1 flex flex-col gap-2.5 flex-1 justify-between">
        <div className="space-y-1">
          <div className="flex items-start justify-between gap-2">
            <h3 className="text-xs font-semibold leading-snug tracking-[-0.015em] text-[#494949] line-clamp-2">
              <span className="text-[#494949]/42 mr-1.5 tabular-nums">
                #{String(clip.index).padStart(2, "0")}
              </span>
              {clip.clip_title}
            </h3>
          </div>
          <p className="text-[11px] leading-relaxed text-[#494949]/62 line-clamp-2">{clip.reason}</p>
        </div>

        <div className="pt-2 border-t border-[#494949]/10 flex items-center justify-between gap-2">
          <span className="text-[10px] text-[#494949]/52 tabular-nums">
            {durationSecs}s · {clip.size_mb.toFixed(1)} MB · {clip.encoder_used}
          </span>
          <Button asChild size="sm" variant="default" className="h-8 px-3 text-[10.5px] rounded-xl">
            <a href={clip.download_url} download={clip.filename}>
              <Download className="h-3 w-3" />
              MP4
            </a>
          </Button>
        </div>
      </div>
    </article>
  );
}
