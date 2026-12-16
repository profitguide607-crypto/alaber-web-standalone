export const RETURN_POLICY_VERSION='customer-intake-v1';
export const RETURN_WINDOW_HOURS=24;
export function returnPolicySnapshot(receivedAt:string) {
 const received=Date.parse(receivedAt);
 if(!Number.isFinite(received)) throw new Error('Invalid authoritative receipt time');
 return {version:RETURN_POLICY_VERSION,hours:RETURN_WINDOW_HOURS,received_at:new Date(received).toISOString(),deadline_at:new Date(received+RETURN_WINDOW_HOURS*3600000).toISOString()};
}
export function returnWindow(snapshot:{version:string;deadline_at:string;received_at:string}|undefined,now:string) {
 // Historical orders have no frozen policy: never apply a new deadline retroactively.
 if(!snapshot) return {allowed:true,manual_policy_review:true};
 const at=Date.parse(now),start=Date.parse(snapshot.received_at),end=Date.parse(snapshot.deadline_at);
 return {allowed:snapshot.version===RETURN_POLICY_VERSION&&Number.isFinite(at)&&Number.isFinite(start)&&Number.isFinite(end)&&end>=start&&at>=start&&at<=end,manual_policy_review:false};
}
