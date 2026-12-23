import type { Project } from "@/types/database";
import { getKnowledgeFile } from "@/lib/ai/systemPrompt";
import { defaultVslCloseStyle, isVslCloseStyle, type VslCloseStyle } from "@/lib/vslClose";
import { formatDiscoveryBlock, formatPriorGenerationsBlock, type PriorGeneration } from "./shared";

export const VSL_CREDIT_COST = 5;
export const VSL_MAX_OUTPUT_TOKENS = 5000;

export function buildVslScriptPrompt(
  project: Project,
  priorGenerations: PriorGeneration[] = [],
  extra?: { vslCloseStyle?: string }
): string {
  const structure = getKnowledgeFile("05-vsl-25-part.md");
  const closeStyle: VslCloseStyle = isVslCloseStyle(extra?.vslCloseStyle)
    ? extra.vslCloseStyle
    : defaultVslCloseStyle(project.funnel_type);
  const revealsPrice = closeStyle === "price";
  // A no-price VSL never sees the price at all, so it can't leak into a beat (the discovery block
  // otherwise carries it, plus a "price vs. total value" line built for the reveal).
  const promptProject = revealsPrice ? project : { ...project, price: "" };

  return `Write a full VSL (Video Sales Letter) script using the 25-part structure below for the project.
${revealsPrice ? "" : `\n${noPriceOverview(closeStyle)}\n`}
${formatDiscoveryBlock(promptProject)}
${formatPriorGenerationsBlock(priorGenerations)}

25-PART STRUCTURE TO FOLLOW:
${structure}

Write full spoken-word script copy for each of the 25 beats, not just bullet notes — this should be close to word-for-word what the presenter says on camera or in voiceover. Keep beats tight (2-5 sentences each) so the full script stays watchable. Ground every proof/results claim in the project's "Proof" field; where no proof was supplied, write "[NEEDS PROOF: <what kind>]" instead of inventing a number or testimonial.

FORMAT — exactly this, so the label and the spoken copy are never mixed on the same line:
**N. Stage Name**
[the spoken script for this beat, 2-5 sentences]

(blank line, then the next beat the same way). The label line exists ONLY to help whoever's reading this document find their way around it — it is invisible structure, not something anyone ever hears. This means the spoken copy itself must NEVER reference, name, or announce its own beat — never write anything like "here's the big promise," "now, for the pattern interrupt," "this is the credibility bridge," or "now here's where I interrupt the pattern." No real presenter narrates their own script structure out loud. Deliver the actual content directly — the promise itself, the actual interrupt, the actual credibility — exactly as a real presenter would say it on camera, as if the beat labels didn't exist at all.

Stage 5 (Credibility Bridge) and Stage 6 (Opening Story) specifically should be built from the Presenter Bio fields, not invented: Stage 5 from years in the industry / credentials / mission; Stage 6 as a full Epiphany Bridge™ story (Playbook 10) built from whichever real fields were supplied — Backstory from the origin story, The Wall from the setback story, The Mentor from the "what or who helped you break through" field, The Epiphany from the exact "moment everything changed" field (this IS the belief being planted — state it as a discovery, not a lesson), The Conflict from the "what still went wrong after you committed" field (never flatten it into a throwaway line), The Achievement from the signature win, and The Return as the explicit bridge into Stage 7 onward: "that's exactly why I'm here today." Don't invent a fake epiphany if that field is blank but the setback story is supplied — write the turning point only as concretely as the setback story actually supports, and flag [NEEDS: the specific epiphany/insight] rather than fabricating one. Same rule for a blank Mentor field (frame it plainly as "I figured it out on my own") and a blank Conflict field (keep it light and flag [NEEDS: what went wrong after committing to the new way]). If every Presenter Bio story field is blank, flag Stage 6 as a gap needing real input rather than fabricating a story.

Stage 14 (Belief Shifting) must explicitly name the Big Domino™ (Playbook 10) — the ONE belief that, if adopted, makes every other objection in this script collapse on its own — and every other stage's belief work should visibly serve knocking down that same one belief, not several different ones.

Stage 14 itself must then use The Three Secrets™ (Playbook 10) to actually deliver that Big Domino, not treat it as a single belief dropped in one breath: break it into exactly three specific false beliefs this audience holds — one Vehicle belief (doubt about the mechanism/method itself — "does this actually work?"), one Internal belief (doubt about themselves — "can I actually do this?"), and one External belief (doubt about their circumstances — "will my situation let this work?"). Write Stage 14 as three short, labeled sub-beats (14a/14b/14c), each stating that specific false belief in this audience's own likely words (pull from discovery's objections/awareness data where available) followed by the real moment or evidence that broke it — a condensed Epiphany Bridge moment, not the full 9-beat treatment Stage 6 already got, so each sub-beat stays a tight 2-4 sentences, not a second origin story. Ground each in the project's discovery/Presenter Bio facts; if nothing supports a real moment for one of the three, write "[NEEDS: a real story/example for the Vehicle/Internal/External false belief]" for that one specifically rather than inventing it.

${revealsPrice ? PRICED_CLOSE_RULES : noPriceCloseRules(closeStyle)}`;
}

