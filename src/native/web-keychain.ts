import { WebPlugin } from '@capacitor/core';
import type { ZinoKeychainPlugin } from './definitions';

/**
 * Web-preview keychain: secrets live only in memory for this tab and are lost on reload.
 * The iPad build uses the iOS Keychain (KeychainPlugin.swift). Nothing is written to storage.
 */
const mem = new Map<string, string>();
export const webSecretStore = {
  get: (id: string) => mem.get(id),
};

export class WebKeychain extends WebPlugin implements ZinoKeychainPlugin {
  async set(o: { id: string; secret: string }) {
    mem.set(o.id, o.secret);
  }
  async has(o: { id: string }) {
    return { exists: mem.has(o.id) };
  }
  async delete(o: { id: string }) {
    mem.delete(o.id);
  }
  async list() {
    return { ids: [...mem.keys()] };
  }
}
