/**
 * Console home: who I am, what I may do and where, and what is waiting for me.
 *
 * Why it exists: the first screen after login should answer "what needs me now" (pending approvals) and "what can I
 *   do" (my roles, levels and places) without opening other screens.
 * Purpose: my role assignments with their places and permissions; counts of places and pending approvals; shortcuts.
 * Must never: show data outside the person's access (every number comes from the API in scope).
 * Dependencies: ../lib/shell, ../lib/ui, next/link. Consumers: signed-in staff.
 */
'use client';
import Link from 'next/link';
import { holds } from '../lib/api';
import { Shell, useConsole } from '../lib/shell';
import { Badge } from '../lib/ui';

export default function HomePage() {
  return <Shell title="Home"><Overview /></Shell>;
}

function Overview() {
  const { me, places, pendingApprovals, placeName } = useConsole();
  const levels = ['state', 'city', 'area', 'centre'];
  return (
    <>
      <div className="grid">
        <div className="card stat"><span className="muted">Signed in as</span><b>{me.person.name}</b>{me.mfa.verified ? <Badge value="active" /> : null}</div>
        {holds(me, 'approvals:read') ? <Link className="card stat" href="/approvals/"><span className="muted">Waiting for approval</span><b>{pendingApprovals}</b></Link> : null}
        {holds(me, 'geography:read') ? (
          <Link className="card stat" href="/places/"><span className="muted">Places in your scope</span>
            <b>{places.filter((p) => levels.includes(p.level)).length}</b>
            <span className="muted">{levels.map((l) => `${places.filter((p) => p.level === l).length} ${l === 'city' ? 'cities' : l + 's'}`).join(' · ')}</span>
          </Link>
        ) : null}
      </div>
      <div className="card">
        <h2>Your access</h2>
        {me.assignments.length === 0 ? <p className="empty">You hold no staff roles.</p> : (
          <div className="table-wrap"><table>
            <thead><tr><th>Role</th><th>Level</th><th>Where</th><th>Permissions</th></tr></thead>
            <tbody>{me.assignments.map((a, i) => (
              <tr key={i}><td>{a.roleCode.replace(/_/g, ' ')}</td><td>{a.level}</td><td>{placeName(a.scopeNodeId)}</td><td className="muted">{a.permissions.join(', ')}</td></tr>
            ))}</tbody>
          </table></div>
        )}
      </div>
      <div className="card">
        <h2>Start here</h2>
        <ol>
          <li>Add your states, cities and areas under <Link href="/places/">Places</Link> (areas take pincodes or a map polygon).</li>
          <li>Add staff under <Link href="/people/">People and access</Link> and give each a role for a place. Grants wait for a second person under <Link href="/approvals/">Approvals</Link>.</li>
          <li>Review the defaults under <Link href="/settings/">Settings</Link>; risky changes need approval and every change is kept in the <Link href="/audit/">Audit log</Link>.</li>
        </ol>
      </div>
    </>
  );
}
