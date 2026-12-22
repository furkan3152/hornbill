import { useState } from "react";
import { parseEther } from "viem";
import { ASSETS } from "../core/config.ts";
import { type Due, type Every, MAX_BUYS, MIN_BUYS, PLAN_SIZES, PLAN_WORDS as W, type PlanSpec, type Shape, type Wish, describe, end, linkWords, mostBuys, newPlan, pause, progress, readWish, resume, riskWords } from "../core/plan.ts";
import { type Offer, assertClock, partsFor } from "../core/spend.ts";
import { now } from "../moves.ts";
import { chain } from "../wallet.ts";
import { worth } from "./Account.tsx";
import { type Built, crowdFor, priceFor } from "./Nest.tsx";
import { FLYING, OfferReview } from "./Order.tsx";
import { Choices, Review, amount, useStep } from "./bits.tsx";

export function Plan(p: Built) {
  const { store, kept, planDue, reread, busy, run } = p;
  if (kept.planLost)
    return (
      <div className="stack">
        <p>{describe({ kind: "unreadable" }, { plan: null, now: now(), usdt: null }).line}</p>
        <p>Before you remove it, look at your nest: a flight that was in the air may still land.</p>
        <button className="plain" disabled={busy} onClick={() => void run("Removing the plan", async () => { store.dropUnreadablePlan(); reread(); })}>Remove this plan</button>
      </div>
    );
  if (!p.pool.relayer) return <p>This account was opened only to take money home. Reload the page and open it the normal way to use a plan.</p>;
  if (kept.plan && planDue && planDue.kind !== "done" && planDue.kind !== "ended") return <Running {...p} due={planDue} />;
  return <NewPlan {...p} last={kept.plan && planDue ? describe(planDue, { plan: kept.plan, now: now(), usdt: null }).line : null} />;
}

function Running(p: Built & { due: Due }) {
  const { held, store, reread, busy, run, due, nest } = p;
  const plan = p.kept.plan!;
  const [offer, setOffer] = useState<Offer | null>(null);
  const [ending, setEnding] = useState(false);
  const usdt = worth(parseEther(String(plan.spec.size)), held.rate);
  const { line, button } = describe(due, { plan, now: now(), usdt });
  const steps = progress(plan);
  const keep = (next: typeof plan) => void run("Saving", async () => { store.plan.save(next); setEnding(false); reread(); });
  if (offer && due.kind === "ready") return <OfferReview {...p} offer={offer} onOffer={setOffer} flight={due} note={flightWords(crowdFor(p, [{ time: now(), shares: offer.shares, parts: offer.inputs.length }]), offer.inputs.length)} />;
  if (plan.nest.toLowerCase() !== nest.nest.toLowerCase()) return <p>This plan flies to another nest, {plan.nest}. Go to that nest to continue it.</p>;
  const press = () =>
    due.kind === "ready" ? void run(FLYING.quote, async () => setOffer(await priceFor(p, due.asset, due.shares))) : due.kind === "paused" ? keep(resume(plan, now())) : due.kind === "closed" ? void run("Looking at the market", p.refresh) : undefined;
  return (
    <div className="stack">
      <p><strong>{W.shapes[plan.spec.shape]}</strong>, {W.every[plan.spec.every].toLowerCase()}, {amount(usdt)} USDT each time. {steps.landed} of {steps.total} landed.</p>
      <Review rows={steps.assets.map((a) => [ASSETS[a.asset].name, `${a.landed} of ${a.planned}`])} />
      <p className="notice">{line}</p>
      {button && <button className="go" disabled={busy} onClick={press}>{button}</button>}
      <p className="hint">{W.press} {W.device}</p>
      {ending ? (
        <div className="pair">
          <button className="plain" disabled={busy} onClick={() => keep(end(plan))}>End it for good</button>
          <button className="plain" disabled={busy} onClick={() => setEnding(false)}>Keep it</button>
        </div>
      ) : (
        <div className="pair">
          {due.kind !== "paused" && <button className="plain" disabled={busy} onClick={() => keep(pause(plan))}>Pause</button>}
          <button className="plain" disabled={busy} onClick={() => setEnding(true)}>End the plan</button>
        </div>
      )}
    </div>
  );
}
const TWO = " This spends two deposits at once, and everyone can see that.";
const flightWords = (crowd: number | null, parts: number) => (crowd === null ? "The pool’s public record could not be read, so the crowd was not checked." : `At most ${crowd} other ${crowd === 1 ? "wallet" : "wallets"} could have made all the buys in this nest, this one included.`) + (parts > 1 ? TWO : "");

const SHAPES: Shape[] = ["careful", "balanced", "aggressive"];
const EVERY: Every[] = ["day", "week", "month"];

