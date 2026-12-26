import type { ProfileAgent, ProfileProfessional, Provenance } from "@/lib/profile";
import { PROFESSIONAL_ROLE_LABEL } from "@/lib/quality/labels";
import { ProfileSection, ProvenanceLine, tdCls, thCls, Unavailable, ScrollArea, type HeadingLevel } from "./shared";

export function ProfessionalsAgents({ professionals, agents, provenance, headingLevel }: { professionals: ProfileProfessional[]; agents: ProfileAgent[]; provenance: Provenance | null | undefined; headingLevel?: HeadingLevel }) {
  if (!professionals.length && !agents.length) return null;
  return (
    <ProfileSection level={headingLevel} id="professionals" title="Professionals & agents" provenance={<ProvenanceLine p={provenance} fallback="MahaRERA project professionals and agents (capture date not recorded)" />}>
      {professionals.length > 0 && (
        <ScrollArea label="Project professionals">
          <table className="w-full min-w-[480px] text-sm">
            <caption className="pb-1 text-left text-xs font-medium text-ink-2">Project professionals</caption>
            <thead>
              <tr className="border-b border-line">
                <th scope="col" className={thCls}>Role</th>
                <th scope="col" className={thCls}>Name</th>
                <th scope="col" className={thCls}>Registration number</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {professionals.map((p, i) => (
                <tr key={i}>
                  <td className={tdCls}>{PROFESSIONAL_ROLE_LABEL[p.role] ?? p.role}</td>
                  <th scope="row" className={`${tdCls} text-left font-medium text-ink`}>{p.name}</th>
                  <td className={`${tdCls} font-mono text-xs`}>{p.registrationNo ?? <Unavailable>Not recorded</Unavailable>}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </ScrollArea>
      )}
      {agents.length > 0 && (
        <ScrollArea label="Registered real-estate agents" className="mt-4">
          <table className="w-full min-w-[400px] text-sm">
            <caption className="pb-1 text-left text-xs font-medium text-ink-2">Registered real-estate agents</caption>
            <thead>
              <tr className="border-b border-line">
                <th scope="col" className={thCls}>Agent</th>
                <th scope="col" className={thCls}>MahaRERA agent number</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {agents.map((a, i) => (
                <tr key={i}>
                  <th scope="row" className={`${tdCls} text-left font-medium text-ink`}>{a.agentName}</th>
                  <td className={`${tdCls} font-mono text-xs`}>{a.agentReraNo ?? <Unavailable>Not recorded</Unavailable>}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </ScrollArea>
      )}
    </ProfileSection>
  );
}
