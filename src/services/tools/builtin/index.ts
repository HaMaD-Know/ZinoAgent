import { toolRegistry } from '../registry';
import { fileTools } from './files';
import { memoryTools } from './memory';
import { generationTools } from './generation';
import { skillTools } from './skills';
import { terminalTool } from '../../terminal/tool';
import { browserTools } from '../../browser';
import { sceneTools } from '../../scene/tools';

let done = false;
/** Registers every built-in tool family into the single shared registry. Plugins/MCP add theirs at runtime. */
export function registerBuiltinTools() {
  if (done) return;
  done = true;
  toolRegistry.registerAll([...fileTools, ...memoryTools, ...generationTools, ...skillTools, terminalTool, ...browserTools, ...sceneTools]);
}
