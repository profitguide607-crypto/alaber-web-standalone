import { CanActivate, ExecutionContext, ForbiddenException, Injectable } from '@nestjs/common';
import { DevicePairingService } from './device-pairing.service';

@Injectable()
export class PairedDeviceGuard implements CanActivate {
  constructor(private readonly pairing: DevicePairingService) {}
  canActivate(context: ExecutionContext) {
    const request = context.switchToHttp().getRequest();
    const program = request.headers['x-alaber-program'];
    const device = request.headers['x-alaber-device'];
    const token = request.headers['x-alaber-device-token'];
    // Legacy deployments keep their established policy until explicitly opted
    // in. Native host always requires pairing; partial headers never downgrade.
    if (program == null && device == null && token == null && process.env.REQUIRE_PAIRED_DEVICES !== 'true') return true;
    if (typeof program !== 'string' || typeof device !== 'string' || typeof token !== 'string' ||
        program.length > 80 || device.length > 160) throw new ForbiddenException('paired_device_required');
    const requestedDevice = request.body?.deviceId ?? request.query?.deviceId;
    if (requestedDevice != null && requestedDevice !== device) throw new ForbiddenException('paired_device_identity_mismatch');
    this.pairing.verify(request.userId,program,device,token);
    return true;
  }
}
