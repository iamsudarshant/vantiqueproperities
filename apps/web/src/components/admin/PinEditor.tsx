"use client";

import { useRouter } from "next/navigation";
import { useEffect, useId, useRef, useState, useTransition, type FormEvent } from "react";
import { MapView, type MapHandle, type PinBadge } from "@/components/MapView";
import { Field, FormMessage, hintId } from "@/components/admin/Field";
import { Check, Crosshair, FloppyDisk, MagnifyingGlass, MapPin, NavigationArrow, Trash, X } from "@/components/icons";
import { btn, inputCls, sectionLabelCls } from "@/components/ui";
import { clearLocationAction, setManualLocationAction } from "@/app/admin/locations/actions";
import { parseCoordinates, type LatLng } from "@/lib/coords";

type Msg = { ok?: boolean; message?: string };
type Place = { label: string; lat: number; lng: number; type: string; osm: string | null };

const round6 = (n: number) => Math.round(n * 1e6) / 1e6;
const MMR = { lat: [18.0, 20.5], lng: [72.0, 74.0] };
const inMmr = (p: LatLng) => p.lat >= MMR.lat[0] && p.lat <= MMR.lat[1] && p.lng >= MMR.lng[0] && p.lng <= MMR.lng[1];

/**
 * Admin pin tool (owner request 2026-11-18). Click or tap the map, drag the pin, type or paste coordinates
 * (also "19.18, 72.83" or a Google Maps / OpenStreetMap link), or search an address (Nominatim). Every route only
 * places a draft pin; nothing is saved until the editor confirms. Saving uses setManualLocationAction (verified, audited).
 * Neighbouring projects are shown faded for context: clicking one opens its card and never moves the pin.
 */
