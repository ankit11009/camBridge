import {
  Controller,
  Get,
  Post,
  Param,
  Res,
  UseGuards,
  HttpCode,
  HttpStatus,
  NotFoundException,
} from '@nestjs/common';
import { Response } from 'express';
import { RecordingsService } from './recordings.service';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import { MediaGuard } from '../auth/guards/media.guard';

@Controller()
export class RecordingsController {
  constructor(private readonly recordingsService: RecordingsService) {}

  @Post('cameras/:id/recordings/start')
  @UseGuards(JwtAuthGuard)
  @HttpCode(HttpStatus.OK)
  async startRecording(
    @CurrentUser('userId') userId: string,
    @Param('id') cameraId: string,
  ) {
    return this.recordingsService.startRecording(userId, cameraId);
  }

  @Post('cameras/:id/recordings/stop')
  @UseGuards(JwtAuthGuard)
  @HttpCode(HttpStatus.OK)
  async stopRecording(
    @CurrentUser('userId') userId: string,
    @Param('id') cameraId: string,
  ) {
    return this.recordingsService.stopRecording(userId, cameraId);
  }

  @Get('cameras/:id/recordings')
  @UseGuards(JwtAuthGuard)
  async listRecordings(
    @CurrentUser('userId') userId: string,
    @Param('id') cameraId: string,
  ) {
    return this.recordingsService.listRecordings(userId, cameraId);
  }

  /**
   * Serves MP4 video files with full HTTP 206 Partial Content Range support
   * for responsive video scrubbing and streaming in web browsers
   */
  @Get('recordings/:cameraId/:file')
  @UseGuards(MediaGuard)
  async serveRecordingFile(
    @Param('cameraId') cameraId: string,
    @Param('file') file: string,
    @Res() res: Response,
  ) {
    const filePath = await this.recordingsService.getRecordingFilePath(
      cameraId,
      file,
    );
    if (!filePath) throw new NotFoundException();
    res.setHeader('Cache-Control', 'private, no-store');
    res.setHeader('Content-Type', 'video/mp4');
    res.sendFile(filePath, { acceptRanges: true }, (err) => {
      if (!err || res.destroyed) return;
      if (res.headersSent) return res.destroy();
      const failure = err as Error & {
        status?: number;
        headers?: Record<string, string>;
      };
      if (failure.status === 416) {
        res.set(failure.headers ?? {});
        res.status(416).end();
      } else res.status(404).end();
    });
  }
}
