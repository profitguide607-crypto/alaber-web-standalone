import { randomUUID } from 'node:crypto';
import { ADDRESS_PROTOCOL, addressFields, addressFingerprint } from '../dist/commerce/address-mutation.js';

export function createFixtureAddress(service, actorId, input) {
  const id = randomUUID();
  const fields = addressFields(input);
  const command = { protocol: ADDRESS_PROTOCOL, action: 'create', id, actorId, fields };
  return service.addAddress(actorId, fields, `fixture-address-${id}`, {
    ...command, requestHash: addressFingerprint(command),
  });
}
