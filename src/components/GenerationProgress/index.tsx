import { X, CheckCircle2, AlertCircle, Clock } from 'lucide-react';
import type { GenerationTask } from '@/types';
import { generation } from '@/services/generation';
import { Progress, Spinner } from '../ui';

export function GenerationProgress({ task }: { task: GenerationTask }) {
  const active = task.status === 'running' || task.status === 'queued';
  return (
    <div className="card col" style={{ gap: 6 }}>
      <div className="row">
        {active ? <Spinner /> : task.status === 'succeeded' ? <CheckCircle2 size={16} color="var(--ok)" /> : task.status === 'cancelled' ? <Clock size={16} /> : <AlertCircle size={16} color="var(--danger)" />}
        <span className="grow small ellipsis">{task.message}</span>
        {active && (
          <button className="btn sm" onClick={() => void generation.cancel(task.id)}>
            <X size={13} /> Cancel
          </button>
        )}
      </div>
      {active && <Progress value={task.progress || (task.status === 'queued' ? 0.02 : 0.05)} />}
      {task.error && <div className="small" style={{ color: 'var(--danger)' }}>{task.error}</div>}
    </div>
  );
}
