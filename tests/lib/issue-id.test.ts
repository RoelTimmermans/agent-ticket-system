import { describe, expect, it } from "vitest";
import { formatIssueId, parseIssueId } from "@/lib/issue-id";

describe("formatIssueId", () => {
  it("schrijft het nummer als TKT-<n>", () => {
    expect(formatIssueId(512)).toBe("TKT-512");
    expect(formatIssueId(1)).toBe("TKT-1");
  });

  it.each([0, -3, 1.5, Number.NaN, Number.MAX_SAFE_INTEGER + 1])(
    "weigert %s",
    (n) => {
      expect(() => formatIssueId(n)).toThrow(RangeError);
    },
  );
});

describe("parseIssueId", () => {
  it("leest een canonieke id", () => {
    expect(parseIssueId("TKT-512")).toBe(512);
  });

  it("leest de kleine letters van branchnamen en negeert omringende spaties", () => {
    expect(parseIssueId("tkt-512")).toBe(512);
    expect(parseIssueId("  TKT-7 ")).toBe(7);
  });

  it.each(["", "TKT", "TKT-", "TKT-0", "TKT--3", "TKT-1.5", "ABC-12", "TKT-12x", "12"])(
    "geeft null voor %j",
    (input) => {
      expect(parseIssueId(input)).toBeNull();
    },
  );

  it("geeft null voor een nummer buiten het veilige bereik", () => {
    expect(parseIssueId("TKT-99999999999999999999")).toBeNull();
  });

  it("is de inverse van formatIssueId", () => {
    for (const n of [1, 9, 100, 512, 2026]) {
      expect(parseIssueId(formatIssueId(n))).toBe(n);
    }
  });
});
