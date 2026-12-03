import { expect, it, vi } from "vite-plus/test";
import { createKeyboardScrollEndReporter } from "./keyboard-scroll-end";

it("keeps scroll-arrow visibility stable through keyboard viewport oscillation and reads the settled end state", () => {
  vi.useFakeTimers();
  let atEnd = true;
  const report = vi.fn();
  const reporter = createKeyboardScrollEndReporter(report);
  try {
    reporter.update(atEnd);
    reporter.begin(250);
    for (const next of [false, true, false, true, false]) {
      atEnd = next;
      reporter.update(atEnd);
      vi.advanceTimersByTime(30);
    }
    expect(report.mock.calls).toEqual([[true]]);
    reporter.end();
    vi.advanceTimersByTime(239);
    expect(report).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(1);
    expect(report.mock.calls).toEqual([[true], [false]]);
    atEnd = true;
    reporter.update(atEnd);
    expect(report).toHaveBeenLastCalledWith(true);
    reporter.begin(200);
    reporter.dispose();
    vi.advanceTimersByTime(1000);
    expect(report).toHaveBeenCalledTimes(3);
  } finally {
    reporter.dispose();
    vi.useRealTimers();
  }
});

it("settles even when iOS omits the final keyboard notification", () => {
  vi.useFakeTimers();
  const report = vi.fn();
  const reporter = createKeyboardScrollEndReporter(report);
  try {
    reporter.begin(250);
    reporter.update(false);
    vi.advanceTimersByTime(490);
    expect(report).toHaveBeenCalledWith(false);
  } finally {
    reporter.dispose();
    vi.useRealTimers();
  }
});
