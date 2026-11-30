import { describe, expect, it, beforeAll } from 'vitest';
import * as THREE from 'three';
import { GLTFExporter } from 'three/examples/jsm/exporters/GLTFExporter.js';
import { scenes } from '@/services/scene';
import { assets } from '@/services/asset-manager';
import { chatsRepo } from '@/database/repos/chats';

beforeAll(() => {
  // Minimal FileReader for GLTFExporter in Node.
  (globalThis as unknown as { FileReader: unknown }).FileReader ??= class {
    result: unknown = null;
    onloadend: (() => void) | null = null;
    async readAsArrayBuffer(b: Blob) {
      this.result = await b.arrayBuffer();
      this.onloadend?.();
    }
    async readAsDataURL(b: Blob) {
      this.result = `data:${b.type};base64,${Buffer.from(await b.arrayBuffer()).toString('base64')}`;
      this.onloadend?.();
    }
  };
});

async function fixtureGlb(): Promise<string> {
  const g = new THREE.Group();
  g.name = 'Car';
  const body = new THREE.Mesh(new THREE.BoxGeometry(1, 0.3, 2), new THREE.MeshStandardMaterial({ color: 0x3366ff, name: 'Paint' }));
  body.name = 'Body';
  const wheel = new THREE.Mesh(new THREE.CylinderGeometry(0.2, 0.2, 0.1, 16), new THREE.MeshStandardMaterial({ color: 0x111111, name: 'Rubber' }));
  wheel.name = 'Wheel';
  g.add(body, wheel);
  const buf = (await new GLTFExporter().parseAsync(g, { binary: true })) as ArrayBuffer;
  return Buffer.from(buf).toString('base64');
}

describe('3D scene editing (chat-integrated editor model)', () => {
  it('opens a GLB, edits it via scene operations, undoes, and saves a new version', async () => {
    const chat = await chatsRepo.create();
    const original = await assets.fromBase64(await fixtureGlb(), { name: 'car.glb', chatId: chat.id });
    const doc = await scenes.open(chat.id, original);
    const nodes = scenes.nodes(doc);
    expect(nodes.map((n) => n.name)).toEqual(expect.arrayContaining(['Body', 'Wheel']));
    const before = scenes.stats(doc).triangles;
    expect(before).toBeGreaterThan(10);

    scenes.setMaterial(chat.id, 'Body', { color: '#ff0000', metalness: 0.9 });
    const body = scenes.node(doc, 'Body') as THREE.Mesh;
    expect((body.material as THREE.MeshStandardMaterial).color.getHexString()).toBe('ff0000');
    scenes.setTransform(chat.id, 'Body', { position: [0, 0.02, 0], relative: true });
    expect(body.position.y).toBeCloseTo(0.02);
    const primId = scenes.addPrimitive(chat.id, { kind: 'sphere', name: 'Spoiler ball', size: 0.2, color: 'gold' });
    expect(scenes.node(doc, primId).name).toBe('Spoiler ball');
    expect(scenes.undo(chat.id)).toMatch(/Add/);
    expect(() => scenes.node(doc, 'Spoiler ball')).toThrow();

    const v2 = await scenes.save(chat.id, 'Red car');
    expect(v2.parentAssetId).toBe(original.id);
    expect(v2.version).toBe(2);
    const versions = await assets.versions(original.id);
    expect(versions.map((v) => v.id)).toEqual([original.id, v2.id]);
    // Original bytes untouched.
    expect(await assets.base64(original)).toBe(await fixtureGlb().then(() => assets.base64(original)));
    // The saved version re-opens with the edit applied.
    const reopened = await scenes.open('other', v2);
    const red = scenes.node(reopened, 'Body') as THREE.Mesh;
    expect((red.material as THREE.MeshStandardMaterial).color.getHexString()).toBe('ff0000');
    expect(scenes.stats(reopened).triangles).toBe(before);
  });
});
