import type { NodeState, RescueScene, SceneNode } from './scene';
export type Position = [number, number, number];
export const STATE_COLOR: Record<NodeState, string> = {
  source: '#cf8d32', excluded: '#9ca69c', eligible: '#7e9979', contacting: '#348acc', declined: '#bb6558',
  no_answer: '#c48d35', callback: '#c48d35', accepted: '#246248', confirmed: '#246248', en_route: '#348acc',
  arrived: '#348acc', collected: '#246248', completed: '#246248', cancelled: '#bb6558',
};
/** Display-only block layout. Never interprets miniature streets as real routes or distances. */
export function neighborhoodLayout(scene: RescueScene): Map<string, Position> {
  const result = new Map<string, Position>([['restaurant', [0, 0, 5.5]]]);
  const sorted = [...scene.organizations].sort((a,b) => a.organizationId! - b.organizationId!);
  const columns = Math.max(3, Math.ceil(Math.sqrt(sorted.length + 1)));
  const slots: Position[] = [];
  for (let row = 0; row < Math.ceil((sorted.length + 1) / columns); row++)
    for (let col = 0; col < columns; col++) {
      const x = (col - Math.floor(columns / 2)) * 10;
      const z = 5.5 - row * 11;
      if (x !== 0 || z !== 5.5) slots.push([x, 0, z]);
    }
  sorted.forEach((node, i) => result.set(node.id, slots[i]));
  return result;
}
export function buildingAsset(node: SceneNode) {
  if (node.kind === 'restaurant') return 'restaurant';
  if (/kitchen|meal/i.test(node.name)) return 'kitchen';
  if (/shelter|haven|housing|outreach/i.test(node.name)) return 'shelter';
  return 'foodbank';
}
/** Illustrative van motion only for simulated pickups, and never when real GPS exists for that organization. */
export function canAnimatePickup(scene: RescueScene, node: SceneNode, realGps?: Set<number>) {
  return scene.simulated && node.movementReported && node.state === 'en_route' && !(node.organizationId != null && realGps?.has(node.organizationId));
}
