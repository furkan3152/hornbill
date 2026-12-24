/** The scenes, ready-made. art/ says how they were drawn. */
import type { See } from "./fit.ts";
import type { Clip } from "./player.ts";

const files = import.meta.glob<string>("./clips/*.{mp4,webm,webp}", { eager: true, query: "?url", import: "default" });
const cut = (name: string, form: "wide" | "phone") => {
  const at = (end: string) => files[`./clips/${name}-${form}${end}`]!;
  return { mp4: at(".mp4"), webm: at(".webm"), first: at(".webp"), still: at("-tells.webp") };
};
const clip = (name: string, see: See): Clip => ({ wide: cut(name, "wide"), phone: cut(name, "phone"), see });

/** For a clip that ends before its picture that tells the most. */
const early = (c: Clip["wide"]) => ({ ...c, still: c.first });

/** The steep street: the stall at the left, you beside it, and your house at its end. */
const STREET: See = { from: 80, to: 400, y: 0.6 };
const later = clip("later", STREET);
export const CLIPS = {
  /** You pay, and the seller walks your footprints back to your house. */
  usual: clip("usual", STREET),
  /** The same, but the footprints come out of a crowd in which everybody wears the same coat. */
  covered: clip("covered", STREET),
  /** Years later a light can read the name tag in every collar. In yours there is none. */
  later,
  /** Its first seconds: days go by. */
  days: { ...later, wide: early(later.wide), phone: early(later.phone), until: 2.9 },
  /** It snows, people pass, and nothing happens. */
  idle: clip("idle", STREET),
} satisfies Record<string, Clip>;
export type SceneName = keyof typeof CLIPS;
