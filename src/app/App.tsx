import { useEffect, useState } from 'react';
import { HashRouter, NavLink, Navigate, Route, Routes, useLocation, useMatch } from 'react-router-dom';
import { MessageSquare, Image as ImageIcon, Box, Film, Cpu, Library, Settings as SettingsIcon, PanelLeftClose, PanelLeftOpen, WifiOff, Thermometer } from 'lucide-react';
import { bootstrap } from './bootstrap';
import { useApp } from '@/state/app';
import { useResources } from '@/services/resources';
import { useTasks } from '@/services/generation';
import { AgentPage } from './Agent/AgentPage';
import { ImageStudio } from './Images/ImageStudio';
import { ThreeDStudio } from './ThreeDStudio/ThreeDStudio';
import { VideoStudio } from './VideoStudio/VideoStudio';
import { ModelsPage } from './Models/ModelsPage';
import { AssetsPage } from './Assets/AssetsPage';
import { SettingsPage } from './Settings/SettingsPage';
import { DialogHost, Toasts, Spinner } from '@/components/ui';
import { GlobalApprovals } from '@/components/Approval';

const NAV = [
  { to: '/agent', label: 'Agent', icon: MessageSquare },
  { to: '/images', label: 'Images', icon: ImageIcon },
  { to: '/3d', label: '3D Studio', icon: Box },
  { to: '/video', label: 'Video Studio', icon: Film },
  { to: '/models', label: 'Models', icon: Cpu },
  { to: '/assets', label: 'Assets', icon: Library },
  { to: '/settings', label: 'Settings', icon: SettingsIcon },
];

function Sidebar() {
  const [collapsed, setCollapsed] = useState(false);
  const online = useApp((s) => s.online);
  const thermal = useResources((s) => s.snapshot?.thermalState);
  const running = useTasks((s) => s.tasks.filter((t) => t.status === 'running' || t.status === 'queued').length);
  return (
    <nav className={`sidebar ${collapsed ? 'collapsed' : ''}`} aria-label="Main">
      <div className="brand">
        <div className="logo">Z</div>
        <span className="brand-name">ZinoAgent</span>
      </div>
      {NAV.map(({ to, label, icon: Icon }) => (
        <NavLink key={to} to={to} className={({ isActive }) => `nav-item ${isActive ? 'active' : ''}`} title={label}>
          <Icon size={19} />
          <span className="nav-label grow">{label}</span>
          {to === '/assets' && running > 0 && <span className="badge accent nav-label">{running}</span>}
        </NavLink>
      ))}
      <div className="sidebar-footer">
        {!online && <div className="row small" style={{ color: 'var(--warn)', padding: '0 6px' }} title="Offline"><WifiOff size={15} /><span className="sidebar-footer-text">Offline — on-device only</span></div>}
        {(thermal === 'serious' || thermal === 'critical') && <div className="row small" style={{ color: 'var(--danger)', padding: '0 6px' }}><Thermometer size={15} /><span className="sidebar-footer-text">Device is {thermal}</span></div>}
        <button className="nav-item" onClick={() => setCollapsed((c) => !c)} aria-label="Collapse sidebar">
          {collapsed ? <PanelLeftOpen size={18} /> : <PanelLeftClose size={18} />}
          <span className="nav-label">Collapse</span>
        </button>
      </div>
    </nav>
  );
}

function Theme() {
  const theme = useApp((s) => s.settings.theme);
  useEffect(() => {
    if (theme === 'system') document.documentElement.removeAttribute('data-theme');
    else document.documentElement.setAttribute('data-theme', theme);
  }, [theme]);
  return null;
}

function Approvals() {
  const loc = useLocation();
  const m = useMatch('/agent/:chatId');
  void loc;
  return <GlobalApprovals visibleChatId={m?.params.chatId ?? null} />;
}

export function App() {
  const ready = useApp((s) => s.ready);
  const bootError = useApp((s) => s.bootError);
  useEffect(() => {
    bootstrap().catch((e) => useApp.getState().setBootError(e instanceof Error ? e.message : String(e)));
  }, []);
  if (bootError)
    return (
      <div className="empty" style={{ paddingTop: 120 }}>
        <h2>ZinoAgent could not start</h2>
        <p className="error-box" style={{ maxWidth: 520, margin: '12px auto' }}>{bootError}</p>
        <button className="btn" onClick={() => location.reload()}>Retry</button>
      </div>
    );
  if (!ready)
    return (
      <div className="empty" style={{ paddingTop: 160 }}>
        <Spinner size={22} />
        <div className="small" style={{ marginTop: 10 }}>Starting ZinoAgent…</div>
      </div>
    );
  return (
    <HashRouter>
      <Theme />
      <div className="app">
        <Sidebar />
        <main className="main">
          <Routes>
            <Route path="/" element={<Navigate to="/agent" replace />} />
            <Route path="/agent" element={<AgentPage />} />
            <Route path="/agent/:chatId" element={<AgentPage />} />
            <Route path="/images" element={<div className="page"><div className="page-header"><h1>Image Studio</h1></div><div className="page-body flush"><ImageStudio /></div></div>} />
            <Route path="/3d" element={<div className="page"><div className="page-header"><h1>3D Studio</h1></div><div className="page-body flush"><ThreeDStudio /></div></div>} />
            <Route path="/video" element={<div className="page"><div className="page-header"><h1>Video Studio</h1></div><div className="page-body flush"><VideoStudio /></div></div>} />
            <Route path="/models" element={<ModelsPage />} />
            <Route path="/assets" element={<AssetsPage />} />
            <Route path="/settings" element={<SettingsPage />} />
            <Route path="*" element={<Navigate to="/agent" replace />} />
          </Routes>
        </main>
      </div>
      <Approvals />
      <DialogHost />
      <Toasts />
    </HashRouter>
  );
}
