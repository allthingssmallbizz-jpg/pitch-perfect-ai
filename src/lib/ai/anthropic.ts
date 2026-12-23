import Anthropic from "@anthropic-ai/sdk";
import { recordAiCall, usageFromMessage } from "./usageLog";

let client: Anthropic | null = null;

function getClient(): Anthropic {
  if (!client) {
    client = new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY });
  }
  return client;
}

export const DEFAULT_MODEL = process.env.ANTHROPIC_MODEL || "claude-sonnet-5";

// A plain-language reason for an AI service failure, so a member (and whoever reads the error)
// knows what actually went wrong instead of a generic "couldn't finish". Null when the error
// didn't come from the AI service.
export function describeAiError(err: unknown): string | null {
  if (err instanceof Anthropic.APIConnectionError) return "couldn't reach the AI service — try again in a minute";
  if (!(err instanceof Anthropic.APIError)) return null;
  const body = err.error as { error?: { message?: unknown } } | undefined;
  const text = String(body?.error?.message ?? err.message ?? "");
  const status = err.status;
  if (/credit balance|spend(ing)? limit|usage limit|billing/i.test(text)) {
    return "the AI account is out of credit or reached its spending limit — check Plans & Billing in the Anthropic console";
  }
  if (status === 401 || status === 403) return "the AI key was rejected — check ANTHROPIC_API_KEY in Vercel";
  if (status === 404 || (status === 400 && /model/i.test(text) && /not.found|invalid|unknown|not supported/i.test(text))) {
    return `the AI model "${DEFAULT_MODEL}" isn't available — check ANTHROPIC_MODEL in Vercel`;
  }
  if (status === 429) return "the AI service's rate limit was reached — wait a minute and try again";
  if (status === 529 || /overloaded/i.test(text)) return "the AI service is overloaded right now — try again in a few minutes";
  if (status && status >= 500) return "the AI service had a temporary error — try again in a minute";
  if (status === 400) return `the AI service rejected the request: ${text.slice(0, 200)}`;
  return text ? text.slice(0, 200) : null;
}

// Some models reject a forced tool choice (400). Once seen, structured calls ask for the tool in
// the prompt instead, for the rest of this server instance.
let forcedToolChoiceUnsupported = false;

// $ per million tokens. Override via env if your negotiated/current pricing differs —
// verify against https://docs.claude.com/en/docs/about-claude/pricing before relying on
// these for real billing decisions.
// Defaults are claude-sonnet-5's list prices ($2 input / $10 output per million tokens).
const INPUT_COST_PER_MTOK = Number(process.env.ANTHROPIC_INPUT_COST_PER_MTOK ?? 2);
const OUTPUT_COST_PER_MTOK = Number(process.env.ANTHROPIC_OUTPUT_COST_PER_MTOK ?? 10);

export function estimateCostUsd(inputTokens: number, outputTokens: number): number {
  return (
    (inputTokens / 1_000_000) * INPUT_COST_PER_MTOK +
    (outputTokens / 1_000_000) * OUTPUT_COST_PER_MTOK
  );
}

export interface GenerateResult {
  content: string;
  model: string;
  inputTokens: number;
  outputTokens: number;
  costUsd: number;
  stopReason: Anthropic.Message["stop_reason"];
}

// How hard the model thinks before it writes. claude-sonnet-5 (DEFAULT_MODEL) thinks by default,
// and that thinking is spent out of the same max_tokens as the answer — and comes back as empty
// "thinking" blocks this file drops. A reported real run spent its whole 12,000-token slide-plan
// budget thinking and returned no text at all ("0 slides, 12000 output tokens, stop: max_tokens").
// Callers that need a long answer inside a time limit pass a lower effort. Omitted = the model's
// own default, unchanged for every other generator.
export type GenerateEffort = "low" | "medium" | "high";

export type ImageInput = { base64: string; mediaType: "image/jpeg" | "image/png" | "image/webp" | "image/gif" };

// Every generator's system prompt (buildSystemPrompt: brand voice + persona + presenter bio +
// the knowledge library) is the same stable, repeated-verbatim prefix across every call for a
// given member/project/mode — exactly what prompt caching is for. Marking it cacheable means a
// PPT Outline's continuation calls (see generateCompleteAsset below) re-process that block from
// cache instead of paying full input-token cost and latency on every one of up to 4 extra
// round-trips, and a member generating several agents back-to-back during a demo gets the same
// speedup across DIFFERENT generations within the ~5-minute cache window. Pure infrastructure —
// changes nothing about what gets written.
function systemParam(systemPrompt: string): Anthropic.MessageCreateParams["system"] {
  return [{ type: "text", text: systemPrompt, cache_control: { type: "ephemeral" } }];
}

