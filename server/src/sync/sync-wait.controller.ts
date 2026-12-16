import { Controller, ExecutionContext, ForbiddenException, Get, Query, Req, Res, UseGuards } from '@nestjs/common';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { AccessTokenGuard } from '../auth/access-token.guard';
import { PairedDeviceGuard } from '../devices/paired-device.guard';
import { PairingTransportGuard } from '../devices/device-pairing.controller';
import { SyncPullQueryDto } from './sync.dto';
import { SyncService } from './sync.service';
import { SyncChangeWaiter } from './sync-change-waiter';

@Controller('sync')
@UseGuards(AccessTokenGuard, PairedDeviceGuard, PairingTransportGuard)
export class SyncWaitController {
  private readonly waiter = new SyncChangeWaiter();
  constructor(private readonly sync: SyncService,
    private readonly access: AccessTokenGuard, private readonly paired: PairedDeviceGuard) {}

  @Get('wait')
  async wait(@Req() request: FastifyRequest & { userId: string },
    @Query() query: SyncPullQueryDto, @Res({ passthrough: true }) reply: FastifyReply) {
    if (typeof request.headers['x-alaber-device-token'] !== 'string') {
      throw new ForbiddenException('paired_device_required');
    }
    const actor = request.userId;
    const context = { switchToHttp: () => ({ getRequest: () => request }) } as ExecutionContext;
    let closed = false;
    const close = () => { closed = true; };
    reply.raw.on('close', close);
    reply.header('Cache-Control', 'no-store');
    try {
      return await this.waiter.wait({
        principal: JSON.stringify([actor, query.deviceId]), cursor: query.cursor ?? '0',
        stopped: () => closed || request.raw.aborted || reply.raw.destroyed,
        authorize: () => {
          this.access.canActivate(context); // JWT expiry, session revocation, active user.
          if (request.userId !== actor) throw new ForbiddenException('sync_wait_actor_changed');
          this.paired.canActivate(context); // Device revocation, coordinator and membership.
        },
        pull: () => this.sync.pull(actor, { ...query, limit: 1 }),
      });
    } finally { reply.raw.off('close', close); }
  }
}
