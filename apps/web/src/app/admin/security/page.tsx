import { Prohibit, ShieldCheck, ShieldWarning, Timer, UserMinus, Warning, DownloadSimple, Robot } from "@phosphor-icons/react/dist/ssr";
import { Badge, PageHeader, Pager, SectionCard, SegmentLinks, capitalize, tableCls, tableWrapCls, tbodyCls, tdCls, thCls, type BadgeTone } from "@/components/admin/Page";
import { Stat, StatGrid } from "@/components/admin/Stat";
import { TableFilters } from "@/components/admin/TableFilters";
import { EmptyState } from "@/components/ui";
import { filterHref, filterParams, parseFilters } from "@/lib/admin-filters";
import { requireRole } from "@/lib/authz";
import {
  BLOCK_DURATIONS, currentSettingValues, EVENTS_PER_PAGE, listEvents, listIpRules, listOffenders, minutesUntil, securityOverview, type IpRuleRow,
  type OffendersResult,
} from "@/lib/security/admin";
import { CATEGORIES, SEVERITIES, type SecuritySeverity } from "@/lib/security/events";
import { groupOffendersBy, parseJsonList, SHARED_ADDRESS_RULE, SHARED_UA_THRESHOLD, type Offender } from "@/lib/security/incidents";
import { autoBlockTrustProblem, isDirectOrigin, normalizeIp, trustConfig, trustedProxyWarnings } from "@/lib/security/ip";
import { requestContext } from "@/lib/security/request";
import { SETTING_SPECS } from "@/lib/security/settings";
import { addRuleAction, offenderActionAction, revokeRuleAction, saveSettingsAction } from "./actions";
import { AddRuleForm, OffenderActionForm, RevokeRuleForm, SecuritySettingsForm } from "./SecurityForms";

export const dynamic = "force-dynamic";
export const metadata = { title: "Security" };

const SEVERITY_TONE: Record<SecuritySeverity, BadgeTone> = { info: "neutral", low: "info", medium: "indicative", high: "danger", critical: "danger" };

const FILTERS = { q: true, selects: { category: CATEGORIES, severity: SEVERITIES } } as const;

function expiresLabel(r: IpRuleRow): string {
  if (!r.expires_at) return "Until removed";
  const m = minutesUntil(r.expires_at);
  if (m == null) return r.expires_at;
  if (m <= 0) return `Expired ${r.expires_at}`;
  return m < 120 ? `in ${m} min` : m < 2880 ? `in ${Math.round(m / 60)} h` : `in ${Math.round(m / 1440)} days`;
}

/** Shortened keyed hash: enough to tell offenders apart and to correlate rows, never the address itself. */
const shortHash = (h: string | null) => (h ? `${h.slice(0, 10)}…` : "–");

/**
 * Admin → Security (security spec §15). Admin only (`requireRole("admin")`: editors and agents get a 404).
 * Overview of the last 24 h, "Blocked visitors" (automatic block incidents grouped per offender, with unblock /
 * block permanently / allowlist), active blocks/allowlist with block/unblock (reason required, audited),
 * thresholds (auto-blocking ON by default since 2026-11-24, 30-minute blocks), and the searchable event log. Raw IP
 * addresses are never stored or shown for events (blocks and incidents keep the address so an admin can act on it);
 * searching the event log by an exact IP matches its keyed hash.
 */
