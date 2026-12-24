import { Gauge } from 'lucide-react';
import type { EffortLevel } from '@/types';
import { EFFORT_LEVELS } from '@/types';
import type { EffortSupport } from '@/providers/types';

const LABEL: Record<EffortLevel, string> = { minimal: 'Minimal', low: 'Low', medium: 'Medium', high: 'High', maximum: 'Maximum', auto: 'Auto' };

export function effortSupportText(s: EffortSupport | undefined): string {
  if (!s) return 'Choose a model to see what effort controls.';
  switch (s.kind) {
    case 'local':
      return 'On-device: controls output length, sampling, history retrieval depth, summary verification and (Qwen3) thinking.';
    case 'openai_reasoning_effort':
      return `Sends reasoning_effort (${s.levels.join(' / ')}) and an output token budget.`;
    case 'anthropic_effort':
      return `Sends output_config.effort (${s.levels.join(' / ') || 'model default'})${s.adaptiveThinking ? ' with adaptive thinking' : ''} and an output budget.`;
    case 'anthropic_budget':
      return 'Sends an extended-thinking token budget and an output budget.';
    case 'gemini_budget':
      return `Sends thinkingBudget (${s.min}–${s.max}${s.canDisable ? ', 0 = off' : ''}) and an output budget.`;
    case 'xai_effort':
      return `Sends reasoning.effort (${s.levels.join(' / ')}) and an output token budget.`;
    case 'gemini_level':
      return `Sends thinkingLevel (${s.levels.join(' / ')}) and an output budget.`;
    default:
      return 'This model has no reasoning-effort setting; effort only changes the output length budget and history retrieval depth.';
  }
}

export function EffortSelector({ value, onChange, support, inherited }: { value: EffortLevel | undefined; onChange: (v: EffortLevel | undefined) => void; support?: EffortSupport; inherited: EffortLevel }) {
  const shown = value ?? inherited;
  return (
    <label className="ms-trigger" title={effortSupportText(support)} style={{ gap: 6 }}>
      <Gauge size={15} />
      <select
        aria-label="Effort level"
        value={value ?? ''}
        onChange={(e) => onChange((e.target.value || undefined) as EffortLevel | undefined)}
        style={{ border: 0, background: 'transparent', fontWeight: 500, outline: 'none', cursor: 'pointer' }}
      >
        <option value="">Default ({LABEL[inherited]})</option>
        {EFFORT_LEVELS.map((l) => (
          <option key={l} value={l}>
            {LABEL[l]}
          </option>
        ))}
      </select>
      {support?.kind === 'none' && shown !== 'auto' && <span className="badge hide-narrow" title={effortSupportText(support)}>budget only</span>}
    </label>
  );
}

export { LABEL as EFFORT_LABEL };
