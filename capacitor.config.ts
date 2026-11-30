import type { CapacitorConfig } from '@capacitor/cli';

const config: CapacitorConfig = {
  appId: 'com.zinoagent.app',
  appName: 'ZinoAgent',
  webDir: 'dist',
  ios: {
    contentInset: 'never',
    scheme: 'ZinoAgent',
    limitsNavigationsToAppBoundDomains: false,
  },
};

export default config;
