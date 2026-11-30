import { useState } from 'react';
import { Plus, Trash2, Upload, Link2, Server, KeyRound, RefreshCw, PlugZap, Pencil, FileCode2 } from 'lucide-react';
import { skills, type Skill, type SkillActivation } from '@/services/skills';
import { plugins, type Plugin } from '@/services/plugins';
import { fileManager, useFolders } from '@/services/file-manager';
import { useLive, useAction, Modal, Field, Toggle, Seg, confirmDialog, promptDialog, StatusDot, Empty } from '@/components/ui';
import type { Tier } from '@/services/tools/types';

export function SkillsSettings() {
  const { data } = useLive(() => skills.list(), [], ['skills:changed']);
  const [edit, setEdit] = useState<Skill | 'new' | null>(null);
  const [importing, setImporting] = useState(false);
  return (
    <div>
      <div className="row" style={{ marginBottom: 12 }}>
        <div className="grow small muted">Skills are instructions (SKILL.md) the assistant follows. “Auto” skills are added only when your request matches their description; their tokens appear in the Context dashboard.</div>
        <button className="btn" onClick={() => setImporting(true)}><Upload size={15} /> Import</button>
        <button className="btn primary" onClick={() => setEdit('new')}><Plus size={15} /> New skill</button>
      </div>
      <div className="col">
        {data?.map((s) => (
          <div key={s.id} className="section row" style={{ marginBottom: 0 }}>
            <div className="grow" style={{ minWidth: 0 }}>
              <div className="row"><strong>{s.name}</strong>{s.builtin && <span className="badge">built-in</span>}<span className="badge accent">{s.activation}</span></div>
              <div className="small muted">{s.description}</div>
              <div className="tiny faint">{s.source}</div>
            </div>
            <select className="select" style={{ width: 110, height: 32 }} value={s.activation} onChange={(e) => void skills.update(s.id, { activation: e.target.value as SkillActivation })}>
              <option value="auto">Auto</option><option value="always">Always</option><option value="manual">Per chat</option>
            </select>
            <Toggle checked={s.enabled} onChange={(v) => void skills.update(s.id, { enabled: v })} />
            <button className="btn icon sm ghost" onClick={() => setEdit(s)}><Pencil size={14} /></button>
            {!s.builtin && <button className="btn icon sm ghost danger" onClick={async () => (await confirmDialog(`Delete skill ${s.name}?`, undefined, { danger: true })) && skills.remove(s.id)}><Trash2 size={14} /></button>}
          </div>
        ))}
      </div>
      {edit && <SkillEditor skill={edit === 'new' ? null : edit} onClose={() => setEdit(null)} />}
      {importing && <SkillImport onClose={() => setImporting(false)} />}
    </div>
  );
}

function SkillEditor({ skill, onClose }: { skill: Skill | null; onClose: () => void }) {
  const [name, setName] = useState(skill?.name ?? '');
  const [desc, setDesc] = useState(skill?.description ?? '');
  const [body, setBody] = useState(skill?.body ?? '');
  const { run, busy } = useAction();
  return (
    <Modal title={skill ? 'Edit skill' : 'New skill'} onClose={onClose} wide
      footer={<><button className="btn" onClick={onClose}>Cancel</button><button className="btn primary" disabled={busy || !name || !body} onClick={() => void run(async () => {
        if (skill) await skills.update(skill.id, { name, description: desc, body });
        else await skills.create({ name, description: desc || name, body, source: 'created in app' });
        onClose();
      }, 'Skill saved')}>Save</button></>}>
      <Field label="Name"><input className="input" value={name} onChange={(e) => setName(e.target.value)} /></Field>
      <Field label="Description" hint="Used to decide when the skill applies (Auto)."><input className="input" value={desc} onChange={(e) => setDesc(e.target.value)} /></Field>
      <Field label="Instructions (Markdown)"><textarea className="input mono" rows={14} value={body} onChange={(e) => setBody(e.target.value)} /></Field>
    </Modal>
  );
}

