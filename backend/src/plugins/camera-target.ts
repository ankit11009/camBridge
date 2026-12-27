import { BadRequestException, ForbiddenException } from '@nestjs/common';
import { isIP } from 'node:net';

// In production restrict outgoing connections to operator-approved IPs.
// Inspect negotiated ONVIF endpoints as well as the initial device URL.
export function cameraTarget(raw: string, protocols: string[]) {
  let url: URL;
  try {
    url = new URL(raw);
    if (
      !protocols.includes(url.protocol) ||
      !url.hostname ||
      /[\s\\]/.test(raw)
    )
      throw new Error();
  } catch {
    throw new BadRequestException('Invalid camera address');
  }
  if (process.env.NODE_ENV === 'production') {
    const allowed = process.env.CAMERA_HOSTS?.split(',').map((host) =>
      host.trim(),
    );
    const host = url.hostname.replace(/^\[|\]$/g, '');
    if (!isIP(host) || !allowed?.includes(host)) {
      throw new ForbiddenException(
        'Ask the operator to add this camera IP to CAMERA_HOSTS.',
      );
    }
  }
  return url;
}
