// TEST MODEL ONLY. No hardware/production attestation is implied.
// This state is deliberately excluded from file snapshot fixtures. It can
// model the required trust boundary; it cannot establish one on a real host.
import {RequiredWitnessAnchor} from '../../dist/data-witness/witness-anchor.js';
import {ZERO,nonce,fail} from '../../dist/data-witness/witness-crypto.js';
export class TestNonRollbackAnchor {
 constructor(){this.identity=nonce();this.value={anchor:this.identity,generation:0,checkpoint:ZERO};this.reads=0;this.advances=0;this.failBefore=false;this.failAfter=false;this.offline=false;this.overrideRead=null;}
 async readFresh(){this.reads++;if(this.offline)fail();return {...(this.overrideRead??this.value)};}
 async compareAndAdvance(expected,checkpoint){
  if(this.offline||this.failBefore)fail();
  if(expected.anchor!==this.value.anchor||expected.generation!==this.value.generation||expected.checkpoint!==this.value.checkpoint)fail();
  this.value={anchor:this.identity,generation:expected.generation+1,checkpoint};this.advances++;
  if(this.failAfter)fail();return {...this.value};
 }
 required(){return new RequiredWitnessAnchor(this,this.identity);}
}