// The original close: build the stack, ask the tie-down question, reveal the price alone.
const PRICED_CLOSE_RULES = `Stages 18-20 (Offer Construction / Value Stack / Bonuses) are one continuous batched, CUMULATIVE reveal, not three separate ideas to cover once each — never a single beat that lists the core offer, every stack item/bonus, and the total together, and NOT one sub-beat per individual item either (too many sub-beats when there are several). Use the VALUE STACK discovery data above (core offer value, each stack item/bonus and its value, the computed total, and how the price compares to it) when it's present: sub-beat 18a is the core offer alone, with its own value. Count how many stack items + bonuses exist, group them into batches of roughly 2-3 each, and give each batch its own sub-beat (18b, 18c, 18d...) — how many depends on the real count (3 items → one more sub-beat; 9 items → three more). Each of those sub-beats restates the FULL cumulative stack so far (the core offer + every item from every earlier batch + this batch's new items, each with its own value) rather than only naming what's new — the audience should hear the stack visibly growing each time, not a series of disconnected one-off mentions. A stack item (part of the core offer) and a bonus (a separate extra) are worded differently when introduced, even inside the same sub-beat. After the last batch's sub-beat, add one final sub-beat totaling it all up (the real TOTAL STACK VALUE number when the discovery data computed one — never invent a number it didn't). The price itself belongs in Stage 21 (Guarantee) or wherever this structure naturally reveals it next, and must come AFTER that total, framed explicitly against it using the ACTUAL PRICE vs. TOTAL VALUE line when present. If the discovery data has no Value Stack numbers at all, fall back to the free-text "Bonuses" field, still built as a cumulative batched recap rather than all at once, just without exact running totals to cite.

Between the stack total and the price, Stages 18-20 must include one required tie-down question, as its own short beat, worded EXACTLY (with the real total value filled in, never paraphrased): "Although I'm not going to charge you [total value] today, if I were to charge you that, would it be worth it?" It comes right after the total is stated and right before the price is revealed — never skipped, never folded into another beat, and no actual price (today's real number) in it. The price reveal that follows is its own short beat, alone — it never shares a beat with that question, the guarantee, any bonus, urgency/price-rise talk, a payment plan, or the CTA; those all come after it.

Stages 22-23 (Scarcity / Urgency) must reveal the FAST ACTION BONUS discovery data when present, right after the price and never before it or folded into Stages 18-20's own stack/total — its real item, value, and qualifying condition ("and if you're one of the [condition], I'll also include [item], worth [value]"), framed as the reason to act in this exact moment. If that discovery data is empty, these stages can still use authentic scarcity/urgency from the project's own Scarcity/urgency field instead, but must never invent a fake fast-action bonus to fill the gap.

Stage 24 (Call To Action) must open with a required Two Paths beat BEFORE the actual ask — never skipped, never folded into Stage 21's guarantee or Stage 22-23's urgency. Lay out two explicit paths forward: path one, take everything just taught and go try to implement it alone (a genuinely valid choice, they have what they need to attempt it); path two, decide to work with the presenter/the presenter's team instead, who has already walked this exact path and knows the real blueprint, putting them in the strongest position to actually get the result faster and with less trial and error. This is a distinct beat from the guarantee (risk removal) and urgency (reason to act fast) — its whole job is giving explicit permission via a real choice, in this project's own voice — and only after stating both paths does Stage 24 deliver its one clear, simple next step.`;

function nextStep(style: VslCloseStyle): { verb: string; noun: string } {
  return style === "application"
    ? { verb: "apply", noun: "short application" }
    : { verb: "book a call", noun: "call" };
}

