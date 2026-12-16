// Exact compatibility for one previously shipped bootstrap migration only.
// This recognizes history; it does not rewrite checksums or tenant records.
const legacyBootstrapChecksum = '380a37279eb5522f5c05de0674a37f13e99171e1a25a24f00a2bf7312f0932dc';
const cleanBootstrapChecksum = 'fbfca17dcf84001904bdac4b931b691094ccea54ff92a927d3cab0f977ed90f1';
export function matchesMigrationChecksum(id:string, actual:string, expected:string):boolean {
  return actual===expected ||
    (id==='009_companies_accounts' && expected===cleanBootstrapChecksum && actual===legacyBootstrapChecksum);
}
