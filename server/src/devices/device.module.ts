import { Module } from '@nestjs/common';
import { AccountingModule } from '../accounting/accounting.module';
import { AuthModule } from '../auth/auth.module';
import { DatabaseModule } from '../database.module';
import { DeviceController } from './device.controller';
import { DeviceService } from './device.service';
import { DevicePairingService } from './device-pairing.service';
import { DevicePairingController, PairingTransportGuard } from './device-pairing.controller';
import { PairedDeviceGuard } from './paired-device.guard';

@Module({
  imports: [DatabaseModule, AuthModule, AccountingModule],
  controllers: [DeviceController, DevicePairingController],
  providers: [DeviceService, DevicePairingService, PairingTransportGuard, PairedDeviceGuard],
  exports: [DeviceService, DevicePairingService, PairedDeviceGuard],
})
export class DeviceModule {}
