import { describe, expect, it } from "vitest";

import { alignEpsBasis } from "./eps-basis";

describe("alignEpsBasis", () => {
  it("scales adjusted forward EPS by the GAAP/adjusted TTM ratio", () => {
    const r = alignEpsBasis({ gaapTtmEps: 3, adjustedTtmEps: 4, forwardEps: 5 });
    expect(r.basis).toBe("aligned");
    expect(r.ratio).toBeCloseTo(0.75);
    expect(r.eps).toBeCloseTo(3.75);
  });

  it("clamps the ratio to [0.5, 1.0]", () => {
    expect(alignEpsBasis({ gaapTtmEps: 1, adjustedTtmEps: 10, forwardEps: 4 })).toEqual({ eps: 2, basis: "aligned", ratio: 0.5 });
    expect(alignEpsBasis({ gaapTtmEps: 5, adjustedTtmEps: 4, forwardEps: 4 })).toEqual({ eps: 4, basis: "aligned", ratio: 1 });
  });

  it("falls back to the adjusted forward EPS when either TTM is missing or non-positive", () => {
    expect(alignEpsBasis({ gaapTtmEps: null, adjustedTtmEps: 4, forwardEps: 5 })).toEqual({ eps: 5, basis: "adjusted", ratio: null });
    expect(alignEpsBasis({ gaapTtmEps: -1, adjustedTtmEps: 4, forwardEps: 5 })).toEqual({ eps: 5, basis: "adjusted", ratio: null });
    expect(alignEpsBasis({ gaapTtmEps: 3, adjustedTtmEps: 0, forwardEps: 5 })).toEqual({ eps: 5, basis: "adjusted", ratio: null });
  });
});
