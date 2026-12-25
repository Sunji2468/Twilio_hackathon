import { useMemo, useState } from 'react';
import { STATE_COLOR } from './neighborhood';
import OsmMap, { type TrackFocus } from './OsmMap';
import type { NodeState, VisualizationProps } from './scene';

const LEGEND: [NodeState, string][] = [['eligible', 'Eligible'], ['contacting', 'Calling'], ['accepted', 'Accepted'], ['confirmed', 'Confirmed'], ['declined', 'Declined'], ['excluded', 'Ineligible']];

/** The donation map: the restaurant, the organizations offered the food, and any reported vehicle positions, on OpenStreetMap. */
export default function TrackingVisualization({ scene, tracks, selectedOrganizationId, onSelectOrganization }: VisualizationProps) {
  const [focus, setFocus] = useState<TrackFocus>({ kind: 'all' });
  const located = useMemo(() => (tracks ?? []).filter((t) => t.position && t.state !== 'ended'), [tracks]);
  const origin = useMemo(() => ({ lat: scene.restaurant.lat ?? scene.origin?.lat ?? 0, lon: scene.restaurant.lon ?? scene.origin?.lon ?? 0, name: scene.restaurant.name }), [scene]);
  return <section aria-label="Donation map">
    <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
      <h3 className="text-base font-semibold">Where the food is going</h3>
      {located.length > 0 && <div className="flex gap-2" role="toolbar" aria-label="Map focus">
        {(['all', 'restaurant'] as const).map((k) => <button key={k} type="button" aria-pressed={focus.kind === k} onClick={() => setFocus({ kind: k })}
          className={`rounded-lg border px-2.5 py-1 text-xs font-semibold ${focus.kind === k ? 'border-forest-700 bg-forest-700 text-white' : 'border-sage-300 bg-white text-forest-800 hover:bg-sage-50'}`}>{k === 'all' ? 'Everything' : 'Restaurant'}</button>)}
      </div>}
    </div>
    <OsmMap origin={origin} organizations={scene.organizations} tracks={located} focus={focus} height={380}
      selectedOrganizationId={selectedOrganizationId} onSelectOrganization={onSelectOrganization} onSelectTrack={(pickupId) => setFocus({ kind: 'vehicle', pickupId })} />
    <p className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-forest-800/75">
      <span>{scene.disclaimer}</span>
      <span className="flex flex-wrap gap-x-3">{LEGEND.map(([s, l]) => <span key={s} className="inline-flex items-center gap-1"><i className="inline-block h-2.5 w-2.5 rounded-full" style={{ background: STATE_COLOR[s] }} />{l}</span>)}</span>
    </p>
  </section>;
}
