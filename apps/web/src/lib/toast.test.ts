import { describe, expect, it } from "vitest";
import { dismissToast, subscribeToasts, toast, type ToastItem } from "./toast";

describe("toast store", () => {
  it("adds, de-duplicates, caps at four and dismisses", () => {
    let items: ToastItem[] = [];
    const off = subscribeToasts((i) => (items = i));
    toast.success("Saved", 0);
    toast.success("Saved", 0);
    expect(items.map((t) => t.message)).toEqual(["Saved"]);
    for (const m of ["a", "b", "c", "d"]) toast.info(m, 0);
    expect(items).toHaveLength(4);
    expect(items[0].message).toBe("a");
    dismissToast(items[0].id);
    expect(items.map((t) => t.message)).toEqual(["b", "c", "d"]);
    expect(toast.error("x", 0)).toBeGreaterThan(0);
    expect(items.at(-1)?.kind).toBe("error");
    off();
  });
});
