import { test } from "node:test";
import assert from "node:assert/strict";
import { ago, formatRupeeInput, groupIndian, inrShort, isIsoDate, localDateTimeToIso, parseRupees } from "../src/core/format.ts";
import { apiUrl, deviceName, normalizeServerUrl, resolveMediaUrl } from "../src/core/url.ts";
import {
  canEdit, checkConfigForm, checkContactForm, checkLeadForm, configLabel, defaultRoleFor, fileKind, normalizePhone, roleFitsFile,
  seesAllLeads, whatsappHref, type ConfigForm,
} from "../src/core/domain.ts";
import { betterFix, clampAccuracy, gpsDone, GPS_WINDOW_MS } from "../src/core/geo.ts";

test("Indian digit grouping", () => {
  assert.equal(groupIndian(0), "0");
  assert.equal(groupIndian(999), "999");
  assert.equal(groupIndian(1000), "1,000");
  assert.equal(groupIndian(100000), "1,00,000");
  assert.equal(groupIndian(11000000), "1,10,00,000");
  assert.equal(groupIndian(100000000000), "1,00,00,00,00,000");
  assert.equal(formatRupeeInput("₹11000000abc"), "1,10,00,000");
  assert.equal(formatRupeeInput("0012"), "12");
  assert.equal(formatRupeeInput(""), "");
});

test("price parsing: whole rupees, 1..10^11", () => {
  assert.deepEqual(parseRupees("1,10,00,000"), { ok: true, value: 11000000 });
  assert.deepEqual(parseRupees(" ₹ 1 10 00 000 "), { ok: true, value: 11000000 });
  assert.deepEqual(parseRupees(""), { ok: true, value: null });
  assert.equal(parseRupees("1.5").ok, false);
  assert.equal(parseRupees("1 Cr").ok, false);
  assert.equal(parseRupees("0").ok, false);
  assert.equal(parseRupees("100000000001").ok, false);
  assert.deepEqual(parseRupees("100000000000"), { ok: true, value: 1e11 });
  assert.equal(inrShort(11000000), "₹1.1 Cr");
  assert.equal(inrShort(4500000), "₹45 L");
});

test("dates", () => {
  assert.equal(isIsoDate("2027-06-30"), true);
  assert.equal(isIsoDate("2027-02-30"), false);
  assert.equal(isIsoDate("30-06-2027"), false);
  assert.match(localDateTimeToIso("2026-12-20T10:30") ?? "", /^2026-12-2\dT\d\d:\d\d:00Z$/);
  assert.equal(localDateTimeToIso("garbage"), null);
  assert.equal(ago(1000, 1000 + 10 * 60_000), "10 min ago");
  assert.equal(ago(null, 5), "never");
});

test("server URL validation", () => {
  assert.deepEqual(normalizeServerUrl(" https://App.Example.com/ "), { ok: true, url: "https://app.example.com", insecure: false });
  assert.deepEqual(normalizeServerUrl("http://192.168.1.20:3000//"), { ok: true, url: "http://192.168.1.20:3000", insecure: true });
  assert.equal(normalizeServerUrl("app.example.com").ok, false);
  assert.equal(normalizeServerUrl("ftp://x.com").ok, false);
  assert.equal(normalizeServerUrl("https://x.com/api").ok, false);
  assert.equal(normalizeServerUrl("https://x.com?a=1").ok, false);
  assert.equal(normalizeServerUrl("https://u:p@x.com").ok, false);
  assert.equal(normalizeServerUrl("https://x.com:99999").ok, false);
  assert.equal(normalizeServerUrl("https://bad_host.com").ok, false);
  assert.equal(normalizeServerUrl("").ok, false);
  assert.equal(apiUrl("https://a.b", "/api/offline/ping"), "https://a.b/api/offline/ping");
});

test("media URLs", () => {
  assert.equal(resolveMediaUrl("/uploads/a/b.jpg", "https://s.com"), "https://s.com/uploads/a/b.jpg");
  assert.equal(resolveMediaUrl("/uploads/a/b.jpg", null), null);
  assert.equal(resolveMediaUrl("media/x.webp", "https://s.com"), "media/x.webp");
  assert.equal(resolveMediaUrl("javascript:alert(1)", "https://s.com"), null);
  assert.equal(resolveMediaUrl(null, "https://s.com"), null);
});

test("device name", () => {
  assert.equal(deviceName("Mozilla/5.0 (Linux; Android 14; SM-X210 Build/UP1A; wv) AppleWebKit"), "Android · SM-X210");
  assert.equal(deviceName("Mozilla/5.0 (Linux; Android 10; K) AppleWebKit"), "Android device");
  assert.equal(deviceName("Mozilla/5.0 (iPad; CPU OS 17_0)"), "iPad");
});

const cf = (o: Partial<ConfigForm>): ConfigForm => ({
  configType: "standard", unitType: "2BHK", convertedFrom: "", jodiUnits: [], customLabel: "", carpetMin: "", carpetMax: "",
  askingPrice: "", sellablePrice: "", unitsAvailable: "", notes: "", ...o,
});

