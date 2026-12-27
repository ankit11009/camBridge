import { cameraTarget } from '../camera-target';
import { Logger, BadRequestException } from '@nestjs/common';
import {
  CameraPlugin,
  CameraStatusValue,
  CameraConnectionConfig,
  StreamSource,
} from '../camera-plugin.interface';
import { StreamingService } from '../../streaming/streaming.service';

export class RtspCameraPlugin implements CameraPlugin {
  readonly type = 'RTSP' as const;
  private readonly logger = new Logger(RtspCameraPlugin.name);
  private status: CameraStatusValue = 'UNKNOWN';
  private onStatusChangeCallback?: (status: CameraStatusValue) => void;

  constructor(
    private readonly cameraId: string,
    private readonly streamingService: StreamingService,
    onStatusChange?: (status: CameraStatusValue) => void,
  ) {
    this.onStatusChangeCallback = onStatusChange;
  }

  setStatusChangeHandler(handler: (status: CameraStatusValue) => void) {
    this.onStatusChangeCallback = handler;
  }

  async connect(config: CameraConnectionConfig): Promise<void> {
    const rawUrl = config.rtspUrl;

    if (
      !rawUrl ||
      typeof rawUrl !== 'string' ||
      !/^rtsps?:\/\//i.test(rawUrl)
    ) {
      this.setStatus('ERROR');
      throw new BadRequestException(
        'Invalid or missing rtspUrl in connectionConfig (must begin with rtsp://)',
      );
    }

    this.setStatus('CONNECTING');

    try {
      const url = cameraTarget(rawUrl, ['rtsp:', 'rtsps:']);
      if (config.username && !url.username) {
        url.username = String(config.username);
        url.password = String(config.password || '');
      }
      const targetUrl = url.toString();

      await this.streamingService.startStream(
        this.cameraId,
        targetUrl,
        (err) => {
          // Callback invoked on process error or unexpected exit
          if (err) {
            this.logger.error(
              `Stream error for camera ${this.cameraId}: ${err.message}`,
            );
          }
          this.setStatus('ERROR');
        },
      );

      this.setStatus('CONNECTED');
    } catch (err) {
      this.setStatus('ERROR');
      throw err;
    }
  }

  async disconnect(): Promise<void> {
    this.streamingService.stopStream(this.cameraId);
    this.setStatus('DISCONNECTED');
  }

  async getStatus(): Promise<CameraStatusValue> {
    return this.status;
  }

  async getStreamSource(): Promise<StreamSource> {
    return this.streamingService.getStreamSource(this.cameraId);
  }

  private setStatus(newStatus: CameraStatusValue) {
    this.status = newStatus;
    if (this.onStatusChangeCallback) {
      this.onStatusChangeCallback(newStatus);
    }
  }
}
