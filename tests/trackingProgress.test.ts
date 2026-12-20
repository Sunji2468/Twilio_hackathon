import { describe, expect, it } from 'vitest';
import { rescueMetrics, rescueMilestones } from '../src/components/tracking/trackingProgress';
import type { RescueScene, SceneNode } from '../src/components/tracking/scene';
const node = (state: SceneNode['state'], quantity = 25): SceneNode => ({id:'org-1',kind:'organization',label:'D',name:'Recipient',organizationId:1,eastMiles:1,northMiles:1,distanceMiles:2,state,stateLabel:state,quantity,detail:null,movementReported:state==='en_route',callStatus:'accepted'});
const scene = (patch: Partial<RescueScene> = {}): RescueScene => ({donationId:1,ref:'TEST',donationStatus:'matched',simulated:true,radiusMiles:5,restaurant:{...node('source',45),id:'restaurant',kind:'restaurant'},organizations:[node('en_route'),{...node('confirmed',20),id:'org-2',organizationId:2}],links:[],totals:{offered:45,matched:45,collected:0,unit:'meals',available:0,activePickups:2},disclaimer:'Simulated',...patch});
describe('Rescue dashboard snapshot semantics',()=>{
 it('shows allocation and pickup activity without treating travel as rescued food',()=>{
  const s=scene();expect(rescueMetrics(s)).toEqual({available:0,matched:45,rescued:0,activePickups:2});
  const steps=rescueMilestones(s);expect(steps.find(s=>s.label==='Pickup')?.state).toBe('current');expect(steps.find(s=>s.label==='Rescued')?.state).toBe('pending');
  expect(rescueMetrics({...s,organizations:[node('collected')]}).rescued).toBe(0);
 });
 it('uses authoritative released quantities and active pickup count rather than historical acceptances',()=>{
  const s=scene({donationStatus:'cancelled',organizations:[node('cancelled')],totals:{offered:45,matched:0,collected:0,unit:'meals',available:45,activePickups:0}});
  expect(rescueMetrics(s)).toEqual({available:45,matched:0,rescued:0,activePickups:0});expect(rescueMilestones(s).some(s=>s.state==='current')).toBe(false);
 });
 it('keeps a partial rescue distinct from completed handover',()=>{
  const partial=scene({donationStatus:'partially_completed',totals:{offered:45,matched:20,collected:20,unit:'meals',available:25,activePickups:0}});
  expect(rescueMilestones(partial).find(s=>s.label==='Rescued')?.state).toBe('partial');
  const full=scene({donationStatus:'completed',totals:{offered:45,matched:45,collected:45,unit:'meals',available:0,activePickups:0}});
  expect(rescueMilestones(full).every(s=>s.state==='done')).toBe(true);
 });
 it('does not turn unknown contact state into an outbound call',()=>{
  const s=scene({donationStatus:'awaiting_match',organizations:[{...node('eligible'),callStatus:'not_called',quantity:null}],totals:{offered:45,matched:0,collected:0,unit:'meals'}});
  expect(rescueMilestones(s).find(s=>s.label==='Outreach')?.state).toBe('pending');expect(rescueMetrics(s).available).toBe(45);
 });
});
