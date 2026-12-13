import { resolveStyles, type UINode } from '../src/core/node.js';
import { computeLayout } from '../src/layout/flex.js';
import { MonospaceMeasurer } from '../src/text/text.js';
import { buildDrawList, DrawList } from '../src/render/drawlist.js';

/** 14px text => 7px per character, 18px line height. */
export const measurer = new MonospaceMeasurer(0.5);

export function layout(root: UINode, width = 800, height = 600): UINode {
  resolveStyles(root);
  computeLayout(root, width, height, measurer);
  return root;
}

export function paint(root: UINode, width = 800, height = 600): DrawList {
  layout(root, width, height);
  const list = new DrawList();
  buildDrawList(root, list, { width, height, dpr: 1, glyphs: measurer });
  return list;
}

export function rect(n: UINode) {
  return { x: n.layout.x, y: n.layout.y, w: n.layout.width, h: n.layout.height };
}
