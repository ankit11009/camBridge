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
import { StreamingService } from './streaming.service';
import { MediaGuard } from '../auth/guards/media.guard';

@Controller('streams')
@UseGuards(MediaGuard)
export class StreamingController {
  constructor(private readonly streamingService: StreamingService) {}

  @Get(':cameraId/:file')
  async getStreamFile(
    @Param('cameraId') cameraId: string,
    @Param('file') file: string,
    @Res() res: Response,
  ) {
    if (!/^(?:stream\.m3u8|(?:stream|segment)\d+\.ts)$/.test(file))
      throw new NotFoundException();
    const filePath = path.join(
      this.streamingService.getStreamDirectory(cameraId),
      file,
    );
    if (file === 'stream.m3u8') {
      const deadline = Date.now() + 8000;
      while (
        !fs.existsSync(filePath) &&
        this.streamingService.isStreaming(cameraId) &&
        Date.now() < deadline &&
        !res.destroyed
      ) {
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
      if (res.destroyed) return;
    }
    if (
      !this.streamingService.isStreaming(cameraId) ||
      !fs.existsSync(filePath)
    )
      throw new NotFoundException();
    res.setHeader('Cache-Control', 'private, no-store');
    res.setHeader(
      'Content-Type',
      file.endsWith('.ts') ? 'video/mp2t' : 'application/vnd.apple.mpegurl',
    );
    const stream = fs.createReadStream(filePath);
    stream.on('error', () => {
      if (res.headersSent) res.destroy();
      else res.status(404).end();
    });
    res.once('close', () => stream.destroy());
    stream.pipe(res);
  }
}
