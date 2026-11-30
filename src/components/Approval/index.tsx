import { useShallow } from 'zustand/react/shallow';
import { useState } from 'react';
import { ShieldAlert } from 'lucide-react';
import { usePermissions } from '@/services/permissions';

/** Inline approval cards for confirm / online-consent requests of a chat. */
export function ApprovalCards({ chatId }: { chatId: string }) {
  const pending = usePermissions(useShallow((s) => s.pending.filter((p) => p.chatId === chatId)));
  return (
    <>
      {pending.map((p) => (
        <Card key={p.id} p={p} />
      ))}
    </>
  );
}

function Card({ p }: { p: ReturnType<typeof usePermissions.getState>['pending'][number] }) {
  const [remember, setRemember] = useState(false);
  return (
    <div className="approval" role="alertdialog">
      <div className="row">
        <ShieldAlert size={18} color="var(--warn)" />
        <strong className="grow">{p.title}</strong>
      </div>
      <div className="small selectable">{p.detail}</div>
      {p.args && Object.keys(p.args).length > 0 && <pre className="tool-out">{JSON.stringify(p.args, null, 2)}</pre>}
      <div className="row">
        {p.rememberable && (
          <label className="row small grow" style={{ cursor: 'pointer' }}>
            <input type="checkbox" checked={remember} onChange={(e) => setRemember(e.target.checked)} />
            {p.kind === 'online-consent' ? 'Allow for this chat' : 'Remember'}
          </label>
        )}
        {!p.rememberable && <span className="grow" />}
        <button className="btn" onClick={() => p.resolve({ decision: 'deny', remember: false })}>Deny</button>
        <button className="btn primary" onClick={() => p.resolve({ decision: 'allow', remember })}>Allow</button>
      </div>
    </div>
  );
}

/** Approvals not tied to a visible chat (e.g. from studios) appear as a modal stack. */
export function GlobalApprovals({ visibleChatId }: { visibleChatId: string | null }) {
  const pending = usePermissions(useShallow((s) => s.pending.filter((p) => p.chatId !== visibleChatId)));
  if (!pending.length) return null;
  return (
    <div className="overlay">
      <div className="modal" style={{ padding: 14 }}>
        <Card p={pending[0]} />
      </div>
    </div>
  );
}
