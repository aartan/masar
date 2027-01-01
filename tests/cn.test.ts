import { describe, expect, it } from "vitest";

import { cn } from "@/lib/utils";

describe("cn", () => {
  it("keeps text colour classes when paired with the custom type-scale tokens", () => {
    // Regression: tailwind-merge used to misclassify `text-body`/`text-2xs`
    // as text colours and drop `text-primary-foreground` from primary buttons
    // using the sm/xs size variants (rendering dark-on-green at 1.8:1).
    expect(cn("text-sm text-body text-primary-foreground")).toContain("text-primary-foreground");
    expect(cn("text-body bg-primary text-primary-foreground")).toContain("text-body");
    expect(cn("text-2xs text-muted-foreground")).toContain("text-muted-foreground");
    expect(cn("text-2xs text-primary")).toContain("text-primary");
  });

  it("still resolves ordinary conflicts", () => {
    expect(cn("text-primary text-muted-foreground")).toBe("text-muted-foreground");
    expect(cn("p-2 p-4")).toBe("p-4");
  });
});
