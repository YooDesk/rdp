export function jitterDelay(delay) {
  return Math.max(1, Math.floor(delay * (0.8 + Math.random() * 0.2)));
}

export class DrainPoller {
  #timer;
  #delay = 4;

  constructor(poll) {
    this.poll = poll;
  }

  wait() {
    if (this.#timer !== undefined) return;
    const delay = jitterDelay(this.#delay);
    this.#delay = Math.min(32, this.#delay * 2);
    this.#timer = setTimeout(() => {
      this.#timer = undefined;
      this.poll();
    }, delay);
  }

  reset() {
    clearTimeout(this.#timer);
    this.#timer = undefined;
    this.#delay = 4;
  }
}
