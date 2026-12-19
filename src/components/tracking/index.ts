import type { ComponentType } from 'react';
import SchematicMap2D from './SchematicMap2D';
import type { VisualizationProps } from './scene';

export { buildScene } from './scene';
export type { RescueScene, VisualizationProps } from './scene';

/**
 * The single place that chooses the tracking visualization.
 * To add a 3D digital twin later, implement a component with `VisualizationProps`
 * (lazy-load it if it is heavy) and export it here. No page, hook or API changes are needed.
 * Event contract: docs/VISUALIZATION_EVENTS.md.
 */
export const TrackingVisualization: ComponentType<VisualizationProps> = SchematicMap2D;
