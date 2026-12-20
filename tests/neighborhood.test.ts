import { describe, expect, it } from 'vitest';
import { neighborhoodLayout, canAnimatePickup } from '../src/components/tracking/neighborhood';
import type { RescueScene, SceneNode } from '../src/components/tracking/scene';
const org = (id: number): SceneNode => ({ id: `org-${id}`,organizationId:id,kind:'organization',label:String(id),name:'Recipient',eastMiles:1,northMiles:2,distanceMiles:3,state:'en_route',stateLabel:'En route',quantity:10,detail:null,movementReported:true });
const scene = (count: number): RescueScene => ({donationId:1,ref:'TEST',donationStatus:'matched',simulated:true,radiusMiles:5,restaurant:{...org(0),id:'restaurant',kind:'restaurant'},organizations:Array.from({length:count},(_,i)=>org(i+1)),links:[],totals:{offered:45,matched:45,collected:0,unit:'meals'},disclaimer:'Simulation'});
describe('Miniature presentation safety',()=>{
 it.each([0,1,8,20,45])('keeps %i recipients in distinct blocks',count=>{const s=scene(count),layout=neighborhoodLayout(s);expect(layout.size).toBe(count+1);expect(new Set([...layout.values()].map(p=>p.join(','))).size).toBe(count+1);});
 it('keeps positions stable when response rankings change',()=>{const s=scene(10);expect(neighborhoodLayout({...s,organizations:[...s.organizations].reverse()})).toEqual(neighborhoodLayout(s));});
 it('never animates non-simulation or unreported movement',()=>{const s=scene(1),n=s.organizations[0];expect(canAnimatePickup(s,n)).toBe(true);expect(canAnimatePickup({...s,simulated:false},n)).toBe(false);expect(canAnimatePickup(s,{...n,movementReported:false})).toBe(false);for(const state of ['confirmed','arrived','completed','cancelled'] as const)expect(canAnimatePickup(s,{...n,state})).toBe(false);});
});
