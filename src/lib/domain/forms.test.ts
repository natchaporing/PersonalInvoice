import { describe, expect, it } from "vitest";
import { optTaxId, optText } from "./forms";

describe("optional form fields", () => {
  // A disabled <select> is left out of the form data entirely.
  it("treat a missing field like an empty one", () => {
    expect(optText(10).parse(undefined)).toBeNull();
    expect(optText(10).parse("  ")).toBeNull();
    expect(optText(10).parse(" ab ")).toBe("ab");
    expect(optTaxId.parse(undefined)).toBeNull();
  });
});
