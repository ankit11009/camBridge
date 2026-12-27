import {
  ExecutionContext,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Request } from 'express';
import { PrismaService } from '../../prisma/prisma.service';
import { JwtAuthGuard } from './jwt-auth.guard';

// Native players cannot always set a bearer header. Only use the scoped
// media cookie on these read-only routes.
@Injectable()
export class MediaGuard extends JwtAuthGuard {
  constructor(private readonly prisma: PrismaService) {
    super();
  }
  async canActivate(context: ExecutionContext): Promise<boolean> {
    const req = context
      .switchToHttp()
      .getRequest<Request & { user: { userId: string } }>();
    const token = req.headers.cookie?.match(/(?:^|;\s*)cb_media=([^;]+)/)?.[1];
    if (!req.headers.authorization && token)
      req.headers.authorization = 'Bearer ' + token;
    await super.canActivate(context);
    const id = req.params.cameraId;
    if (!/^[a-zA-Z0-9_-]{1,100}$/.test(id)) throw new NotFoundException();
    const camera = await this.prisma.camera.findFirst({
      where: { id, ownerId: req.user.userId },
      select: { id: true },
    });
    if (!camera) throw new NotFoundException();
    return true;
  }
}
