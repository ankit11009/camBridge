import { RtspCameraPlugin } from './rtsp-camera.plugin';
import { StreamingService } from '../../streaming/streaming.service';

describe('RtspCameraPlugin', () => {
  let plugin: RtspCameraPlugin;
  let mockStreamingService: Partial<StreamingService>;

  beforeEach(() => {
    mockStreamingService = {
      startStream: jest.fn().mockReturnValue({
        url: '/streams/cam-1/stream.m3u8',
        protocol: 'hls',
      }),
      stopStream: jest.fn().mockReturnValue(true),
      getStreamSource: jest.fn().mockReturnValue({
        url: '/streams/cam-1/stream.m3u8',
        protocol: 'hls',
      }),
    };

    plugin = new RtspCameraPlugin(
      'cam-1',
      mockStreamingService as StreamingService,
    );
  });

  it('should have type RTSP and initial status UNKNOWN', async () => {
    expect(plugin.type).toBe('RTSP');
    expect(await plugin.getStatus()).toBe('UNKNOWN');
  });

  it('should throw and set status to ERROR if rtspUrl is invalid or missing', async () => {
    await expect(plugin.connect({})).rejects.toThrow();
    expect(await plugin.getStatus()).toBe('ERROR');

    await expect(
      plugin.connect({ rtspUrl: 'http://invalid-scheme' }),
    ).rejects.toThrow();
    expect(await plugin.getStatus()).toBe('ERROR');
  });

  it('should start stream and transition to CONNECTED on valid rtspUrl', async () => {
    await plugin.connect({
      rtspUrl:
        'rtsp://wowzaec2demo.streamlock.net/vod/mp4:BigBuckBunny_115k.mp4',
    });

    expect(mockStreamingService.startStream).toHaveBeenCalledWith(
      'cam-1',
      'rtsp://wowzaec2demo.streamlock.net/vod/mp4:BigBuckBunny_115k.mp4',
      expect.any(Function),
      expect.any(Function),
    );
    expect(await plugin.getStatus()).toBe('CONNECTING');
    (mockStreamingService.startStream as jest.Mock).mock.calls[0][3]();
    expect(await plugin.getStatus()).toBe('CONNECTED');
  });

  it('should inject username and password into rtspUrl if separate', async () => {
    await plugin.connect({
      rtspUrl: 'rtsp://192.168.1.100:554/live',
      username: 'admin',
      password: 'password123',
    });

    expect(mockStreamingService.startStream).toHaveBeenCalledWith(
      'cam-1',
      'rtsp://admin:password123@192.168.1.100:554/live',
      expect.any(Function),
      expect.any(Function),
    );
  });

  it('encodes separate credentials once even with @ in the path and query', async () => {
    await plugin.connect({
      rtspUrl: 'rtsp://camera/live@main?stream=a@b',
      username: 'name@home',
      password: 'p%23:ss@word/#',
    });
    expect(
      (mockStreamingService.startStream as jest.Mock).mock.calls[0][1],
    ).toBe(
      'rtsp://name%40home:p%2523%3Ass%40word%2F%23@camera/live@main?stream=a@b',
    );
  });

  it('preserves existing credentials and never reports a rejected camera as connected', async () => {
    const changes = jest.fn();
    plugin.setStatusChangeHandler(changes);
    const rtspUrl = 'rtsps://operator:enc%40pass@camera/live';
    await plugin.connect({ rtspUrl, username: 'unused', password: 'unused' });
    const [, input, fail] = (mockStreamingService.startStream as jest.Mock).mock
      .calls[0];
    expect(input).toBe(rtspUrl);
    fail(new Error('Authentication failed'));
    expect(changes.mock.calls).toEqual([['CONNECTING'], ['ERROR']]);
  });

  it('rejects hostless URLs before starting FFmpeg', async () => {
    await expect(plugin.connect({ rtspUrl: 'rtsp:///live' })).rejects.toThrow(
      'host',
    );
    expect(mockStreamingService.startStream).not.toHaveBeenCalled();
  });

  it('should stop stream and transition to DISCONNECTED on disconnect', async () => {
    await plugin.connect({ rtspUrl: 'rtsp://192.168.1.100:554/live' });
    await plugin.disconnect();

    expect(mockStreamingService.stopStream).toHaveBeenCalledWith('cam-1');
    expect(await plugin.getStatus()).toBe('DISCONNECTED');
  });

  it('should return stream source', async () => {
    const source = await plugin.getStreamSource();
    expect(source.protocol).toBe('hls');
    expect(source.url).toBe('/streams/cam-1/stream.m3u8');
  });
});
