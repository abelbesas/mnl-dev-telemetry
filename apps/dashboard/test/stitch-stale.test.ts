import { describe, expect, it } from "vitest";
import { isStitchStale } from "@/lib/stitch-run";

const t = (iso: string) => new Date(iso);

describe("isStitchStale", () => {
  it("is stale when the user was never stitched", () => {
    expect(isStitchStale({ stitchedAt: null, sessionsDirtyAt: null })).toBe(true);
  });

  it("is current when stitched and nothing changed since", () => {
    expect(
      isStitchStale({ stitchedAt: t("2026-01-02T00:00:00Z"), sessionsDirtyAt: null }),
    ).toBe(false);
  });

  it("is current when the last change predates the stitch", () => {
    expect(
      isStitchStale({
        stitchedAt: t("2026-01-02T00:00:00Z"),
        sessionsDirtyAt: t("2026-01-01T00:00:00Z"),
      }),
    ).toBe(false);
  });

  it("is stale when events landed after the stitch began", () => {
    expect(
      isStitchStale({
        stitchedAt: t("2026-01-02T00:00:00Z"),
        sessionsDirtyAt: t("2026-01-02T00:00:01Z"),
      }),
    ).toBe(true);
  });
});