export function PinEditor({
  projectId, projectName, saved: savedProp, status, badge, reraAddress, reraFiled, defaultEvidence, candidate, mapClassName = "h-80 md:h-96", stacked = false,
}: {
  projectId: number;
  projectName: string;
  saved: LatLng | null;
  status: string;
  badge: PinBadge;
  /** Tidied one-line MahaRERA address (reference). */
  reraAddress: string | null;
  /** The MahaRERA address as filed (street, locality, village, taluka, pincode). */
  reraFiled: string | null;
  /** e.g. "Pinned on map by Asha on 18 Nov 2026" (editable). */
  defaultEvidence: string;
  /** Start with this point as an unsaved draft (Location review: the OSM candidate). */
  candidate?: (LatLng & { label: string }) | null;
  mapClassName?: string;
  /** Narrow column (Location review): the MahaRERA address goes under the map instead of beside it. */
  stacked?: boolean;
}) {
  const router = useRouter();
  const uid = useId();
  const mapRef = useRef<MapHandle>(null);
  const [saved, setSaved] = useState<LatLng | null>(savedProp);
  const [draft, setDraft] = useState<LatLng | null>(candidate ? { lat: candidate.lat, lng: candidate.lng } : null);
  const [latText, setLatText] = useState(() => String((candidate ?? savedProp)?.lat ?? ""));
  const [lngText, setLngText] = useState(() => String((candidate ?? savedProp)?.lng ?? ""));
  const [coordError, setCoordError] = useState<string | null>(null);
  const [evidence, setEvidence] = useState(defaultEvidence);
  const [evidenceError, setEvidenceError] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [confirmClear, setConfirmClear] = useState(false);
  const [reason, setReason] = useState("");
  const [msg, setMsg] = useState<Msg>({});
  const [busy, setBusy] = useState<"save" | "clear" | null>(null);
  const [pending, start] = useTransition();
  const [q, setQ] = useState("");
  const [searching, setSearching] = useState(false);
  const [places, setPlaces] = useState<Place[] | null>(null);
  const [searchError, setSearchError] = useState<string | null>(null);
  const confirmRef = useRef<HTMLButtonElement>(null);
  const reasonRef = useRef<HTMLInputElement>(null);
  const evidenceRef = useRef<HTMLInputElement>(null);
  // Device GPS (owner request 2026-12-16): best reading of a short watch; its accuracy is saved with the pin.
  const [gps, setGps] = useState<{ state: "idle" | "locating"; acc: number | null; error: string | null }>({ state: "idle", acc: null, error: null });
  const gpsWatch = useRef<number | null>(null);
  const [gpsAcc, setGpsAcc] = useState<number | null>(null);
  useEffect(() => () => { if (gpsWatch.current != null) navigator.geolocation?.clearWatch(gpsWatch.current); }, []);

  // The server's value wins after a save + refresh.
  const [lastProp, setLastProp] = useState(savedProp);
  if (lastProp?.lat !== savedProp?.lat || lastProp?.lng !== savedProp?.lng) {
    setLastProp(savedProp);
    setSaved(savedProp);
  }

  useEffect(() => {
    if (confirming) confirmRef.current?.focus();
  }, [confirming]);
  useEffect(() => {
    if (confirmClear) reasonRef.current?.focus();
  }, [confirmClear]);

  const shown = draft ?? saved;
  const changed = !!draft && (!saved || draft.lat !== saved.lat || draft.lng !== saved.lng);

  /** Places a draft pin (map click, drag, typed or pasted coordinates, search result). */
  const place = (p: LatLng, opts: { fly?: boolean; note?: string; gpsAcc?: number } = {}) => {
    const pt = { lat: round6(p.lat), lng: round6(p.lng) };
    setGpsAcc(opts.gpsAcc ?? null);
    setDraft(pt);
    setLatText(String(pt.lat));
    setLngText(String(pt.lng));
    setCoordError(inMmr(pt) ? null : "This point is outside the MMR area and cannot be saved.");
    setConfirming(false);
    setMsg(opts.note ? { ok: true, message: opts.note } : {});
    if (opts.fly) mapRef.current?.flyTo(pt.lng, pt.lat, 17);
  };

  const fromInputs = (lat: string, lng: string) => {
    const p = parseCoordinates(`${lat}, ${lng}`);
    if (!p) {
      setCoordError("Enter a latitude and longitude in decimal degrees, e.g. 19.20302 and 72.82197.");
      return;
    }
    place(p, { fly: true });
  };

  /** A pasted pair or map link fills both fields. */
  const onPaste = (e: React.ClipboardEvent<HTMLInputElement>) => {
    const text = e.clipboardData.getData("text");
    const p = /[,\s/@=]/.test(text.trim()) ? parseCoordinates(text) : null;
    if (p) {
      e.preventDefault();
      place(p, { fly: true, note: "Coordinates read from the pasted text. Check the pin, then save." });
    }
  };

  const stopGps = () => {
    if (gpsWatch.current != null) navigator.geolocation.clearWatch(gpsWatch.current);
    gpsWatch.current = null;
  };

  /** Watches the GPS for up to 15 s and keeps the most accurate fix (stops early at ±15 m or better). */
  const locateWithGps = () => {
    if (!("geolocation" in navigator)) {
      setGps({ state: "idle", acc: null, error: "This device or browser has no location service." });
      return;
    }
    if (!window.isSecureContext) {
      setGps({ state: "idle", acc: null, error: "GPS needs a secure connection: open the site over https:// (or on localhost)." });
      return;
    }
    stopGps();
    setGps({ state: "locating", acc: null, error: null });
    let best: GeolocationPosition | null = null;
    const finish = () => {
      stopGps();
      clearTimeout(timer);
      if (!best) return;
      const acc = Math.max(1, Math.round(best.coords.accuracy));
      setGps({ state: "idle", acc, error: acc > 100 ? `Low accuracy (±${acc} m). Step outside, away from tall buildings, and try again, or drag the pin.` : null });
      place({ lat: best.coords.latitude, lng: best.coords.longitude }, { fly: true, gpsAcc: acc, note: `Pin placed at your GPS position (±${acc} m). Check it on the map, then save.` });
      setEvidence((ev) => (ev === defaultEvidence || ev.startsWith("On-site GPS fix") ? `On-site GPS fix (±${acc} m). ${defaultEvidence}` : ev));
    };
    const timer = setTimeout(finish, 15_000);
    gpsWatch.current = navigator.geolocation.watchPosition(
      (pos) => {
        if (!best || pos.coords.accuracy < best.coords.accuracy) best = pos;
        setGps((g) => ({ ...g, acc: Math.round(best!.coords.accuracy) }));
        if (pos.coords.accuracy <= 15) finish();
      },
      (err) => {
        stopGps();
        clearTimeout(timer);
        setGps({
          state: "idle", acc: null,
          error: err.code === err.PERMISSION_DENIED ? "Location permission was refused. Allow location for this site in the browser settings, then try again."
            : "Could not get a GPS position. Check that location is on, then try again.",
        });
      },
      { enableHighAccuracy: true, maximumAge: 0, timeout: 15_000 },
    );
  };

  const search = async (e: FormEvent) => {
    e.preventDefault();
    if (q.trim().length < 3) return;
    setSearching(true);
    setSearchError(null);
    try {
      const r = await fetch(`/api/admin/geocode?q=${encodeURIComponent(q.trim())}`);
      const data = (await r.json()) as { results: Place[]; error?: string };
      setPlaces(data.results ?? []);
      if (!r.ok) setSearchError(data.error ?? "The address search failed.");
    } catch {
      setSearchError("The address search failed. Click the map or paste coordinates instead.");
    } finally {
      setSearching(false);
    }
  };

  const askSave = () => {
    if (!draft || coordError) return;
    if (evidence.trim().length < 5) {
      setEvidenceError(true);
      evidenceRef.current?.focus();
      return;
    }
    setEvidenceError(false);
    setConfirming(true);
  };

  const save = () => {
    if (!draft) return;
    setBusy("save");
    start(async () => {
      const res = await setManualLocationAction(projectId, draft.lat, draft.lng, evidence.trim(), gpsAcc);
      setBusy(null);
      setConfirming(false);
      setMsg(res);
      if (res.ok) {
        setSaved(draft);
        setDraft(null);
        router.refresh();
      }
    });
  };

  const discard = () => {
    setDraft(null);
    setConfirming(false);
    setCoordError(null);
    setLatText(String(saved?.lat ?? ""));
    setLngText(String(saved?.lng ?? ""));
    setMsg({});
  };

  const clear = () => {
    if (!reason.trim()) {
      reasonRef.current?.focus();
      return;
    }
    setBusy("clear");
    start(async () => {
      const res = await clearLocationAction(projectId, reason.trim());
      setMsg(res);
      setBusy(null);
      if (res.ok) {
        setConfirmClear(false);
        setReason("");
        setSaved(null);
        setDraft(null);
        setLatText("");
        setLngText("");
        router.refresh();
      }
    });
  };

  const latId = `${uid}-lat`, lngId = `${uid}-lng`, evId = `${uid}-evidence`, qId = `${uid}-q`, reasonId = `${uid}-reason`;

  return (
    <div className="space-y-4" data-pin-editor={projectId}>
      <p className="text-sm text-ink-2">
        Click or tap the map to drop the pin (or drag it). Coordinates fill in below; you can also type them, paste
        “19.18, 72.83” or a Google Maps link, search an address, or use your phone&apos;s GPS when you are at the site. A saved pin is <strong className="text-ink">verified</strong>, so it needs evidence and a confirmation.
      </p>

      <div className="flex flex-wrap items-center gap-3 rounded-md border border-line bg-surface-2 p-3" data-gps>
        <button type="button" onClick={locateWithGps} disabled={gps.state === "locating"} className={btn({ variant: "primary" })}>
          <NavigationArrow size={20} aria-hidden />
          {gps.state === "locating" ? "Finding your location…" : "Use my current location (GPS)"}
        </button>
        <p className="text-sm text-ink-2" role="status" aria-live="polite">
          {gps.state === "locating"
            ? gps.acc != null ? `Improving accuracy: ±${gps.acc} m…` : "Waiting for the GPS…"
            : gpsAcc != null && changed ? `GPS pin, accuracy ±${gpsAcc} m.` : "Stand at the site entrance or the building for the best result."}
        </p>
        {gps.error && <p role="alert" className="w-full text-sm text-danger">{gps.error}</p>}
      </div>

      <div className={`grid gap-4 ${stacked ? "" : "xl:grid-cols-[minmax(0,1fr)_260px]"}`}>
        <div className="space-y-2">
          <div className={`${mapClassName} overflow-hidden rounded-md border border-line bg-surface-3`}>
            <MapView
              ref={mapRef}
              marker={shown ? { ...shown, zoom: 16.5, badge, draft: changed, label: `${projectName}: ${changed ? "new pin, not saved" : "saved pin"}` } : null}
              draggableMarker
              onMarkerDrag={(lng, lat) => place({ lat, lng })}
              onMapClick={(lng, lat) => place({ lat, lng })}
              neighbours={{ excludeId: projectId, minZoom: 13 }}
              useHash={false}
              showLayerControls={false}
              label={`Pin editor map for ${projectName}`}
            />
          </div>
          <p className="text-xs text-ink-3">
            Faded pins are other projects (click one for its card; it does not move this pin). Use <span className="font-medium text-ink-2">Views</span> for
            satellite and 3D. The free satellite layer is low resolution (10 m, 2016) unless a licensed provider is configured in NEXT_PUBLIC_SATELLITE_TILES;
            the Street View button there opens Google Street View at the pin to confirm the building.
          </p>
        </div>

        <aside aria-label="MahaRERA address" className="space-y-2 rounded-md border border-line bg-surface-2 p-3 text-sm">
          <p className={sectionLabelCls}>MahaRERA address (reference)</p>
          {reraAddress ? <p className="font-medium text-ink" data-rera-address>{reraAddress}</p> : <p className="text-ink-3">No MahaRERA address on file.</p>}
          {reraFiled && <p className="wrap-anywhere text-xs text-ink-2">As filed: {reraFiled}</p>}
          {reraAddress && (
            <button type="button" className={btn({ variant: "secondary", size: "sm" })} onClick={() => { setQ(reraAddress); setPlaces(null); }}>
              <MagnifyingGlass size={16} aria-hidden />
              Use as search text
            </button>
          )}
        </aside>
      </div>

      <form onSubmit={search} role="search" aria-label="Search an address" className="space-y-2">
        <label htmlFor={qId} className="block text-sm font-medium text-ink">Search an address</label>
        <div className="flex gap-2">
          <input id={qId} value={q} onChange={(e) => setQ(e.target.value)} placeholder="e.g. Bhoomi Park Road, Malad West" className={inputCls} aria-describedby={`${qId}-hint`} />
          <button type="submit" disabled={searching || q.trim().length < 3} className={btn({ variant: "secondary", className: "shrink-0" })}>
            <MagnifyingGlass size={20} aria-hidden />
            {searching ? "Searching…" : "Search"}
          </button>
        </div>
        <p id={`${qId}-hint`} className="text-xs text-ink-3">OpenStreetMap (Nominatim), limited to the MMR. Only the search text is sent. Choosing a result drops the pin; you still confirm before saving.</p>
        {searchError && <p role="alert" className="text-xs text-danger">{searchError}</p>}
        {places && (
          <ul aria-label="Address results" className="divide-y divide-line rounded-md border border-line bg-surface" aria-live="polite">
            {places.length === 0 && <li className="px-3 py-2 text-sm text-ink-3">No results inside the MMR. Try a landmark or street name.</li>}
            {places.map((r, i) => (
              <li key={`${r.lat},${r.lng},${i}`}>
                <button
                  type="button"
                  onClick={() => { place(r, { fly: true, note: `Pin placed at “${r.label}”. Check it on the map, then save.` }); setPlaces(null); }}
                  className="tap flex w-full items-start gap-2 px-3 py-2 text-left text-sm text-ink hover:bg-surface-2"
                >
                  <MapPin size={16} aria-hidden className="mt-0.5 shrink-0 text-ink-3" />
                  <span className="min-w-0">
                    <span className="wrap-anywhere">{r.label}</span>
                    <span className="block text-xs text-ink-3">{r.type}</span>
                  </span>
                </button>
              </li>
            ))}
          </ul>
        )}
      </form>

      <fieldset className="space-y-2">
        <legend className="text-sm font-medium text-ink">Pin coordinates</legend>
        <div className="grid gap-3 sm:grid-cols-[1fr_1fr_auto] sm:items-end">
          <div>
            <label htmlFor={latId} className="block text-xs text-ink-2">Latitude</label>
            <input
              id={latId}
              inputMode="decimal"
              value={latText}
              onChange={(e) => setLatText(e.target.value)}
              onPaste={onPaste}
              onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); fromInputs(latText, lngText); } }}
              className={`${inputCls} font-mono tabular-nums`}
              aria-invalid={!!coordError || undefined}
              aria-describedby={`${uid}-coord-hint${coordError ? ` ${uid}-coord-error` : ""}`}
            />
          </div>
          <div>
            <label htmlFor={lngId} className="block text-xs text-ink-2">Longitude</label>
            <input
              id={lngId}
              inputMode="decimal"
              value={lngText}
              onChange={(e) => setLngText(e.target.value)}
              onPaste={onPaste}
              onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); fromInputs(latText, lngText); } }}
              className={`${inputCls} font-mono tabular-nums`}
              aria-invalid={!!coordError || undefined}
              aria-describedby={`${uid}-coord-hint${coordError ? ` ${uid}-coord-error` : ""}`}
            />
          </div>
          <button type="button" onClick={() => fromInputs(latText, lngText)} className={btn({ variant: "secondary" })}>
            <Crosshair size={20} aria-hidden />
            Move pin here
          </button>
        </div>
        <p id={`${uid}-coord-hint`} className="text-xs text-ink-3">Filled in when you click the map. Paste “19.18, 72.83” or a map link into either field to fill both.</p>
        {coordError && <p id={`${uid}-coord-error`} className="text-xs text-danger">{coordError}</p>}
        <p className="text-sm text-ink-2" role="status" data-pin-state={changed ? "draft" : saved ? "saved" : "none"}>
          {changed ? (
            <>New pin at <span className="font-mono tabular-nums text-ink">{draft!.lat}, {draft!.lng}</span>, <strong className="text-indicative-strong">not saved yet</strong>.</>
          ) : saved ? (
            <>Saved pin at <span className="font-mono tabular-nums text-ink">{saved.lat}, {saved.lng}</span>.</>
          ) : (
            "No pin yet. Click the map to place one."
          )}
        </p>
      </fieldset>

      <Field id={evId} label="Evidence for this location" required hint="Edit to describe what you checked (site plan, site visit, Street View, developer document). Recorded in the audit log.">
        <input
          ref={evidenceRef}
          id={evId}
          value={evidence}
          onChange={(e) => { setEvidence(e.target.value); if (evidenceError) setEvidenceError(false); }}
          className={inputCls}
          aria-invalid={evidenceError || undefined}
          aria-describedby={`${hintId(evId)}${evidenceError ? ` ${evId}-error` : ""}`}
        />
        {evidenceError && <p id={`${evId}-error`} className="mt-1 text-xs text-danger">Add at least 5 characters of evidence before saving.</p>}
      </Field>

      {confirming && draft ? (
        <div role="group" aria-labelledby={`${uid}-confirm-title`} className="space-y-3 rounded-md border border-accent/40 bg-accent-soft p-3" data-confirm-save>
          <div>
            <p id={`${uid}-confirm-title`} className="text-sm font-semibold text-ink">Save this pin for {projectName}?</p>
            <p className="mt-0.5 text-sm text-ink-2">
              <span className="font-mono tabular-nums">{draft.lat}, {draft.lng}</span> becomes the project&apos;s <strong>verified</strong> location on the public map.
            </p>
          </div>
          <div className="flex flex-wrap gap-2">
            <button ref={confirmRef} type="button" disabled={pending} onClick={save} className={btn({ variant: "primary" })}>
              <Check size={20} aria-hidden />
              {busy === "save" ? "Saving…" : "Confirm and save"}
            </button>
            <button type="button" disabled={pending} onClick={() => setConfirming(false)} className={btn({ variant: "ghost" })}>
              Cancel
            </button>
          </div>
        </div>
      ) : (
        <div className="flex flex-wrap gap-2">
          <button type="button" disabled={!changed || !!coordError || pending} className={btn({ variant: "primary" })} onClick={askSave}>
            <FloppyDisk size={20} aria-hidden />
            Save pin…
          </button>
          {changed && (
            <button type="button" disabled={pending} className={btn({ variant: "ghost" })} onClick={discard}>
              <X size={20} aria-hidden />
              Discard new pin
            </button>
          )}
          {status !== "pending" && saved && !confirmClear && (
            <button type="button" disabled={pending} className={btn({ variant: "danger" })} onClick={() => setConfirmClear(true)}>
              <Trash size={20} aria-hidden />
              Clear location
            </button>
          )}
        </div>
      )}

      {confirmClear && (
        <div role="group" aria-labelledby={`${uid}-clear-title`} className="space-y-3 rounded-md border border-danger/30 bg-danger-soft p-3">
          <div>
            <p id={`${uid}-clear-title`} className="text-sm font-semibold text-danger">Clear this location?</p>
            <p className="mt-0.5 text-sm text-ink-2">The pin is removed from the public map and the project goes back to “Location pending”.</p>
          </div>
          <Field id={reasonId} label="Reason for clearing" required hint="Recorded in the audit log.">
            <input ref={reasonRef} id={reasonId} value={reason} onChange={(e) => setReason(e.target.value)} placeholder="e.g. Pin was on the wrong building" className={inputCls} aria-describedby={hintId(reasonId)} />
          </Field>
          <div className="flex flex-wrap gap-2">
            <button type="button" disabled={pending || !reason.trim()} className={btn({ variant: "danger" })} onClick={clear}>
              <Trash size={20} aria-hidden />
              {busy === "clear" ? "Clearing…" : "Yes, clear location"}
            </button>
            <button type="button" disabled={pending} className={btn({ variant: "ghost" })} onClick={() => { setConfirmClear(false); setReason(""); }}>
              Cancel
            </button>
          </div>
        </div>
      )}
      <FormMessage ok={msg.ok} message={msg.message} />
    </div>
  );
}
