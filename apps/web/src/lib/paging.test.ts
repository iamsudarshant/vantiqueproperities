import { describe, expect, it } from "vitest";
import { MAX_PAGE, pageParam } from "./paging";

describe("pageParam", () => {
  it.each([
    [undefined, 1], ["", 1], ["abc", 1], ["-3", 1], ["0", 1], ["1", 1], ["7", 7], ["1.9", 1], ["2.5", 2], ["1e20", MAX_PAGE], ["Infinity", 1],
    ["99999999999", MAX_PAGE], [["3", "4"], 3], [{}, 1],
  ])("%j → %d", (raw, want) => expect(pageParam(raw)).toBe(want));
});
