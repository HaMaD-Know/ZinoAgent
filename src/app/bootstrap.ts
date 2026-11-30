import { Network } from '@capacitor/network';
import { initDatabase } from '@/database/db';
import { loadSettings } from '@/services/settings';
import { registerBuiltinTools } from '@/services/tools/builtin';
import { skills } from '@/services/skills';
import { plugins } from '@/services/plugins';
import { fileManager } from '@/services/file-manager';
import { downloads } from '@/services/download-manager';
import { generation } from '@/services/generation';
import { startResourceMonitoring } from '@/services/resources';
import { useApp, settingsNow } from '@/state/app';
import { log } from '@/lib/log';
import { toAppError } from '@/lib/errors';

let started: Promise<void> | null = null;

/** Starts every subsystem once, in dependency order. Failures of optional parts are logged, not fatal. */
export function bootstrap(): Promise<void> {
  return (started ??= run());
}

async function run() {
  await initDatabase();
  const settings = await loadSettings();
  useApp.getState().setReady(settings);
  registerBuiltinTools();
  const optional = async (name: string, f: () => Promise<unknown>) => {
    try {
      await f();
    } catch (e) {
      log.warn('boot', `${name}: ${toAppError(e).message}`);
    }
  };
  await optional('skills', () => skills.seed());
  await optional('plugins', () => plugins.init());
  await optional('folders', () => fileManager.refreshFolders());
  await optional('downloads', () => downloads.load());
  await optional('generation', () => generation.load());
  startResourceMonitoring(() => settingsNow().resources.autoUnloadIdleMinutes);
  await optional('network', async () => {
    const st = await Network.getStatus();
    useApp.getState().setOnline(st.connected);
    await Network.addListener('networkStatusChange', (s) => useApp.getState().setOnline(s.connected));
  });
  log.info('boot', 'ZinoAgent started');
}
