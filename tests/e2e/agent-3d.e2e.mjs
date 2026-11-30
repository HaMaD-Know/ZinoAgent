// End-to-end: one chat — ask for a 3D model (mock OpenAI-compatible chat + mock Meshy), the inline
// 3D card renders, "make it red" edits through scene tools, save creates v2, Assets shows both
// versions linked to the chat, and the terminal lists them. Run: npm run e2e (needs `npm run dev`).
import { createRequire } from 'node:module';
const { chromium } = createRequire(import.meta.url)('playwright');
import * as THREE from 'three';
import { GLTFExporter } from 'three/examples/jsm/exporters/GLTFExporter.js';

globalThis.FileReader ??= class {
  async readAsArrayBuffer(b) { this.result = await b.arrayBuffer(); this.onloadend?.(); }
  async readAsDataURL(b) { this.result = `data:${b.type};base64,${Buffer.from(await b.arrayBuffer()).toString('base64')}`; this.onloadend?.(); }
};
const g = new THREE.Group(); g.name = 'Car';
const body = new THREE.Mesh(new THREE.BoxGeometry(1, 0.3, 2), new THREE.MeshStandardMaterial({ color: 0x2255ee, name: 'Paint' })); body.name = 'Body';
const wheel = new THREE.Mesh(new THREE.CylinderGeometry(0.2, 0.2, 0.1, 16), new THREE.MeshStandardMaterial({ color: 0x111111 })); wheel.name = 'Wheel';
g.add(body, wheel);
const glb = Buffer.from(await new GLTFExporter().parseAsync(g, { binary: true }));

const BASE = process.env.E2E_URL ?? 'http://localhost:5174';
const OUT = process.env.E2E_SHOTS ?? null;
const sse = (chunks) => chunks.map((c) => `data: ${JSON.stringify(c)}\n\n`).join('') + 'data: [DONE]\n\n';
const text = (t) => sse([{ choices: [{ delta: { content: t } }] }, { choices: [{ delta: {}, finish_reason: 'stop' }] }]);
const call = (name, args) => sse([{ choices: [{ delta: { tool_calls: [{ index: 0, id: `c_${name}_${Date.now()}`, function: { name, arguments: JSON.stringify(args) } }] } }] }, { choices: [{ delta: {}, finish_reason: 'tool_calls' }] }]);

const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1366, height: 1024 } });
const errors = [];
page.on('pageerror', (e) => errors.push(e.message));

await page.route('http://mock.local/**', async (route) => {
  const req = route.request();
  const url = new URL(req.url());
  if (url.pathname === '/v1/models') return route.fulfill({ json: { data: [{ id: 'mock-agent', context_length: 32000, supported_parameters: ['tools'] }] } });
  if (url.pathname === '/v1/chat/completions') {
    const body = JSON.parse(req.postData());
    const msgs = body.messages;
    const lastUser = [...msgs].reverse().find((m) => m.role === 'user')?.content ?? '';
    const tail = msgs.slice(msgs.findLastIndex((m) => m.role === 'user') + 1);
    const done = new Set(tail.filter((m) => m.role === 'tool').map((m) => tail.find((a) => a.tool_calls?.some((c) => c.id === m.tool_call_id))?.tool_calls.find((c) => c.id === m.tool_call_id).function.name));
    const allText = msgs.map((m) => (typeof m.content === 'string' ? m.content : '')).join('\n');
    let out;
    if (/short chat title/i.test(msgs[0]?.content ?? '')) out = text('Race car model');
    else if (/race car/i.test(lastUser)) out = done.has('model3d_generate') ? text('Here is your race car model.') : call('model3d_generate', { prompt: 'vintage race car' });
    else if (/red/i.test(lastUser)) {
      const assetId = allText.match(/asset (asset_[a-z0-9]+)/)?.[1];
      if (!done.has('scene_open')) out = call('scene_open', { asset_id: assetId });
      else if (!done.has('scene_set_material')) out = call('scene_set_material', { node: 'Body', color: '#ff0000' });
      else if (!done.has('scene_save')) out = call('scene_save', { name: 'Red race car' });
      else out = text('Done — the body is red and saved as version 2.');
    } else out = text('OK');
    return route.fulfill({ status: 200, headers: { 'content-type': 'text/event-stream' }, body: out });
  }
  if (url.pathname === '/openapi/v2/text-to-3d' && req.method() === 'POST') return route.fulfill({ json: { result: 'job1' } });
  if (url.pathname === '/openapi/v2/text-to-3d/job1') return route.fulfill({ json: { status: 'SUCCEEDED', progress: 100, model_urls: { glb: 'http://mock.local/car.glb' } } });
  if (url.pathname === '/car.glb') return route.fulfill({ status: 200, headers: { 'content-type': 'model/gltf-binary' }, body: glb });
  return route.fulfill({ status: 404, body: 'not mocked' });
});