// Streaming rather than a single buffered response — not for a live typing effect (the caller
// still just wants the finished text), but because a long generation (a 90-slide PPT outline can
// run several minutes) risks the SDK's own client-side timeout and, worse, a platform-level
// response timeout on a buffered call that produces nothing until the very end. Streaming keeps
// the connection actively delivering data the whole time, which is what both the SDK and hosting
// platforms expect for a response this size. finalMessage() collects the complete message for
// callers that don't need individual chunks — same return shape as a plain create() call.
async function createMessage(
  anthropic: Anthropic,
  params: Anthropic.MessageStreamParams,
  signal?: AbortSignal
): Promise<Anthropic.Message> {
  // `signal` lets a caller with its own time budget (the sectioned Webinar Script) stop a call
  // cleanly before the platform kills the whole function without a trace.
  const stream = anthropic.messages.stream(params, signal ? { signal } : undefined);
  // Every call is logged (lib/ai/usageLog.ts) — including ones that fail or are stopped partway,
  // which the API still bills for what was written. For those, output is estimated from the text
  // received so far (~3.5 characters per token), since the final token count never arrives.
  const started = Date.now();
  let receivedChars = 0;
  stream.on("streamEvent", (event) => {
    if (event.type !== "content_block_delta") return;
    const d = event.delta as { text?: string; partial_json?: string; thinking?: string };
    receivedChars += (d.text ?? d.partial_json ?? d.thinking ?? "").length;
  });
  try {
    const message = await stream.finalMessage();
    await recordAiCall({
      model: message.model,
      status: message.stop_reason === "max_tokens" ? "cut_off" : "ok",
      usage: usageFromMessage(message.usage),
      durationMs: Date.now() - started,
      requestId: stream.request_id ?? null,
    });
    return message;
  } catch (err) {
    const partial = stream.currentMessage;
    const usage = usageFromMessage(partial?.usage);
    const estimatedOutput = Math.round(receivedChars / 3.5);
    const estimated = estimatedOutput > usage.outputTokens;
    if (estimated) usage.outputTokens = estimatedOutput;
    await recordAiCall({
      model: partial?.model ?? params.model,
      status: signal?.aborted || err instanceof Anthropic.APIUserAbortError ? "stopped" : "error",
      usage,
      outputEstimated: estimated,
      durationMs: Date.now() - started,
      error: describeAiError(err) ?? (err instanceof Error ? err.message : String(err)),
      requestId: stream.request_id ?? (err instanceof Anthropic.APIError ? err.requestID : null) ?? null,
    });
    throw err;
  }
}

// Single call site for every generator. Output length is always capped server-side
// (maxOutputTokens) — this is one of the margin-protection guardrails from the build spec:
// no single generation can produce an unbounded (and unboundedly expensive) response.
//
// `images` is used by Agent Annie's video analysis path — sample frames extracted from an
// uploaded video, sent alongside the transcript so Claude can comment on slide legibility
// and presenter framing. Claude's API has no native video input, so this still only gives
// still-frame visual signal, not motion/audio — see the comment in videoAnalyzer.ts.
export async function generateAsset(
  systemPrompt: string,
  userPrompt: string,
  maxOutputTokens: number,
  images?: ImageInput[],
  signal?: AbortSignal,
  effort?: GenerateEffort
): Promise<GenerateResult> {
  const anthropic = getClient();

  const messageContent: Anthropic.MessageParam["content"] = images?.length
    ? [
        ...images.map((img) => ({
          type: "image" as const,
          source: { type: "base64" as const, media_type: img.mediaType, data: img.base64 },
        })),
        { type: "text" as const, text: userPrompt },
      ]
    : userPrompt;

  const message = await createMessage(
    anthropic,
    {
      model: DEFAULT_MODEL,
      max_tokens: maxOutputTokens,
      system: systemParam(systemPrompt),
      messages: [{ role: "user", content: messageContent }],
      ...(effort ? { output_config: { effort } } : {}),
    },
    signal
  );

  const content = message.content
    .filter((block): block is Anthropic.TextBlock => block.type === "text")
    .map((block) => block.text)
    .join("\n");

  const inputTokens = message.usage.input_tokens;
  const outputTokens = message.usage.output_tokens;

  return {
    content,
    model: message.model,
    inputTokens,
    outputTokens,
    costUsd: estimateCostUsd(inputTokens, outputTokens),
    stopReason: message.stop_reason,
  };
}

