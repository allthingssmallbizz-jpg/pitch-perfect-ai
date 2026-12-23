"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { CRITICAL_RISK_EXPLANATION } from "@/lib/strategy/blueprint";
import AgentAtWork from "@/components/AgentAtWork";
import ExpressBriefForm, { missingExpressFields } from "./ExpressBriefForm";
import { emptyExpressBrief, estimateSpeakingMinutes, expressMinutes, fitExpressBrief, type ExpressBrief } from "@/lib/express";
import { AGENTS, getAgent } from "@/lib/agents/config";
import { useRouter, usePathname } from "next/navigation";
import { toast } from "sonner";
import type { AssetType, GenerationMode } from "@/types/database";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import {
  Sparkles,
  Copy,
  FileDown,
  Save,
  Loader2,
  Trash2,
  History,
  Eye,
  Code2,
  ExternalLink,
  Palette,
  Undo2,
  Globe,
  Rocket,
  PartyPopper,
  Pencil,
  BarChart3,
  RefreshCw,
  Wand2,
  CheckCircle2,
  Undo,
  Square,
  AlertTriangle,
} from "lucide-react";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
} from "@/components/ui/dialog";
import RichTextEditor, { type RichTextEditorHandle } from "@/components/RichTextEditor";
import VersionHistory from "@/components/VersionHistory";
import TtsPlayer from "@/components/TtsPlayer";
import { useDebouncedCallback } from "@/hooks/useDebouncedCallback";
import {
  CSS_COLOR_VARS,
  extractCssColorVars,
  looksLikeHtmlDocument,
  replaceCssColorVar,
  WEB_PAGE_ASSET_TYPES,
  buildEditableHtml,
  INLINE_EDITOR_MESSAGE_SOURCE,
} from "@/lib/ai/generators/htmlPage";
import { downloadHtmlFile, openInBrowserTab } from "@/lib/browserFile";
import { getPublicSiteUrl } from "@/lib/publishing";
import type { PageStats } from "@/lib/analytics";
import { COURSE_ASSET_TYPES, type CourseModuleRef } from "@/lib/ai/courseModules";
import { type ChallengeDayRef } from "@/lib/ai/challengeDays";
// Imported from the leaf module directly, not the "@/lib/ai/generators" barrel — that barrel
// re-exports every single generator's prompt builder, and pulling it into this client component
// drags all of their transitive imports into the browser bundle too (broke the build: Turbopack
// couldn't bundle a node:fs import pulled in that way). courseModules.ts/ChallengeDayRef above
// are already imported the same leaf-module way for the identical reason.
import { CHALLENGE_LENGTHS, type ChallengeLength } from "@/lib/ai/generators/challengeOutline";
import { parsePptOutline, parseWebinarScriptBySlideNumber } from "@/lib/ai/pptxParser";
import { findStructuralTitleLeaks, findPrePriceLeaks, type TitleLeakFlag } from "@/lib/ai/generators/pptOutline";
import { cleanSpokenScript } from "@/lib/ai/spokenScriptText";
import PageEditPanel from "./PageEditPanel";
import TextEditPanel from "./TextEditPanel";
import SlidePreview from "./SlidePreview";
import { SLIDE_MEDIA_ASSET_TYPES } from "@/lib/ai/generators/slideMedia";
import type { SlideImageChoice } from "@/lib/presenterPhotos";
import { VSL_CLOSE_STYLES, defaultVslCloseStyle, type VslCloseStyle } from "@/lib/vslClose";

// moduleIdentifier: which module this generation was built for (course_module_slides/quiz/
// workbook only, from the persisted column — see 0039_course_completed.sql). Null for
// course_outline and every non-Cora asset type.
// title: optional member-given label (see 0049_generation_title.sql) — lets a member running the
// same webinar/VSL/etc. multiple times with a different offer (a "Book a Call" version, a
// "Tripwire" version) to A/B test which converts better tell the runs apart in Past Generations
// instead of guessing from the preview snippet or timestamp. Null until named.
export type PastGeneration = {
  id: string;
  createdAt: string;
  preview: string;
  moduleIdentifier: string | null;
  title: string | null;
  isDemo?: boolean;
};
// A recent attempt that didn't finish — shown under Past generations with the reason.
export type FailedGeneration = { id: string; createdAt: string; error: string | null };
// A generation a member has explicitly marked "Completed" (Agent Cora's Completed Courses
// section) — same shape as PastGeneration plus when it was approved.
export type CompletedGeneration = PastGeneration & { approvedAt: string };

// Cora's three "one module at a time" generators — each needs a "which module?" input before it
// can run at all (see moduleIdentifier state below), unlike every other agent's plain Generate.
const MODULE_SCOPED_ASSET_TYPES: AssetType[] = ["course_module_slides", "course_module_quiz", "course_module_workbook"];

// Agent Casey's own "one day at a time" generator — same shape as the module-scoped ones above
// (a required "which day?" input, see dayIdentifier state below), just one asset type instead of
// three since Casey doesn't have Cora's separate quiz/workbook siblings.
const DAY_SCOPED_ASSET_TYPES: AssetType[] = ["challenge_day_slides"];

// All three write markdown in the exact same "Slide #: Title / On-slide content / Speaker notes"
// shape (see pptOutline.ts, courseModuleSlides.ts, challengeDaySlides.ts) that parsePptOutline
// and the real .pptx export already parse — the visual slide-by-slide preview below
// (SlidePreview.tsx) reuses that same parser rather than a second format.
const SLIDE_DECK_ASSET_TYPES: AssetType[] = ["ppt_outline", "course_module_slides", "challenge_day_slides", "express_deck"];

// Landing Page and Thank You Page are the generators whose content is a real HTML document, not
// markdown — used both to build a clean preview snippet (raw tags would otherwise show up as
// literal text in the "Past generations" list) and client-side for the .html download filename/blob.
function stripHtmlTags(html: string): string {
  return html.replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim();
}

const HEX_COLOR_PATTERN = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i;

