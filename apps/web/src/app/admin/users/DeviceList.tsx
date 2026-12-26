import { SubmitButton } from "@/components/admin/FormControls";
import { tableCls, tableWrapCls, tbodyCls, tdCls, thCls } from "@/components/admin/Page";
import { DeviceMobile } from "@/components/icons";

export type DeviceRow = { id: number; user: string; role: string; device_name: string | null; created_at: string; last_used_at: string | null; expires_at: string };

/** Signed-in offline app devices. Revoking signs that phone or tablet out at its next sync (its queued changes stay on it). */
export function DeviceList({ devices, revoke }: { devices: DeviceRow[]; revoke: (form: FormData) => Promise<void> }) {
  return (
    <section aria-labelledby="devices-h" className="space-y-3" data-devices>
      <div>
        <h2 id="devices-h" className="flex items-center gap-2 font-semibold text-ink"><DeviceMobile size={20} aria-hidden /> Offline app devices</h2>
        <p className="text-sm text-ink-2">
          Phones and tablets signed in to the offline app. Revoke a lost or shared device: it is signed out at its next connection. Disabling a user also stops all their devices.
        </p>
      </div>
      {devices.length === 0 ? (
        <p className="text-sm text-ink-3">No devices are signed in.</p>
      ) : (
        <div className={tableWrapCls}>
          <table className={tableCls}>
            <caption className="sr-only">Signed-in offline app devices</caption>
            <thead>
              <tr>
                <th scope="col" className={thCls}>Staff member</th>
                <th scope="col" className={thCls}>Device</th>
                <th scope="col" className={thCls}>Signed in (UTC)</th>
                <th scope="col" className={thCls}>Last used (UTC)</th>
                <th scope="col" className={thCls}><span className="sr-only">Actions</span></th>
              </tr>
            </thead>
            <tbody className={tbodyCls}>
              {devices.map((d) => (
                <tr key={d.id}>
                  <td className={`${tdCls} text-ink`}>{d.user} <span className="text-xs text-ink-3">({d.role})</span></td>
                  <td className={tdCls}>{d.device_name ?? "Unnamed device"}</td>
                  <td className={`${tdCls} whitespace-nowrap tabular-nums`}>{d.created_at}</td>
                  <td className={`${tdCls} whitespace-nowrap tabular-nums`}>{d.last_used_at ?? "—"}</td>
                  <td className={`${tdCls} text-right`}>
                    <form action={revoke}>
                      <input type="hidden" name="deviceId" value={d.id} />
                      <SubmitButton variant="danger" size="sm" pendingLabel="Revoking…" confirm={`Sign out ${d.device_name ?? "this device"} (${d.user})?`}>
                        Revoke<span className="sr-only"> {d.device_name ?? "device"} of {d.user}</span>
                      </SubmitButton>
                    </form>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
