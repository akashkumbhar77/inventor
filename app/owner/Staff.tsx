import { useCallback, useEffect, useState } from 'react';
import { ownerApi, type StaffMember, type StaffRole } from './api.js';

const BRANCHES = [['branch-a', 'Branch A'], ['branch-b', 'Branch B']] as const;
const ROLES: [StaffRole, string][] = [
  ['cashier', 'Cashier'],
  ['technician', 'Technician'],
  ['inventory_staff', 'Inventory Staff'],
  ['inventory_lead', 'Inventory Lead'],
  ['catalog_admin', 'Catalog Admin'],
  ['manager', 'Store Manager'],
  ['accountant', 'Accountant'],
  ['owner', 'Owner'],
];
const branchNames = (ids: string[]) => ids.map(id => BRANCHES.find(([branch]) => branch === id)?.[1] ?? id).join(', ');
const digits = (value: string) => value.replace(/\D/g, '').slice(0, 6);

/** Counter staff. The PIN set here is what they type at the counter; it reaches counters at their next sync. */
export function Staff({ onError }: { onError: (error: Error) => void }) {
  const [staff, setStaff] = useState<StaffMember[] | null>(null);
  const [name, setName] = useState('');
  const [role, setRole] = useState<StaffRole>('cashier');
  const [branchIds, setBranchIds] = useState<string[]>(['branch-a']);
  const [pin, setPin] = useState('');
  const [pinAgain, setPinAgain] = useState('');
  const [editing, setEditing] = useState<{ id: string; mode: 'details' | 'pin'; name: string; role: StaffRole; branchIds: string[]; pin: string; pinAgain: string } | null>(null);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');

  const refresh = useCallback(() => {
    ownerApi.staff().then(setStaff, onError);
  }, [onError]);
  useEffect(refresh, [refresh]);

  const run = async (action: () => Promise<unknown>, done: string) => {
    setError('');
    setMessage('');
    try {
      await action();
      setMessage(`${done} Counters pick this up at their next sync (within about 30 seconds when online).`);
      refresh();
      return true;
    } catch (e) {
      if (e instanceof Error) setError(e.message);
      return false;
    }
  };
  const add = async () => {
    if (await run(() => ownerApi.addStaff({ name, role, branchIds, pin }), `${name.trim()} added.`)) {
      setName('');
      setPin('');
      setPinAgain('');
    }
  };
  const toggle = (list: string[], id: string) => (list.includes(id) ? list.filter(item => item !== id) : [...list, id]);

  return (
    <>
      <section className="card wide" aria-labelledby="add-staff-heading">
        <h2 id="add-staff-heading">Add staff</h2>
        <form aria-label="Add staff" className="grid-form" onSubmit={event => { event.preventDefault(); void add(); }}>
          <label className="field">Name<input value={name} maxLength={60} onChange={e => setName(e.target.value)} required /></label>
          <label className="field">Role
            <select value={role} onChange={e => setRole(e.target.value as StaffRole)}>{ROLES.map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select>
          </label>
          <fieldset className="field"><legend>Branches</legend>
            {BRANCHES.map(([id, label]) => <label key={id} className="check"><input type="checkbox" checked={branchIds.includes(id)} onChange={() => setBranchIds(toggle(branchIds, id))} /> {label}</label>)}
          </fieldset>
          <label className="field">6-digit counter PIN<input type="password" inputMode="numeric" autoComplete="new-password" value={pin} onChange={e => setPin(digits(e.target.value))} required /></label>
          <label className="field">PIN again<input type="password" inputMode="numeric" autoComplete="new-password" value={pinAgain} aria-invalid={pinAgain.length === 6 && pinAgain !== pin} onChange={e => setPinAgain(digits(e.target.value))} required /></label>
          <button type="submit" className="primary" disabled={!name.trim() || branchIds.length === 0 || pin.length !== 6 || pin !== pinAgain}>Add staff</button>
        </form>
        <p className="hint">Tell each person their PIN yourself. It is stored only as a hash and cannot be shown again; use Reset PIN if it is forgotten.</p>
      </section>

      <section className="card wide" aria-labelledby="staff-heading">
        <h2 id="staff-heading">Staff</h2>
        {message && <p role="status" className="ok">{message}</p>}
        {error && <p role="alert" className="error">{error}</p>}
        {staff === null ? <p>Loading…</p> : staff.length === 0 ? <p>No staff yet. Add at least one owner before connecting a counter.</p> : (
          <table>
            <thead><tr><th>Name</th><th>Role</th><th>Branches</th><th>Status</th><th /></tr></thead>
            <tbody>
              {staff.map(member => editing?.id === member.id ? (
                <tr key={member.id}>
                  <td colSpan={5}>
                    <form aria-label={`Change ${member.name}`} className="grid-form" onSubmit={event => {
                      event.preventDefault();
                      const change = editing.mode === 'pin' ? { pin: editing.pin } : { name: editing.name, role: editing.role, branchIds: editing.branchIds };
                      void run(() => ownerApi.updateStaff(member.id, change), editing.mode === 'pin' ? `New PIN set for ${member.name}.` : `${editing.name.trim()} updated.`).then(ok => ok && setEditing(null));
                    }}>
                      {editing.mode === 'details' ? (
                        <>
                          <label className="field">Name<input value={editing.name} maxLength={60} onChange={e => setEditing({ ...editing, name: e.target.value })} /></label>
                          <label className="field">Role
                            <select value={editing.role} onChange={e => setEditing({ ...editing, role: e.target.value as StaffRole })}>{ROLES.map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select>
                          </label>
                          <fieldset className="field"><legend>Branches</legend>
                            {BRANCHES.map(([id, label]) => <label key={id} className="check"><input type="checkbox" checked={editing.branchIds.includes(id)} onChange={() => setEditing({ ...editing, branchIds: toggle(editing.branchIds, id) })} /> {label}</label>)}
                          </fieldset>
                        </>
                      ) : (
                        <>
                          <label className="field">New 6-digit PIN<input type="password" inputMode="numeric" autoComplete="new-password" value={editing.pin} onChange={e => setEditing({ ...editing, pin: digits(e.target.value) })} /></label>
                          <label className="field">PIN again<input type="password" inputMode="numeric" autoComplete="new-password" value={editing.pinAgain} onChange={e => setEditing({ ...editing, pinAgain: digits(e.target.value) })} /></label>
                        </>
                      )}
                      <div className="row">
                        <button type="submit" className="primary" disabled={editing.mode === 'pin' ? editing.pin.length !== 6 || editing.pin !== editing.pinAgain : !editing.name.trim() || editing.branchIds.length === 0}>Save</button>
                        <button type="button" onClick={() => setEditing(null)}>Cancel</button>
                      </div>
                    </form>
                  </td>
                </tr>
              ) : (
                <tr key={member.id}>
                  <td>{member.name}</td>
                  <td>{member.role}</td>
                  <td>{branchNames(member.branchIds)}</td>
                  <td><span className={`badge ${member.active ? 'good' : 'muted'}`}>{member.active ? 'Active' : 'Deactivated'}</span></td>
                  <td className="row">
                    <button type="button" onClick={() => setEditing({ id: member.id, mode: 'details', name: member.name, role: member.role, branchIds: member.branchIds, pin: '', pinAgain: '' })}>Edit</button>
                    <button type="button" onClick={() => setEditing({ id: member.id, mode: 'pin', name: member.name, role: member.role, branchIds: member.branchIds, pin: '', pinAgain: '' })}>Reset PIN</button>
                    <button type="button" onClick={() => void run(() => ownerApi.updateStaff(member.id, { active: !member.active }), member.active ? `${member.name} deactivated; they are signed out of counters at the next sync.` : `${member.name} reactivated.`)}>
                      {member.active ? 'Deactivate' : 'Reactivate'}
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>
    </>
  );
}