function NewPlan(p: Built & { last: string | null }) {
  const { held, nest, store, reread, busy, run, last } = p;
  const notes = held.notes.ready.map((n) => n.shares);
  const [spec, setSpec] = useState<PlanSpec>({ shape: "balanced", size: 50, every: "week", buys: 4, dip: false });
  const [wish, setWish] = useState("");
  const [heard, setHeard] = useState<Wish["heard"] | null>(null);
  const [step, setStep] = useState<"mix" | "pace" | "check">("mix");
  useStep(step);
  const set = (s: Partial<PlanSpec>) => setSpec((o) => { const n = { ...o, ...s }; return { ...n, dip: n.dip && n.shape !== "careful" }; });
  const most = mostBuys(notes, spec.size);
  const usdt = worth(parseEther(String(spec.size)), held.rate);
  const hear = () => {
    const w = readWish(wish);
    setHeard(w.heard);
    set(w.spec);
  };
  if (step === "check") {
    const parts = partsFor(held.notes.ready, parseEther(String(spec.size)));
    const crowd = crowdFor(p, Array.from({ length: spec.buys }, (_, i) => ({ time: now(), shares: parseEther(String(spec.size)), ...(i === 0 && { parts }) })));
    return (
      <div className="stack">
        <Review rows={[["Mix", `${W.shapes[spec.shape]}: ${W.mix[spec.shape]}`], ["Flights", `${spec.buys}, ${W.every[spec.every].toLowerCase()}`], ["Each one", `${amount(usdt)} USDT, ${amount(usdt * BigInt(spec.buys))} in all`], ...(spec.dip ? [["Falls of 10%", "bring the next one forward"] as [string, string]] : [])]} />
        {spec.shape === "careful" ? <p>{W.careful}</p> : <p className="notice">{riskWords(null)}</p>}
        <p>{crowd === null ? "The pool’s public record could not be read, so the crowd was not checked." : linkWords(crowd)}{parts > 1 && TWO}</p>
        <p>{W.press} {W.stays}</p>
        <div className="pair">
          <button className="plain" disabled={busy} onClick={() => setStep("pace")}>Back</button>
          <button className="go" disabled={busy} onClick={() => void run("Saving", async () => { await assertClock(chain); store.plan.save(newPlan(spec, nest.nest, notes, now(), p.kept.plan)); reread(); })}>{W.save}</button>
        </div>
        <p className="hint">{W.footer} {W.device}</p>
      </div>
    );
  }
  if (step === "pace")
    return (
      <div className="stack">
        <Choices legend={W.sizeLabel} name="size" options={PLAN_SIZES.map((s) => ({ value: s, label: `${amount(worth(parseEther(String(s)), held.rate))} USDT` }))} value={spec.size} onChange={(size) => set({ size })} />
        <Choices legend={W.everyLabel} name="every" options={EVERY.map((e) => ({ value: e, label: W.every[e] }))} value={spec.every} onChange={(every) => set({ every })} />
        <div className="stepper">
          <strong>{W.buysLabel}</strong>
          <button className="plain" aria-label="One fewer" disabled={spec.buys <= MIN_BUYS} onClick={() => set({ buys: spec.buys - 1 })}>−</button>
          <output aria-live="polite">{spec.buys}</output>
          <button className="plain" aria-label="One more" disabled={spec.buys >= MAX_BUYS} onClick={() => set({ buys: spec.buys + 1 })}>+</button>
        </div>
        {spec.shape !== "careful" && (
          <label className="agree">
            <input type="checkbox" checked={spec.dip} onChange={(e) => set({ dip: e.target.checked })} />
            <span>{W.dip}<small className="hint">{W.dipHint}</small></span>
          </label>
        )}
        {spec.buys > most && <p className="hint">{most < MIN_BUYS ? `A plan needs cleared money in the mist for at least ${MIN_BUYS + 1} flights of this size, because one always stays there.` : `Your cleared money pays for ${most} flights of this size. One more always stays in the mist.`}</p>}
        <div className="pair">
          <button className="plain" onClick={() => setStep("mix")}>Back</button>
          <button className="go" disabled={spec.buys > most} onClick={() => setStep("check")}>Check the plan</button>
        </div>
      </div>
    );
  return (
    <div className="stack">
      {last && <p className="notice">{last}</p>}
      <form className="wish" onSubmit={(e) => { e.preventDefault(); hear(); }}>
        <label>{W.wish}
          <input value={wish} onChange={(e) => setWish(e.target.value)} placeholder={W.wishExample} autoComplete="off" maxLength={400} />
        </label>
        <button className="plain" disabled={!wish.trim()}>Read it</button>
      </form>
      <p className="hint" role="status">{heard === null ? W.wishHint : heard.length === 0 ? W.wishUnread : `Understood: ${heard.join("; ")}. Check it on the next pages.`}</p>
      <Choices legend={W.mixLabel} name="shape" options={SHAPES.map((s) => ({ value: s, label: W.shapes[s], note: W.mix[s] }))} value={spec.shape} onChange={(shape) => set({ shape })} />
      <button className="go" onClick={() => setStep("pace")}>Next: how much, how often</button>
    </div>
  );
}