// Instant, no-regeneration color editing: every HTML-page generator declares its palette as 4 CSS
// custom properties (see htmlPage.ts), so changing a color here is a plain string replace in the
// saved HTML — no AI call, no trip back to the Brand Voice page, no losing the rest of the page.
// Each swatch carries its own undo stack (see the history/onBeginEdit/onUndo plumbing in
// GenerateClient) so trying a color that turns out wrong is never a dead end — one click restores
// whatever it was before, no need to remember or retype the old hex value.
function ColorVarEditor({
  vars,
  history,
  onChange,
  onBeginEdit,
  onUndo,
}: {
  vars: Record<string, string>;
  history: Record<string, string[]>;
  onChange: (varName: string, hex: string) => void;
  onBeginEdit: (varName: string) => void;
  onUndo: (varName: string) => void;
}) {
  return (
    <div className="card-elevated rounded-xl p-4">
      <p className="mb-3 flex items-center gap-1.5 text-sm font-medium">
        <Palette className="h-4 w-4" />
        Quick colors — change instantly, no regenerating
      </p>
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        {CSS_COLOR_VARS.map(({ name, label }) => {
          const value = vars[name] ?? "#888888";
          const swatchValue = HEX_COLOR_PATTERN.test(value) ? value : "#888888";
          const canUndo = (history[name]?.length ?? 0) > 0;
          return (
            <div key={name}>
              <div className="mb-1 flex items-center justify-between gap-2">
                <label className="block text-xs text-muted-foreground">{label}</label>
                <button
                  type="button"
                  onClick={() => onUndo(name)}
                  disabled={!canUndo}
                  title={canUndo ? "Undo — go back to the previous color" : "No previous color to undo to yet"}
                  className="text-muted-foreground hover:text-foreground disabled:cursor-not-allowed disabled:opacity-30"
                >
                  <Undo2 className="h-3.5 w-3.5" />
                </button>
              </div>
              <div className="flex items-center gap-2">
                <input
                  type="color"
                  aria-label={`${label} picker`}
                  value={swatchValue}
                  onFocus={() => onBeginEdit(name)}
                  onChange={(e) => onChange(name, e.target.value)}
                  className="h-8 w-8 shrink-0 cursor-pointer rounded-md border border-input bg-transparent p-0.5"
                />
                <input
                  value={value}
                  onFocus={() => onBeginEdit(name)}
                  onChange={(e) => onChange(name, e.target.value)}
                  className="h-8 w-full min-w-0 rounded-md border border-input bg-transparent px-2 text-xs"
                />
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}

// Everything needed to make this page a real, publicly reachable website with no hosting account
// and no DNS — the HTML already lives in the database; Publish just assigns a slug and flips a
// flag so /site/[slug] (a fully public route) can serve it. Unpublishing keeps the slug, so
// republishing later brings back the exact same link instead of generating a new one.
function PublishPanel({
  publishedAt,
  liveUrl,
  publishing,
  onToggle,
  onCopy,
  copied,
}: {
  publishedAt: string | null;
  liveUrl: string | null;
  publishing: boolean;
  onToggle: () => void;
  onCopy: () => void;
  copied: boolean;
}) {
  const isLive = Boolean(publishedAt);
  return (
    <div className={`card-elevated rounded-xl p-4 ${isLive ? "border-emerald-500/30" : ""}`}>
      <div className="flex flex-wrap items-center gap-3">
        <span
          className={`flex shrink-0 items-center gap-1.5 rounded-full px-2.5 py-1 text-xs font-medium ${
            isLive ? "bg-emerald-500/15 text-emerald-400" : "bg-muted text-muted-foreground"
          }`}
        >
          <Globe className="h-3.5 w-3.5" />
          {isLive ? "Live" : "Not published"}
        </span>
        {isLive && liveUrl && (
          <>
            <a
              href={liveUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="min-w-0 flex-1 truncate text-sm text-primary hover:underline"
            >
              {liveUrl}
            </a>
            <Button variant="outline" size="sm" onClick={onCopy}>
              <Copy className="mr-1.5 h-3.5 w-3.5" />
              {copied ? "Copied!" : "Copy link"}
            </Button>
          </>
        )}
        <Button
          variant={isLive ? "outline" : "default"}
          size="sm"
          className={isLive ? "" : "ml-auto"}
          onClick={onToggle}
          disabled={publishing}
        >
          {publishing ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <Rocket className="mr-2 h-4 w-4" />}
          {publishing ? "Working..." : isLive ? "Unpublish" : "Publish — go live"}
        </Button>
      </div>
      {!isLive && (
        <p className="mt-2 text-xs text-muted-foreground">
          No hosting account or coding needed — this makes the page above reachable at a real,
          public link instantly.
        </p>
      )}
    </div>
  );
}

// Basic performance numbers for a published page — views come from every /site/[slug] load,
// leads from form submissions (see src/lib/analytics.ts). Shown even pre-publish (as zeros/dashes)
// so the panel doesn't just appear out of nowhere the first time someone hits Publish.
function PageStatsPanel({
  stats,
  refreshing,
  onRefresh,
}: {
  stats: PageStats;
  refreshing: boolean;
  onRefresh: () => void;
}) {
  return (
    <div className="card-elevated rounded-xl p-4">
      <div className="mb-3 flex items-center justify-between gap-2">
        <p className="flex items-center gap-1.5 text-sm font-medium">
          <BarChart3 className="h-4 w-4" />
          Page performance
        </p>
        <button
          type="button"
          onClick={onRefresh}
          disabled={refreshing}
          className="flex items-center gap-1 text-xs text-muted-foreground hover:text-primary disabled:opacity-50"
        >
          <RefreshCw className={`h-3 w-3 ${refreshing ? "animate-spin" : ""}`} />
          Refresh
        </button>
      </div>
      <div className="grid grid-cols-3 gap-3 text-center">
        <div>
          <div className="font-display text-xl font-semibold">{stats.views}</div>
          <div className="text-xs text-muted-foreground">Views</div>
        </div>
        <div>
          <div className="font-display text-xl font-semibold">{stats.leads}</div>
          <div className="text-xs text-muted-foreground">Leads</div>
        </div>
        <div>
          <div className="font-display text-xl font-semibold">
            {stats.conversionPct === null ? "—" : `${stats.conversionPct}%`}
          </div>
          <div className="text-xs text-muted-foreground">Conversion</div>
        </div>
      </div>
    </div>
  );
}

function formatWhen(iso: string) {
  const d = new Date(iso);
  const diffMs = Date.now() - d.getTime();
  const min = Math.round(diffMs / 60000);
  if (min < 1) return "just now";
  if (min < 60) return `${min}m ago`;
  const hr = Math.round(min / 60);
  if (hr < 24) return `${hr}h ago`;
  const days = Math.round(hr / 24);
  if (days < 30) return `${days}d ago`;
  return d.toLocaleDateString();
}

export default function GenerateClient({
  projectId,
  assetType,
  generatorLabel,
  mode,
  initialContent,
  initialGenerationId,
  projectFunnelType,
  initialPublishSlug,
  initialPublishedAt,
  initialStats,
  initialPastGenerations,
  initialFailedGenerations = [],
  courseModules,
  challengeDays,
  initialCompletedGenerations,
  projectName,
  initialCourseNaming,
  webinarScriptContent,
  imageChoices = [],
  strategyStatus,
  demo,
  express,
}: {
  projectId: string;
  assetType: AssetType;
  // The agent's plain-English label ("VSL Script", "Offer Ladder") for the toast that fires
  // when a generation finishes after its own page has been navigated away from — see run()'s
  // mountedRef check below. Passed down rather than looked up client-side (ASSET_GENERATORS)
  // since the server component already has it and importing the whole generator registry here
  // just for a label string would drag every prompt builder into the client bundle for nothing.
  generatorLabel: string;
  mode: GenerationMode;
  initialContent: string | null;
  initialGenerationId: string | null;
  // Only meaningful on the Landing Page screen — drives the "set it first" hint next to
  // "Generate matching Thank You Page" below, since that's what the Thank You Page generator
  // branches its copy on (see src/lib/funnelType.ts and thankYouPage.ts).
  projectFunnelType: string;
  initialPublishSlug: string | null;
  initialPublishedAt: string | null;
  initialStats: PageStats | null;
  initialPastGenerations: PastGeneration[];
  initialFailedGenerations?: FailedGeneration[];
  // Cora's three module-scoped tools only — the real module list parsed out of this project's
  // Course Outline (see courseModules.ts), replacing free-text guessing with a dropdown of the
  // actual modules and powering "Build the next module" below. Empty for every other agent, and
  // for a module-scoped one whose outline hasn't been generated yet or didn't parse.
  courseModules: CourseModuleRef[];
  // Agent Casey's own Build Day Slides, same reasoning as courseModules above — the real day
  // list parsed out of this project's Challenge Outline. Empty for every other agent, and for
  // Build Day Slides itself whose outline hasn't been generated yet or didn't parse.
  challengeDays: ChallengeDayRef[];
  // Agent Cora's Completed Courses section — generations already marked "Completed," excluded
  // from initialPastGenerations above (see page.tsx's split). Empty for every non-Cora agent.
  initialCompletedGenerations: CompletedGeneration[];
  // The project's own name — this IS "the course," used to label each Completed entry alongside
  // its module (e.g. "The Confident Coach Blueprint — Module 3: Building Your Offer").
  projectName: string;
  // Course Outline only — the project's persisted course title/module-names override (see
  // courseModules field customNaming above and 0040_course_naming.sql). Empty string on every
  // other agent's page, which never reads it.
  initialCourseNaming: string;
  // ppt_outline only — the most recent completed Webinar Script's content for this project, if
  // one exists (see page.tsx's matchingPage lookup). Your Signature Webinar's own speaker notes
  // are deliberately short; wherever a full script exists, its per-slide text should stand in
  // for those notes automatically (Copy for Gamma, the in-app slide preview) — the same upgrade
  // the .pptx export already does. Null for every other agent, and for ppt_outline itself until
  // a script has been created.
  webinarScriptContent: string | null;
  // Bio photos and Discovery product images, offered as "Add image" on deck slides (see SlidePreview).
  imageChoices?: SlideImageChoice[];
  // Strategy Review checkpoint for presentation agents (see STRATEGY_GATED_ASSET_TYPES) — whether
  // an approved Strategy Blueprint exists and whether Discovery changed after it was approved.
  strategyStatus?: {
    gated: boolean;
    approvedVersion: number | null;
    changedSinceApproval: boolean;
    demo?: boolean;
    // Critical Strategy Review items still open (never blocking — shown as a warning).
    openCritical?: number;
  };
  // Demo mode (see 0052_demo_mode.sql): the project is running on example data, and/or the
  // generation on screen was built in Demo mode. Either way it's labeled so a demo deck is never
  // mistaken for one that's ready for a live webinar.
  demo?: { projectIsDemo: boolean; generationIsDemo: boolean };
  // Pitch Perfect Express: the intake form's starting answers (express_deck), and whether the
  // project has an Express presentation yet (express_kit is built from it).
  express?: { defaults: ExpressBrief | null; hasDeck: boolean };
}) {
  const router = useRouter();
  const pathname = usePathname();
  function urlWithGeneration(genId?: string | null) {
    return genId ? `${pathname}?generationId=${genId}` : pathname;
  }
  const isWebPageAsset = WEB_PAGE_ASSET_TYPES.includes(assetType);
  const isSlideDeckAsset = SLIDE_DECK_ASSET_TYPES.includes(assetType);
  const hasWebinarScript = webinarScriptContent !== null;
  const scriptActionLabel = hasWebinarScript ? "Update Script" : "Create Script";
  // Per-slide full script text, keyed by slide number — stands in for the deck's own short
  // speaker notes wherever this deck's content is read for presenting. Recomputed only when the
  // script content actually changes (a fresh page load, or after "Update Script" below).
  const scriptBySlideNumber = useMemo(
    () => (webinarScriptContent ? parseWebinarScriptBySlideNumber(webinarScriptContent) : null),
    [webinarScriptContent]
  );
  const downloadFilename = assetType === "thank_you_page" ? "thank-you-page.html" : "landing-page.html";
  const [content, setContent] = useState<string | null>(initialContent);
  // Reported: "Read aloud" always started at the very top, with no way to resume or jump in
  // partway through a long document. RichTextEditor reports the plain text from wherever the
  // caret currently is to the end (null once it's back at the very start, meaning "read the
  // whole thing") — TtsPlayer below gets fed that instead of the full content whenever it's set.
  // Reset to null anywhere `content` is replaced wholesale (a fresh generation, an AI edit, a
  // restored version) rather than just edited in place, since the old caret position means
  // nothing once the underlying document is a different one.
  const [ttsStartText, setTtsStartText] = useState<string | null>(null);
  // Bumped only when the member actually clicks a new read-from spot (RichTextEditor's caret, or
  // SlidePreview's "Read from here") — see selectTtsStart below. Fed to TtsPlayer as openSignal
  // so it can tell "the member clicked to choose a start point" apart from the other reasons
  // `content`/`ttsStartText` change here (a fresh generation, an AI edit, a restored version),
  // which should NOT pop the floating Read Aloud control open on their own.
  const [ttsOpenSignal, setTtsOpenSignal] = useState(0);
  // The exact document position (RichTextEditor's ProseMirror caret position, not a character
  // offset into any particular slice) the member last clicked to start reading from — a plain
  // ref since it never needs to trigger a render, only to tell the "follow along" highlight
  // (see onTtsActiveWordChange below) where to resume searching once it's cleared. Defaults to
  // 0 (the very start of the document), matching ttsStartText's own "null means read from the
  // top" default.
  const ttsStartPosRef = useRef(0);
  const richTextEditorRef = useRef<RichTextEditorHandle>(null);
  function selectTtsStart(value: string | null, pos: number = 0) {
    setTtsStartText(value);
    setTtsOpenSignal((n) => n + 1);
    ttsStartPosRef.current = pos;
  }
  // Reported: on a long script/webinar it's easy to lose track of where the voice actually is,
  // making a heard mistake hard to find and fix. TtsPlayer calls this with its best estimate of
  // the word currently being spoken (see its own onActiveWordChange prop comment for why it's an
  // estimate, not an exact timestamp) — forwarded straight to RichTextEditor's own highlight, or
  // `null` to clear it. Clearing also resets the highlight's search cursor back to wherever the
  // member last clicked to start reading, so the NEXT read-aloud session (a fresh Play, not a
  // resume) searches forward from the right spot instead of from whichever word the previous
  // session's search cursor happened to land on.
  function handleTtsActiveWordChange(word: string | null) {
    if (word === null) {
      richTextEditorRef.current?.clearHighlight();
      richTextEditorRef.current?.resetHighlightSearch(ttsStartPosRef.current);
    } else {
      richTextEditorRef.current?.highlightNextOccurrence(word);
    }
  }
  // Forces RichTextEditor to fully remount from fresh content after an AI edit is applied — see
  // handleAiEditApplied below for why a remount rather than relying on its own sync effect.
  const [editorKey, setEditorKey] = useState(0);
  // True once a targeted "Add, remove, or change something" (or inline page) edit has been
  // applied to the currently-open generation — Regenerate's click handler warns before discarding
  // it, since a full regenerate has no way to carry it forward (see handleAiEditApplied).
  const [hasAppliedEdit, setHasAppliedEdit] = useState(false);
  const [generationId, setGenerationId] = useState<string | null>(initialGenerationId);
  const [loading, setLoading] = useState(false);
  // Course Outline's own per-generation choice (see courseOutline.ts) — not a saved project fact,
  // since a member may reasonably want a Basic AND an Advanced version of the same course.
  // Harmless to hold on every other agent's page too; it's simply never read there.
  const [courseLevel, setCourseLevel] = useState<"Basic" | "Intermediate" | "Advanced">("Intermediate");
  // Lets a member who already has a course name (and/or specific module names) in mind override
  // whatever Cora would otherwise invent, without a rigid "course name" field / "module names"
  // field split — someone may only care about naming the course, only the modules, both, or
  // neither. Blank means "let Cora choose everything," matching what they asked for. Initialized
  // from the project's own persisted value (project.course_naming — see 0040_course_naming.sql)
  // rather than always starting blank: a course's name is routinely different from whatever
  // webinar/offer it's based on, and having to retype it on every single Regenerate was the
  // reported problem this persistence fixes. run() below saves whatever's here back to the
  // project on every course_outline generation, so it's always remembered next time.
  const [customNaming, setCustomNaming] = useState(initialCourseNaming);
  // Build Module Slides' required "which module" input — Cora finds this module by name/number
  // inside the full Course Outline (fetched server-side, see route.ts) and builds slides for it
  // alone. Required (unlike courseLevel/customNaming above) since there's no sensible default —
  // "build slides for some module" isn't a real request.
  const [moduleIdentifier, setModuleIdentifier] = useState("");
  // Challenge Outline's own per-generation choice (see challengeOutline.ts) — same reasoning as
  // courseLevel above, not a saved project fact, since a member may reasonably want both a 3-day
  // and a 5-day version. Harmless to hold on every other agent's page too.
  const [challengeLength, setChallengeLength] = useState<ChallengeLength>("5");
  // Build Day Slides' required "which day" input — same reasoning as moduleIdentifier above, just
  // for Agent Casey's Challenge Outline instead of Cora's Course Outline.
  const [dayIdentifier, setDayIdentifier] = useState("");
  // Whether THIS day's deck should include the pitch/offer slides — defaulted on below (see the
  // dayIdentifier select's onChange) whenever the chosen day is the challenge's actual final day,
  // but left as a real checkbox rather than forced, since a member may want to start introducing
  // the offer a day earlier (Day 4 of a 5-day challenge) without it being the hard close, or skip
  // the pitch on the final day's deck entirely because they're pitching live instead.
  const [includePitch, setIncludePitch] = useState(false);
  // Agent Vicky only — how the VSL ends. Starts on the no-price close when Discovery says the
  // funnel is "Book a call"; the member can switch before every generation (see lib/vslClose.ts).
  const [vslCloseStyle, setVslCloseStyle] = useState<VslCloseStyle>(() => defaultVslCloseStyle(projectFunnelType));
  // Longer generators (PPT Outline's 60-90 slides especially) can genuinely take a few minutes —
  // Claude auto-continues in several sequential calls once it hits the per-call output cap. With
  // no feedback beyond a static "Building..." message, a run that's still legitimately working
  // looks identical to one that's silently hung, which is exactly what prompted this. Ticks once
  // a second only while a run is in flight; the tiered copy below reassures instead of describing
  // any real progress, since there's no per-slide progress signal to report.
  const [elapsedSeconds, setElapsedSeconds] = useState(0);
  // Shares this timer/tiered-copy with generateWebinarNow's and createScriptNow's loading states
  // below (the "Generate Your Webinar Now" action from a Webinar Blueprint, and "Create Script"
  // from Your Webinar) — same slow, multi-call generation this comment already describes, just
  // triggered from different buttons.
  const [generatingWebinarDeck, setGeneratingWebinarDeck] = useState(false);
  const [generatingScript, setGeneratingScript] = useState(false);
  useEffect(() => {
    if (!loading && !generatingWebinarDeck && !generatingScript) return;
    const interval = setInterval(() => setElapsedSeconds((s) => s + 1), 1000);
    return () => clearInterval(interval);
  }, [loading, generatingWebinarDeck, generatingScript]);
  const [error, setError] = useState<string | null>(null);
  // Tracks whether THIS page is still the one on screen — SPA navigation doesn't cancel an
  // in-flight fetch (see run() below), so a member can click into a different agent mid-
  // generation and this component unmounts while the request is still running server-side.
  // run() checks this the moment the fetch resolves: still mounted means the normal inline
  // result (setContent etc.) is enough, already unmounted means that state update would be a
  // silent no-op and a toast (reachable from wherever they've since navigated to — sonner's
  // Toaster lives in the root layout) is the only way they'd ever find out it finished. Same
  // "don't force-navigate, do notify" pattern as generateWebinarNow/createScriptNow, extended to
  // every other generator (VSL, Offer Ladder, Ad Copy, ...) so running several agents back to
  // back during a demo works the same way everywhere, not just the webinar deck/script pair.
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);
  // Reported: hitting Regenerate by accident, with no way to stop it, felt like losing the deck/
  // script they already had — even though the old one was never actually touched (Regenerate
  // always writes a brand-new row; see run() below), seeing it replaced on screen by a blank/
  // loading state with no way back reads as exactly that. abortControllerRef lets Stop actually
  // cancel the in-flight request; previousGenerationRef snapshots what was on screen right before
  // Generate/Regenerate was clicked, so Stop can put it straight back rather than leaving a blank
  // page behind.
  const abortControllerRef = useRef<AbortController | null>(null);
  const previousGenerationRef = useRef<{
    content: string | null;
    generationId: string | null;
    publishSlug: string | null;
    publishedAt: string | null;
  } | null>(null);
  const [copied, setCopied] = useState(false);
  const [copiedForGamma, setCopiedForGamma] = useState(false);
  // Pre-flight check (see findStructuralTitleLeaks) — a heuristic scan for the "framework stage
  // name used as a literal slide title" mistake, surfaced to a member before they present a deck
  // live instead of relying on them to notice it themselves mid-presentation. null means "hasn't
  // been run yet for the content currently on screen," not "nothing found."
  const [titleLeakFlags, setTitleLeakFlags] = useState<TitleLeakFlag[] | null>(null);
  const [titleLeakDialogOpen, setTitleLeakDialogOpen] = useState(false);
  // "Continue without a strategy review", chosen explicitly via the checkpoint card below — kept for
  // this browser tab only, so the choice is made consciously each session rather than forever.
  const strategySkipKey = `pp-strategy-skip:${projectId}`;
  const [skipStrategy, setSkipStrategy] = useState(false);
  const [expressBrief, setExpressBrief] = useState<ExpressBrief>(
    express?.defaults ? fitExpressBrief(express.defaults) : emptyExpressBrief()
  );
  const expressMissing = assetType === "express_deck" ? missingExpressFields(expressBrief) : [];
  // Express answers are never lost: every change is kept in this browser right away and saved to
  // the member's account a moment after they stop typing (plus a Save button and a save on
  // Generate). A browser copy that never reached the account is restored on the next visit.
  const [expressSave, setExpressSave] = useState<"idle" | "unsaved" | "saving" | "saved" | "local">("idle");
  const [expressRestored, setExpressRestored] = useState(false);
  const expressDraftKey = `pp-express-draft:${projectId}`;
  async function saveExpressBrief(brief: ExpressBrief) {
    setExpressSave("saving");
    try {
      const res = await fetch(`/api/projects/${projectId}/express-brief`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ brief }),
      });
      if (!res.ok) throw new Error();
      try {
        // Only mark the browser copy as saved if nothing newer was typed while this save ran —
        // otherwise the newer answers stay flagged as unsaved until their own save lands.
        const current = JSON.parse(window.localStorage.getItem(expressDraftKey) ?? "null") as { brief?: unknown } | null;
        if (!current || JSON.stringify(current.brief) === JSON.stringify(brief)) {
          window.localStorage.setItem(expressDraftKey, JSON.stringify({ brief, savedToAccount: true }));
        }
      } catch {
        // Storage unavailable — the account copy is what matters.
      }
      setExpressSave("saved");
    } catch {
      setExpressSave("local");
    }
  }
  const saveExpressBriefSoon = useDebouncedCallback(saveExpressBrief, 1200);
  function updateExpressBrief(next: ExpressBrief) {
    setExpressBrief(next);
    setExpressSave("unsaved");
    try {
      window.localStorage.setItem(expressDraftKey, JSON.stringify({ brief: next, savedToAccount: false }));
    } catch {
      // Storage unavailable (private mode) — the account save below still runs.
    }
    saveExpressBriefSoon(next);
  }
  useEffect(() => {
    if (assetType !== "express_deck") return;
    try {
      const raw = window.localStorage.getItem(expressDraftKey);
      const stored = raw ? (JSON.parse(raw) as { brief?: unknown; savedToAccount?: boolean }) : null;
      if (stored && !stored.savedToAccount && stored.brief) {
        const draft = fitExpressBrief({ ...emptyExpressBrief(), ...(stored.brief as Partial<ExpressBrief>) });
        // Restoring answers typed on this device that never reached the account (the tab closed
        // or a save failed) — read after mount so the first render matches the server's.
        // eslint-disable-next-line react-hooks/set-state-in-effect
        setExpressBrief(draft);
        setExpressRestored(true);
        void saveExpressBrief(draft);
      }
    } catch {
      // Unreadable local copy — the saved account copy is already on screen.
    }
    // Runs once per page load.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const expressKitBlocked = assetType === "express_kit" && !express?.hasDeck;
  // Read after mount, not in the initializer, so the server-rendered HTML and the first client
  // render agree (browser storage doesn't exist on the server). Remembered per project on this
  // device (localStorage, not just this browser session) — a member who already chose to continue
  // was being locked out again on every new visit.
  useEffect(() => {
    try {
      const remembered =
        window.localStorage.getItem(strategySkipKey) === "1" || window.sessionStorage.getItem(strategySkipKey) === "1";
      // eslint-disable-next-line react-hooks/set-state-in-effect
      if (remembered) setSkipStrategy(true);
    } catch {
      // Storage blocked — the member just sees the checkpoint card again.
    }
  }, [strategySkipKey]);
  const strategyBlocked = Boolean(
    strategyStatus?.gated && !strategyStatus.approvedVersion && !skipStrategy && !strategyStatus.demo
  );
  // Demo mode: same checkpoint, but advisory — the Strategy Review is still the recommended next
  // step after Discovery, and Generate stays available.
  const strategySuggested = Boolean(
    strategyStatus?.gated && !strategyStatus.approvedVersion && !skipStrategy && strategyStatus.demo
  );
  // "Continue without a review" first opens an in-page critical warning explaining what's being
  // skipped and why it matters; the member then confirms. Never a hard block.
  const [skipWarningOpen, setSkipWarningOpen] = useState(false);
  function continueWithoutStrategyReview() {
    try {
      window.localStorage.setItem(strategySkipKey, "1");
    } catch {
      // Private mode etc. — the choice still holds for this page view.
    }
    setSkipStrategy(true);
  }
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [pastGenerations, setPastGenerations] = useState<PastGeneration[]>(initialPastGenerations);
  const [failedGenerations, setFailedGenerations] = useState<FailedGeneration[]>(initialFailedGenerations);
  const [completedGenerations, setCompletedGenerations] = useState<CompletedGeneration[]>(initialCompletedGenerations);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [approvingId, setApprovingId] = useState<string | null>(null);
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const isCourseAsset = COURSE_ASSET_TYPES.includes(assetType);
  // Web-page assets' content is a real HTML document — default to seeing it rendered as an
  // actual page. "inline" is a live, click-to-edit rendering of that same page (see
  // buildEditableHtml); "html" is the raw-source textarea, the power-user fallback.
  const [viewMode, setViewMode] = useState<"preview" | "inline" | "html">("preview");
  const inlineIframeRef = useRef<HTMLIFrameElement>(null);
  // Slide-deck assets (Your Signature Webinar, Build Module Slides) default to the visual
  // slide-by-slide preview (SlidePreview.tsx) rather than the raw markdown editor — "text" is the
  // fallback for anyone who wants to read/edit the underlying content directly.
  const [deckViewMode, setDeckViewMode] = useState<"slides" | "text">("slides");

  const colorVars = useMemo(() => (content && isWebPageAsset ? extractCssColorVars(content) : null), [content, isWebPageAsset]);
  // One undo stack per CSS color variable (keyed by "--pp-primary" etc.) — a plain array of
  // previous hex values, most recent last. pendingPreviousColorRef tracks "the value this swatch
  // had when the current edit session started" so a color-picker drag (which fires many onChange
  // events in a row) or fast typing only pushes ONE history entry per session, not one per pixel
  // dragged — recorded via onFocus (beginColorEdit) below, consumed by the first onChange after.
  const [colorHistory, setColorHistory] = useState<Record<string, string[]>>({});
  const pendingPreviousColorRef = useRef<Record<string, string | null>>({});

  const [publishSlug, setPublishSlug] = useState<string | null>(initialPublishSlug);
  const [publishedAt, setPublishedAt] = useState<string | null>(initialPublishedAt);
  const [publishing, setPublishing] = useState(false);
  const [linkCopied, setLinkCopied] = useState(false);
  const liveUrl = publishSlug ? getPublicSiteUrl(publishSlug) : null;

  const [stats, setStats] = useState<PageStats | null>(initialStats);
  const [statsRefreshing, setStatsRefreshing] = useState(false);
  async function refreshStats() {
    if (!generationId) return;
    setStatsRefreshing(true);
    try {
      const res = await fetch(`/api/generations/${generationId}/stats`);
      if (res.ok) setStats(await res.json());
    } catch {
      // best-effort — leave the previous numbers showing
    } finally {
      setStatsRefreshing(false);
    }
  }

  const autosave = useDebouncedCallback((newContent: string, id: string) => {
    fetch(`/api/generations/${id}/autosave`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ content: newContent }),
    }).catch(() => {});
  }, 1200);

  // Listens for edits made directly in the "Edit inline" iframe (see buildEditableHtml's
  // injected script) and folds them back into this page's content exactly like any other edit —
  // same state update, same autosave. `e.source` is checked against the specific iframe's own
  // contentWindow so a message from anything else in the page (a browser extension, etc.) can
  // never be mistaken for a real edit.
  useEffect(() => {
    function handleInlineEdit(e: MessageEvent) {
      if (!e.data || e.data.source !== INLINE_EDITOR_MESSAGE_SOURCE) return;
      if (e.source !== inlineIframeRef.current?.contentWindow) return;
      const html = e.data.html;
      if (typeof html !== "string") return;
      setContent(html);
      setSaved(false);
      if (generationId) autosave(html, generationId);
    }
    window.addEventListener("message", handleInlineEdit);
    return () => window.removeEventListener("message", handleInlineEdit);
  }, [generationId, autosave]);

  function handleEditorChange(markdown: string) {
    setContent(markdown);
    setSaved(false);
    if (generationId) autosave(markdown, generationId);
  }

  // Called on focus of either input for a swatch — snapshots "the color right now, before this
  // edit session touches it" into a ref (not state) so it doesn't itself trigger a re-render, and
  // so a drag/typing session that fires many onChange events only records ONE undo entry (the
  // ref is cleared to null the first time it's consumed, in updateColorVar below).
  function beginColorEdit(varName: string) {
    if (!colorVars) return;
    pendingPreviousColorRef.current[varName] = colorVars[varName] ?? null;
  }

  function updateColorVar(varName: string, hex: string) {
    if (!content) return;
    const pendingPrevious = pendingPreviousColorRef.current[varName];
    if (pendingPrevious && pendingPrevious !== hex) {
      setColorHistory((prev) => ({ ...prev, [varName]: [...(prev[varName] ?? []), pendingPrevious] }));
      pendingPreviousColorRef.current[varName] = null;
    }
    const updated = replaceCssColorVar(content, varName, hex);
    setContent(updated);
    setSaved(false);
    if (generationId) autosave(updated, generationId);
  }

  function undoColorVar(varName: string) {
    if (!content) return;
    const history = colorHistory[varName];
    if (!history || history.length === 0) return;
    const previous = history[history.length - 1];
    const updated = replaceCssColorVar(content, varName, previous);
    setContent(updated);
    setColorHistory((prev) => ({ ...prev, [varName]: prev[varName].slice(0, -1) }));
    pendingPreviousColorRef.current[varName] = null;
    setSaved(false);
    if (generationId) autosave(updated, generationId);
  }

  async function togglePublish() {
    if (!generationId) return;
    setPublishing(true);
    try {
      const goingLive = !publishedAt;
      if (goingLive && content !== null) {
        // Autosave already debounces content edits (color tweaks, HTML edits) — this makes sure
        // whatever's about to go live is exactly what's on screen right now, not a slightly
        // stale version still waiting out that debounce window.
        await fetch(`/api/generations/${generationId}/autosave`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ content }),
        });
      }
      const res = await fetch(`/api/generations/${generationId}/${goingLive ? "publish" : "unpublish"}`, {
        method: "POST",
      });
      const data = await res.json().catch(() => null);
      if (!res.ok) throw new Error(data?.error || "Could not update publish status.");
      if (goingLive) {
        setPublishSlug(data.slug);
        setPublishedAt(new Date().toISOString());
        toast.success("Live! Your page is now public.");
      } else {
        setPublishedAt(null);
        toast.success("Unpublished.");
      }
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Could not update publish status.");
    } finally {
      setPublishing(false);
    }
  }

  async function copyLiveLink() {
    if (!liveUrl) return;
    await navigator.clipboard.writeText(liveUrl);
    setLinkCopied(true);
    setTimeout(() => setLinkCopied(false), 1500);
  }

  const [generatingMatch, setGeneratingMatch] = useState(false);

  // Called from the Landing Page screen only — generates a Thank You Page in this SAME project
  // (the normal /api/generate call, just for the other asset type) instead of sending someone
  // through "start a new project," which would create an unrelated Thank You Page with no
  // guaranteed visual connection to this Landing Page at all. formatPriorGenerationsBlock already
  // feeds the Landing Page's copy into the Thank You Page prompt for narrative consistency, but
  // colors are forced to match exactly afterward here rather than trusted to the AI/brand-voice
  // palette landing on the identical hex values by chance — the two pages have to look like the
  // same site, not just a similar one.
  async function generateMatchingThankYouPage() {
    if (!content) return;
    setGeneratingMatch(true);
    try {
      const res = await fetch("/api/generate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ projectId, assetType: "thank_you_page", mode, skipStrategyReview: skipStrategy }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Could not generate the Thank You Page.");

      const sourceColors = extractCssColorVars(content);
      let matchedContent = String(data.content);
      if (sourceColors) {
        for (const { name } of CSS_COLOR_VARS) {
          const hex = sourceColors[name];
          if (hex) matchedContent = replaceCssColorVar(matchedContent, name, hex);
        }
        await fetch(`/api/generations/${data.generationId}/autosave`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ content: matchedContent }),
        });
      }

      toast.success("Matching Thank You Page created!");
      router.push(`/projects/${projectId}/generate/thank_you_page?generationId=${data.generationId}`);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Could not generate the Thank You Page.");
    } finally {
      setGeneratingMatch(false);
    }
  }

  // Same "generate the paired asset in this same project, then jump straight to it" pattern as
  // generateMatchingThankYouPage above, for the other half of this app's one asymmetric-but-
  // linked pair: a Webinar Blueprint (Sarah) isn't the presentable deck, Your Webinar (Polly) is
  // — see the rename/pointer work this followed from. webinarPromptOpen (below) is what opens
  // automatically right after a fresh blueprint finishes generating (the "what's next?" moment);
  // generatingWebinarDeck lives up with `loading`/`elapsedSeconds` since it shares that timer.
  const [webinarPromptOpen, setWebinarPromptOpen] = useState(false);

  async function generateWebinarNow() {
    setWebinarPromptOpen(false);
    setGeneratingWebinarDeck(true);
    setElapsedSeconds(0);
    setError(null);
    // Recorded before the request goes out so a dropped-connection recovery check below only
    // ever matches the "ppt_outline" generation THIS call kicked off, never an older one.
    const attemptStartedAt = new Date().toISOString();
    try {
      const res = await fetch("/api/generate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ projectId, assetType: "ppt_outline", mode, skipStrategyReview: skipStrategy }),
      });
      const data = await res.json().catch(() => null);
      // A response that isn't even valid JSON (data === null here) means the connection dropped
      // before a reply could arrive — that does NOT stop the generation server-side (see
      // attemptRecovery/pollForRecovery above), so this checks whether it finished anyway
      // instead of dead-ending on "retrying won't help."
      if (!data) {
        await recoverWebinarDeck(attemptStartedAt);
        return;
      }
      if (!res.ok) {
        const message = data.error || "Could not generate your webinar.";
        toast.error(message);
        setError(`Your signature webinar didn't finish generating: ${message} You were not charged credits — use the button above to try again.`);
        return;
      }
      // No longer an automatic router.push() the moment this resolves — a 60-90 slide deck can
      // take a few minutes, and a member demoing live needs to keep moving through the platform
      // during that wait, not get silently yanked to a different page later wherever they
      // happen to be at that moment (see the "it finished but never took me to the webinar" bug
      // this replaced, and the opposite failure mode a forced navigate-away would reintroduce).
      // SPA navigation doesn't cancel this fetch — it keeps running server-side and finishes
      // right on schedule even if this component has since unmounted — so a toast (reachable
      // from wherever they've navigated to since, since sonner's <Toaster/> lives in the root
      // layout, not this page) is what actually delivers "click out, come back when it's ready."
      toast.success("Your signature webinar is ready!", {
        description: "Keep going with your demo — pick it up whenever you're ready.",
        action: {
          label: "View it",
          onClick: () => router.push(`/projects/${projectId}/generate/ppt_outline?generationId=${data.generationId}`),
        },
        duration: 45000,
      });
      // The toast action above is the only way to reach it if the member already navigated
      // elsewhere during the wait — but reported gap: staying right here on this blueprint page
      // the whole time (the common case for a slow, retried generation like this one) left NO
      // button in sight once it finally finished, because the red "View Agent Polly's..." link
      // just below is computed server-side in page.tsx (matchingPage) and only reflects whatever
      // was true when this page last loaded — it has no way to know a new deck now exists until
      // something tells Next.js to re-check. router.refresh() re-runs that server lookup in
      // place (keeps this component and its state mounted, just refreshes the server-rendered
      // props around it) so that button appears right here the moment this succeeds, without
      // waiting on the toast at all.
      router.refresh();
    } catch {
      // The fetch itself failed (connection dropped before any response at all) — same
      // dropped-connection scenario as the `!data` case above, just surfacing as a thrown
      // exception instead of an unparseable body depending on exactly when the connection died.
      await recoverWebinarDeck(attemptStartedAt);
    } finally {
      setGeneratingWebinarDeck(false);
    }
  }

  // See pollForRecovery above — generateWebinarNow's own recovery check, scoped to the
  // "ppt_outline" it just kicked off rather than this page's own assetType ("webinar_outline").
  async function recoverWebinarDeck(startedAt: string) {
    const result = await pollForRecovery("ppt_outline", startedAt);
    if (result.status === "aborted") return;
    if (result.status === "complete") {
      toast.success("Your signature webinar is ready!", {
        description: "Keep going with your demo — pick it up whenever you're ready.",
        action: {
          label: "View it",
          onClick: () => router.push(`/projects/${projectId}/generate/ppt_outline?generationId=${result.generationId}`),
        },
        duration: 45000,
      });
      router.refresh();
      return;
    }
    const message =
      result.status === "failed"
        ? result.error || "Generation failed."
        : "Still couldn't confirm whether that finished after the connection dropped — check Past Generations in a minute, or try again.";
    toast.error(message);
    setError(`Your signature webinar didn't finish generating: ${message}${result.status === "failed" ? " You were not charged credits — use the button above to try again." : ""}`);
  }

  // Same chained-generation pattern one more time, one step further: Your Webinar (the slide
  // deck) isn't a script either — "so what do I actually say on each slide?" is the very next
  // question a member asks once the deck exists. scriptPromptOpen fires automatically right after
  // a fresh deck finishes generating; generatingScript lives up with `loading`/`elapsedSeconds`.
  const [scriptPromptOpen, setScriptPromptOpen] = useState(false);

  async function createScriptNow() {
    setScriptPromptOpen(false);
    setGeneratingScript(true);
    setElapsedSeconds(0);
    setError(null);
    const attemptStartedAt = new Date().toISOString();
    try {
      const res = await fetch("/api/generate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        // Targets the EXACT deck currently open, not implicitly "whichever ppt_outline is most
        // recent for this project" — a member viewing an older deck version they like (opened
        // via Past Generations) gets a script written for that specific one, not a different
        // version they don't actually want attached (see 0043_webinar_script_source.sql).
        body: JSON.stringify({ projectId, assetType: "webinar_script", mode, sourceGenerationId: generationId, skipStrategyReview: skipStrategy }),
      });
      const data = await res.json().catch(() => null);
      // See generateWebinarNow/recoverWebinarDeck above — a non-JSON response means the
      // connection dropped before a reply could arrive, not that the generation itself stopped.
      if (!data) {
        await recoverScript(attemptStartedAt);
        return;
      }
      if (!res.ok) {
        const message = data.error || "Could not create your script.";
        toast.error(message);
        setError(`Your script didn't finish generating: ${message} You were not charged credits — use the button above to try again.`);
        return;
      }
      // See generateWebinarNow above — no forced navigate-away, just a toast reachable from
      // wherever the demo has since moved on to.
      toast.success("Your script is ready!", {
        description: "Keep going with your demo — pick it up whenever you're ready.",
        action: {
          label: "View it",
          onClick: () => router.push(`/projects/${projectId}/generate/webinar_script?generationId=${data.generationId}`),
        },
        duration: 45000,
      });
      // See generateWebinarNow above — same gap, same fix: refresh the server-computed
      // matchingPage so the "View Agent Winnie's Webinar Script" button appears right here on
      // this deck's own page the moment it's done, not only reachable through the toast.
      router.refresh();
    } catch {
      await recoverScript(attemptStartedAt);
    } finally {
      setGeneratingScript(false);
    }
  }

  // See pollForRecovery above — createScriptNow's own recovery check, scoped to the
  // "webinar_script" it just kicked off rather than this page's own assetType ("ppt_outline").
  async function recoverScript(startedAt: string) {
    const result = await pollForRecovery("webinar_script", startedAt);
    if (result.status === "aborted") return;
    if (result.status === "complete") {
      toast.success("Your script is ready!", {
        description: "Keep going with your demo — pick it up whenever you're ready.",
        action: {
          label: "View it",
          onClick: () => router.push(`/projects/${projectId}/generate/webinar_script?generationId=${result.generationId}`),
        },
        duration: 45000,
      });
      router.refresh();
      return;
    }
    const message =
      result.status === "failed"
        ? result.error || "Generation failed."
        : "Still couldn't confirm whether that finished after the connection dropped — check Past Generations in a minute, or try again.";
    toast.error(message);
    setError(`Your script didn't finish generating: ${message}${result.status === "failed" ? " You were not charged credits — use the button above to try again." : ""}`);
  }

  // Accepts an override so "Build the next module" (see below) can set moduleIdentifier and
  // fire the same generation in one click without racing React's async state update — reading
  // the moduleIdentifier state var right after setModuleIdentifier(next) would still see the OLD
  // value, since the state update hasn't committed yet.
  async function run(moduleIdentifierOverride?: string) {
    const effectiveModuleIdentifier = moduleIdentifierOverride ?? moduleIdentifier;
    if (MODULE_SCOPED_ASSET_TYPES.includes(assetType) && !effectiveModuleIdentifier.trim()) {
      toast.error(
        assetType === "course_module_quiz"
          ? "Say which module you want a quiz for first."
          : assetType === "course_module_workbook"
            ? "Say which module you want a workbook for first."
            : "Say which module to build slides for first."
      );
      return;
    }
    if (DAY_SCOPED_ASSET_TYPES.includes(assetType) && !dayIdentifier.trim()) {
      toast.error("Say which day to build slides for first.");
      return;
    }
    if (assetType === "express_deck") void saveExpressBrief(expressBrief);
    if (expressMissing.length) {
      toast.error(`Fill in ${expressMissing.join(", ")} first.`);
      return;
    }
    // Snapshot exactly what's on screen right now, before any of it is touched — Stop puts this
    // straight back if the member cancels, so it never reads as "I lost my deck."
    previousGenerationRef.current = { content, generationId, publishSlug, publishedAt };
    const abortController = new AbortController();
    abortControllerRef.current = abortController;
    // Recorded before the request goes out so a dropped-connection recovery check (see
    // attemptRecovery below) only ever matches a generation created by THIS attempt, never an
    // older one already sitting in Past Generations.
    const attemptStartedAt = new Date().toISOString();
    setLoading(true);
    setElapsedSeconds(0);
    setError(null);
    try {
      const res = await fetch("/api/generate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          projectId,
          assetType,
          mode,
          courseLevel,
          customNaming,
          moduleIdentifier: effectiveModuleIdentifier,
          challengeLength,
          dayIdentifier,
          includePitch,
          ...(assetType === "vsl_script" ? { vslCloseStyle } : {}),
          skipStrategyReview: skipStrategy,
          ...(assetType === "express_deck" ? { expressBrief } : {}),
        }),
        signal: abortController.signal,
      });
      const data = await res.json().catch(() => null);
      // A non-JSON response (data === null) means the connection to our own server dropped
      // before a reply could arrive — most commonly a laptop going to sleep mid-generation
      // (closing the lid tears down the live connection), but could also be a hosting-plan
      // function time limit (see the maxDuration comment in src/app/api/generate/route.ts).
      // Either way, that does NOT stop the generation itself — it's already running
      // server-side, independent of this one request's own connection staying open (the exact
      // "it keeps running, you just stop watching" behavior stopGenerating already relies on
      // below) — so this checks whether it actually finished anyway instead of immediately
      // telling the member to Regenerate, which would risk stacking a second real generation on
      // top of a first one that may well complete fine on its own.
      if (!data) {
        await attemptRecovery(attemptStartedAt);
        return;
      }
      if (!res.ok) {
        const message = data.error || "Generation failed.";
        setFailedGenerations((prev) => [
          { id: `local-${Date.now()}`, createdAt: new Date().toISOString(), error: message },
          ...prev.slice(0, 4),
        ]);
        if (mountedRef.current) setError(message);
        else toast.error(`${generatorLabel} didn't finish generating: ${message}`);
        return;
      }
      // Only touch this page's own state (and the address bar) while it's actually the page on
      // screen — every one of these is either a silent no-op on an unmounted component (the
      // setState calls) or, worse, actively wrong (window.history.replaceState would silently
      // rewrite whatever DIFFERENT page's address bar is showing right now to point at this
      // one, with nothing on screen to match it). Not mounted means the toast below is the
      // entire notification, not a supplement to it.
      if (mountedRef.current) {
        applyGeneratedResult(data, effectiveModuleIdentifier);
      } else {
        toast.success(`${generatorLabel} is ready!`, {
          description: "Keep going with your demo — pick it up whenever you're ready.",
          action: { label: "View it", onClick: () => router.push(urlWithGeneration(data.generationId)) },
          duration: 45000,
        });
      }
    } catch (e) {
      // Stop (below) already restored the previous content and told the member what happened —
      // nothing more to show here, and definitely not the generic "Network error" banner, which
      // would read as a real failure right on top of a deliberate cancel.
      if (e instanceof DOMException && e.name === "AbortError") return;
      // A genuine fetch-level failure (the request never even got a response to parse) — the
      // same dropped-connection scenario as the !data case above, just surfacing as a thrown
      // exception instead of an unparseable body depending on exactly when the connection died.
      await attemptRecovery(attemptStartedAt);
    } finally {
      setLoading(false);
    }
  }

  // Applies a successful generation result to this page's own state — shared by run()'s normal,
  // on-time response AND attemptRecovery's late one, so a result that only shows up because the
  // member's connection dropped and later got checked for lands exactly the same way a result
  // that arrived right on time would.
  function applyGeneratedResult(data: { generationId: string; content: string }, moduleIdentifierUsed: string) {
    setContent(data.content);
    setTtsStartText(null);
    setGenerationId(data.generationId);
    // A brand-new generation has no edit applied to it yet — whatever was true of the
    // previous one this just replaced no longer applies.
    setHasAppliedEdit(false);
    if (assetType === "webinar_outline") setWebinarPromptOpen(true);
    if (assetType === "ppt_outline") setScriptPromptOpen(true);
    // A fresh generation is a brand-new row — never already published under this id.
    setPublishSlug(null);
    setPublishedAt(null);
    const previewSource = isWebPageAsset
      ? stripHtmlTags(String(data.content))
      : String(data.content).replace(/\*\*/g, "").replace(/\s+/g, " ").trim();
    setPastGenerations((prev) => [
      {
        id: data.generationId,
        createdAt: new Date().toISOString(),
        preview: previewSource.slice(0, 120),
        moduleIdentifier: MODULE_SCOPED_ASSET_TYPES.includes(assetType) ? moduleIdentifierUsed.trim() || null : null,
        title: null,
      },
      ...prev,
    ]);
    // A plain browser History API call, not router.replace() — this page reads searchParams
    // server-side, so router.replace() would force Next.js to re-fetch and re-render the
    // whole server tree for the route right after we just set the freshly-generated content
    // in local state, racing against it (and, worse, potentially racing the database write
    // that just happened — a stale re-read could reflect the row before it finished saving).
    // All this needs to do is update the address bar so a refresh doesn't lose track of which
    // generation is showing; it doesn't need — and must not trigger — any re-render.
    window.history.replaceState(null, "", urlWithGeneration(data.generationId));
  }

  // Reported: a laptop going to sleep mid-generation drops the connection to /api/generate long
  // before a response can arrive, surfacing as a dead-end error even though the generation kept
  // running on the server the whole time — a serverless function's execution isn't tied to the
  // original client connection staying open. Rather than tell the member to Regenerate (risking
  // a second real generation stacked on top of a first that may well finish on its own), this
  // polls for a few minutes to see whether THIS specific attempt's generation actually completed,
  // and recovers it automatically — exactly as if the original response had just arrived late.
  // `loading` (and its elapsed-time counter) stays on through all of this on purpose: the member
  // should see this as still working, not as having failed and gone quiet.
  // Shared by attemptRecovery (below, for the main Generate/Regenerate flow) and the two chained
  // "build the next asset" flows — generateWebinarNow and createScriptNow further down — which
  // poll the SAME /api/generate/recover endpoint but for a DIFFERENT assetType than this page's
  // own (e.g. this page is the Webinar Blueprint, but generateWebinarNow is waiting on a
  // "ppt_outline" it just kicked off). Doesn't touch any UI state itself — callers decide what a
  // completed/failed/timed-out/aborted result means for their own flow.
  type RecoveryResult =
    | { status: "complete"; generationId: string; content: string }
    | { status: "failed"; error?: string }
    | { status: "timeout" }
    | { status: "aborted" };

  async function pollForRecovery(targetAssetType: AssetType, startedAt: string): Promise<RecoveryResult> {
    const POLL_INTERVAL_MS = 10000;
    // ~4 minutes of polling — comfortably past the 300s server-side ceiling (see
    // src/app/api/generate/route.ts's maxDuration) a generation is allowed to actually run for.
    const MAX_ATTEMPTS = 24;
    for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
      await new Promise((resolve) => setTimeout(resolve, POLL_INTERVAL_MS));
      if (abortControllerRef.current?.signal.aborted) return { status: "aborted" };
      try {
        const res = await fetch(
          `/api/generate/recover?projectId=${encodeURIComponent(projectId)}&assetType=${encodeURIComponent(targetAssetType)}&after=${encodeURIComponent(startedAt)}`
        );
        const data = await res.json().catch(() => null);
        if (!data) continue;
        if (data.status === "complete" && typeof data.content === "string") {
          return { status: "complete", generationId: data.generationId, content: data.content };
        }
        if (data.status === "failed") {
          return { status: "failed", error: data.error };
        }
        // "pending" (still genuinely in flight) or "not_found" (the request died before the
        // pending row was even created) — keep polling.
      } catch {
        // A transient hiccup checking status — try again next interval rather than giving up.
      }
    }
    return { status: "timeout" };
  }

  async function attemptRecovery(startedAt: string) {
    const result = await pollForRecovery(assetType, startedAt);
    if (result.status === "aborted") return;
    if (result.status === "complete") {
      if (mountedRef.current) {
        setError(null);
        applyGeneratedResult(result, moduleIdentifier);
        toast.success(`${generatorLabel} finished in the background after the connection dropped!`);
      } else {
        toast.success(`${generatorLabel} is ready!`, {
          description: "It finished in the background after your connection dropped earlier.",
          action: { label: "View it", onClick: () => router.push(urlWithGeneration(result.generationId)) },
          duration: 45000,
        });
      }
      return;
    }
    if (result.status === "failed") {
      if (mountedRef.current) setError(result.error || "Generation failed.");
      else toast.error(`${generatorLabel} didn't finish generating: ${result.error || "Generation failed."}`);
      return;
    }
    if (mountedRef.current) {
      setError(
        "Still couldn't confirm whether that finished after the connection dropped — check Past Generations below in a minute, or try Regenerate again."
      );
    }
  }

  // Stops waiting on an in-flight Generate/Regenerate and puts back exactly what was on screen
  // before it started — the request itself may still finish server-side and land in Past
  // Generations a little later (same "it keeps running, you just stop watching" behavior this
  // page already uses elsewhere for a member who navigates away mid-generation), but nothing here
  // looks lost or stuck on a blank/loading screen in the meantime.
  function stopGenerating() {
    abortControllerRef.current?.abort();
    const previous = previousGenerationRef.current;
    if (previous) {
      setContent(previous.content);
      setGenerationId(previous.generationId);
      setPublishSlug(previous.publishSlug);
      setPublishedAt(previous.publishedAt);
    }
    setLoading(false);
    setElapsedSeconds(0);
    toast.info(
      previous?.content
        ? "Stopped — your previous version is back."
        : "Stopped. If it finishes anyway in the background, it'll show up in Past Generations."
    );
  }

  // "Which module comes after the one just built?" — matched against the dropdown's own value
  // (either "Module 3" or the full "Module 3: Title" the select stores), so this only ever knows
  // "next" relative to whichever module is currently selected. Reopening an older module deck from
  // "Past generations" below doesn't retroactively update this — there's no stored link from a
  // generation back to which module it was for — so it just reflects the dropdown's own state.
  const currentModuleIndex = courseModules.findIndex(
    (m) => m.title === moduleIdentifier || `Module ${m.number}` === moduleIdentifier
  );
  const nextModule = currentModuleIndex !== -1 ? courseModules[currentModuleIndex + 1] : undefined;

  async function buildNextModule() {
    if (!nextModule) return;
    setModuleIdentifier(nextModule.title);
    setContent(null);
    setGenerationId(null);
    await run(nextModule.title);
  }

  function openPast(pastId: string) {
    router.push(urlWithGeneration(pastId));
  }

  // The Completed Courses section's direct download link — course_module_slides gets the real
  // designed .pptx deck (same as its own "Export .pptx" button above), everything else Cora
  // produces is plain markdown, so PDF (a generic export with no asset-type restriction).
  function completedDownloadHref(genId: string) {
    return assetType === "course_module_slides" ? `/api/export/pptx?generationId=${genId}` : `/api/export/pdf?generationId=${genId}`;
  }

  async function deletePast(pastId: string) {
    if (!window.confirm("Delete this generation? This can't be undone.")) return;
    setDeletingId(pastId);
    try {
      const res = await fetch(`/api/generations/${pastId}`, { method: "DELETE" });
      if (!res.ok) {
        const data = await res.json().catch(() => null);
        throw new Error(data?.error || "Could not delete.");
      }
      // Could be sitting in either list — a Completed generation is still just a generation,
      // deletable the same way an ordinary past one is.
      setPastGenerations((prev) => prev.filter((g) => g.id !== pastId));
      setCompletedGenerations((prev) => prev.filter((g) => g.id !== pastId));
      if (generationId === pastId) {
        setContent(null);
        setGenerationId(null);
        setPublishSlug(null);
        setPublishedAt(null);
        router.replace(urlWithGeneration());
      }
      toast.success("Deleted");
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Could not delete.");
    } finally {
      setDeletingId(null);
    }
  }

  // Names a past generation — e.g. running the same webinar three times with a "Book a Call,"
  // "Book Now," and "Tripwire" version to A/B test which converts better, then labeling each one
  // so it's a glance away in Past Generations instead of a guess from the preview snippet or
  // timestamp. A blank entry clears the name back to the default preview/timestamp display.
  async function renamePast(target: PastGeneration) {
    const next = window.prompt(
      'Name this generation (e.g. "Book a Call version," "Tripwire version") — leave blank to clear it:',
      target.title ?? ""
    );
    if (next === null) return;
    const title = next.trim();
    setRenamingId(target.id);
    try {
      const res = await fetch(`/api/generations/${target.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ title }),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok) throw new Error(data?.error || "Could not rename.");
      function applyTitle<T extends PastGeneration>(g: T): T {
        return g.id === target.id ? { ...g, title: title || null } : g;
      }
      setPastGenerations((prev) => prev.map(applyTitle));
      setCompletedGenerations((prev) => prev.map(applyTitle));
      toast.success(title ? "Renamed" : "Name cleared");
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Could not rename.");
    } finally {
      setRenamingId(null);
    }
  }

  // Marks a generation "Completed" — moves it out of the ordinary Past generations list into its
  // own Completed section (see the render below), labeled with the course/module it belongs to.
  // No AI call, no credits — pure metadata, so there's nothing to await beyond the save itself.
  async function approveGeneration(target: PastGeneration) {
    setApprovingId(target.id);
    try {
      const res = await fetch(`/api/generations/${target.id}/approve`, { method: "POST" });
      const data = await res.json().catch(() => null);
      if (!res.ok) throw new Error(data?.error || "Could not mark this as completed.");
      setPastGenerations((prev) => prev.filter((g) => g.id !== target.id));
      setCompletedGenerations((prev) => [{ ...target, approvedAt: new Date().toISOString() }, ...prev]);
      toast.success("Marked as completed!");
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Could not mark this as completed.");
    } finally {
      setApprovingId(null);
    }
  }

  async function unapproveGeneration(target: CompletedGeneration) {
    setApprovingId(target.id);
    try {
      const res = await fetch(`/api/generations/${target.id}/approve`, { method: "DELETE" });
      const data = await res.json().catch(() => null);
      if (!res.ok) throw new Error(data?.error || "Could not undo that.");
      setCompletedGenerations((prev) => prev.filter((g) => g.id !== target.id));
      setPastGenerations((prev) => [
        {
          id: target.id,
          createdAt: target.createdAt,
          preview: target.preview,
          moduleIdentifier: target.moduleIdentifier,
          title: target.title,
        },
        ...prev,
      ]);
      toast.success("Moved back to Past generations");
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Could not undo that.");
    } finally {
      setApprovingId(null);
    }
  }

  async function saveVersion() {
    if (!generationId || content === null) return;
    setSaving(true);
    try {
      const res = await fetch(`/api/generations/${generationId}/save`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ content }),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok) throw new Error(data?.error || "Could not save.");
      setSaved(true);
      setTimeout(() => setSaved(false), 2000);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not save.");
    } finally {
      setSaving(false);
    }
  }

  // The edit route already persisted the update directly to the DB row — this just reflects it
  // in local state, no autosave round-trip needed. Also bumps editorKey to force RichTextEditor
  // to fully remount from the fresh content — a member applying a targeted add/remove/change
  // (TextEditPanel) reported not seeing their update show up in the outline at all; RichTextEditor
  // has its own effect that's supposed to sync external content changes into the live Tiptap
  // instance without a remount, but that path had only ever actually been exercised by version
  // restores before now (PageEditPanel's web-page assets render through an iframe/preview, never
  // through RichTextEditor, so this exact "external edit lands in the live markdown editor" case
  // was new). A full remount keyed to the edit itself is the more bulletproof fix — it can't
  // silently no-op the way a diff-based sync effect could, since there's no diff to get wrong.
  function handleAiEditApplied(newContent: string) {
    setContent(newContent);
    setTtsStartText(null);
    setSaved(false);
    setEditorKey((k) => k + 1);
    // Regenerate rebuilds this asset entirely fresh from the project's Discovery brief — it has
    // no memory of a targeted edit applied afterward, since that edit only ever touched this one
    // generation's saved content, never Discovery itself. Tracked so Regenerate's own click
    // handler below can warn before silently throwing an edit away (see the reported "I added a
    // framework, hit Regenerate, and it was just gone" bug).
    setHasAppliedEdit(true);
  }

  async function copyToClipboard() {
    if (!content) return;
    // VSL Script and Webinar Script are word-for-word spoken scripts, meant to be pasted straight
    // into a voice tool, teleprompter, or video editor — their own structural labels ("**1.
    // Pre-Hook**", "**Slide 4: Title**") exist purely to organize the document here, and were
    // leaking into that pasted copy as if they were lines of the actual script (reported: a real
    // video tool ended up reading the beat names out loud). Every other asset type's Copy is
    // unchanged — this only ever strips something for these two.
    const textToCopy =
      assetType === "vsl_script" || assetType === "webinar_script" ? cleanSpokenScript(content, assetType) : content;
    await navigator.clipboard.writeText(textToCopy);
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  }

  // Rebuilds the deck's markdown with each slide's short speaker notes swapped out for the full
  // Webinar Script text where one exists for that slide number — same upgrade the .pptx export
  // already does (see parseWebinarScriptBySlideNumber's own use in /api/export/pptx). Only
  // actually changes anything when scriptBySlideNumber is non-null; otherwise this is just a
  // round-trip through parsePptOutline, equivalent to the original text.
  function withFullScriptNotes(rawContent: string): string {
    if (!scriptBySlideNumber) return rawContent;
    return parsePptOutline(rawContent)
      .map((slide) => {
        const notes = scriptBySlideNumber.get(slide.number) || slide.notes;
        const lines = [`**Slide ${slide.number}: ${slide.title}**`];
        if (slide.bullets.length > 0) {
          lines.push("**On-slide content**:", ...slide.bullets.map((b) => `- ${b}`));
        }
        if (notes) lines.push(`**Speaker notes**: ${notes}`);
        return lines.join("\n");
      })
      .join("\n\n---\n\n");
  }

  // For members who take this deck into Gamma (or any other AI presentation tool) instead of
  // exporting a .pptx directly — Gamma reads whatever text it's given and has no built-in idea
  // that "Speaker notes" here means presenter-only text, so left alone it happily designs those
  // sentences right onto the slide. This prepends a plain-language instruction block ahead of the
  // real content so that instruction travels along with the paste itself, telling Gamma (or any
  // similar tool) to keep "On-slide content" on the visible slide and route "Speaker notes" into
  // its speaker notes / presenter notes section only.
  async function copyForGamma() {
    if (!content) return;
    const instructions = `INSTRUCTIONS FOR THIS PRESENTATION TOOL — PLEASE FOLLOW EXACTLY:
This is a slide-by-slide outline. Every slide below has two labeled parts:
- "On-slide content" — design this beautifully and display it on the visible slide.
- "Speaker notes" — this is presenter-only. Do NOT display it anywhere on the visible slide. Place it ONLY in this presentation's speaker notes / presenter notes section for that same slide.
- "Visual idea" (when present) — use it to choose the image or visual for that slide. Do NOT display the words themselves.

============================================================

`;
    await navigator.clipboard.writeText(instructions + withFullScriptNotes(content));
    setCopiedForGamma(true);
    setTimeout(() => setCopiedForGamma(false), 1500);
  }

  // Module Slides / Quiz / Workbook each have their own agent (Maya / Quinn / Hazel).
  const moduleAgentName = (getAgent(assetType)?.name ?? "Agent Cora").replace(/^Agent\s+/, "");

  function checkForTitleLeaks() {
    if (!content) return;
    setTitleLeakFlags(
      [
        ...findStructuralTitleLeaks(content),
        // Price checks only where a price is actually presented: always for the webinar deck, for a
        // challenge day only when it includes the pitch, never for a course module.
        ...(assetType === "ppt_outline" ||
        ((assetType === "challenge_day_slides" || assetType === "express_deck") &&
          /would it be worth it|not going to charge you/i.test(content))
          ? findPrePriceLeaks(content)
          : []),
      ].sort((a, b) => a.slideNumber - b.slideNumber)
    );
    setTitleLeakDialogOpen(true);
  }

  return (
    <div>
      {assetType === "course_outline" && (
        <div className="mb-3">
          <label htmlFor="course-level" className="mb-1 block text-xs font-medium text-muted-foreground">
            Course level
          </label>
          <select
            id="course-level"
            value={courseLevel}
            onChange={(e) => setCourseLevel(e.target.value as "Basic" | "Intermediate" | "Advanced")}
            disabled={loading}
            className="h-9 w-[220px] rounded-md border border-input bg-input/30 px-2 text-sm outline-none focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/50"
          >
            <option value="Basic">Basic — zero experience assumed</option>
            <option value="Intermediate">Intermediate — knows the basics</option>
            <option value="Advanced">Advanced — already competent</option>
          </select>

          <label htmlFor="course-naming" className="mt-3 mb-1 block text-xs font-medium text-muted-foreground">
            Name the course and/or modules yourself (optional)
          </label>
          <p className="mb-1.5 text-xs text-muted-foreground">
            Already have a course name, or specific module names you want kept exactly as-is? Type
            them below and Cora will use them instead of inventing her own — name just the course,
            just the modules, both, or leave this blank and let Cora name everything. Your course&apos;s
            name is its own thing, separate from any webinar or offer name elsewhere in this
            project — they don&apos;t need to match. This saves to this project automatically on
            Generate, so you only ever have to type it once, not on every regenerate.
          </p>
          <Textarea
            id="course-naming"
            value={customNaming}
            onChange={(e) => setCustomNaming(e.target.value)}
            disabled={loading}
            placeholder={`e.g.\nCourse: The Confident Coach Blueprint\nModule 1: Find Your Niche\nModule 2: Package Your Offer`}
            rows={3}
            className="w-full max-w-md"
          />
        </div>
      )}
      {assetType === "challenge_outline" && (
        <div className="mb-3">
          <label htmlFor="challenge-length" className="mb-1 block text-xs font-medium text-muted-foreground">
            Challenge length
          </label>
          <select
            id="challenge-length"
            value={challengeLength}
            onChange={(e) => setChallengeLength(e.target.value as ChallengeLength)}
            disabled={loading}
            className="h-9 w-[220px] rounded-md border border-input bg-input/30 px-2 text-sm outline-none focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/50"
          >
            {CHALLENGE_LENGTHS.map((len) => (
              <option key={len} value={len}>
                {len}-Day Challenge
              </option>
            ))}
          </select>
        </div>
      )}
      {assetType === "vsl_script" && (
        <fieldset className="mb-3 max-w-2xl" disabled={loading}>
          <legend className="mb-1 text-xs font-medium text-muted-foreground">How should this video end?</legend>
          <div className="grid gap-2 sm:grid-cols-3">
            {VSL_CLOSE_STYLES.map((style) => {
              const selected = vslCloseStyle === style.value;
              return (
                <label
                  key={style.value}
                  className={`cursor-pointer rounded-lg border p-3 text-sm transition-colors ${
                    selected ? "border-primary bg-primary/10" : "border-border bg-card hover:border-primary/50"
                  }`}
                >
                  <span className="flex items-start gap-2">
                    <input
                      type="radio"
                      name="vsl-close-style"
                      value={style.value}
                      checked={selected}
                      onChange={() => setVslCloseStyle(style.value)}
                      className="mt-0.5 h-4 w-4 shrink-0 accent-primary"
                    />
                    <span>
                      <span className="block font-medium">{style.label}</span>
                      <span className="mt-1 block text-xs text-muted-foreground">{style.hint}</span>
                    </span>
                  </span>
                </label>
              );
            })}
          </div>
        </fieldset>
      )}
      {DAY_SCOPED_ASSET_TYPES.includes(assetType) && (
        <div className="mb-3">
          <label htmlFor="day-identifier" className="mb-1 block text-xs font-medium text-muted-foreground">
            Which day? <span className="text-primary">*</span>
          </label>
          {challengeDays.length > 0 ? (
            <>
              <p className="mb-1.5 text-xs text-muted-foreground">
                Pulled straight from your Challenge Outline — pick the day Daisy should build slides for.
              </p>
              <select
                id="day-identifier"
                value={dayIdentifier}
                onChange={(e) => {
                  const value = e.target.value;
                  setDayIdentifier(value);
                  // Default the pitch checkbox on only for the challenge's actual final day — a
                  // member can still flip it for an earlier day (see includePitch state comment),
                  // this is just a sensible starting point, not a lock.
                  const dayNumber = Number(value.match(/day\s+(\d+)/i)?.[1]);
                  const maxDay = challengeDays.length ? Math.max(...challengeDays.map((d) => d.number)) : undefined;
                  setIncludePitch(Number.isFinite(dayNumber) && dayNumber === maxDay);
                }}
                disabled={loading}
                className="w-full max-w-sm rounded-md border border-border bg-card px-3 py-2 text-sm"
              >
                <option value="">Choose a day...</option>
                {challengeDays.map((d) => (
                  <option key={d.number} value={d.title}>
                    {d.title}
                  </option>
                ))}
              </select>
            </>
          ) : (
            <>
              <p className="mb-1.5 text-xs text-muted-foreground">
                Type the day&apos;s number or name exactly as it appears in your Challenge Outline (e.g.
                &quot;Day 3&quot; or &quot;Day 3: Building Your Offer&quot;) — Daisy will find it and build slides for
                that day only.
              </p>
              <Input
                id="day-identifier"
                value={dayIdentifier}
                onChange={(e) => setDayIdentifier(e.target.value)}
                disabled={loading}
                placeholder="e.g. Day 3"
                className="w-full max-w-xs"
              />
            </>
          )}
          <label className="mt-3 flex items-center gap-2 text-sm">
            <input
              type="checkbox"
              checked={includePitch}
              onChange={(e) => setIncludePitch(e.target.checked)}
              disabled={loading}
              className="h-4 w-4 rounded border-border"
            />
            Make your offer on this day (adds the pitch/offer slides — typically Day 4 or Day 5)
          </label>
        </div>
      )}
      {MODULE_SCOPED_ASSET_TYPES.includes(assetType) && (
        <div className="mb-3">
          <label htmlFor="module-identifier" className="mb-1 block text-xs font-medium text-muted-foreground">
            Which module? <span className="text-primary">*</span>
          </label>
          {courseModules.length > 0 ? (
            <>
              <p className="mb-1.5 text-xs text-muted-foreground">
                Pulled straight from your Course Outline — pick the module {moduleAgentName} should build{" "}
                {assetType === "course_module_quiz" ? "a quiz" : assetType === "course_module_workbook" ? "a workbook" : "slides"} for.
              </p>
              <select
                id="module-identifier"
                value={moduleIdentifier}
                onChange={(e) => setModuleIdentifier(e.target.value)}
                disabled={loading}
                className="w-full max-w-sm rounded-md border border-border bg-card px-3 py-2 text-sm"
              >
                <option value="">Choose a module...</option>
                {courseModules.map((m) => (
                  <option key={m.number} value={m.title}>
                    {m.title}
                  </option>
                ))}
              </select>
            </>
          ) : (
            <>
              <p className="mb-1.5 text-xs text-muted-foreground">
                Type the module&apos;s number or name exactly as it appears in your Course Outline (e.g.
                &quot;Module 3&quot; or &quot;Module 3: Building Your Offer&quot;) — {moduleAgentName} will find it and build{" "}
                {assetType === "course_module_quiz" ? "a quiz" : assetType === "course_module_workbook" ? "a workbook" : "slides"} for
                that module only.
              </p>
              <Input
                id="module-identifier"
                value={moduleIdentifier}
                onChange={(e) => setModuleIdentifier(e.target.value)}
                disabled={loading}
                placeholder="e.g. Module 3"
                className="w-full max-w-xs"
              />
            </>
          )}
        </div>
      )}
      {(demo?.projectIsDemo || (demo?.generationIsDemo && content)) && (
        <div className="mb-4 rounded-xl border border-red-500/40 bg-red-500/10 px-4 py-3 text-sm">
          <p className="font-semibold text-red-400">
            {demo.projectIsDemo ? "DEMO MODE — example content" : "This version was built in Demo mode"}
          </p>
          <p className="mt-1 text-red-200/90">
            Built from example data to show what&apos;s possible — great for demonstrating the framework. It is{" "}
            <span className="font-semibold">not for a live webinar</span>: the proof, results, reviews, bonuses,
            values, and deadlines are examples. Before presenting to real prospects, switch the project to Live mode,
            replace every example with real, provable details, and complete the Strategy Review.
          </p>
          <Link href={`/projects/${projectId}`} className="mt-1 inline-block text-xs font-medium text-red-300 underline">
            Demo/Live settings
          </Link>
        </div>
      )}
      {strategyStatus?.gated &&
        (strategyStatus.approvedVersion ? (
          <div
            className={`mb-4 rounded-xl border px-4 py-3 text-sm ${
              strategyStatus.changedSinceApproval
                ? "border-amber-500/30 bg-amber-500/10 text-amber-300"
                : "border-emerald-500/30 bg-emerald-500/10 text-emerald-300"
            }`}
          >
            {strategyStatus.changedSinceApproval ? (
              <>
                You edited Discovery after approving your strategy. This builds from the approved strategy (version{" "}
                {strategyStatus.approvedVersion}), not the newer edits.{" "}
                <Link href={`/projects/${projectId}/strategy`} className="font-medium underline">
                  Re-review to include them
                </Link>
                .
              </>
            ) : (
              <>
                Building from your approved Strategy Blueprint (version {strategyStatus.approvedVersion}).{" "}
                <Link href={`/projects/${projectId}/strategy`} className="underline">
                  View strategy
                </Link>
              </>
            )}
          </div>
        ) : strategySuggested ? (
          <div className="card-elevated mb-4 rounded-2xl border-primary/40 p-5">
            <h2 className="font-display font-semibold">Next step: Strategy Review (Demo mode)</h2>
            <p className="mt-1 text-sm text-muted-foreground">
              See the full scoreboard first — the readiness score, category scores, and every critical issue flagged in
              this example data. In Demo mode nothing blocks you: the flags show what would have to be real and
              provable before a live webinar, and you can generate the demo presentation at any time.
            </p>
            <div className="mt-3 flex flex-wrap gap-2">
              <Button asChild>
                <Link href={`/projects/${projectId}/strategy`}>Run the Strategy Review</Link>
              </Button>
            </div>
          </div>
        ) : strategyBlocked ? (
          <div className="card-elevated mb-4 rounded-2xl border-primary/40 p-5">
            <h2 className="font-display font-semibold">Review your strategy before building this</h2>
            <p className="mt-1 text-sm text-muted-foreground">
              The Strategy Review checks your Discovery answers the way an experienced strategist would — a vague
              audience, an unsupported claim, invented scarcity, an inflated bonus value — and helps you fix them
              before they end up in a polished presentation.
            </p>
            <div className="mt-3 flex flex-wrap gap-2">
              <Button asChild>
                <Link href={`/projects/${projectId}/strategy`}>Review my strategy</Link>
              </Button>
              {!skipWarningOpen && (
                <Button variant="outline" onClick={() => setSkipWarningOpen(true)}>
                  Continue without a review
                </Button>
              )}
            </div>
            {skipWarningOpen && (
              <div id="strategy-skip-warning" className="mt-4 scroll-mt-24 rounded-xl border-2 border-red-500/60 bg-red-500/10 p-4 text-sm">
                <p className="font-semibold text-red-400">
                  ⚠ Critical warning
                  {(strategyStatus.openCritical ?? 0) > 0
                    ? ` — your Strategy Review found ${strategyStatus.openCritical} critical ${
                        strategyStatus.openCritical === 1 ? "issue" : "issues"
                      } you haven't fixed`
                    : " — your strategy hasn't been reviewed"}
                </p>
                <p className="mt-2 text-red-100/90">
                  If you move forward, know that you have not proven or qualified the claims in your Discovery — your
                  results, reviews, guarantees, bonus values, and deadlines will go into this presentation exactly as
                  written. {CRITICAL_RISK_EXPLANATION}
                </p>
                <p className="mt-2 text-red-100/90">
                  It&apos;s imperative to answer these before presenting live. You can still continue now and come back
                  to it later.
                </p>
                <div className="mt-3 flex flex-wrap gap-2">
                  <Button asChild size="sm">
                    <Link href={`/projects/${projectId}/strategy`}>Go fix it (recommended)</Link>
                  </Button>
                  <Button size="sm" variant="outline" onClick={continueWithoutStrategyReview}>
                    I understand — continue anyway
                  </Button>
                </div>
              </div>
            )}
          </div>
        ) : null)}
      {strategyStatus?.gated && !strategyStatus.demo && (strategyStatus.openCritical ?? 0) > 0 &&
        (strategyStatus.approvedVersion || skipStrategy) && (
          <div className="mb-4 rounded-xl border-2 border-red-500/50 bg-red-500/10 px-4 py-3 text-sm">
            <p className="font-semibold text-red-400">
              ⚠ Critical warning: {strategyStatus.openCritical} critical{" "}
              {strategyStatus.openCritical === 1 ? "issue hasn't" : "issues haven't"} been fixed
            </p>
            <p className="mt-1 text-red-100/90">
              This presentation includes claims you haven&apos;t proven. Before presenting it live, fix, remove, or back
              up each one in your Strategy Review.{" "}
              <Link href={`/projects/${projectId}/strategy`} className="font-medium underline">
                Fix them now
              </Link>
            </p>
          </div>
        )}
      {assetType === "express_deck" && (
        <ExpressBriefForm
          brief={expressBrief}
          onChange={updateExpressBrief}
          disabled={loading}
          saveStatus={expressSave}
          restored={expressRestored}
          onSave={() => saveExpressBrief(expressBrief)}
        />
      )}
      {expressKitBlocked && (
        <div className="card-elevated mb-4 rounded-2xl p-5 text-sm">
          <p className="font-display font-semibold">First, build your Pitch Perfect Express presentation</p>
          <p className="mt-1 text-muted-foreground">
            Your Speaker Kit — introduction, bio, close, answers to hesitations, and follow-up messages — is written to
            match your presentation.
          </p>
          <Button asChild size="sm" className="mt-3">
            <Link href={`/projects/${projectId}/generate/express_deck`}>Build my Express presentation</Link>
          </Button>
        </div>
      )}
      <div className="mb-4 flex flex-wrap items-center gap-3">
        <Button
          onClick={() => {
            // Regenerate rebuilds this entirely fresh from the project's Discovery brief — it has
            // no way to carry forward a targeted "Add, remove, or change something" edit, since
            // that edit only ever touched this one generation's saved content, not Discovery
            // itself. Reported as "I added a framework, hit Regenerate, and it just disappeared" —
            // this is the warning that should have caught it before it happened silently.
            if (
              hasAppliedEdit &&
              !window.confirm(
                "Regenerating rebuilds this completely fresh from your Discovery brief — any changes you made in \"Add, remove, or change something\" will be lost and can't be recovered from here. Continue?"
              )
            ) {
              return;
            }
            // Never a dead button: without an approved strategy, clicking opens the critical
            // warning (with "I understand — continue anyway") instead of doing nothing.
            if (strategyBlocked) {
              setSkipWarningOpen(true);
              setTimeout(
                () => document.getElementById("strategy-skip-warning")?.scrollIntoView({ behavior: "smooth", block: "center" }),
                50
              );
              toast.message("Your strategy hasn't been reviewed yet — read the warning, then choose how to continue.");
              return;
            }
            if (expressKitBlocked) {
              toast.error("Build your Pitch Perfect Express presentation first — the Speaker Kit is made from it.");
              return;
            }
            run();
          }}
          disabled={loading}
        >
          <Sparkles className="mr-2 h-4 w-4" />
          {loading ? "Generating..." : content ? "Regenerate" : "Generate"}
        </Button>
        {assetType === "express_deck" && !content && (
          <Button
            type="button"
            variant="outline"
            onClick={() => void saveExpressBrief(expressBrief)}
            disabled={expressSave === "saving"}
          >
            {expressSave === "saving" ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <Save className="mr-2 h-4 w-4" />}
            {expressSave === "saved" ? "Saved ✓" : "Save my answers"}
          </Button>
        )}
        {loading && (
          <Button type="button" variant="outline" onClick={stopGenerating}>
            <Square className="mr-2 h-4 w-4" />
            Stop
          </Button>
        )}
        {content && (
          <>
            <Button variant="outline" onClick={copyToClipboard}>
              <Copy className="mr-2 h-4 w-4" />
              {copied ? "Copied!" : "Copy"}
            </Button>
            {isSlideDeckAsset && (
              <Button
                variant="outline"
                onClick={copyForGamma}
                title="Copies this deck with instructions telling Gamma (or another AI presentation tool) to keep speaker notes off the visible slide and use them as speaker notes instead"
              >
                <Wand2 className="mr-2 h-4 w-4" />
                {copiedForGamma ? "Copied!" : "Copy for Gamma"}
              </Button>
            )}
            {(assetType === "ppt_outline" ||
              assetType === "express_deck" ||
              assetType === "challenge_day_slides" ||
              assetType === "course_module_slides") && (
              <Button
                variant="outline"
                onClick={checkForTitleLeaks}
                title="Scans every slide title for signs it's naming an internal framework stage instead of real content, before you present it live"
              >
                <AlertTriangle className="mr-2 h-4 w-4" />
                Check for Issues
              </Button>
            )}
            {generationId && (
              <>
                <Button
                  variant="outline"
                  onClick={() => {
                    if (assetType === "express_deck") void saveExpressBrief(expressBrief);
                    void saveVersion();
                  }}
                  disabled={saving}
                  title={
                    assetType === "express_deck"
                      ? "Saves this presentation (and your answers) — it stays in Past generations below"
                      : undefined
                  }
                >
                  {saving ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <Save className="mr-2 h-4 w-4" />}
                  {saved ? "Saved!" : assetType === "express_deck" ? "Save presentation" : "Save"}
                </Button>
                {isCourseAsset &&
                  (completedGenerations.some((g) => g.id === generationId) ? (
                    <span className="flex items-center gap-1.5 rounded-full bg-blue-500/15 px-3 py-1.5 text-sm font-medium text-blue-500">
                      <CheckCircle2 className="h-4 w-4" />
                      Completed
                    </span>
                  ) : (
                    <Button
                      variant="outline"
                      disabled={approvingId === generationId}
                      onClick={() => {
                        const target: PastGeneration = pastGenerations.find((g) => g.id === generationId) ?? {
                          id: generationId,
                          createdAt: new Date().toISOString(),
                          preview: content.replace(/\s+/g, " ").trim().slice(0, 120),
                          moduleIdentifier: MODULE_SCOPED_ASSET_TYPES.includes(assetType) ? moduleIdentifier.trim() || null : null,
                          title: null,
                        };
                        approveGeneration(target);
                      }}
                    >
                      {approvingId === generationId ? (
                        <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                      ) : (
                        <CheckCircle2 className="mr-2 h-4 w-4" />
                      )}
                      Mark as Completed
                    </Button>
                  ))}
                <VersionHistory
                  generationId={generationId}
                  currentContent={content}
                  onRestored={(restored) => {
                    setContent(restored);
                    setTtsStartText(null);
                  }}
                />
                {isWebPageAsset ? (
                  <>
                    <Button
                      variant="outline"
                      onClick={() => openInBrowserTab(content)}
                      disabled={!looksLikeHtmlDocument(content)}
                      title={
                        looksLikeHtmlDocument(content)
                          ? "Open in a new browser tab, full-width, exactly as a visitor would see it"
                          : "Regenerate first — this was saved before the visual redesign"
                      }
                    >
                      <ExternalLink className="mr-2 h-4 w-4" />
                      Preview in browser
                    </Button>
                    <Button variant="outline" onClick={() => downloadHtmlFile(downloadFilename, content)}>
                      <FileDown className="mr-2 h-4 w-4" />
                      Download HTML
                    </Button>
                    {assetType === "landing_page" && (
                      <Button variant="outline" onClick={generateMatchingThankYouPage} disabled={generatingMatch}>
                        {generatingMatch ? (
                          <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                        ) : (
                          <PartyPopper className="mr-2 h-4 w-4" />
                        )}
                        {generatingMatch ? "Building..." : "Generate matching Thank You Page"}
                      </Button>
                    )}
                  </>
                ) : (
                  <>
                    <Button variant="outline" asChild>
                      <a href={`/api/export/pdf?generationId=${generationId}`}>
                        <FileDown className="mr-2 h-4 w-4" />
                        Export PDF
                      </a>
                    </Button>
                    <Button variant="outline" asChild>
                      <a href={`/api/export/docx?generationId=${generationId}`}>
                        <FileDown className="mr-2 h-4 w-4" />
                        Export .docx
                      </a>
                    </Button>
                    {isSlideDeckAsset && (
                      <Button variant="outline" asChild>
                        <a href={`/api/export/pptx?generationId=${generationId}`}>
                          <FileDown className="mr-2 h-4 w-4" />
                          Export .pptx (designed deck)
                        </a>
                      </Button>
                    )}
                  </>
                )}
              </>
            )}
            {isWebPageAsset && (
              <div className="ml-auto flex overflow-hidden rounded-md border border-border">
                <button
                  type="button"
                  onClick={() => setViewMode("preview")}
                  className={`flex items-center gap-1.5 px-3 py-1.5 text-sm ${
                    viewMode === "preview" ? "bg-primary/15 text-primary" : "text-muted-foreground hover:text-foreground"
                  }`}
                >
                  <Eye className="h-4 w-4" />
                  Preview
                </button>
                <button
                  type="button"
                  onClick={() => setViewMode("inline")}
                  title="Click any text on the page and type to edit it directly"
                  className={`flex items-center gap-1.5 border-l border-border px-3 py-1.5 text-sm ${
                    viewMode === "inline" ? "bg-primary/15 text-primary" : "text-muted-foreground hover:text-foreground"
                  }`}
                >
                  <Pencil className="h-4 w-4" />
                  Edit inline
                </button>
                <button
                  type="button"
                  onClick={() => setViewMode("html")}
                  className={`flex items-center gap-1.5 border-l border-border px-3 py-1.5 text-sm ${
                    viewMode === "html" ? "bg-primary/15 text-primary" : "text-muted-foreground hover:text-foreground"
                  }`}
                >
                  <Code2 className="h-4 w-4" />
                  Edit HTML
                </button>
              </div>
            )}
            {isSlideDeckAsset && (
              <div className="ml-auto flex overflow-hidden rounded-md border border-border">
                <button
                  type="button"
                  onClick={() => setDeckViewMode("slides")}
                  className={`flex items-center gap-1.5 px-3 py-1.5 text-sm ${
                    deckViewMode === "slides" ? "bg-primary/15 text-primary" : "text-muted-foreground hover:text-foreground"
                  }`}
                >
                  <Eye className="h-4 w-4" />
                  Slides
                </button>
                <button
                  type="button"
                  onClick={() => setDeckViewMode("text")}
                  className={`flex items-center gap-1.5 border-l border-border px-3 py-1.5 text-sm ${
                    deckViewMode === "text" ? "bg-primary/15 text-primary" : "text-muted-foreground hover:text-foreground"
                  }`}
                >
                  <Code2 className="h-4 w-4" />
                  Text
                </button>
              </div>
            )}
          </>
        )}
      </div>

      {isSlideDeckAsset && content && (
        <p className="mb-4 -mt-2 text-xs text-muted-foreground">
          Heads up: <strong>Copy</strong> grabs this raw text as-is — on-slide content and speaker
          notes together, with no separation. Use <strong>Export .pptx (designed deck)</strong> for
          a ready-to-present PowerPoint file with speaker notes correctly placed in PowerPoint&apos;s
          own Notes pane. Pasting into Gamma or another AI design tool instead? Use{" "}
          <strong>Copy for Gamma</strong> — it copies this deck with instructions telling the tool
          to keep speaker notes off the visible slide and use them as speaker notes instead.
        </p>
      )}

      {(assetType === "vsl_script" || assetType === "webinar_script") && content && (
        <p className="mb-4 -mt-2 text-xs text-muted-foreground">
          The beat/slide labels above (like <strong>&quot;4. Big Promise&quot;</strong>) are there
          to help you find your way around the document — <strong>Copy</strong> and{" "}
          <strong>Read aloud</strong> both skip them automatically, so what you paste into a video
          tool or hear read back is just the real spoken script, never the labels.
        </p>
      )}

      {assetType === "landing_page" && content && !projectFunnelType && (
        <p className="mb-4 -mt-2 text-xs text-muted-foreground">
          Tip: set this project&apos;s{" "}
          <Link href={`/projects/${projectId}`} className="text-primary hover:underline">
            Funnel type
          </Link>{" "}
          first (Offer section) so the matching Thank You Page&apos;s copy is specific to what your CTA
          actually leads to, instead of a generic confirmation.
        </p>
      )}

      {/* This blueprint (7 strategic phases/beats) isn't the presentable deck itself — that's
          Your Signature Webinar (Agent Polly), which builds the actual 60-90 slide-by-slide deck from this
          exact blueprint. A real button rather than a quiet text link — this is meant to read as
          the obvious next step, not a footnote — plus the pop-up dialog above fires automatically
          right after a fresh blueprint finishes generating, when "what's next?" is the live
          question; this button is what stays around for anyone who dismissed that or is
          revisiting a saved blueprint later. */}
      {/* The streamlined "now do the next one" step for Cora's module-scoped tools — a member
          reported finishing Module 1's slides and having no clear way to move on to Module 2
          without hunting around. This never touches Module 1's own generation (a fresh POST to
          /api/generate always creates a brand-new row — see run() above), which stays exactly
          where it was, reachable any time from "Past generations" below. */}
      {MODULE_SCOPED_ASSET_TYPES.includes(assetType) && content && nextModule && (
        <div className="mb-4 -mt-2">
          <Button onClick={buildNextModule} disabled={loading}>
            {loading ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <Sparkles className="mr-2 h-4 w-4" />}
            {loading ? "Building..." : `Build ${nextModule.title} Next →`}
          </Button>
          <p className="mt-2 text-xs text-muted-foreground">
            This module&apos;s {assetType === "course_module_quiz" ? "quiz" : assetType === "course_module_workbook" ? "workbook" : "slides"}{" "}
            stay saved under &quot;Past generations&quot; below — building the next module never erases or overwrites it.
          </p>
        </div>
      )}

      {assetType === "express_deck" && content && !loading && (
        (() => {
          const spoken = estimateSpeakingMinutes(parsePptOutline(content));
          const target = expressMinutes(expressBrief);
          const tooLong = spoken > target + 3;
          const tooShort = spoken < target - 5;
          return (
            <div className="card-elevated mb-4 flex flex-wrap items-center justify-between gap-3 rounded-2xl p-4 text-sm">
              <div>
                <p>
                  <span className="font-semibold">About {spoken} minutes to deliver</span>{" "}
                  <span className="text-muted-foreground">(you have about {target})</span>
                </p>
                <p className={`text-xs ${tooLong || tooShort ? "text-amber-400" : "text-muted-foreground"}`}>
                  {tooLong
                    ? "Running long — ask “Add, remove, or change something” to tighten the speaker notes, or set fewer minutes and regenerate."
                    : tooShort
                      ? "Running short — leave room for questions, or ask “Add, remove, or change something” to expand the story slides."
                      : "Timed to your slot at a relaxed speaking pace."}
                </p>
              </div>
              <Button asChild size="sm">
                <Link href={`/projects/${projectId}/generate/express_kit`}>Next: your Speaker Kit →</Link>
              </Button>
            </div>
          );
        })()
      )}

      {assetType === "webinar_outline" && content && (
        <div className="mb-4 -mt-2">
          <Button onClick={generateWebinarNow} disabled={generatingWebinarDeck}>
            {generatingWebinarDeck ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <Sparkles className="mr-2 h-4 w-4" />}
            {generatingWebinarDeck ? "Building your signature webinar..." : "Generate Your Signature Webinar Now"}
          </Button>
          {generatingWebinarDeck && (
            <AgentAtWork
              agent={AGENTS.ppt_outline}
              task="deck"
              deliverable="signature webinar"
              elapsedSeconds={elapsedSeconds}
            />
          )}
        </div>
      )}

      <Dialog open={webinarPromptOpen} onOpenChange={setWebinarPromptOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Your blueprint is ready!</DialogTitle>
            <DialogDescription>
              Now that we have your outline, it&apos;s time to generate your signature webinar —
              Agent Polly turns these phases into the actual 60-90 slide-by-slide presentation,
              ready to present.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter className="gap-2">
            <Button variant="outline" onClick={() => setWebinarPromptOpen(false)}>
              Not yet
            </Button>
            <Button onClick={generateWebinarNow}>
              <Sparkles className="mr-2 h-4 w-4" />
              Generate Your Signature Webinar Now
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* One step further: Your Signature Webinar's own speaker notes are short (1-3 sentences, meant for
          a Notes-pane glance) — this is the fuller, standalone talk-track for "so what do I
          actually say on each slide?", aligned 1:1 to the exact deck that already exists. Same
          real-button-plus-auto-popup pattern as the blueprint-to-deck step above.
          Always reusable, not just a one-time "next step" — clicking it again only ever creates a
          fresh script generation (see createScriptNow), it never touches or regenerates the deck
          itself. Labeled "Update Script" once one already exists (hasWebinarScript) specifically
          so that's unambiguous: a member who likes their slides but whose script came out wrong,
          or whose deck has since changed, can fix just the script without hitting Regenerate on
          the presentation they want to keep. */}
      {assetType === "ppt_outline" && content && (
        <div className="mb-4 -mt-2">
          <Button onClick={createScriptNow} disabled={generatingScript}>
            {generatingScript ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <Sparkles className="mr-2 h-4 w-4" />}
            {generatingScript ? (hasWebinarScript ? "Updating your script..." : "Writing your script...") : scriptActionLabel}
          </Button>
          {generatingScript && (
            <AgentAtWork
              agent={AGENTS.webinar_script}
              task="script"
              deliverable="webinar script"
              elapsedSeconds={elapsedSeconds}
            />
          )}
        </div>
      )}

      <Dialog open={scriptPromptOpen} onOpenChange={setScriptPromptOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Your signature webinar is built!</DialogTitle>
            <DialogDescription>
              {hasWebinarScript
                ? "Your existing script was written for the previous version of this deck — want to update it to match what you just built? This only touches the script, never the slides."
                : "Now that your slides are ready, let's create your script — the exact words to say on every slide, aligned to the deck you just built, so you know exactly how to deliver it."}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter className="gap-2">
            <Button variant="outline" onClick={() => setScriptPromptOpen(false)}>
              Not yet
            </Button>
            <Button onClick={createScriptNow}>
              <Sparkles className="mr-2 h-4 w-4" />
              {scriptActionLabel}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={titleLeakDialogOpen} onOpenChange={setTitleLeakDialogOpen}>
        <DialogContent className="max-h-[80vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>
              {!titleLeakFlags || titleLeakFlags.length === 0 ? "No issues found" : `${titleLeakFlags.length} slide(s) to review`}
            </DialogTitle>
            <DialogDescription>
              A best-effort scan for slide titles that name an internal framework stage
              (&quot;Stack Item,&quot; &quot;Case Study: Before,&quot; &quot;Future
              Pace&quot;) instead of this deck&apos;s own real content, and for slides before
              the price reveal that mention the price going up or changing, or a price reveal slide
              that shares the slide with anything else. It can miss real
              issues and can flag a slide that&apos;s actually fine — review each one yourself
              rather than trusting this alone.
            </DialogDescription>
          </DialogHeader>
          {titleLeakFlags && titleLeakFlags.length > 0 && (
            <ul className="space-y-3 text-sm">
              {titleLeakFlags.map((flag) => (
                <li key={flag.slideNumber} className="rounded-lg border border-border bg-card/30 px-3 py-2">
                  <p className="font-medium">
                    {flag.slideNumber > 0 ? `Slide ${flag.slideNumber}: ${flag.title}` : flag.title}
                  </p>
                  <p className="mt-0.5 text-xs text-muted-foreground">{flag.reason}</p>
                </li>
              ))}
            </ul>
          )}
          <DialogFooter>
            <Button onClick={() => setTitleLeakDialogOpen(false)}>Close</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {isCourseAsset && completedGenerations.length > 0 && (
        <details className="mb-4 rounded-xl border border-blue-500/30 bg-blue-500/5" open>
          <summary className="cursor-pointer select-none px-4 py-2.5 text-sm font-medium text-blue-500 hover:text-blue-400">
            <CheckCircle2 className="mr-1.5 inline h-4 w-4" />
            Completed Courses ({completedGenerations.length})
          </summary>
          <ul className="divide-y divide-blue-500/20 border-t border-blue-500/20">
            {completedGenerations.map((g) => (
              <li
                key={g.id}
                className={`flex items-center gap-3 px-4 py-2.5 text-sm ${g.id === generationId ? "bg-blue-500/10" : ""}`}
              >
                <button onClick={() => openPast(g.id)} className="min-w-0 flex-1 text-left">
                  <div className="flex items-center gap-2">
                    <span className="shrink-0 rounded-full bg-blue-500/15 px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-blue-500">
                      Completed
                    </span>
                    <span className="shrink-0 text-xs text-muted-foreground">{formatWhen(g.approvedAt)}</span>
                  </div>
                  <div className="mt-0.5 truncate font-medium">
                    {projectName}
                    {g.moduleIdentifier ? ` — ${g.moduleIdentifier}` : ""}
                  </div>
                </button>
                <Button variant="ghost" size="icon" className="shrink-0 text-muted-foreground hover:text-foreground" asChild>
                  <a href={completedDownloadHref(g.id)} title="Download">
                    <FileDown className="h-4 w-4" />
                  </a>
                </Button>
                <Button
                  variant="ghost"
                  size="icon"
                  className="shrink-0 text-muted-foreground hover:text-foreground"
                  disabled={approvingId === g.id}
                  onClick={() => unapproveGeneration(g)}
                  title="Move back to Past generations"
                >
                  {approvingId === g.id ? <Loader2 className="h-4 w-4 animate-spin" /> : <Undo className="h-4 w-4" />}
                </Button>
              </li>
            ))}
          </ul>
        </details>
      )}

      {pastGenerations.length === 0 && (
        <div className="mb-4 rounded-xl border border-dashed border-border bg-card/20 px-4 py-3 text-sm">
          <p className="font-medium text-muted-foreground">
            <History className="mr-1.5 inline h-4 w-4" />
            Past generations from this agent (0)
          </p>
          <p className="mt-1 text-xs text-muted-foreground">
            Nothing finished yet. Every generation that finishes is saved here automatically — you can reopen,
            rename, or delete it any time.
          </p>
          <FailedAttemptsList attempts={failedGenerations} />
        </div>
      )}

      {pastGenerations.length > 0 && (
        <details className="mb-4 rounded-xl border border-border bg-card/30" open={pastGenerations.length <= 3}>
          <summary className="cursor-pointer select-none px-4 py-2.5 text-sm font-medium text-muted-foreground hover:text-foreground">
            <History className="mr-1.5 inline h-4 w-4" />
            Past generations from this agent ({pastGenerations.length})
          </summary>
          <ul className="divide-y divide-border/60 border-t border-border">
            {pastGenerations.map((g) => (
              <li
                key={g.id}
                className={`flex items-center gap-3 px-4 py-2.5 text-sm ${g.id === generationId ? "bg-primary/5" : ""}`}
              >
                <button onClick={() => openPast(g.id)} className="min-w-0 flex-1 text-left">
                  <div className="flex items-center gap-2">
                    <span className="shrink-0 text-xs text-muted-foreground">{formatWhen(g.createdAt)}</span>
                    {g.id === generationId && (
                      <span className="shrink-0 rounded bg-primary/15 px-1.5 py-0.5 text-[10px] font-medium text-primary">
                        Viewing
                      </span>
                    )}
                    {g.isDemo && (
                      <span className="shrink-0 rounded bg-red-500/15 px-1.5 py-0.5 text-[10px] font-semibold uppercase text-red-400">
                        Demo
                      </span>
                    )}
                  </div>
                  {g.title && <div className="mt-0.5 truncate font-medium text-foreground">{g.title}</div>}
                  <div className="mt-0.5 truncate text-muted-foreground">{g.preview || "(empty)"}</div>
                </button>
                <Button
                  variant="ghost"
                  size="icon"
                  className="shrink-0 text-muted-foreground hover:text-foreground"
                  disabled={renamingId === g.id}
                  onClick={() => renamePast(g)}
                  title={g.title ? "Rename this generation" : "Name this generation"}
                >
                  {renamingId === g.id ? <Loader2 className="h-4 w-4 animate-spin" /> : <Pencil className="h-4 w-4" />}
                </Button>
                {isCourseAsset && (
                  <Button
                    variant="ghost"
                    size="icon"
                    className="shrink-0 text-muted-foreground hover:text-blue-500"
                    disabled={approvingId === g.id}
                    onClick={() => approveGeneration(g)}
                    title="Mark as Completed"
                  >
                    {approvingId === g.id ? <Loader2 className="h-4 w-4 animate-spin" /> : <CheckCircle2 className="h-4 w-4" />}
                  </Button>
                )}
                <Button
                  variant="ghost"
                  size="icon"
                  className="shrink-0 text-muted-foreground hover:text-destructive"
                  disabled={deletingId === g.id}
                  onClick={() => deletePast(g.id)}
                  title="Delete this generation"
                >
                  {deletingId === g.id ? <Loader2 className="h-4 w-4 animate-spin" /> : <Trash2 className="h-4 w-4" />}
                </Button>
              </li>
            ))}
          </ul>
          {failedGenerations.length > 0 && (
            <div className="border-t border-border px-4 py-2.5">
              <FailedAttemptsList attempts={failedGenerations} />
            </div>
          )}
        </details>
      )}

      {error && <p className="mb-4 text-sm text-destructive">{error}</p>}

      {/* The agent doing the work pops up at a laptop and talks the member through the wait:
          filling the empty placeholder on a first build, or as a corner pop-up on a Regenerate
          (when the previous version is still on screen). */}
      {loading &&
        (() => {
          const workingAgent = getAgent(assetType);
          if (!workingAgent) {
            return !content ? (
              <div className="card-elevated rounded-2xl border-dashed p-10 text-center text-muted-foreground">
                <p>Building your asset with the Pitch Perfect Method™...</p>
              </div>
            ) : null;
          }
          return (
            <AgentAtWork
              agent={workingAgent}
              task={assetType === "ppt_outline" ? "deck" : assetType === "webinar_script" ? "script" : "other"}
              deliverable={generatorLabel.toLowerCase()}
              elapsedSeconds={elapsedSeconds}
              variant={content ? "floating" : "inline"}
            />
          );
        })()}

      {content && isWebPageAsset && (
        <div className="space-y-4">
          {generationId && (
            <PublishPanel
              publishedAt={publishedAt}
              liveUrl={liveUrl}
              publishing={publishing}
              onToggle={togglePublish}
              onCopy={copyLiveLink}
              copied={linkCopied}
            />
          )}
          {generationId && stats && (
            <PageStatsPanel stats={stats} refreshing={statsRefreshing} onRefresh={refreshStats} />
          )}
          {generationId && (
            <PageEditPanel generationId={generationId} content={content} onApplied={handleAiEditApplied} />
          )}
          {colorVars && (
            <ColorVarEditor
              vars={colorVars}
              history={colorHistory}
              onChange={updateColorVar}
              onBeginEdit={beginColorEdit}
              onUndo={undoColorVar}
            />
          )}
          {viewMode === "html" ? (
            <textarea
              value={content}
              onChange={(e) => handleEditorChange(e.target.value)}
              spellCheck={false}
              className="h-[600px] w-full rounded-xl border border-border/60 bg-card/40 p-4 font-mono text-xs leading-relaxed focus:outline-none"
            />
          ) : !looksLikeHtmlDocument(content) ? (
            <div className="card-elevated rounded-2xl border-dashed p-10 text-center text-muted-foreground">
              This was generated before the visual redesign, so it&apos;s plain text, not a real
              page — click <strong>Regenerate</strong> above to get an actual designed page, or
              switch to <strong>Edit HTML</strong> to see the old content.
            </div>
          ) : viewMode === "inline" ? (
            <div className="overflow-hidden rounded-xl border border-border/60 bg-white">
              <p className="border-b border-border/60 bg-primary/5 px-4 py-2 text-xs text-muted-foreground">
                Click any text on the page below and start typing — changes save automatically.
              </p>
              {/* sandbox="allow-scripts" only (no allow-same-origin, no allow-forms) — this iframe
                  runs a small script WE inject (buildEditableHtml, not AI-generated) so clicking
                  text makes it directly editable, but it still can't read cookies/local storage,
                  reach this app's own origin, or submit the real opt-in form inside it. */}
              <iframe
                ref={inlineIframeRef}
                title="Edit page inline"
                srcDoc={buildEditableHtml(content)}
                sandbox="allow-scripts"
                className="h-[900px] w-full"
              />
            </div>
          ) : (
            <div className="overflow-hidden rounded-xl border border-border/60 bg-white">
              {/* sandbox with no allow-scripts/allow-same-origin — this is AI-generated markup
                  rendered inside an authenticated app, so it must not be able to run script or
                  reach this origin's session, even though the generator is instructed not to
                  include any <script> tags in the first place. */}
              <iframe
                title="Landing page preview"
                srcDoc={content}
                sandbox=""
                className="h-[900px] w-full"
              />
            </div>
          )}
        </div>
      )}

      {content && !isWebPageAsset && (
        <div className="space-y-4">
          <TtsPlayer
            text={ttsStartText ?? content}
            assetType={assetType}
            startsFromMarker={ttsStartText !== null}
            openSignal={ttsOpenSignal}
            onActiveWordChange={handleTtsActiveWordChange}
          />
          {(assetType === "course_outline" ||
            assetType === "webinar_outline" ||
            assetType === "vsl_script" ||
            assetType === "challenge_outline" ||
            assetType === "ppt_outline" ||
            assetType === "express_deck" ||
            assetType === "express_kit" ||
            MODULE_SCOPED_ASSET_TYPES.includes(assetType) ||
            DAY_SCOPED_ASSET_TYPES.includes(assetType)) &&
            generationId && (
              <TextEditPanel generationId={generationId} assetType={assetType} onApplied={handleAiEditApplied} />
            )}
          {isSlideDeckAsset && deckViewMode === "slides" ? (
            <SlidePreview
              markdown={content}
              generationId={generationId}
              mediaEnabled={SLIDE_MEDIA_ASSET_TYPES.includes(assetType)}
              scriptBySlideNumber={scriptBySlideNumber}
              imageChoices={imageChoices}
              onSelectSlide={selectTtsStart}
            />
          ) : (
            <RichTextEditor
              key={editorKey}
              ref={richTextEditorRef}
              markdown={content}
              onChange={handleEditorChange}
              onSelectionTextChange={(trailing, isAtStart, pos) => selectTtsStart(isAtStart ? null : trailing, pos)}
            />
          )}
        </div>
      )}

      {!content && !loading && (
        <div className="card-elevated rounded-2xl border-dashed p-10 text-center text-muted-foreground">
          Click Generate to build this asset from your project&apos;s discovery data.
        </div>
      )}
    </div>
  );
}

// Recent attempts that didn't finish, with the reason — nothing was saved and nothing was charged.
function FailedAttemptsList({ attempts }: { attempts: FailedGeneration[] }) {
  if (!attempts.length) return null;
  return (
    <div className="mt-2">
      <p className="text-xs font-medium text-amber-400">
        Recent attempts that didn&apos;t finish ({attempts.length}) — nothing was saved and you weren&apos;t charged
      </p>
      <ul className="mt-1 space-y-1">
        {attempts.map((a) => (
          <li key={a.id} className="text-xs text-muted-foreground">
            <span className="tabular-nums">{formatWhen(a.createdAt)}</span>
            {a.error ? ` — ${a.error.replace(/^Generation failed:\s*/, "").slice(0, 220)}` : ""}
          </li>
        ))}
      </ul>
    </div>
  );
}
