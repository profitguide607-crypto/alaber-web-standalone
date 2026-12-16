import { Body, Controller, Get, Post, Query, Req, UseGuards } from '@nestjs/common';
import { AccessTokenGuard } from '../auth/access-token.guard';
import { PairedDeviceGuard } from '../devices/paired-device.guard';
import { SyncPushDto, SyncPullQueryDto, SyncResolveDto } from './sync.dto';
import { SyncService } from './sync.service';

type SyncRequest = { userId: string; headers: Record<string, string | string[] | undefined> };

@Controller('sync')
@UseGuards(AccessTokenGuard, PairedDeviceGuard)
export class SyncController {
  constructor(private readonly sync: SyncService) {}

  @Post('push') push(@Req() request: SyncRequest, @Body() body: SyncPushDto) {
    return this.sync.push(request.userId, body.deviceId, body.operations);
  }

  @Get('pull') pull(@Req() request: SyncRequest, @Query() query: SyncPullQueryDto) {
    return this.sync.pull(request.userId, query);
  }

  @Post('resolve') resolve(@Req() request: SyncRequest, @Body() body: SyncResolveDto) {
    const pairedDevice = request.headers['x-alaber-device'];
    return this.sync.resolve(request.userId, {
      ...body, deviceId: typeof pairedDevice === 'string' ? pairedDevice : body.deviceId,
    });
  }
}
