import { BadRequestException } from '@nestjs/common';
import { CameraConnectionConfig } from '../camera-plugin.interface';

/** RTSP URLs are non-special URLs in Node. Require a real authority and
 * encode separately supplied userinfo once, including literal percent signs. */
export function resolveRtspUrl(
  raw: unknown,
  config: CameraConnectionConfig,
): string {
  try {
    if (typeof raw !== 'string') throw new Error();
    const url = new URL(raw);
    if (!['rtsp:', 'rtsps:'].includes(url.protocol) || !url.hostname) {
      throw new Error();
    }
    if (!url.username && !url.password && config.username) {
      url.username = encodeURIComponent(String(config.username));
      url.password = encodeURIComponent(String(config.password ?? ''));
    }
    return url.href;
  } catch {
    // A URL parser error can include its input, including camera secrets.
    throw new BadRequestException(
      'Enter a valid rtsp:// or rtsps:// camera URL with a host.',
    );
  }
}
