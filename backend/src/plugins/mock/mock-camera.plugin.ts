import { StreamingService } from '../../streaming/streaming.service';
import {
  CameraPlugin,
  CameraStatusValue,
  CameraConnectionConfig,
  StreamSource,
} from '../camera-plugin.interface';

export class MockCameraPlugin implements CameraPlugin {
  readonly type = 'MOCK' as const;
  private status: CameraStatusValue = 'UNKNOWN';
  private connectionTimer: NodeJS.Timeout | null = null;
  private onStatusChangeCallback?: (status: CameraStatusValue) => void;

  private cancelDelay?: () => void;

  constructor(
    onStatusChange?: (status: CameraStatusValue) => void,
    private readonly id = 'mock',
    private readonly streaming?: StreamingService,
  ) {
    this.onStatusChangeCallback = onStatusChange;
  }

  setStatusChangeHandler(handler: (status: CameraStatusValue) => void) {
    this.onStatusChangeCallback = handler;
  }

  async connect(config: CameraConnectionConfig): Promise<void> {
    this.clearTimer();

    // Immediately transition to CONNECTING
    this.setStatus('CONNECTING');

    const delayMs =
      typeof config.connectDelayMs === 'number'
        ? config.connectDelayMs
        : typeof config.simulateIntervalMs === 'number'
          ? Math.min(config.simulateIntervalMs, 800)
          : 500;

    const shouldFail = config.simulateError === true;

    const ready = await new Promise<boolean>((resolve) => {
      this.cancelDelay = () => resolve(false);
      this.connectionTimer = setTimeout(
        () => resolve(true),
        Math.min(5000, Math.max(0, delayMs)),
      );
    });
    if (!ready) return;
    this.clearTimer();
    if (shouldFail) return this.setStatus('ERROR');
    try {
      await this.streaming?.startStream(this.id, null, () =>
        this.setStatus('ERROR'),
      );
      this.setStatus('CONNECTED');
    } catch (err) {
      this.setStatus('ERROR');
      throw err;
    }
  }

  async disconnect(): Promise<void> {
    this.clearTimer();
    this.streaming?.stopStream(this.id);
    this.setStatus('DISCONNECTED');
  }

  async getStatus(): Promise<CameraStatusValue> {
    return this.status;
  }

  async getStreamSource(): Promise<StreamSource> {
    return {
      url: '/streams/' + this.id + '/stream.m3u8',
      protocol: 'hls',
    };
  }

  private setStatus(newStatus: CameraStatusValue) {
    this.status = newStatus;
    if (this.onStatusChangeCallback) {
      this.onStatusChangeCallback(newStatus);
    }
  }

  private clearTimer() {
    this.cancelDelay?.();
    this.cancelDelay = undefined;
    if (this.connectionTimer) {
      clearTimeout(this.connectionTimer);
      this.connectionTimer = null;
    }
  }
}
