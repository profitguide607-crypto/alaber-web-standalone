import { CanActivate, ExecutionContext, Injectable, UnauthorizedException } from '@nestjs/common';
import { AuthService } from './auth.service';

type AuthenticatedRequest = { headers: { authorization?: string }; userId: string;sessionFamilyId:string };

@Injectable()
export class AccessTokenGuard implements CanActivate {
  constructor(private readonly auth: AuthService) {}

  canActivate(context: ExecutionContext): boolean {
    const request = context.switchToHttp().getRequest<AuthenticatedRequest>();
    const authorization = request.headers.authorization;
    if (!authorization?.startsWith('Bearer ')) throw new UnauthorizedException('Bearer token required');
    const claims = this.auth.verifyAccess(authorization.slice(7));
    this.auth.profile(claims.sub);
    request.userId = claims.sub;
    request.sessionFamilyId = claims.sid;
    return true;
  }
}
