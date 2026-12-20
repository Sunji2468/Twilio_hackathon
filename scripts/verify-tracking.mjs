// Runs only against a separately started local verification database.
import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
const base = process.env.VERIFY_URL ?? 'http://localhost:3001';
async function api(path, body) {
 const res = await fetch(`${base}/api${path}`, {method: body ? 'POST' : 'GET',headers:{'Content-Type':'application/json','X-Demo-User':'1'},body:body ? JSON.stringify(body) : undefined});
 const data=await res.json(); assert.ok(res.ok,JSON.stringify(data));return data;
}
const {donationId}=await api('/simulator/late-night-scenario',{});
const initial=await api(`/simulator/donations/${donationId}`);
assert.equal(initial.quantities.offered,45);
const result=await api(`/simulator/donations/${donationId}/auto-run`,{});
const assigned=await api(`/simulator/donations/${donationId}`);
assert.equal(assigned.quantities.confirmed,45);
assert.equal(assigned.reservations.length,2);
const pickup=assigned.reservations[0];
await api(`/simulator/pickups/${pickup.pickupId}/advance`,{to:'en_route'});
const moving=await api(`/simulator/donations/${donationId}`);
assert.ok(moving.reservations.some(r=>r.pickupStatus==='en_route'));
await api(`/simulator/donations/${donationId}/complete-pickups`,{});
const completed=await api(`/simulator/donations/${donationId}`);
assert.equal(completed.status,'completed');assert.equal(completed.quantities.collected,45);
const evidence={donationId,initial:initial.status,steps:result.steps,allocations:assigned.reservations.map(r=>({organization:r.organizationName,quantity:r.quantity,status:r.pickupStatus})),movement: moving.reservations.map(r=>r.pickupStatus),final:completed.status,collected:completed.quantities.collected,eventTypes:[...new Set(completed.activity.map(e=>e.type))]};
await writeFile('docs/tracking-verification.json',JSON.stringify(evidence,null,2)+'\n');console.log(JSON.stringify(evidence,null,2));
