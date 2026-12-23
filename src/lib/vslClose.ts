// How Agent Vicky's VSL ends — a per-generation choice, not a project fact, since a member may
// want a priced VSL for one funnel and a book-a-call VSL for another. Client-safe: the VSL agent
// page reads the options, the prompt builder (lib/ai/generators/vslScript.ts) reads the value.
//
// High-ticket offers usually don't reveal price in the video: the video's whole job is to sell
// the call (or the application), and the investment is discussed once the prospect is qualified.

export const VSL_CLOSE_STYLES = [
  {
    value: "price",
    label: "Reveal the price (direct sale)",
    hint: "Best for lower-ticket offers bought straight from the video. Builds the value stack, then reveals your price against the total.",
  },
  {
    value: "book_call",
    label: "Book a call — don't reveal the price",
    hint: "Best for high-ticket offers. Shows the full value stack and total, never the price, and sells the call as the next step to see if they qualify.",
  },
  {
    value: "application",
    label: "Apply to work with us — don't reveal the price",
    hint: "Best for selective, high-ticket programs. Same as book a call, but the next step is a short application your team reviews first.",
  },
] as const;

export type VslCloseStyle = (typeof VSL_CLOSE_STYLES)[number]["value"];

export function isVslCloseStyle(value: unknown): value is VslCloseStyle {
  return VSL_CLOSE_STYLES.some((s) => s.value === value);
}

// A project whose Discovery funnel type is "Book a call" starts on the no-price close; every
// other project starts on the priced one. The member can switch either way before generating.
export function defaultVslCloseStyle(funnelType: string | null | undefined): VslCloseStyle {
  return funnelType === "book_call" ? "book_call" : "price";
}

export function vslCloseStyleLabel(value: VslCloseStyle): string {
  return VSL_CLOSE_STYLES.find((s) => s.value === value)?.label ?? value;
}
