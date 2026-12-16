import { Body, CanActivate, Controller, ExecutionContext, ForbiddenException, Injectable, Post, Req, UseGuards } from '@nestjs/common';
import { IsIn, IsString, Matches, MaxLength, MinLength } from 'class-validator';
import { AccessTokenGuard } from '../auth/access-token.guard';
import { DevicePairingService } from './device-pairing.service';

class InviteDto {
  @IsString() @MinLength(2) @MaxLength(80) programId!: string;
  @IsString() @MinLength(1) @MaxLength(160) companyId!: string;
  @IsString() @MinLength(1) @MaxLength(160) targetUserId!: string;
  @IsIn(['terminal','customer_web','employee_web']) role!: string;
}
class ClaimDto {
  @IsString() @Matches(/^[A-Za-z0-9_-]{43}$/) token!: string;
  @IsString() @Matches(/^[A-Za-z0-9:._-]{2,160}$/) deviceId!: string;
}
class RevokeDto {
  @IsString() @MinLength(2) @MaxLength(80) programId!: string;
  @IsString() @MinLength(2) @MaxLength(160) deviceId!: string;
}
@Injectable()
export class PairingTransportGuard implements CanActivate {
  canActivate(context: ExecutionContext) {
    const request = context.switchToHttp().getRequest();
    const ip = request.ip;
    const socket = request.raw?.socket;
    const encrypted = socket?.encrypted === true;
    const local = ['127.0.0.1','::1','::ffff:127.0.0.1'].includes(ip) &&
      /^(localhost|127\.0\.0\.1|\[::1\])(:[0-9]+)?$/.test(request.headers.host ?? '');
    if (!encrypted && !local) throw new ForbiddenException('pairing_requires_trusted_tls');
    return true;
  }
}
@Controller('devices/pairing')
@UseGuards(AccessTokenGuard, PairingTransportGuard)
export class DevicePairingController {
  constructor(private readonly pairing: DevicePairingService) {}
  @Post('invitations') create(@Req() request: {userId:string}, @Body() body: InviteDto) {
    return this.pairing.create(request.userId,body);
  }
  @Post('claim') claim(@Req() request: {userId:string}, @Body() body: ClaimDto) {
    return this.pairing.claim(request.userId,body);
  }
  @Post('revoke') revoke(@Req() request: {userId:string}, @Body() body: RevokeDto) {
    return this.pairing.revoke(request.userId,body.programId,body.deviceId);
  }
}
