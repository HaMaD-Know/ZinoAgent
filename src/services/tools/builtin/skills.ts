import type { ToolDef } from '../types';
import { fail, obj, ok, str } from '../types';
import { skills } from '../../skills';

export const skillTools: ToolDef[] = [
  {
    name: 'skill_list', title: 'List skills', source: 'skills', tier: 'read', renderer: 'text',
    description: 'List installed skills with their descriptions.',
    parameters: obj({}), describe: () => 'List skills',
    handler: async () => ok((await skills.list()).map((s) => `${s.id}: ${s.name}${s.enabled ? '' : ' (disabled)'} — ${s.description}`).join('\n') || 'No skills installed.'),
  },
  {
    name: 'skill_read', title: 'Read a skill', source: 'skills', tier: 'read', renderer: 'text',
    description: 'Read a skill’s full instructions, or one of its resource files.',
    parameters: obj({ skill_id: str('Skill id'), resource: str('Optional resource path inside the skill') }, ['skill_id']),
    describe: (a) => `Read skill ${a.skill_id}${a.resource ? ` / ${a.resource}` : ''}`,
    handler: async (a) => {
      const s = await skills.get(String(a.skill_id));
      if (!s) return fail('Skill not found.');
      if (!a.resource) {
        const files = await skills.files(s.id);
        return ok(`# ${s.name}\n${s.body}${files.length ? `\n\nResources: ${files.map((f) => f.path).join(', ')}` : ''}`);
      }
      const f = (await skills.files(s.id)).find((x) => x.path === a.resource);
      return f ? ok(f.content.slice(0, 50_000)) : fail('Resource not found.');
    },
  },
];
