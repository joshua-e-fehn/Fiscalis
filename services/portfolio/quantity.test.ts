import { describe, expect, it } from "vitest";
import { quantityText } from "./quantity";

describe("quantityText", () => {
  it("formats long positions by size", () => {
    expect(quantityText(1)).toBe("1");
    expect(quantityText(12.345)).toBe("12.35");
    expect(quantityText(0.0045)).toBe("0.004500");
    expect(quantityText(0.0000001)).toBe("1.00e-7");
    expect(quantityText(2500)).toBe("2.50K");
    expect(quantityText(3_400_000)).toBe("3.40M");
  });

  it("formats a short position by its magnitude, with a minus (ENG-404)", () => {
    expect(quantityText(-1)).toBe("-1");
    expect(quantityText(-2.5)).toBe("-2.50");
    expect(quantityText(-0.5)).toBe("-0.500000");
    expect(quantityText(-2500)).toBe("-2.50K");
    expect(quantityText(-3_400_000)).toBe("-3.40M");
    expect(quantityText(-0.0000001)).toBe("-1.00e-7");
  });
});
