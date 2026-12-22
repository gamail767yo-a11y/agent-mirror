// Sampling cannot prove what happened between observations. Do not bridge long
// browser/transport pauses or a navigation context reset with a guessed match.
const MAX_SAMPLE_GAP_MS = 120;

export function stabilityWindow(requiredMs: number) {
  let start: number | null = null;
  let last: number | null = null;
  let seen = false;

  function reset(): void {
    start = last = null;
  }

  return {
    reset,
    get seen(): boolean { return seen; },
    sample(matches: boolean, observedAt: number): boolean {
      if (!matches) {
        reset();
        return false;
      }
      seen = true;
      if (requiredMs === 0) return true;
      if (start === null || last === null || observedAt - last > MAX_SAMPLE_GAP_MS || observedAt < last) {
        start = observedAt;
      }
      last = observedAt;
      return observedAt - start >= requiredMs;
    },
  };
}
