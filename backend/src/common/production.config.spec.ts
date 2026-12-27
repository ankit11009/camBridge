import { validateConfig } from './production.config';
import { cameraTarget } from '../plugins/camera-target';

describe('Private installation settings', () => {
  const config = {
    NODE_ENV: 'production',
    DATABASE_URL: 'postgresql://localhost/db',
    JWT_ACCESS_SECRET: 'a'.repeat(48),
    JWT_REFRESH_SECRET: 'b'.repeat(48),
    CRYPTO_KEY: 'c'.repeat(48),
    REGISTRATION_CODE: 'd'.repeat(48),
    CORS_ORIGIN: 'https://localhost:8443',
  };
  it('requires private independent keys, a registration code and HTTPS', () => {
    expect(validateConfig(config)).toEqual(config);
    for (const key of Object.keys(config).filter((k) => k !== 'NODE_ENV'))
      expect(() => validateConfig({ ...config, [key]: '' })).toThrow();
    expect(() =>
      validateConfig({ ...config, CORS_ORIGIN: 'http://localhost' }),
    ).toThrow();
    expect(() =>
      validateConfig({
        ...config,
        JWT_ACCESS_SECRET: config.JWT_REFRESH_SECRET,
      }),
    ).toThrow();
    expect(() =>
      validateConfig({ ...config, MAX_STREAMS: 'invalid' }),
    ).toThrow();
  });

  it('allows only operator-approved camera IPs and expected protocols', () => {
    const previous = process.env;
    process.env = {
      ...previous,
      NODE_ENV: 'production',
      CAMERA_HOSTS: '192.168.1.12',
    };
    try {
      expect(cameraTarget('rtsp://192.168.1.12:554/live', ['rtsp:']).port).toBe(
        '554',
      );
      expect(() =>
        cameraTarget('rtsp://192.168.1.14/live', ['rtsp:']),
      ).toThrow();
      expect(() =>
        cameraTarget('rtsp://device.local/live', ['rtsp:']),
      ).toThrow();
      expect(() => cameraTarget('http://192.168.1.12/', ['rtsp:'])).toThrow();
    } finally {
      process.env = previous;
    }
  });
});
