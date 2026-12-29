import { ArrowRight, BookOpen, Check, Cpu, Lightbulb, Sparkles, X } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Separator } from "@/components/ui/separator";

interface PromptTemplate {
  id: string;
  presetId: string;
  scenarioLabel: string;
  title: string;
  prompt: string;
}

const PROMPT_TEMPLATES: PromptTemplate[] = [
  {
    id: "gaming-clutch",
    presetId: "gaming",
    scenarioLabel: "Gaming & Streamer",
    title: "Clutch Rounds & Funny Fails",
    prompt:
      "Focus on intense clutch moments, sudden comebacks, or hilarious fails with big streamer reactions. Skip lobby waiting, menu setup, and quiet looting.",
  },
  {
    id: "podcast-debate",
    presetId: "podcast",
    scenarioLabel: "Podcast & Debate",
    title: "Hot Takes & Disagreements",
    prompt:
      "Pick moments where speakers strongly disagree, drop a counter-intuitive opinion, or give brutally honest advice. Skip greetings, small talk, and sponsor reads.",
  },
  {
    id: "edu-actionable",
    presetId: "educational",
    scenarioLabel: "Educational",
    title: "Actionable Tips & Myth-Busting",
    prompt:
      "Extract clear step-by-step advice, surprising experiments, or myth-busting takeaways that make total sense standalone. Skip channel intros, recaps, and subscribe plugs.",
  },
  {
    id: "story-twist",
    presetId: "storytime",
    scenarioLabel: "Storytime",
    title: "Complete Mini-Story + Twist",
    prompt:
      "Select self-contained personal stories with a strong opening hook, rising tension, and a satisfying twist or ending. Never cut off the final reveal.",
  },
  {
    id: "comedy-roast",
    presetId: "comedy",
    scenarioLabel: "Comedy & Roasts",
    title: "Banter, Roasts & Punchlines",
    prompt:
      "Find the funniest roasts, awkward exchanges, and unexpected punchlines. Start just before the setup and end cleanly right after the laugh.",
  },
  {
    id: "topic-filter",
    presetId: "general",
    scenarioLabel: "General Viral",
    title: "Specific Topic Filter",
    prompt:
      "Only pick scenes where they test real-world performance or show dramatic before-and-after results. Ignore background history and filler.",
  },
];

interface PromptGuideDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onApplyTemplate: (presetId: string, promptText: string) => void;
}