const step = (s) => console.log(`✓ ${s}`);
await page.goto(`${BASE}/#/agent`);
await page.waitForSelector('.chat-header', { timeout: 60000 }).catch(async (e) => { if (OUT) await page.screenshot({ path: OUT + '/e2e-fail.png' }); console.log(errors); throw e; });
// Configure providers through the real services (same module instances as the running app).
await page.evaluate(async () => {
  const { providers } = await import('/src/services/provider-manager/index.ts');
  const { useApp } = await import('/src/state/app.ts');
  const chat = await providers.create({ kind: 'openai-compatible', category: 'chat', name: 'Mock LLM', baseUrl: 'http://mock.local/v1' });
  await providers.refreshModels(chat.id);
  const meshy = await providers.create({ kind: 'meshy', category: 'threeD', baseUrl: 'http://mock.local' });
  await providers.addKey(meshy.id, 'msy_test_key_123456');
  useApp.getState().setStudioModel('chat', { source: 'online', providerId: chat.id, modelId: 'mock-agent' });
  useApp.getState().setStudioModel('threeD', { source: 'online', providerId: meshy.id, modelId: 'meshy-5' });
});
step('providers configured (mock chat + mock Meshy)');

await page.click('button:has-text("New")');
await page.waitForTimeout(500);
await page.fill('.composer textarea', 'Make a 3D model of a vintage race car');
await page.keyboard.press('Enter');
await page.waitForSelector('.approval', { timeout: 15000 });
step('paid online generation asked for approval');
await page.click('.approval button:has-text("Allow")');
await page.waitForSelector('.model-inline canvas', { timeout: 30000 }).catch(async (e) => { if (OUT) await page.screenshot({ path: OUT + '/e2e-fail.png' }); console.log(errors, await page.evaluate(async () => { const { useTasks } = await import('/src/services/generation/index.ts'); return JSON.stringify(useTasks.getState().tasks); })); throw e; });
await page.waitForSelector('text=Here is your race car model.', { timeout: 30000 });
step('3D model generated and rendered inline in the chat');
if (OUT) await page.screenshot({ path: `${OUT}/e2e-1-inline-3d.png` });

await page.fill('.composer textarea', 'Make the body red');
await page.keyboard.press('Enter');
await page.waitForSelector('text=saved as version 2', { timeout: 30000 });
step('"make it red" applied via scene tools and saved');
await page.waitForSelector('.dock .viewer canvas', { timeout: 10000 });
step('3D editor opened in this chat’s dock');
if (OUT) await page.screenshot({ path: `${OUT}/e2e-2-dock-editor.png` });

const check = await page.evaluate(async () => {
  const { assets } = await import('/src/services/asset-manager/index.ts');
  const { scenes } = await import('/src/services/scene/index.ts');
  const list = await assets.list({ kind: 'model3d' });
  const v2 = list.find((a) => a.version === 2);
  const versions = v2 ? await assets.versions(v2.id) : [];
  const doc = await scenes.open('verify', v2);
  const bodyNode = scenes.node(doc, 'Body');
  return { count: list.length, versions: versions.map((v) => v.version), chatLinked: !!v2?.chatId && versions.every((v) => v.chatId === v2.chatId), color: bodyNode.material.color.getHexString() };
});
if (check.count < 2 || check.versions.join() !== '1,2' || !check.chatLinked || check.color !== 'ff0000') throw new Error('Asset verification failed: ' + JSON.stringify(check));
step(`Assets hold original + v2 linked to the chat; v2 body colour #${check.color}`);

await page.click('.dock-tabs button:has-text("Terminal")');
await page.fill('.terminal input', 'assets race');
await page.keyboard.press('Enter');
await page.waitForSelector('.terminal .l-out:has-text("v2")', { timeout: 5000 });
step('terminal lists both versions');
if (OUT) await page.screenshot({ path: `${OUT}/e2e-3-terminal.png` });

await page.goto(`${BASE}/#/assets`);
await page.waitForTimeout(800);
const tiles = await page.locator('.grid-thumbs .card').count();
if (tiles < 2) throw new Error('Assets page shows ' + tiles);
step(`Assets page shows ${tiles} items`);
if (OUT) await page.screenshot({ path: `${OUT}/e2e-4-assets.png` });

if (errors.length) throw new Error('Page errors: ' + errors.join(' | '));
await browser.close();
console.log('E2E PASSED');
