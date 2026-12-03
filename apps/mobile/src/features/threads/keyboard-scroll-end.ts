// @effect-diagnostics globalTimers:off - settles native keyboard layout before reporting list end state.
// The composer's height estimate settles 220ms after its last layout.
const SETTLE_MS = 240;

export function createKeyboardScrollEndReporter(report: (atEnd: boolean) => void) {
  let transitioning = false;
  let latest: boolean | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const cancel = () => {
    if (timer !== undefined) clearTimeout(timer);
    timer = undefined;
  };
  const update = (atEnd: boolean | undefined) => {
    latest = atEnd;
    if (transitioning) return;
    if (atEnd !== undefined) report(atEnd);
  };
  const settle = (delay: number) => {
    cancel();
    transitioning = true;
    timer = setTimeout(() => {
      timer = undefined;
      transitioning = false;
      update(latest);
    }, delay);
  };
  return {
    update,
    begin: (durationMs: number) => settle(Math.max(0, durationMs) + SETTLE_MS),
    end: () => settle(SETTLE_MS),
    dispose: () => {
      cancel();
      transitioning = false;
    },
  };
}
