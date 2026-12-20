import { useState, type CSSProperties } from 'react';
import { Check, ChevronDown, ChevronUp, Clock3, Leaf, Link2, Package, PhoneCall, Truck, Utensils, X } from 'lucide-react';
import type { RescueScene, SceneNode } from './scene';
import { callLabel, donationLabel, fmtTime } from '../../lib/format';
import { rescueMetrics, rescueMilestones } from './trackingProgress';
import { STATE_COLOR } from './neighborhood';

export function TrackingMetrics({ scene }: { scene: RescueScene }) {
  const metrics = rescueMetrics(scene), unit = scene.totals.unit, offered = scene.totals.offered;
  return <dl className="twin-metrics" aria-label="Rescue metrics">
    {[
      { key: 'available', label: `Available ${unit}`, value: metrics.available, Icon: Package, hint: 'Still unclaimed', share: metrics.available },
      { key: 'matched', label: `Matched ${unit}`, value: metrics.matched, Icon: Link2, hint: `of ${offered} offered`, share: metrics.matched },
      { key: 'pickups', label: 'Active pickups', value: metrics.activePickups, Icon: Truck, hint: 'Status reported', share: null },
      { key: 'rescued', label: `Rescued ${unit}`, value: metrics.rescued, Icon: Leaf, hint: 'Handover confirmed', share: metrics.rescued },
    ].map(({key,label,value,Icon,hint,share}) => <div className={`twin-metric ${key}`} key={key} data-metric={key}><Icon size={16}/><div><dt>{label}</dt><dd>{value}<small>{hint}</small></dd>
      <span className={`twin-metric-bar ${share == null ? 'empty' : ''}`} aria-hidden><i style={{width:`${share != null && offered > 0 ? Math.min(100,share/offered*100) : 0}%`}}/></span></div></div>)}
  </dl>;
}
export function TrackingPanels({ scene, selected, onSelect, onClear }: { scene: RescueScene; selected?: SceneNode; onSelect: (node: SceneNode) => void; onClear: () => void }) {
  const [showAll, setShowAll] = useState(false);
  const recipients = scene.organizations.filter(n => showAll || n.state !== 'excluded' || selected?.id === n.id);
  const excluded = scene.organizations.filter(n => n.state === 'excluded').length;
  const pct = (n: number) => scene.totals.offered > 0 ? Math.max(0, Math.min(100, n / scene.totals.offered * 100)) : 0;
  return <div className="twin-panels">
    <aside className="twin-donation twin-summary twin-glass" aria-label="Restaurant donation details">
      <div className="twin-panel-heading"><span><Utensils size={12}/> Restaurant donation</span><em className={scene.urgent ? 'urgent' : ''}>{scene.urgent ? 'Urgent' : scene.ref}</em></div>
      <button className="twin-donor-name" onClick={()=>onSelect(scene.restaurant)}>{scene.restaurant.name}</button>
      <p className="twin-food" title={scene.foodSummary}>{scene.foodSummary || 'Donation registered'}</p>
      <div className="twin-donation-amount"><b>{scene.totals.offered}</b><span>{scene.totals.unit} offered<small>{scene.totals.matched} allocated · {scene.totals.available ?? Math.max(0,scene.totals.offered-scene.totals.matched)} unclaimed</small></span></div>
      <span className="twin-alloc-bar" aria-hidden><i className="collected" style={{width:`${pct(scene.totals.collected)}%`}}/><i style={{width:`${pct(scene.totals.matched-scene.totals.collected)}%`}}/></span>
      <div className="twin-donation-deadline"><Clock3 size={12}/>{scene.pickupDeadline ? `Pickup by ${fmtTime(scene.pickupDeadline)}` : 'Deadline unavailable'}</div>
    </aside>
    <aside className="twin-responses twin-glass" aria-label="Recipient responses">
      <div className="twin-panel-heading"><span><PhoneCall size={12}/> Recipient responses</span><em>{recipients.length}</em></div>
      <div className="twin-response-list">
        {!recipients.length && <p className="twin-empty">Waiting for matching results.</p>}
        {recipients.map(node => <button key={node.id} className={`twin-response ${selected?.id===node.id ? 'selected' : ''}`} onClick={()=>onSelect(node)} aria-label={`Recipient details: ${node.name}`}>
          <span className="twin-response-name"><i style={{background:STATE_COLOR[node.state]}}/><strong>{node.name}</strong></span>
          <span className="twin-response-status"><em className={`twin-chip ${node.state}`} style={{color:STATE_COLOR[node.state],background:`${STATE_COLOR[node.state]}17`}}>{node.state==='contacting' && <PhoneCall size={9}/>}{node.state==='excluded' ? 'Ineligible' : node.callStatus ? callLabel(node.callStatus) : node.stateLabel}</em><b>{node.quantity != null ? `${node.quantity} ${scene.totals.unit}` : '—'}</b></span>
          <span className="twin-response-eta"><Truck size={10}/>{['completed','collected','cancelled'].includes(node.state) ? node.stateLabel : node.estimatedPickupAt ? `Est. pickup ${fmtTime(node.estimatedPickupAt)}` : 'Pickup time not set'}</span>
        </button>)}
      </div>
      {excluded > 0 && <button className="twin-show-all" onClick={()=>setShowAll(!showAll)}>{showAll ? 'Show active candidates' : `${excluded} ineligible · show all`}{showAll ? <ChevronUp size={12}/> : <ChevronDown size={12}/>}</button>}

    </aside>
      {selected?.kind==='organization' && <aside className="twin-info twin-glass" aria-label="Selected recipient details"><button className="twin-close" aria-label="Close building details" onClick={onClear}><X size={12}/></button><span style={{color:STATE_COLOR[selected.state]}}>{selected.stateLabel}</span><strong>{selected.name}</strong><p>{selected.quantity==null ? 'No allocation' : `${selected.quantity} ${scene.totals.unit} allocated`} · {selected.distanceMiles} mi straight-line</p>{selected.detail && <p>{selected.detail}</p>}</aside>}
  </div>;
}
export function RescueTimeline({ scene }: { scene: RescueScene }) {
  const steps = rescueMilestones(scene);
  // Track fill follows reported milestones only, never elapsed time or simulated travel.
  const reached = steps.reduce((last, step, i) => step.state === 'pending' ? last : i, 0);
  return <div className="twin-timeline twin-glass" aria-label="Rescue progress" style={{'--progress': reached / (steps.length - 1)} as CSSProperties}>
    <div className="twin-timeline-heading"><span>RESCUE PROGRESS</span><b>{donationLabel(scene.donationStatus)}</b><small>{scene.totals.collected} / {scene.totals.offered} {scene.totals.unit} rescued</small></div>
    <ol>{steps.map((step,i) => <li key={step.label} data-state={step.state} aria-current={step.state==='current' ? 'step' : undefined}><span className="twin-step-dot">{step.state==='done' ? <Check size={10}/> : i+1}</span><div><strong>{step.label}</strong><small>{step.detail}</small></div></li>)}</ol>
  </div>;
}
