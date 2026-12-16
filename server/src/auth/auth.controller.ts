import { readWorkspaceScope, WorkspaceScopeQuery } from './workspace-scope';
import { DatabaseService } from '../database.service';
import { Body, Controller, Delete, Get, Header, Param, Post, Query, Req, UseGuards } from '@nestjs/common';
import { AccessTokenGuard } from './access-token.guard';
import { AuthService } from './auth.service';
import { ChangePasswordDto, LoginDto, RefreshDto, RegisterDto } from './auth.dto';

type UserRequest = { userId: string;sessionFamilyId:string };
type LoginRequest = { ip?: string };

@Controller('auth')
export class AuthController {
  constructor(private readonly auth: AuthService, private readonly store: DatabaseService) {}

  @UseGuards(AccessTokenGuard)
  @Header('Cache-Control', 'no-store')
  @Get('workspace-scope') workspaceScope(@Req() request: UserRequest, @Query() query: WorkspaceScopeQuery) {
    return readWorkspaceScope(this.store.database, request.userId, query);
  }

  @Post('register') register(@Req() request: LoginRequest,@Body() body: RegisterDto) {
    return this.auth.register(body,request.ip ?? 'unknown');
  }
  @Post('login') login(@Req() request: LoginRequest,@Body() body: LoginDto) {
    return this.auth.login(body.identifier,body.password,request.ip ?? 'unknown');
  }
  @Post('refresh') refresh(@Body() body: RefreshDto) { return this.auth.refresh(body.refreshToken); }
  @Post('logout') async logout(@Body() body: RefreshDto) {
    await this.auth.logout(body.refreshToken);
    return { status: 'signed_out' };
  }

  @UseGuards(AccessTokenGuard)
  @Post('change-password') async changePassword(@Req() request: UserRequest, @Body() body: ChangePasswordDto) {
    await this.auth.changePassword(request.userId, request.sessionFamilyId, body.currentPassword, body.newPassword);
    return { status: 'password_changed' };
  }

  @UseGuards(AccessTokenGuard)
  @Get('me') me(@Req() request: UserRequest) { return this.auth.profile(request.userId); }

  @UseGuards(AccessTokenGuard)
  @Get('sessions') sessions(@Req() request:UserRequest) {
    return this.auth.listSessions(request.userId,request.sessionFamilyId);
  }

  @UseGuards(AccessTokenGuard)
  @Delete('sessions/:familyId') revokeSession(@Req() request:UserRequest,@Param('familyId') familyId:string) {
    return this.auth.revokeSession(request.userId,familyId,request.sessionFamilyId);
  }
}
