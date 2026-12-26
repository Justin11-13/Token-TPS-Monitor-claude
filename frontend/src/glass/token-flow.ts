/** Rails across the stream. Odd, so one runs through the middle. */
export const RAILS = 15;
/** After a pause or a slow frame the stream continues; it never catches up in one jump. */
const LONGEST_STEP = 0.05;

export interface Mark {
  /** Distance travelled since the mark left the source, in px. */
  at: number;
  /** Rail from -1 (top) to 1 (bottom). */
  rail: number;
  length: number;
  /** 0 (faint) to 1 (strong). */
  shade: number;
}

/**
 * Marks leaving a source at a given rate: one mark is one token. Their travel speed never changes, so a faster model
 * is a denser stream and marks can be counted at any point of it.
 */
export class TokenFlow {
  marks: Mark[] = [];
  private due = 0;
  private seed: number;

  constructor(seed = 1) {
    this.seed = seed;
  }

  /** `rate` in tokens per second; null means unknown and sends nothing. `reach` is where marks leave the view. */
  step(seconds: number, rate: number | null, travel: number, reach: number) {
    const dt = Math.min(LONGEST_STEP, Math.max(0, seconds));
    for (const mark of this.marks) mark.at += travel * pace(mark.rail) * dt;
    this.marks = this.marks.filter((mark) => mark.at - mark.length < reach);
    if (!rate) {
      this.due = 0;
      return;
    }
    this.due += rate * dt;
    while (this.due >= 1) {
      this.due -= 1;
      const rail = Math.round(this.random() * (RAILS - 1)) / ((RAILS - 1) / 2) - 1;
      this.marks.push({ at: this.random() * travel * dt, rail, length: 7 + this.random() * 13, shade: this.random() });
    }
  }

  private random() {
    this.seed = (this.seed * 48271) % 2147483647;
    return this.seed / 2147483647;
  }
}

/** Like water in a pipe, the middle runs a little faster than the edges. */
const pace = (rail: number) => 1.1 - 0.22 * rail * rail;