function SkillImport({ onClose }: { onClose: () => void }) {
  const [src, setSrc] = useState<'url' | 'folder' | 'paste'>('url');
  const [url, setUrl] = useState('');
  const [path, setPath] = useState('');
  const [text, setText] = useState('');
  const folder = useFolders((s) => s.activeFolderId);
  const { run, busy } = useAction();
  const go = () => run(async () => {
    if (src === 'url') await skills.importFromUrl(url);
    else if (src === 'folder') await skills.importFromFolder(fileManager.requireFolder(folder), path);
    else await skills.importMarkdown(text, 'pasted');
    onClose();
  }, 'Skill imported');
  return (
    <Modal title="Import skill" onClose={onClose} footer={<><button className="btn" onClick={onClose}>Cancel</button><button className="btn primary" disabled={busy} onClick={() => void go()}>Import</button></>}>
      <Seg value={src} onChange={setSrc} options={[{ value: 'url', label: 'URL / GitHub' }, { value: 'folder', label: 'Authorised folder' }, { value: 'paste', label: 'Paste' }]} />
      <div style={{ marginTop: 12 }}>
        {src === 'url' && <Field label="Link" hint="A raw SKILL.md URL or a GitHub folder link (…/tree/main/skills/my-skill)."><input className="input" value={url} onChange={(e) => setUrl(e.target.value)} /></Field>}
        {src === 'folder' && <Field label="Path in the active folder" hint="A SKILL.md file or a folder containing one (resources are imported too)."><input className="input" value={path} onChange={(e) => setPath(e.target.value)} placeholder="skills/my-skill" /></Field>}
        {src === 'paste' && <Field label="SKILL.md"><textarea className="input mono" rows={12} value={text} onChange={(e) => setText(e.target.value)} placeholder={'---\nname: My skill\ndescription: When to use it\n---\nInstructions…'} /></Field>}
      </div>
    </Modal>
  );
}

export function PluginsSettings() {
  const { data } = useLive(() => plugins.list(), [], ['plugins:changed']);
  const [adding, setAdding] = useState<'manifest' | 'mcp' | null>(null);
  return (
    <div>
      <div className="row" style={{ marginBottom: 12 }}>
        <div className="grow small muted">Plugins add tools the assistant can use (and terminal commands). Remote MCP servers and declarative zino-plugin.json manifests are supported; plugin code is never executed on the device.</div>
        <button className="btn" onClick={() => setAdding('manifest')}><FileCode2 size={15} /> Install plugin</button>
        <button className="btn primary" onClick={() => setAdding('mcp')}><Server size={15} /> Add MCP server</button>
      </div>
      {data && !data.length && <Empty title="No plugins" />}
      <div className="col">{data?.map((p) => <PluginCard key={p.id} p={p} />)}</div>
      {adding === 'mcp' && <AddMcp onClose={() => setAdding(null)} />}
      {adding === 'manifest' && <InstallManifest onClose={() => setAdding(null)} />}
    </div>
  );
}

function PluginCard({ p }: { p: Plugin }) {
  const { run, busy } = useAction();
  const [open, setOpen] = useState(false);
  const needsKey = p.kind === 'mcp' ? false : (p.manifest?.auth?.type ?? 'none') !== 'none';
  return (
    <div className="section" style={{ marginBottom: 0 }}>
      <div className="row">
        <StatusDot tone={p.status === 'ok' ? 'ok' : p.status === 'error' ? 'danger' : 'off'} />
        <div className="grow" style={{ minWidth: 0 }}>
          <div className="row"><strong>{p.name}</strong><span className="badge">{p.kind === 'mcp' ? 'MCP' : 'manifest'}</span>{p.builtin && <span className="badge">built-in</span>}{needsKey && !p.keyId && <span className="badge warn">needs token</span>}</div>
          <div className="small muted ellipsis">{p.description}{p.statusMessage ? ` · ${p.statusMessage}` : ''}</div>
        </div>
        <Toggle checked={p.enabled} onChange={(v) => void run(() => plugins.setEnabled(p.id, v))} />
        <button className="btn sm" disabled={busy} onClick={() => void run(() => plugins.test(p.id))}>{p.kind === 'mcp' ? <RefreshCw size={13} /> : <PlugZap size={13} />} {p.kind === 'mcp' ? 'Refresh' : 'Test'}</button>
        <button className="btn sm" onClick={() => setOpen((o) => !o)}>{open ? 'Close' : 'Tools'}</button>
      </div>
      {open && (
        <div style={{ marginTop: 10 }}>
          <div className="row small" style={{ marginBottom: 8 }}>
            <KeyRound size={13} />
            <span className="grow">{p.keyId ? <>Token <span className="mono faint">{p.keyHint}</span> (Keychain)</> : p.manifest?.auth?.help ?? 'No token set.'}</span>
            <button className="btn sm" onClick={async () => { const s = await promptDialog(p.manifest?.auth?.label ?? 'Access token', '', { placeholder: 'Paste token' }); if (s) await run(() => plugins.setKey(p.id, s), 'Token saved to Keychain'); }}>{p.keyId ? 'Replace' : 'Add token'}</button>
            {p.keyId && <button className="btn sm ghost danger" onClick={() => void run(() => plugins.removeKey(p.id))}>Remove</button>}
          </div>
          {p.tools.map((t) => (
            <div key={t.name} className="row small" style={{ padding: '4px 0', borderTop: '1px solid var(--border)' }}>
              <div className="grow"><span className="mono">{t.name}</span> <span className="faint">{t.description}</span></div>
              <select className="select" style={{ width: 150, height: 28, fontSize: 12.5 }} value={t.tier} onChange={(e) => void plugins.setTool(p.id, t.name, { tier: e.target.value as Tier })}>
                <option value="read">Runs automatically</option><option value="reversible">Auto (reversible)</option><option value="confirm">Ask every time</option>
              </select>
              <Toggle checked={t.enabled} onChange={(v) => void plugins.setTool(p.id, t.name, { enabled: v })} />
            </div>
          ))}
          {!p.builtin && <div className="row" style={{ marginTop: 10 }}><span className="grow" /><button className="btn sm danger" onClick={async () => (await confirmDialog(`Remove ${p.name}?`, undefined, { danger: true })) && run(() => plugins.remove(p.id))}><Trash2 size={13} /> Remove</button></div>}
        </div>
      )}
    </div>
  );
}

