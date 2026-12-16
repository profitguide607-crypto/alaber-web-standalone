import { Body, Controller, Get, Post, Query, Req, UseGuards } from '@nestjs/common';
import { AccessTokenGuard } from '../auth/access-token.guard';
import { CoordinatorConfigDto, DeviceHeartbeatDto, RegisterDeviceDto } from './device.dto';
import { DeviceService } from './device.service';

@Controller('devices')
@UseGuards(AccessTokenGuard)
export class DeviceController {
  constructor(private readonly devices: DeviceService) {}

  @Post('register') register(@Req() req: { userId: string }, @Body() body: RegisterDeviceDto) {
    return this.devices.register(req.userId, body);
  }

  @Post('heartbeat') heartbeat(@Req() req: { userId: string }, @Body() body: DeviceHeartbeatDto) {
    return this.devices.heartbeat(req.userId, body);
  }

  @Post('coordinator/config') configure(@Req() req: { userId: string }, @Body() body: CoordinatorConfigDto) {
    return this.devices.configure(req.userId, body);
  }

  @Get() list(@Req() req: { userId: string }, @Query('programId') programId: string) {
    return this.devices.list(req.userId, programId);
  }

  @Get('coordinator') coordinator(@Req() req: { userId: string }, @Query('programId') programId: string) {
    return this.devices.coordinator(req.userId, programId);
  }
}
