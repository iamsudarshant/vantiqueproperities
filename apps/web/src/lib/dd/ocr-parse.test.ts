import { describe, expect, it } from "vitest";
import { compareFields, findLabel, lab, parseMahaReraOcr, toLines, valueBelow, type OcrWord } from "./ocr-parse";
import { normalizeField } from "./normalize";

/** Lay out words left→right on a line at y, each word given as [text, x, conf?]. */
function line(y: number, ...ws: [string, number, number?][]): OcrWord[] {
  return ws.map(([text, x, conf]) => ({ text, x0: x, x1: x + text.length * 8, y0: y, y1: y + 14, conf: conf ?? 95 }));
}

const PAGE: OcrWord[] = [
  ...line(135, ["Registration", 659], ["Number", 764], [":", 835], ["P51800051190", 843], ["Date", 1022], ["of", 1064], ["Registration", 1084], [":", 1189], ["01/06/2023", 1197]),
  ...line(210, ["ject", 151], ["Status", 181], ["Basic", 439], ["Details", 487]),
  ...line(249, ["Active", 127], ["Project", 435], ["Location", 490], ["Project", 754], ["Type", 810], ["Project", 1074], ["Name", 1129]),
  ...line(280, ["Maharashtra", 435], ["Residential", 754], ["/", 838], ["Group", 847], ["Housing", 895], ["SAPPHIRE-DOTOM", 1073], ["ISLE", 1205]),
  ...line(313, ["Proposed", 435], ["-", 459, 0], ["Completion", 509], ["Date", 602], ["(Original", 648], ["Proposed", 754], ["Completion", 829], ["Date", 921], ["(Revised", 968]),
  ...line(348, ["14/10/2027", 434], ["14/02/2028", 753]),
  ...line(452, ["Final", 442], ["Plot", 481], ["bearing", 512], ["No/CTS", 575], ["Number", 634], ["/Survey", 702], ["Number", 756], ["Total", 921], ["Land", 962], ["Area", 1002], ["of", 1041], ["Approved", 1060], ["Layout", 1138]),
  ...line(488, ["6A", 442], ["PT,", 464], ["263", 488], ["PT", 516], ["25623.17", 921]),
  ...line(542, ["Land", 442], ["Area", 482], ["for", 521], ["Project", 546], ["Applied", 600], ["Permissible", 921], ["Built-up", 1010], ["Area", 1073]),
  ...line(574, ["25623.17", 441], ["129211.73", 920, 40]),
  ...line(1187, ["District", 110], ["Mumbai", 325], ["Suburban", 388]),
  ...line(1288, ["Pin", 112], ["Code", 138], ["400095", 324]),
  ...line(1458, ["Longitude", 125], [":", 202], ["Latitude", 431], [":", 492]),
  ...line(1488, ["0.000000000000000", 124], ["19.1872294", 431]),
];

describe("OCR label/value parser", () => {
  const lines = toLines(PAGE);
  it("groups words into lines and removes duplicates", () => {
    const dup = toLines([...line(10, ["Name", 160, 83]), ...line(11, ["Name", 161, 95]), ...line(11, ["X", 300])]);
    expect(dup).toHaveLength(1);
    expect(dup[0].text).toBe("Name X");
    expect(dup[0].words[0].conf).toBe(95);
  });
  it("label regex tolerates OCR junk between words", () => {
    expect(lab("Proposed Completion Date").test("Proposed - Completion > Date")).toBe(true);
  });
  it("reads values under their own column only", () => {
    const hit = findLabel(lines, lab("Project Name"))!;
    expect(valueBelow(lines, hit)?.text).toBe("SAPPHIRE-DOTOM ISLE");
    const type = findLabel(lines, lab("Project Type"))!;
    expect(valueBelow(lines, type)?.text).toBe("Residential / Group Housing");
  });
  it("maps a page into the SCHEMA shape; low-confidence and failed values stay null and unreadable", () => {
    const r = parseMahaReraOcr(PAGE, { file: "x.png", viewId: "44420", width: 1463, height: 5809, tiles: 6 });
    const p = r.payload as Record<string, Record<string, unknown>>;
    expect(p.basic).toMatchObject({ registrationNumber: "P51800051190", registrationDate: "01/06/2023", projectStatus: "Active", projectName: "SAPPHIRE-DOTOM ISLE",
      originalCompletion: "14/10/2027", revisedCompletion: "14/02/2028" });
    expect(p.land).toMatchObject({ ctsSurveyNo: "6A PT, 263 PT", approvedLayoutAreaSqm: "25623.17", projectLandAreaSqm: "25623.17", permissibleBuiltupSqm: null });
    expect(p.address).toMatchObject({ district: "Mumbai Suburban", pincode: "400095", latitude: "19.1872294" });
    const unread = p.unreadable as unknown as { field: string; reason: string; candidate: string | null }[];
    expect(unread.find((u) => u.field === "land.permissibleBuiltupSqm")).toMatchObject({ candidate: "129211.73" });
    expect(unread.find((u) => u.field === "litigation.answer")).toBeTruthy();
  });
  it("compares against a reference payload", () => {
    const r = parseMahaReraOcr(PAGE, { file: "x.png", viewId: "1", width: 1, height: 1, tiles: 1 });
    const ref = { basic: { registrationNumber: "P51800051190", projectName: "SAPPHIRE-DOTOM ISLE", projectStatus: "Lapsed" }, address: { pincode: "400095" } };
    const c = compareFields(r.payload, ref, ["basic.registrationNumber", "basic.projectName", "basic.projectStatus", "address.pincode", "address.village"], (p, v) => normalizeField(p, v).value);
    expect(c).toMatchObject({ refFields: 4, correct: 3, wrong: 1, accuracy: 75 });
  });
});