export default async function SecurityPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  await requireRole("admin");
  const sp = await searchParams;
  const f = parseFilters(sp, FILTERS);
  const groupRaw = Array.isArray(sp.group) ? sp.group[0] : sp.group;
  const group: VisitorGrouping = groupRaw === "network" || groupRaw === "ua" ? groupRaw : "ip";
  const ipQuery = normalizeIp(f.q);
  const [overview, visitors, active, history, settingValues, events, ctx] = await Promise.all([
    securityOverview(),
    listOffenders(),
    listIpRules("active").catch(() => [] as IpRuleRow[]),
    listIpRules("history", 50).catch(() => [] as IpRuleRow[]),
    currentSettingValues(),
    listEvents({ category: f.sel.category, severity: f.sel.severity, ip: ipQuery, q: ipQuery ? null : f.q, page: f.page }).catch(() => ({ rows: [], total: 0 })),
    requestContext(),
  ]);
  const pages = Math.ceil(events.total / EVENTS_PER_PAGE);
  const s = overview.settings;
  const trust = trustConfig();
  const proxyWarnings = trustedProxyWarnings(trust);
  const trustProblem = autoBlockTrustProblem(trust);

  return (
    <div className="space-y-6">
      <PageHeader
        title="Security"
        description="Rate limits, blocks and the security event log (they apply to visitors who are not signed in). Search crawlers verified by DNS are never blocked automatically; static files, robots.txt, sitemap.xml and llms.txt are never limited."
      >
        <p className="mt-3 flex flex-wrap items-center gap-2 text-sm">
          {s.autoBlockEnabled && trustProblem ? (
            <Badge tone="indicative">Auto-blocking: disabled until TRUSTED_PROXY is set</Badge>
          ) : s.autoBlockEnabled ? (
            <Badge tone="danger">Auto-blocking ON</Badge>
          ) : (
            <Badge tone="indicative">Auto-blocking: log-only</Badge>
          )}
          <span className="text-ink-2">
            Visitors who are not signed in are blocked at risk score {s.riskBlockScore} for {s.autoBlockMinutes} min; access then returns by itself and a repeat offence is blocked again. Signed-in visitors are never rate-limited or auto-blocked here.
          </span>
        </p>
      </PageHeader>

      {!overview.tablesReady && (
        <div role="alert" className="flex items-start gap-2 rounded-lg border border-indicative/40 bg-indicative-soft p-4 text-sm text-ink">
          <Warning size={20} aria-hidden className="shrink-0 text-indicative" />
          <p>The security tables are not available yet. Run <code>npm run db:backup</code> then <code>npm run db:migrate</code> (migration 033). Until then the gate runs with default thresholds and records nothing.</p>
        </div>
      )}

      {proxyWarnings.length > 0 && (
        <div role="alert" className="flex items-start gap-2 rounded-lg border border-danger/40 bg-danger-soft p-4 text-sm text-ink">
          <Warning size={20} aria-hidden className="shrink-0 text-danger" />
          <div className="space-y-1">{proxyWarnings.map((w) => <p key={w}>{w}</p>)}</div>
        </div>
      )}

      <StatGrid cols={4}>
        <Stat label="Rate-limited (24 h)" value={overview.rateLimited24h} icon={Timer} tone={overview.rateLimited24h ? "indicative" : "default"} hint="429 responses logged (repeats within a minute are folded)" />
        <Stat label="Would block (24 h)" value={overview.wouldBlock24h} icon={ShieldWarning} tone={overview.wouldBlock24h ? "indicative" : "default"} hint={s.autoBlockEnabled ? "Skipped: signed in, loopback, allowlisted or crawler" : "Log-only decisions"} />
        <Stat label="Auto blocks (24 h)" value={overview.autoBlocks24h} icon={Prohibit} tone={overview.autoBlocks24h ? "danger" : "default"} />
        <Stat label="Active blocks" value={overview.activeBlocks} icon={Prohibit} hint={`${overview.activeAllows} allowlisted`} />
        <Stat label="Sign-in failures (24 h)" value={overview.authFailures24h} icon={UserMinus} tone={overview.authFailures24h > 20 ? "danger" : "default"} />
        <Stat label="Bot signals (24 h)" value={overview.last24h.bot} icon={Robot} />
        <Stat label="Access denied (24 h)" value={overview.last24h.authz} icon={ShieldWarning} hint="Signed-in users without the role" />
        <Stat label="Exports & downloads (24 h)" value={overview.exports24h} icon={DownloadSimple} />
      </StatGrid>

      <BlockedVisitors visitors={visitors} group={group} />

      <SectionCard id="offenders" title="Repeated offenders (24 h)" description="Addresses with the most rate-limit, bot, block and sign-in events. Shown as network prefix and keyed hash; search the event log by exact IP to see one address's history.">
        {overview.offenders.length === 0 ? (
          <EmptyState icon={ShieldCheck} title="No repeated offenders">Nothing suspicious in the last 24 hours.</EmptyState>
        ) : (
          <div className={tableWrapCls}>
            <table className={tableCls}>
              <caption className="sr-only">Repeated offenders in the last 24 hours</caption>
              <thead>
                <tr>
                  <th scope="col" className={thCls}>Network</th>
                  <th scope="col" className={thCls}>Address hash</th>
                  <th scope="col" className={thCls}>Events</th>
                  <th scope="col" className={thCls}>Kinds</th>
                  <th scope="col" className={thCls}>Last (UTC)</th>
                </tr>
              </thead>
              <tbody className={tbodyCls}>
                {overview.offenders.map((o) => (
                  <tr key={o.ip_hash}>
                    <td className={`${tdCls} font-mono text-xs`}>{o.ip_prefix ?? "–"}</td>
                    <td className={`${tdCls} font-mono text-xs`} title={o.ip_hash}>{shortHash(o.ip_hash)}</td>
                    <td className={tdCls}>{o.n.toLocaleString("en-IN")}</td>
                    <td className={`${tdCls} text-ink-2`}>{o.categories.split(",").map(capitalize).join(", ")}</td>
                    <td className={`${tdCls} whitespace-nowrap text-ink-2`}>{o.last_at}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </SectionCard>

      <SectionCard id="blocks" title="Blocks and allowlist" description="Blocked addresses get 403 on every page and API (static files stay reachable). Allowlisted addresses skip every limit and block. Nothing is deleted: removing an entry records who removed it and why.">
        <AddRuleForm action={addRuleAction} durations={BLOCK_DURATIONS} yourIp={ctx.ip} />
        <h3 className="pt-2 font-display text-base font-semibold text-ink">Active ({active.length})</h3>
        {active.length === 0 ? (
          <p className="text-sm text-ink-3">No active blocks or allowlist entries.</p>
        ) : (
          <RuleTable rows={active} withActions />
        )}
        {history.length > 0 && (
          <details className="rounded-md border border-line p-3">
            <summary className="cursor-pointer text-sm font-medium text-ink">Expired and removed (latest {history.length})</summary>
            <div className="mt-3"><RuleTable rows={history} /></div>
          </details>
        )}
      </SectionCard>

      <SectionCard id="settings" title="Thresholds" description="Changes apply within a minute, are validated on the server and are recorded in the audit log with the previous values (roll back by saving the old values).">
        <SecuritySettingsForm
          action={saveSettingsAction}
          autoBlock={s.autoBlockEnabled}
          fields={SETTING_SPECS.filter((x) => x.key !== "auto_block_enabled" && !("hidden" in x && x.hidden)).map((x) => ({
            key: x.key, label: x.label, help: x.help, min: x.min, max: x.max, def: x.def, value: settingValues[x.key] ?? x.def,
          }))}
        />
      </SectionCard>

      <SectionCard id="service" title="Service health" description="In-memory state of this server process (the gate fails open if the database is unreachable).">
        <dl className="grid gap-3 text-sm sm:grid-cols-2 lg:grid-cols-3">
          <div><dt className="text-ink-2">Block list copy</dt><dd className="text-ink">{overview.service.blocklistEntries} entries · {overview.service.blocklistOk ? "loaded" : "not loaded (fail-open)"}</dd></div>
          <div><dt className="text-ink-2">Event queue</dt><dd className="text-ink">{overview.service.eventsQueued} queued · {overview.service.eventsDropped} dropped since start</dd></div>
          <div><dt className="text-ink-2">Addresses tracked for risk</dt><dd className="text-ink">{overview.service.trackedIps.toLocaleString("en-IN")}</dd></div>
          <div>
            <dt className="text-ink-2">Trusted proxy</dt>
            <dd className="text-ink">
              {isDirectOrigin(trust) ? "Not set (direct origin)" : <code className="wrap-anywhere">{trust.raw || "vercel (auto)"}</code>}
              {trust.presets.length > 0 && <span className="block text-xs text-ink-3">Presets: {trust.presets.join(", ")} · {trust.list.length} ranges</span>}
            </dd>
          </div>
          <div><dt className="text-ink-2">Your address (as the app sees it)</dt><dd className="font-mono text-ink">{ctx.ip}</dd></div>
          <div><dt className="text-ink-2">Event retention</dt><dd className="text-ink">{s.eventsRetentionDays} days (scripts/security-cleanup.ts)</dd></div>
        </dl>
      </SectionCard>

      <section aria-labelledby="events-h" className="space-y-3">
        <h2 id="events-h" className="font-display text-lg font-semibold text-ink">Event log</h2>
        <TableFilters
          label="Filter security events"
          values={filterParams(f)}
          resultLabel={`${events.total.toLocaleString("en-IN")} event(s)`}
          fields={[
            { kind: "search", label: "Search", placeholder: "Event, route, or an exact IP address" },
            { kind: "select", name: "category", label: "Category", options: CATEGORIES.map((c) => ({ value: c, label: capitalize(c) })), allLabel: "All categories" },
            { kind: "select", name: "severity", label: "Severity", options: SEVERITIES.map((c) => ({ value: c, label: capitalize(c) })), allLabel: "Any severity" },
          ]}
        />
        {events.rows.length === 0 ? (
          <EmptyState icon={ShieldCheck} title="No events">Nothing matches these filters.</EmptyState>
        ) : (
          <div className={tableWrapCls}>
            <table className={tableCls}>
              <caption className="sr-only">Security events, newest first</caption>
              <thead>
                <tr>
                  <th scope="col" className={thCls}>Time (UTC)</th>
                  <th scope="col" className={thCls}>Severity</th>
                  <th scope="col" className={thCls}>Event</th>
                  <th scope="col" className={thCls}>Network / hash</th>
                  <th scope="col" className={thCls}>User</th>
                  <th scope="col" className={thCls}>Route</th>
                  <th scope="col" className={thCls}>Detail</th>
                </tr>
              </thead>
              <tbody className={tbodyCls}>
                {events.rows.map((e) => (
                  <tr key={e.id}>
                    <td className={`${tdCls} whitespace-nowrap text-ink-2`}>{e.created_at}</td>
                    <td className={tdCls}><Badge tone={SEVERITY_TONE[e.severity] ?? "neutral"}>{capitalize(e.severity)}</Badge></td>
                    <td className={`${tdCls} whitespace-nowrap font-mono text-xs text-ink`}>{e.event}</td>
                    <td className={`${tdCls} whitespace-nowrap font-mono text-xs text-ink-2`}>
                      {e.ip_prefix ?? "–"}
                      <span className="block" title={e.ip_hash ?? undefined}>{shortHash(e.ip_hash)}</span>
                    </td>
                    <td className={`${tdCls} wrap-anywhere text-ink-2`}>{e.user_label ?? (e.user_id ? `#${e.user_id}` : "–")}</td>
                    <td className={`${tdCls} wrap-anywhere max-w-56 font-mono text-xs text-ink-2`}>{e.route ?? "–"}</td>
                    <td className={`${tdCls} wrap-anywhere max-w-96 font-mono text-xs text-ink-2`} title={e.ua ?? undefined}>{e.detail_json ?? ""}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        <Pager prev={f.page > 1 ? filterHref("/admin/security", f, { page: f.page - 1 }) : null} next={f.page < pages ? filterHref("/admin/security", f, { page: f.page + 1 }) : null} />
      </section>
    </div>
  );
}

type VisitorGrouping = "ip" | "network" | "ua";

const STATUS_BADGE: Record<Offender["status"], { tone: BadgeTone; label: string }> = {
  blocked: { tone: "danger", label: "Blocked" },
  blocked_permanently: { tone: "danger", label: "Blocked permanently" },
  allowlisted: { tone: "verified", label: "Allowlisted" },
  not_blocked: { tone: "neutral", label: "Not blocked" },
};

function durationLabel(seconds: number): string {
  if (seconds < 90) return `${seconds} s`;
  if (seconds < 5400) return `${Math.round(seconds / 60)} min`;
  return `${(seconds / 3600).toFixed(1)} h`;
}

const isBlockedNow = (o: Offender) => o.status === "blocked" || o.status === "blocked_permanently";

/**
 * "Blocked visitors": every automatic block grouped per offender (one row per IP), with grouping by /24 network or
 * User-Agent fingerprint, the current status and time left, and the full incident history. Admin actions: unblock
 * now, block permanently, allowlist (each audited). Incidents are never deleted.
 */
function BlockedVisitors({ visitors, group }: { visitors: OffendersResult; group: VisitorGrouping }) {
  const { offenders } = visitors;
  const blockedNow = offenders.filter(isBlockedNow).length;
  const repeat = offenders.filter((o) => o.totalBlocks > 1).length;
  const groups = group === "ip" ? null : groupOffendersBy(offenders, group);
  return (
    <SectionCard
      id="visitors"
      title="Blocked visitors"
      description={`Automatic blocks in the last 90 days, one row per address: ${offenders.length} visitor(s), ${blockedNow} blocked now, ${repeat} blocked more than once. Expand a row for every incident (paths with counts, user agents, request count and window, reasons, risk score, block start and expiry).`}
    >
      {!visitors.tableReady ? (
        <p className="text-sm text-ink-2">
          Block incidents are recorded from migration 036 on (<code>npm run db:migrate</code>). Automatic blocks still appear under Blocks and allowlist.
        </p>
      ) : offenders.length === 0 ? (
        <EmptyState icon={ShieldCheck} title="No blocked visitors">Nobody has been blocked automatically in the last 90 days.</EmptyState>
      ) : (
        <>
          <SegmentLinks
            label="Group blocked visitors"
            items={[
              { href: "/admin/security?group=ip#visitors", label: "By address", active: group === "ip", count: offenders.length },
              { href: "/admin/security?group=network#visitors", label: "By network (/24)", active: group === "network" },
              { href: "/admin/security?group=ua#visitors", label: "By user agent", active: group === "ua" },
            ]}
          />
          {groups ? (
            <div className="space-y-3">
              {groups.map((g) => (
                <details key={g.key} className="rounded-md border border-line p-3" open={g.offenders.length > 1}>
                  <summary className="cursor-pointer text-sm text-ink">
                    <span className="wrap-anywhere font-mono text-xs">{g.label}</span>
                    <span className="ml-2 text-ink-2">
                      {g.offenders.length} address(es) · {g.totalBlocks} block(s) · {g.blockedNow} blocked now · last {g.lastOffenceAt}
                    </span>
                  </summary>
                  <div className="mt-3">
                    <OffenderTable offenders={g.offenders} caption={`Blocked visitors in group ${g.label}`} />
                  </div>
                </details>
              ))}
            </div>
          ) : (
            <OffenderTable offenders={offenders} caption="Blocked visitors, one row per address" />
          )}
        </>
      )}
    </SectionCard>
  );
}

function OffenderTable({ offenders, caption }: { offenders: Offender[]; caption: string }) {
  return (
    <div className={tableWrapCls}>
      <table className={tableCls}>
        <caption className="sr-only">{caption}</caption>
        <thead>
          <tr>
            <th scope="col" className={thCls}>Address</th>
            <th scope="col" className={thCls}>Status</th>
            <th scope="col" className={thCls}>Blocks</th>
            <th scope="col" className={thCls}>Last offence (UTC)</th>
            <th scope="col" className={thCls}>Why</th>
            <th scope="col" className={thCls}>Related</th>
            <th scope="col" className={thCls}><span className="sr-only">Actions</span></th>
          </tr>
        </thead>
        <tbody className={tbodyCls}>
          {offenders.flatMap((o) => {
            const badge = STATUS_BADGE[o.status];
            return [
              <tr key={o.ip} data-offender={o.ip}>
                <td className={`${tdCls} whitespace-nowrap font-mono text-xs text-ink`}>
                  {o.ip}
                  <span className="block text-ink-3">
                    {o.network ?? "–"}
                    {o.countries.length ? ` · ${o.countries.join(", ")}` : ""}
                  </span>
                </td>
                <td className={tdCls}>
                  <Badge tone={badge.tone}>{badge.label}</Badge>
                  {o.status === "blocked" && o.remainingMinutes != null && <span className="mt-1 block text-xs text-ink-3">{o.remainingMinutes} min left</span>}
                  {o.activeRuleSource && <span className="mt-1 block text-xs text-ink-3">{o.activeRuleSource === "auto" ? "Automatic" : "Manual"}</span>}
                </td>
                <td className={tdCls}>
                  {o.totalBlocks}
                  {o.totalBlocks > 1 && <span className="mt-1 block text-xs text-ink-3">Repeat offender</span>}
                </td>
                <td className={`${tdCls} whitespace-nowrap text-ink-2`}>{o.lastOffenceAt}</td>
                <td className={`${tdCls} wrap-anywhere min-w-48 max-w-80 text-ink-2`}>
                  {o.rules.join("; ") || "–"}
                  <span className="block text-xs text-ink-3">
                    Max score {o.maxScore} · {o.totalRequests.toLocaleString("en-IN")} request(s)
                  </span>
                </td>
                <td className={`${tdCls} text-xs text-ink-2`}>
                  <span className="block">{o.networkPeers ? `${o.networkPeers} other address(es) in this network` : "Only address in its network"}</span>
                  <span className="block">{o.uaPeers ? `${o.uaPeers} other address(es) with the same user agent` : "Unique user agent"}</span>
                  <span className="block">{o.distinctUserAgents} user-agent famil{o.distinctUserAgents === 1 ? "y" : "ies"} seen</span>
                  {o.sharedAddress && (
                    <span className="mt-1 block" data-shared-address>
                      <Badge tone="info">Shared address</Badge>
                      <span className="mt-1 block text-ink-3">
                        {SHARED_UA_THRESHOLD}+ user agents: likely a mobile carrier&apos;s shared (NAT) address. Not auto-blocked; rate limits still apply.
                      </span>
                    </span>
                  )}
                </td>
                <td className={tdCls}>
                  <OffenderActionForm action={offenderActionAction} ip={o.ip} blocked={isBlockedNow(o)} />
                </td>
              </tr>,
              <tr key={`${o.ip}-history`}>
                <td colSpan={7} className={`${tdCls} bg-surface-2/40`}>
                  <details>
                    <summary className="w-fit cursor-pointer text-sm font-medium text-ink">
                      Incident history for {o.ip} ({o.incidents.length})
                    </summary>
                    <ol className="mt-3 space-y-3">
                      {o.incidents.map((i) => (
                        <IncidentDetail key={i.id} i={i} />
                      ))}
                    </ol>
                  </details>
                </td>
              </tr>,
            ];
          })}
        </tbody>
      </table>
    </div>
  );
}

function IncidentDetail({ i }: { i: Offender["incidents"][number] }) {
  const paths = parseJsonList<{ path: string; count: number }>(i.paths_json);
  const uas = parseJsonList<{ ua: string; count: number }>(i.user_agents_json);
  const reasons = parseJsonList<string>(i.reasons_json);
  return (
    <li className="rounded-md border border-line bg-surface p-3 text-sm" data-incident={i.id}>
      <p className="flex flex-wrap items-center gap-2 text-ink">
        <span className="font-semibold">Offence #{i.repeat_number}</span>
        {i.rule === SHARED_ADDRESS_RULE ? (
          <span className="text-ink-2">at {i.blocked_at} (UTC): reached the block score, NOT blocked (shared address)</span>
        ) : (
          <span className="text-ink-2">
            blocked {i.blocked_at} until {i.expires_at ?? "–"} (UTC)
          </span>
        )}
        {i.block_revoked_at && (
          <Badge tone="info">
            Unblocked {i.block_revoked_at}
            {i.revoked_by_label ? ` by ${i.revoked_by_label}` : ""}
          </Badge>
        )}
      </p>
      <dl className="mt-2 grid gap-x-4 gap-y-1 text-xs sm:grid-cols-2 lg:grid-cols-4">
        <div><dt className="text-ink-3">Rule</dt><dd className="text-ink">{i.rule ?? "–"}</dd></div>
        <div><dt className="text-ink-3">Risk score</dt><dd className="text-ink">{i.risk_score}</dd></div>
        <div><dt className="text-ink-3">Requests / window</dt><dd className="text-ink">{i.request_count.toLocaleString("en-IN")} in {durationLabel(i.window_seconds)}</dd></div>
        <div><dt className="text-ink-3">First / last seen (UTC)</dt><dd className="text-ink">{i.first_seen_at ?? "–"} / {i.last_seen_at ?? "–"}</dd></div>
        <div><dt className="text-ink-3">Network</dt><dd className="font-mono text-ink">{i.network ?? "–"}</dd></div>
        <div><dt className="text-ink-3">Country (edge header)</dt><dd className="text-ink">{i.country ?? "Not available"}</dd></div>
        <div><dt className="text-ink-3">IP source</dt><dd className="font-mono text-ink">{i.ip_source ?? "–"}</dd></div>
        <div><dt className="text-ink-3">UA fingerprint</dt><dd className="font-mono text-ink">{i.ua_fingerprint ?? "–"}</dd></div>
      </dl>
      {reasons.length > 0 && <p className="mt-2 text-xs text-ink-2">Reasons: {reasons.join("; ")}</p>}
      <div className="mt-2 grid gap-3 md:grid-cols-2">
        <div>
          <p className="text-xs font-medium text-ink-2">Paths ({paths.length})</p>
          <ul className="mt-1 max-h-48 overflow-auto font-mono text-xs text-ink">
            {paths.map((p) => (
              <li key={p.path} className="wrap-anywhere">{p.count}× {p.path}</li>
            ))}
          </ul>
        </div>
        <div>
          <p className="text-xs font-medium text-ink-2">User agents ({uas.length})</p>
          <ul className="mt-1 font-mono text-xs text-ink">
            {uas.map((u) => (
              <li key={u.ua} className="wrap-anywhere">{u.count}× {u.ua}</li>
            ))}
          </ul>
        </div>
      </div>
    </li>
  );
}

function RuleTable({ rows, withActions = false }: { rows: IpRuleRow[]; withActions?: boolean }) {
  return (
    <div className={tableWrapCls}>
      <table className={tableCls}>
        <caption className="sr-only">{withActions ? "Active blocks and allowlist entries" : "Expired and removed entries"}</caption>
        <thead>
          <tr>
            <th scope="col" className={thCls}>Address / range</th>
            <th scope="col" className={thCls}>Type</th>
            <th scope="col" className={thCls}>Reason</th>
            <th scope="col" className={thCls}>By</th>
            <th scope="col" className={thCls}>Since (UTC)</th>
            <th scope="col" className={thCls}>{withActions ? "Expires" : "Ended"}</th>
            {withActions && <th scope="col" className={thCls}><span className="sr-only">Actions</span></th>}
          </tr>
        </thead>
        <tbody className={tbodyCls}>
          {rows.map((r) => (
            <tr key={r.id}>
              <td className={`${tdCls} whitespace-nowrap font-mono text-xs text-ink`}>{r.ip_or_cidr}</td>
              <td className={tdCls}>
                {r.kind === "allow" ? <Badge tone="verified">Allow</Badge> : <Badge tone="danger">Block</Badge>}
                <span className="mt-1 block text-xs text-ink-3">{r.source === "auto" ? `Auto${r.rule ? `: ${r.rule}` : ""}` : "Manual"}</span>
              </td>
              <td className={`${tdCls} wrap-anywhere min-w-48 max-w-96 text-ink-2`}>{r.reason}</td>
              <td className={`${tdCls} wrap-anywhere text-ink-2`}>
                {r.source === "auto" ? "System" : r.created_by_label ?? "–"}
                {r.revoked_by_label && <span className="block text-xs text-ink-3">Removed by {r.revoked_by_label}</span>}
              </td>
              <td className={`${tdCls} whitespace-nowrap text-ink-2`}>{r.created_at}</td>
              <td className={`${tdCls} whitespace-nowrap text-ink-2`}>{r.revoked_at ? `Removed ${r.revoked_at}` : expiresLabel(r)}</td>
              {withActions && (
                <td className={tdCls}>
                  <RevokeRuleForm action={revokeRuleAction} id={Number(r.id)} label={r.ip_or_cidr} kind={r.kind} />
                </td>
              )}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
