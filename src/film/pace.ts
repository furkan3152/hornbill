/** Watches whether the pictures arrive in time. */
export class Pace {
  private seen = 0;
  private lost = 0;
  private bad = 0;
  private good = 0;
  private patience: number;

  /** patience: how many stretches of three seconds have to go well before more is tried. */
  constructor(patience = 10) {
    this.patience = patience;
  }

  /** step: how many pictures on from the last one. Two poor stretches in a row mean that this computer is too slow for it. */
  saw(step: number): "slow" | "fine" | null {
    this.seen += 1;
    // Whatever is longer was a pause: another tab, a closed lid.
    if (step > 1 && step < 16) this.lost += step - 1;
    if (this.seen + this.lost < 45) return null;
    const share = this.lost / 45;
    this.seen = this.lost = 0;
    this.bad = share > 1 / 3 ? this.bad + 1 : 0;
    this.good = share < 1 / 20 ? this.good + 1 : 0;
    return this.bad >= 2 ? "slow" : this.good >= this.patience ? "fine" : null;
  }
}
