// Server-only. Runs Agent Annie's full Presentation Analyzer report (text and video paths) so it
// always reaches the end: a generous output allowance, low thinking effort (thinking is spent out
// of the same allowance), and an automatic "continue where you left off" if the report still
// stops before section 19. A run that can't finish inside the time budget comes back flagged
// `complete: false` with whatever was written, so the caller can label it and not charge for it.

import { generateCompleteAsset, type GenerateResult, type ImageInput } from "@/lib/ai/anthropic";
import { ANALYZER_COMPLETENESS_INSTRUCTION, analysisLooksComplete } from "@/lib/ai/analyzer";

// Leave this much of the budget for one more continuation; less than that and it would be cut off.
const MIN_CONTINUATION_MS = 60 * 1000;

export async function runFullAnalysis(params: {
  system: string;
  userPrompt: string;
  maxOutputTokens: number;
  images?: ImageInput[];
  // Epoch ms by which the analysis must be done (before the platform's own time limit).
  deadline: number;
}): Promise<GenerateResult & { complete: boolean }> {
  const { system, userPrompt, maxOutputTokens, images, deadline } = params;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), Math.max(0, deadline - Date.now()));
  try {
    const result = await generateCompleteAsset(
      system,
      `${userPrompt}\n\n${ANALYZER_COMPLETENESS_INSTRUCTION}`,
      maxOutputTokens,
      images,
      2,
      (content) => !analysisLooksComplete(content),
      "Pick up with the next unfinished section and carry on through 19. Final Assessment.",
      controller.signal,
      "low",
      deadline - MIN_CONTINUATION_MS
    );
    const complete = result.stopReason !== "max_tokens" && analysisLooksComplete(result.content);
    return { ...result, complete };
  } finally {
    clearTimeout(timer);
  }
}