// Placed before the discovery data so it frames everything that follows, including the price
// field the 25-part manual and any approved Strategy Blueprint below would otherwise reveal.
function noPriceOverview(style: VslCloseStyle): string {
  const { verb, noun } = nextStep(style);
  return `CLOSE STYLE FOR THIS VSL — NO PRICE (this overrides every price instruction anywhere in this prompt, including the 25-part manual's Stage 19 price reveal and any price in an approved Strategy Blueprint): this is a high-ticket "${verb}" VSL. Its whole job is to make the viewer want the ${noun} badly enough to take that step right now — not to sell the program inside the video. Run the complete 25-part framework at full strength (hook, story, belief shifts, proof, mechanism, the full cumulative value stack with every item's value and the total), but the price itself is NEVER revealed. The investment is discussed only once someone is qualified, ${style === "application" ? "after their application is reviewed" : "on the call"}.

NO PRICE — HARD RULE: the script must never state, hint at, or estimate what the offer costs: no price, no range ("between $X and $Y"), no "starting at," no deposit or payment-plan amount, no "less than $X," "a fraction of," "less than a coffee a day," "affordable," "a small investment," no discount, no "the price is going up," and no regular/future/founding price. The only dollar figures allowed anywhere in the script are the VALUE STACK's item values and its total. Don't use the manual's "Although I'm not going to charge you [total] today…" tie-down question either (it sets up a price reveal) — use the no-price value question in the Stage 18-24 rules below instead. If the Scarcity / urgency field mentions a price rise or a price, leave that part out entirely and keep only real seat/spot/availability limits.`;
}

// Replaces the priced close (Stages 18-24) for a book-a-call or application VSL.
function noPriceCloseRules(style: VslCloseStyle): string {
  const { verb, noun } = nextStep(style);
  const isApplication = style === "application";
  return `Stages 18-24 for this NO-PRICE close (they replace the manual's price reveal and every price rule elsewhere):

Stages 18-20 (Offer Construction / Value Stack / Bonuses) — present what working together includes as one continuous batched, CUMULATIVE reveal, exactly as strong as a priced VSL, framed as "here's everything you get when we work together." Use the VALUE STACK discovery data above when it's present: sub-beat 18a is the core offer alone, with its own value. Group the stack items + bonuses into batches of roughly 2-3, one sub-beat per batch (18b, 18c, 18d...), and each sub-beat restates the FULL cumulative stack so far, each item with its own value, so the viewer hears it growing. A stack item (part of the core offer) and a bonus (a separate extra) are worded differently when introduced. After the last batch, one sub-beat totals it all up (the real TOTAL STACK VALUE when the discovery data computed one — never invent a number). If there are no Value Stack numbers at all, fall back to the free-text "Bonuses" field, still as a cumulative batched recap, just without running totals.

Right after the total, one short beat with a value question that contains NO price — worded close to: "If you had all of this working for you, would it be worth [total value] to you?" Then its own short beat explaining, in the presenter's voice, why there's no price in this video: the right plan, and the investment, depend on where each person is starting and what they need, so that's exactly what ${isApplication ? "the team works out once your application comes in" : "we work out together on the call"} — and nobody gets put into a program that isn't right for them. Never apologise for it, never hint at a number, and never call it cheap or expensive.

Stage 21 (Guarantee) — use the Guarantee field as risk reversal for working together (never tied to a price or refund amount). Then a "Who this is for — and who it's not for" beat: three or four specific signs someone is a great fit (from the audience, pain points and desired transformation), and two or three honest signs it's not for them (e.g. not ready to take action, looking for a magic button). This qualification is what makes the ${noun} feel valuable and selective — the viewer should want to qualify.

Then a "What happens next" beat that walks the exact steps so taking them feels easy and low-pressure: ${
    isApplication
      ? "1) fill out the short application (a few minutes); 2) the team personally reviews it; 3) if it looks like a fit, they're invited to a call where you map out their plan together and go over the investment; if it's not a fit, they're told honestly — no pressure either way."
      : "1) pick a time on the calendar; 2) on the call you look at exactly where they are now and where they want to be, and map out the plan to get there; 3) if it's a fit, you show them how working together looks and what the investment is; if it's not, you tell them honestly and they still leave with clarity on their next step — no pressure either way."
  } Say what they walk away with even if they never join (clarity, a plan, an honest assessment), so the ${noun} itself feels like value.

Stages 22-23 (Scarcity / Urgency) — only real limits from the discovery data: how many clients or ${isApplication ? "applications" : "calls"} can be taken on this week or month, cohort size, or a Fast Action Bonus tied to ${isApplication ? "applying" : "booking"} now. When the FAST ACTION BONUS discovery data is present, reveal its real item, value and condition here, reworded for this close ("and if you're one of the [condition] to ${verb} and we decide to work together, I'll also include [item], worth [value]") — never folded into the stack total above. Never invent a limit, a deadline, or a fast-action bonus, and never any price-rise fact.

Stage 24 (Call To Action) must open with a required Two Paths beat BEFORE the ask — path one, take everything just shared and try to implement it alone (a genuinely valid choice); path two, ${verb} and get a team who has already walked this exact path to map out the fastest route for them. Then the one clear next step: ${verb} now, stating the CTA link from the discovery data out loud when it was supplied (never invent one). Stage 25 (Reinforcement Close) repeats that same single next step — one CTA, never "buy now," never a checkout.`;
}
