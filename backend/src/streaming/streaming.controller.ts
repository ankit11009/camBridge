import {
  Controller,
  Get,
  Param,
  Res,
  NotFoundException,
  UseGuards,
} from '@nestjs/common';
import { Response } from 'express';
import * as path from 'path';
import * as fs from 'fs';
import { PlaybackAccess } from './playback-access';
import { StreamingService } from './streaming.service';

@Controller('streams')
@UseGuards(PlaybackAccess)
export class StreamingController {
  constructor(private readonly streamingService: StreamingService) {}

  @Get(':cameraId/:file')
  async getStreamFile(
    @Param('cameraId') cameraId: string,
    @Param('file') file: string,
    @Res() res: Response,
  ) {
    const playlist = file === 'stream.m3u8';
    if (
      !/^[a-zA-Z0-9_-]+$/.test(cameraId) ||
      (!playlist && !/^stream\d+\.ts$/.test(file))
    ) {
      throw new NotFoundException();
    }
    const dir = this.streamingService.getStreamDirectory(cameraId);
    if (!dir) throw new NotFoundException();
    const filePath = path.resolve(dir, file);

    // Connect returns before FFmpeg publishes its first segment. Hold only
    // that initial playlist request briefly instead of triggering HLS backoff.
    if (playlist) {
      const deadline = Date.now() + 8000;
      while (
        !fs.existsSync(filePath) &&
        this.streamingService.getStreamDirectory(cameraId) === dir &&
        Date.now() < deadline &&
        !res.destroyed
      ) {
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
      if (res.destroyed) return;
    }

    if (
      this.streamingService.getStreamDirectory(cameraId) !== dir ||
      !fs.existsSync(filePath)
    ) {
      throw new NotFoundException();
    }

    // Use the application's credentialed CORS allowlist for both file types.
    res.setHeader('Cache-Control', 'private, no-store');
    res.setHeader(
      'Content-Type',
      playlist ? 'application/vnd.apple.mpegurl' : 'video/mp2t',
    );
    res.sendFile(filePath, { cacheControl: false }, (err) => {
      if (!err || res.destroyed) return;
      // FFmpeg can rotate the segment after the existence check.
      if (!res.headersSent) res.status(404).end();
      else res.destroy();
    });
  }
}