// Wraps generateAsset with automatic continuation: if Claude's response hits maxOutputTokens
// before naturally finishing (stop_reason "max_tokens" — e.g. a 60-90 slide PPT outline that
// doesn't fit in one response), this asks it to continue exactly where it left off, up to
// maxContinuations more calls, and stitches the results together. Without this, a long-form
// generator can silently cut off mid-sentence with no indication anything was truncated —
// no fixed token cap can guarantee covering every business's content density in one shot.
// Costs/tokens across all calls are summed into a single result.
//
// `isIncomplete`, when given, ALSO triggers a continuation even when Claude stopped on its own
// (stop_reason "end_turn") — added after a real PPT Outline generation came back with only 7-8
// slides instead of the required 60-90: Claude had judged itself "done" well short of the target
// (one slide per phase instead of per beat, despite the prompt explicitly warning against exactly
// that), so stop_reason was never "max_tokens" and no continuation ever fired. Prompt wording
// alone isn't reliable enough for a hard length requirement like this one, so callers that have a
// cheap, concrete way to check "did this actually reach the required length" (e.g. counting
// parsed slides) can catch that failure here instead of silently shipping a short result as if it
// were complete.
export async function generateCompleteAsset(
  systemPrompt: string,
  userPrompt: string,
  maxOutputTokens: number,
  images?: ImageInput[],
  maxContinuations = 4,
  isIncomplete?: (content: string) => boolean,
  continuationHint?: string,
  signal?: AbortSignal,
  effort?: GenerateEffort,
  // Epoch ms after which no further continuation is started (the caller's time budget is nearly
  // spent). If `signal` aborts during a continuation, the text gathered so far is returned rather
  // than thrown away; either way stopReason stays "max_tokens" so the caller knows it's unfinished.
  stopContinuingAt?: number
): Promise<GenerateResult> {
  const first = await generateAsset(systemPrompt, userPrompt, maxOutputTokens, images, signal, effort);

  let combinedContent = first.content;
  let totalInputTokens = first.inputTokens;
  let totalOutputTokens = first.outputTokens;
  let stopReason = first.stopReason;
  let model = first.model;

  const anthropic = getClient();
  const messageContent: Anthropic.MessageParam["content"] = images?.length
    ? [
        ...images.map((img) => ({
          type: "image" as const,
          source: { type: "base64" as const, media_type: img.mediaType, data: img.base64 },
        })),
        { type: "text" as const, text: userPrompt },
      ]
    : userPrompt;

  const needsMore = () => stopReason === "max_tokens" || (stopReason === "end_turn" && (isIncomplete?.(combinedContent) ?? false));

  const continuationInstruction = [
    "Continue exactly where you left off — don't repeat anything already written, don't restart or summarize, just keep going from the exact next word/slide/section.",
    continuationHint,
  ]
    .filter(Boolean)
    .join(" ");

  let continuations = 0;
  while (needsMore() && continuations < maxContinuations) {
    if (stopContinuingAt && Date.now() > stopContinuingAt) break;
    continuations++;
    let message: Anthropic.Message;
    try {
      message = await createMessage(anthropic, {
      model: DEFAULT_MODEL,
      max_tokens: maxOutputTokens,
      system: systemParam(systemPrompt),
      messages: [
        { role: "user", content: messageContent },
        // The API rejects an assistant-prefill message that ends in whitespace. A response cut
        // off by max_tokens mid-word never does, but an "end_turn" one that only continues
        // because of `isIncomplete` almost always ends in a trailing newline (ordinary markdown),
        // so this trim is only load-bearing on that path — without it, the very continuation
        // meant to fix a short PPT Outline would itself 400 and turn a short-but-saved result
        // into an outright failed generation.
        { role: "assistant", content: combinedContent.trimEnd() },
        {
          role: "user",
          content: continuationInstruction,
        },
      ],
      ...(effort ? { output_config: { effort } } : {}),
    }, signal);
    } catch (err) {
      if (signal?.aborted && combinedContent.trim()) break;
      throw err;
    }

    const continuationText = message.content
      .filter((block): block is Anthropic.TextBlock => block.type === "text")
      .map((block) => block.text)
      .join("\n");

    combinedContent += continuationText;
    totalInputTokens += message.usage.input_tokens;
    totalOutputTokens += message.usage.output_tokens;
    stopReason = message.stop_reason;
    model = message.model;
  }

  return {
    content: combinedContent,
    model,
    inputTokens: totalInputTokens,
    outputTokens: totalOutputTokens,
    costUsd: estimateCostUsd(totalInputTokens, totalOutputTokens),
    stopReason,
  };
}

