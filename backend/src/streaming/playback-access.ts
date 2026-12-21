import {
  CanActivate,
  ExecutionContext,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { Request, Response } from 'express';
import { FfmpegService } from './ffmpeg.service';

const lifetimeSeconds = 120;

// Native video cannot attach a bearer header to segment requests. Only the
// owner-checked stream endpoint issues this cookie. Stopping or replacing
// FFmpeg discards its signing key, invalidating the entire playback session.
@Injectable()
export class PlaybackAccess implements CanActivate {
  constructor(
    private readonly ffmpeg: FfmpegService,
    private readonly jwt: JwtService,
  ) {}

  grant(cameraId: string, res: Response) {
    const stream = this.ffmpeg.getProcessInfo(cameraId);
    if (!stream) return; // External mock sources need no CamBridge cookie.

    const ticket = this.jwt.sign(
      {},
      {
        secret: stream.playbackKey,
        audience: cameraId,
        expiresIn: lifetimeSeconds,
      },
    );
    res.cookie('cambridge_hls', ticket, {
      path: `/streams/${cameraId}/`,
      httpOnly: true,
      sameSite: 'strict',
      secure: res.req.secure || res.req.get('x-forwarded-proto') === 'https',
      maxAge: lifetimeSeconds * 1000,
    });
  }

  canActivate(context: ExecutionContext): boolean {
    const req = context.switchToHttp().getRequest<Request>();
    const { cameraId } = req.params;
    const stream = this.ffmpeg.getProcessInfo(cameraId);
    const ticket = req.headers.cookie?.match(
      /(?:^|;\s*)cambridge_hls=([^;]+)/,
    )?.[1];
    if (!stream || !ticket) throw new UnauthorizedException();
    try {
      this.jwt.verify(ticket, {
        secret: stream.playbackKey,
        audience: cameraId,
        algorithms: ['HS256'],
      });
      return true;
    } catch {
      throw new UnauthorizedException();
    }
  }
}
