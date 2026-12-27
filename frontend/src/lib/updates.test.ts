import { describe, expect, it } from "vitest";
import type { UpdateStatus } from "./types";
import { updateText } from "./updates";

const status = (patch: Partial<UpdateStatus> = {}): UpdateStatus => ({
  enabled: true, current: "0.1.0", latest: "0.1.0", update_available: false, url: null, checked_at: new Date().toISOString(), error: null, ...patch,
});

describe("update check", () => {
  it("says that nothing is sent while it is off", () => {
    expect(updateText(undefined)).toBe("Checking");
    expect(updateText(status({ enabled: false, latest: null, checked_at: null }))).toMatch(/No request is sent/);
  });

  it("never calls a failed check up to date", () => {
    for (const error of ["not_published", "rate_limited", "unreachable", "unreadable"] as const) {
      expect(updateText(status({ latest: null, error }))).not.toMatch(/latest version/);
    }
    expect(updateText(status())).toMatch(/You have the latest version/);
  });

  it("keeps announcing a known version when a later check fails", () => {
    const text = updateText(status({ latest: "0.2.0", update_available: true, error: "unreachable" }));
    expect(text).toMatch(/0\.2\.0 is available/);
    expect(text).toMatch(/could not be reached/);
  });
});
