import type { ToolDef } from '../tools/types';
import { arr, bool, fail, num, obj, ok, str } from '../tools/types';
import { scenes } from './index';
import { assets } from '../asset-manager';
import { events } from '@/lib/events';

const vec3 = (d: string) => arr({ type: 'number' }, `${d} [x, y, z]`);
const has = (c: { chatId: string }) => !!scenes.doc(c.chatId);

export const sceneTools: ToolDef[] = [
  {
    name: 'scene_open', title: 'Open 3D model', source: 'scene', tier: 'read', renderer: 'model3d',
    description: 'Open a 3D model asset in this chat’s 3D editor (dock) so it can be inspected and edited.',
    parameters: obj({ asset_id: str('Asset id of a 3D model') }, ['asset_id']),
    describe: (a) => `Open 3D model ${a.asset_id}`,
    handler: async (a, c) => {
      const asset = await assets.get(String(a.asset_id));
      if (!asset) return fail('Asset not found.');
      const doc = await scenes.open(c.chatId, asset);
      events.emit('dock:open', { chatId: c.chatId, tab: 'threeD' });
      const s = scenes.stats(doc);
      return ok(`Opened ${asset.name}: ${s.meshes} meshes, ${s.triangles} triangles, ${s.materials} materials. Size ${s.size.x}×${s.size.y}×${s.size.z}.`, { stats: s }, [asset.id]);
    },
  },
  {
    name: 'scene_list_nodes', title: 'List scene nodes', source: 'scene', tier: 'read', renderer: 'json', available: has,
    description: 'List the node hierarchy of the open 3D model with ids, names, triangle counts and materials.',
    parameters: obj({}), describe: () => 'List scene nodes',
    handler: async (_a, c) => {
      const doc = scenes.require(c.chatId);
      const n = scenes.nodes(doc);
      return ok(n.slice(0, 400).map((x) => `${'  '.repeat(x.depth)}${x.id} “${x.name}” ${x.type}${x.triangles ? ` ${x.triangles} tris` : ''}${x.materials.length ? ` [${x.materials.join(', ')}]` : ''}${x.visible ? '' : ' (hidden)'}`).join('\n'), n);
    },
  },
  {
    name: 'scene_stats', title: 'Model statistics', source: 'scene', tier: 'read', renderer: 'json', available: has,
    description: 'Mesh, vertex, triangle, material, texture counts and bounding size of the open model.',
    parameters: obj({}), describe: () => 'Model statistics',
    handler: async (_a, c) => {
      const s = scenes.stats(scenes.require(c.chatId));
      return ok(JSON.stringify(s), s);
    },
  },
  {
    name: 'scene_set_transform', title: 'Move / rotate / scale', source: 'scene', tier: 'reversible', renderer: 'text', available: has,
    description: 'Set or adjust a node’s position (scene units, GLB = metres), rotation (degrees) and scale. relative=true adds/multiplies.',
    parameters: obj({ node: str('Node id or exact name'), position: vec3('Position'), rotation_deg: vec3('Rotation in degrees'), scale: { type: 'number', description: 'Uniform scale' }, scale_xyz: vec3('Per-axis scale'), relative: bool('Apply relative to current values') }, ['node']),
    describe: (a) => `Transform ${a.node}`,
    handler: async (a, c) => {
      const o = scenes.setTransform(c.chatId, String(a.node), {
        position: a.position as number[] | undefined, rotationDeg: a.rotation_deg as number[] | undefined,
        scale: (a.scale_xyz as number[] | undefined) ?? (a.scale as number | undefined), relative: !!a.relative,
      });
      return ok(`${o.name}: position ${o.position.toArray().map((v) => +v.toFixed(4)).join(', ')}, scale ${o.scale.toArray().map((v) => +v.toFixed(3)).join(', ')}. (undo with scene_undo)`);
    },
  },
  {
    name: 'scene_set_material', title: 'Edit material', source: 'scene', tier: 'reversible', renderer: 'text', available: has,
    description: 'Change colour/metalness/roughness/emissive/opacity of every mesh under a node. Textures and UVs are preserved.',
    parameters: obj({ node: str('Node id or name ("root" for everything)'), color: str('#rrggbb or CSS colour'), metalness: num('0-1'), roughness: num('0-1'), emissive: str('Emissive colour'), opacity: num('0-1') }, ['node']),
    describe: (a) => `Material of ${a.node}${a.color ? ` → ${a.color}` : ''}`,
    handler: async (a, c) => {
      const n = scenes.setMaterial(c.chatId, String(a.node), { color: a.color as string, metalness: a.metalness as number, roughness: a.roughness as number, emissive: a.emissive as string, opacity: a.opacity as number });
      return ok(`Updated materials on ${n} mesh(es).`);
    },
  },
  {
    name: 'scene_add_primitive', title: 'Add shape or light', source: 'scene', tier: 'reversible', renderer: 'text', available: has,
    description: 'Add a box, sphere, cylinder, cone, torus, plane or point light.',
    parameters: obj({ kind: str('Kind', { enum: ['box', 'sphere', 'cylinder', 'cone', 'torus', 'plane', 'light'] }), name: str('Name'), size: num('Size in scene units'), position: vec3('Position'), color: str('Colour'), parent: str('Parent node') }, ['kind']),
    describe: (a) => `Add ${a.kind}`,
    handler: async (a, c) => ok(`Added node ${scenes.addPrimitive(c.chatId, { kind: String(a.kind), name: a.name as string, size: a.size as number, position: a.position as number[], color: a.color as string, parent: a.parent as string })}.`),
  },
  {
    name: 'scene_delete_node', title: 'Delete node', source: 'scene', tier: 'reversible', renderer: 'text', available: has,
    description: 'Remove a node from the open scene (undoable; the saved original asset is unaffected).',
    parameters: obj({ node: str('Node id or name') }, ['node']), describe: (a) => `Delete node ${a.node}`,
    handler: async (a, c) => (scenes.remove(c.chatId, String(a.node)), ok('Deleted (undo with scene_undo).')),
  },
  {
    name: 'scene_duplicate', title: 'Duplicate node', source: 'scene', tier: 'reversible', renderer: 'text', available: has,
    description: 'Duplicate a node, optionally offset.',
    parameters: obj({ node: str('Node id or name'), offset: vec3('Offset') }, ['node']), describe: (a) => `Duplicate ${a.node}`,
    handler: async (a, c) => ok(`New node ${scenes.duplicate(c.chatId, String(a.node), a.offset as number[] | undefined)}.`),
  },
  {
    name: 'scene_rename_node', title: 'Rename node', source: 'scene', tier: 'reversible', renderer: 'text', available: has,
    description: 'Rename a node.', parameters: obj({ node: str('Node'), name: str('New name') }, ['node', 'name']), describe: (a) => `Rename ${a.node} → ${a.name}`,
    handler: async (a, c) => (scenes.rename(c.chatId, String(a.node), String(a.name)), ok('Renamed.')),
  },
  {
    name: 'scene_set_visible', title: 'Show / hide node', source: 'scene', tier: 'reversible', renderer: 'text', available: has,
    description: 'Show or hide a node.', parameters: obj({ node: str('Node'), visible: bool('Visible') }, ['node', 'visible']), describe: (a) => `${a.visible ? 'Show' : 'Hide'} ${a.node}`,
    handler: async (a, c) => (scenes.setVisible(c.chatId, String(a.node), !!a.visible), ok('Done.')),
  },
  {
    name: 'scene_undo', title: 'Undo scene edit', source: 'scene', tier: 'reversible', renderer: 'text', available: has,
    description: 'Undo the last edit in the 3D editor.', parameters: obj({}), describe: () => 'Undo last 3D edit',
    handler: async (_a, c) => {
      const l = scenes.undo(c.chatId);
      return l ? ok(`Undid: ${l}`) : fail('Nothing to undo.');
    },
  },
  {
    name: 'scene_save', title: 'Save 3D version', source: 'scene', tier: 'reversible', renderer: 'model3d', available: has,
    description: 'Export the edited model as a new GLB asset version linked to the original (the original is never overwritten).',
    parameters: obj({ name: str('Optional name') }), describe: () => 'Save new 3D version',
    handler: async (a, c) => {
      const asset = await scenes.save(c.chatId, a.name as string | undefined, c.messageId);
      return ok(`Saved ${asset.name} as version ${asset.version} (asset ${asset.id}).`, { asset }, [asset.id]);
    },
  },
];