// Structured output for features that need machine-readable results (Strategy Review): Claude is
// forced to call a single tool whose input schema is the zod schema, and the tool input is then
// validated against that same schema. Malformed output gets one retry that names exactly what was
// wrong; a second failure throws rather than passing unvalidated data along.
export async function generateStructured<T>(
  systemPrompt: string,
  userPrompt: string,
  maxOutputTokens: number,
  tool: { name: string; description: string; schema: import("zod").ZodType<T> },
  // `effort` trades thinking depth for speed (a long review at the default effort can take
  // minutes). `signal` stops the call when the caller's time budget runs out; `minRetryMs` is
  // how much budget must remain (per `deadline`) before the one validation retry is attempted.
  options?: { effort?: GenerateEffort; signal?: AbortSignal; deadline?: number; minRetryMs?: number }
): Promise<{ data: T; model: string; inputTokens: number; outputTokens: number; costUsd: number }> {
  const { toJSONSchema } = await import("zod");
  const anthropic = getClient();
  const jsonSchema = toJSONSchema(tool.schema) as Record<string, unknown>;
  delete jsonSchema.$schema;

  let inputTokens = 0;
  let outputTokens = 0;
  let model = DEFAULT_MODEL;
  let lastError = "";

  for (let attempt = 0; attempt < 2; attempt++) {
    if (attempt > 0) {
      // Not enough time left for a second full answer — fail cleanly now rather than be cut off.
      if (options?.signal?.aborted) break;
      if (options?.deadline && Date.now() + (options.minRetryMs ?? 0) > options.deadline) break;
    }
    const basePrompt = forcedToolChoiceUnsupported
      ? `${userPrompt}\n\nRespond only by calling the ${tool.name} tool.`
      : userPrompt;
    const prompt =
      attempt === 0
        ? basePrompt
        : `${basePrompt}\n\nYour previous response did not match the required schema (${lastError}). Call the ${tool.name} tool again with every required field present and correctly typed.`;
    let message: Anthropic.Message;
    try {
      message = await createMessage(anthropic, {
      model: DEFAULT_MODEL,
      max_tokens: maxOutputTokens,
      system: systemParam(systemPrompt),
      messages: [{ role: "user", content: prompt }],
      tools: [
        {
          name: tool.name,
          description: tool.description,
          input_schema: jsonSchema as Anthropic.Tool["input_schema"],
        },
      ],
      tool_choice: forcedToolChoiceUnsupported ? { type: "auto" } : { type: "tool", name: tool.name },
      ...(options?.effort ? { output_config: { effort: options.effort } } : {}),
    }, options?.signal);
    } catch (err) {
      if (
        !forcedToolChoiceUnsupported &&
        err instanceof Anthropic.APIError &&
        err.status === 400 &&
        /tool_choice/i.test(String(err.message))
      ) {
        console.warn(`Model ${DEFAULT_MODEL} rejected a forced tool choice — asking for the tool in the prompt instead.`);
        forcedToolChoiceUnsupported = true;
        attempt--;
        continue;
      }
      throw err;
    }
    inputTokens += message.usage.input_tokens;
    outputTokens += message.usage.output_tokens;
    model = message.model;

    if (message.stop_reason === "max_tokens") {
      lastError = "the response was cut off before it finished — be more concise";
      continue;
    }
    const block = message.content.find((b): b is Anthropic.ToolUseBlock => b.type === "tool_use");
    const parsed = tool.schema.safeParse(block?.input);
    if (parsed.success) {
      return { data: parsed.data, model, inputTokens, outputTokens, costUsd: estimateCostUsd(inputTokens, outputTokens) };
    }
    lastError = parsed.error.issues
      .slice(0, 5)
      .map((i) => `${i.path.join(".") || "(root)"}: ${i.message}`)
      .join("; ");
  }
  throw new Error(`The AI returned an unusable response (${lastError}). Please try again.`);
}