test("configuration form", () => {
  const ok = checkConfigForm(cf({ carpetMin: "650", carpetMax: "700", askingPrice: "1,80,00,000", sellablePrice: "17200000", unitsAvailable: "4" }));
  assert.ok(ok.ok);
  if (ok.ok) assert.deepEqual(ok.value, { configType: "standard", unitType: "2BHK", convertedFrom: null, jodiUnits: [], customLabel: null, carpetMin: 650, carpetMax: 700, askingPrice: 18000000, sellablePrice: 17200000, unitsAvailable: 4, notes: null });
  assert.equal(checkConfigForm(cf({ sellablePrice: "100" })).ok, false, "sellable needs asking");
  assert.equal(checkConfigForm(cf({ carpetMin: "700", carpetMax: "600" })).ok, false);
  assert.equal(checkConfigForm(cf({ configType: "jodi", jodiUnits: ["1BHK"] })).ok, false);
  const jodi = checkConfigForm(cf({ configType: "jodi", jodiUnits: ["2BHK", "1BHK"] }));
  assert.ok(jodi.ok && jodi.value.unitType === null && jodi.value.jodiUnits.join() === "1BHK,2BHK");
  assert.equal(checkConfigForm(cf({ configType: "jodi", jodiUnits: ["1BHK", "2BHK", "3BHK", "1RK"] })).ok, false);
  assert.equal(checkConfigForm(cf({ configType: "converted", unitType: "2BHK", convertedFrom: "2BHK" })).ok, false);
  assert.equal(checkConfigForm(cf({ configType: "converted", unitType: "SHOP" })).ok, false);
  const conv = checkConfigForm(cf({ configType: "converted", unitType: "2BHK", convertedFrom: "1.5BHK" }));
  assert.ok(conv.ok && configLabel(conv.value) === "2 BHK (converted from 1.5 BHK)");
  const custom = checkConfigForm(cf({ unitType: "CUSTOM", customLabel: "Duplex 4 BHK" }));
  assert.ok(custom.ok && custom.value.customLabel === "Duplex 4 BHK" && custom.value.unitType === null);
  assert.equal(checkConfigForm(cf({ unitType: "CUSTOM", customLabel: "<b>" })).ok, false);
  assert.equal(configLabel({ configType: "jodi", unitType: null, convertedFrom: null, jodiUnits: ["2BHK", "1BHK"], customLabel: null }), "Jodi: 1 BHK + 2 BHK");
});

test("contacts and phones", () => {
  assert.equal(normalizePhone("98765 43210"), "+919876543210");
  assert.equal(normalizePhone("+91-98765-43210"), "+919876543210");
  assert.equal(normalizePhone("12345"), null);
  const base = { role: "sales_manager", name: "Asha", designation: "", phone: "", altPhone: "", email: "", notes: "", isPrimary: false };
  assert.equal(checkContactForm(base).ok, false, "phone or email required");
  assert.ok(checkContactForm({ ...base, email: "A@B.com" }).ok);
  const c = checkContactForm({ ...base, phone: "9876543210", isPrimary: "on" });
  assert.ok(c.ok && c.value.phone === "+919876543210" && c.value.isPrimary === true);
  assert.equal(checkContactForm({ ...base, role: "boss", phone: "9876543210" }).ok, false);
  assert.equal(checkContactForm({ ...base, phone: "123" }).ok, false);
  assert.equal(whatsappHref("+919876543210"), "https://wa.me/919876543210");
});

test("leads", () => {
  const f = { name: "Ravi Kumar", phone: "98765 43210", email: "", projectId: "", budgetBand: "", enquiryType: "", notes: "" };
  const ok = checkLeadForm(f);
  assert.ok(ok.ok && ok.value.enquiryType === "site_visit" && ok.value.projectId === null && ok.value.phone === "+919876543210");
  assert.equal(checkLeadForm({ ...f, phone: "1" }).ok, false);
  assert.equal(checkLeadForm({ ...f, budgetBand: "lots" }).ok, false);
  assert.equal(checkLeadForm({ ...f, projectId: "12" }).ok && true, true);
});

test("roles and files", () => {
  assert.ok(canEdit("agent") && canEdit("editor") && canEdit("admin"));
  assert.equal(canEdit("buyer"), false);
  assert.equal(canEdit(null), false);
  assert.ok(seesAllLeads("editor") && !seesAllLeads("agent"));
  assert.equal(fileKind("image/jpeg", "a.jpg"), "image");
  assert.equal(fileKind("", "plan.PDF"), "pdf");
  assert.equal(fileKind("video/mp4", "x"), "video");
  assert.equal(fileKind("text/plain", "a.txt"), null);
  assert.equal(defaultRoleFor("pdf"), "brochure");
  assert.ok(roleFitsFile("floor_plan", "image") && roleFitsFile("gallery", "image"));
  assert.ok(!roleFitsFile("gallery", "pdf") && !roleFitsFile("brochure", "video") && roleFitsFile("walkthrough", "video"));
});

test("GPS best fix", () => {
  let best = betterFix(null, { lat: 19, lng: 72.9, accuracy: 40, at: 1 });
  best = betterFix(best, { lat: 19.1, lng: 72.9, accuracy: 60, at: 2 });
  assert.equal(best?.accuracy, 40);
  best = betterFix(best, { lat: 19.2, lng: 72.9, accuracy: NaN, at: 3 });
  assert.equal(best?.accuracy, 40);
  assert.equal(gpsDone(best, 0, 1000), false);
  assert.equal(gpsDone(best, 0, GPS_WINDOW_MS), true);
  assert.equal(gpsDone({ lat: 1, lng: 1, accuracy: 12, at: 0 }, 0, 10), true);
  assert.equal(clampAccuracy(0.4), 1);
  assert.equal(clampAccuracy(9000), 5000);
});