export function PromptGuideDialog({
  open,
  onOpenChange,
  onApplyTemplate,
}: PromptGuideDialogProps) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-3xl max-h-[88vh] overflow-y-auto p-6">
        <DialogHeader>
          <DialogTitle className="text-base font-semibold tracking-[-0.02em] flex items-center gap-2">
            <BookOpen className="h-4 w-4 opacity-80" />
            AI Clip Prompting Guide
            <Badge variant="secondary" className="text-[10.5px] font-medium">
              PRO · v1
            </Badge>
          </DialogTitle>
          <DialogDescription>
            How to steer your local AI (or Gemini) to pick scenes that actually fit your video style instead of
            relying only on generic hooks or YouTube heatmaps.
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-5 mt-2">
          {/* 1. The 3-Part Formula */}
          <div className="space-y-2.5">
            <h3 className="text-xs font-semibold uppercase tracking-[0.04em] text-muted-foreground">
              The 3-Part Prompt Formula
            </h3>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
              <div className="surface-tray rounded-2xl p-3.5 space-y-1">
                <p className="text-xs font-semibold text-foreground">1. What to Look For</p>
                <p className="text-[11.5px] leading-relaxed text-muted-foreground">
                  Name the exact vibe or topic: <em>heated debates</em>, <em>clutch rounds</em>,{" "}
                  <em>diet mistakes</em>, or <em>plot twists</em>.
                </p>
              </div>
              <div className="surface-tray rounded-2xl p-3.5 space-y-1">
                <p className="text-xs font-semibold text-foreground">2. What to Skip</p>
                <p className="text-[11.5px] leading-relaxed text-muted-foreground">
                  Tell the AI what wastes clips: <em>skip sponsor reads, channel intros, queue lobbies,</em> or{" "}
                  <em>recaps</em>.
                </p>
              </div>
              <div className="surface-tray rounded-2xl p-3.5 space-y-1">
                <p className="text-xs font-semibold text-foreground">3. How to Cut</p>
                <p className="text-[11.5px] leading-relaxed text-muted-foreground">
                  Guide pacing &amp; endings: <em>start before the setup</em> and{" "}
                  <em>end right after the punchline or reveal</em>.
                </p>
              </div>
            </div>
          </div>

          {/* 2. Weak vs Strong Comparison */}
          <div className="space-y-2.5">
            <h3 className="text-xs font-semibold uppercase tracking-[0.04em] text-muted-foreground">
              Weak vs. Strong Direction
            </h3>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
              <div className="rounded-2xl border border-border bg-card/55 p-3.5 space-y-2">
                <div className="flex items-center gap-1.5 text-xs font-semibold text-muted-foreground">
                  <X className="h-3.5 w-3.5 text-destructive" />
                  Too Vague
                </div>
                <p className="text-xs text-muted-foreground italic">
                  &ldquo;Pick the best viral parts of this video.&rdquo;
                </p>
                <p className="text-[11.5px] text-muted-foreground leading-relaxed">
                  The AI already tries to pick viral parts—this adds zero signal about your video&apos;s format.
                </p>
              </div>

              <div className="rounded-2xl border border-border bg-card/85 p-3.5 space-y-2">
                <div className="flex items-center gap-1.5 text-xs font-semibold text-foreground">
                  <Check className="h-3.5 w-3.5 text-emerald-600 dark:text-emerald-400" />
                  Specific &amp; Actionable
                </div>
                <p className="text-xs text-foreground italic">
                  &ldquo;Pick moments where they argue about training technique or prove a myth wrong. Skip intros,
                  sponsors, and casual warm-up chat.&rdquo;
                </p>
                <p className="text-[11.5px] text-muted-foreground leading-relaxed">
                  Gives clear inclusion &amp; exclusion criteria so 3/3 generated clips stay usable.
                </p>
              </div>
            </div>
          </div>

          <Separator />

          {/* 3. Click-to-Insert Prompt Templates */}
          <div className="space-y-2.5">
            <div className="flex items-center justify-between gap-2">
              <h3 className="text-xs font-semibold uppercase tracking-[0.04em] text-muted-foreground">
                Starter Templates (Click to Use)
              </h3>
              <span className="text-[11px] text-muted-foreground">
                Fills the scenario &amp; custom prompt box automatically
              </span>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
              {PROMPT_TEMPLATES.map((tpl) => (
                <div
                  key={tpl.id}
                  className="surface-tray rounded-2xl p-3.5 flex flex-col justify-between gap-2.5"
                >
                  <div className="space-y-1.5">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xs font-semibold text-foreground">{tpl.title}</span>
                      <Badge variant="outline" className="text-[10px] px-2 py-0">
                        {tpl.scenarioLabel}
                      </Badge>
                    </div>
                    <p className="text-[11.5px] leading-relaxed text-muted-foreground">{tpl.prompt}</p>
                  </div>
                  <div className="pt-1 flex justify-end">
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      className="h-7 px-2.5 text-[11px] rounded-lg"
                      onClick={() => {
                        onApplyTemplate(tpl.presetId, tpl.prompt);
                        onOpenChange(false);
                      }}
                    >
                      <Sparkles className="h-3 w-3" />
                      Use template
                      <ArrowRight className="h-3 w-3 opacity-70" />
                    </Button>
                  </div>
                </div>
              ))}
            </div>
          </div>

          {/* 4. Local Model & Offline Engine Tips */}
          <div className="rounded-2xl border border-border bg-card/75 p-3.5 flex items-start gap-3">
            <div className="h-8 w-8 rounded-xl bg-secondary flex items-center justify-center shrink-0 mt-0.5">
              <Cpu className="h-4 w-4 text-foreground/80" />
            </div>
            <div className="space-y-1 text-[11.5px] leading-relaxed text-muted-foreground">
              <p className="text-xs font-semibold text-foreground flex items-center gap-1.5">
                <Lightbulb className="h-3.5 w-3.5 text-amber-500" />
                Model Tip for Better Prompt Following
              </p>
              <p>
                Keep custom prompts concise (1–3 crisp sentences). For best results on a 4 GB GPU,{" "}
                <span className="font-semibold text-foreground">qwen3:4b</span> or{" "}
                <span className="font-semibold text-foreground">qwen2.5:7b</span> follow custom scene rules much more
                accurately than 1.7B–3B models. Even in{" "}
                <span className="font-semibold text-foreground">Offline</span> mode, Clipdot boosts your focus words
                and penalizes words after <em>&ldquo;skip / avoid / ignore&rdquo;</em>.
              </p>
            </div>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