function AddMcp({ onClose }: { onClose: () => void }) {
  const [name, setName] = useState('');
  const [url, setUrl] = useState('');
  const [token, setToken] = useState('');
  const [header, setHeader] = useState('');
  const { run, busy } = useAction();
  return (
    <Modal title="Add MCP server" onClose={onClose} footer={<><button className="btn" onClick={onClose}>Cancel</button><button className="btn primary" disabled={busy || !url} onClick={() => void run(async () => (await plugins.addMcp(name, url, token || undefined, header || undefined), onClose()), 'MCP server added')}>Connect</button></>}>
      <Field label="Name"><input className="input" value={name} onChange={(e) => setName(e.target.value)} /></Field>
      <Field label="Server URL" hint="Streamable HTTP endpoint, e.g. https://mcp.example.com/mcp. Local stdio servers cannot run on iPadOS."><input className="input" value={url} onChange={(e) => setUrl(e.target.value)} autoCapitalize="off" /></Field>
      <Field label="Bearer token (optional)" hint="Stored in the Keychain."><input className="input mono" type="password" value={token} onChange={(e) => setToken(e.target.value)} /></Field>
      <Field label="Auth header (optional)" hint="Defaults to Authorization: Bearer <token>."><input className="input" value={header} onChange={(e) => setHeader(e.target.value)} placeholder="Authorization" /></Field>
    </Modal>
  );
}

function InstallManifest({ onClose }: { onClose: () => void }) {
  const [src, setSrc] = useState<'url' | 'paste'>('url');
  const [url, setUrl] = useState('');
  const [json, setJson] = useState('');
  const { run, busy } = useAction();
  return (
    <Modal title="Install plugin" onClose={onClose} wide footer={<><button className="btn" onClick={onClose}>Cancel</button><button className="btn primary" disabled={busy} onClick={() => void run(async () => (src === 'url' ? await plugins.installFromUrl(url) : await plugins.installManifest(json), onClose()), 'Plugin installed')}>Install</button></>}>
      <Seg value={src} onChange={setSrc} options={[{ value: 'url', label: 'From URL' }, { value: 'paste', label: 'Paste JSON' }]} />
      <div style={{ marginTop: 12 }}>
        {src === 'url' ? (
          <Field label="zino-plugin.json URL"><input className="input" value={url} onChange={(e) => setUrl(e.target.value)} /></Field>
        ) : (
          <Field label="Manifest" hint="See docs/PLUGINS.md for the format."><textarea className="input mono" rows={14} value={json} onChange={(e) => setJson(e.target.value)} placeholder={'{\n  "schema": "zino-plugin/1",\n  "id": "my-api",\n  "name": "My API",\n  "baseUrl": "https://api.example.com",\n  "auth": { "type": "bearer" },\n  "tools": [ … ]\n}'} /></Field>
        )}
      </div>
      <div className="small muted"><Link2 size={12} /> Tools that change data ask for confirmation by default.</div>
    </Modal>
  );
}
