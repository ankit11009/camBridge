import Hls, { type LoaderContextType } from 'hls.js';
import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent, act } from '@testing-library/react';
import { LiveVideoPlayer } from './LiveVideoPlayer';

// Mock hls.js
vi.mock('hls.js', () => {
  const isSupportedMock = vi.fn().mockReturnValue(true);
  const HlsMock = vi.fn().mockImplementation(() => ({
    loadSource: vi.fn(),
    attachMedia: vi.fn(),
    on: vi.fn(),
    destroy: vi.fn(),
    startLoad: vi.fn(),
    recoverMediaError: vi.fn(),
  }));
  (HlsMock as any).isSupported = isSupportedMock;
  (HlsMock as any).Events = {
    MANIFEST_PARSED: 'hlsManifestParsed',
    ERROR: 'hlsError',
  };
  (HlsMock as any).ErrorTypes = {
    NETWORK_ERROR: 'networkError',
    MEDIA_ERROR: 'mediaError',
    OTHER_ERROR: 'otherError',
  };
  return { default: HlsMock };
});

describe('LiveVideoPlayer Component', () => {
  const defaultProps = {
    cameraId: 'cam-123',
    streamSource: {
      url: '/streams/cam-123/stream.m3u8',
      protocol: 'hls' as const,
    },
  };

  it('renders offline state when status is DISCONNECTED', () => {
    render(<LiveVideoPlayer {...defaultProps} cameraStatus="DISCONNECTED" />);

    expect(screen.getByTestId('player-offline-state')).toBeDefined();
    expect(screen.getByText('Camera is Offline')).toBeDefined();
    expect(screen.getByTestId('video-element')).toBeDefined();
  });

  it('renders connecting state when status is CONNECTING', () => {
    render(<LiveVideoPlayer {...defaultProps} cameraStatus="CONNECTING" />);

    expect(screen.getByTestId('player-connecting-state')).toBeDefined();
    expect(screen.getByText('Starting Live Stream...')).toBeDefined();
  });

  it('renders error state when status is ERROR', () => {
    const onRetry = vi.fn();
    render(
      <LiveVideoPlayer
        {...defaultProps}
        cameraStatus="ERROR"
        onRetry={onRetry}
      />,
    );

    expect(screen.getByTestId('player-error-state')).toBeDefined();
    expect(screen.getByText('Stream Unavailable')).toBeDefined();

    const retryBtn = screen.getByText('Retry Connection');
    fireEvent.click(retryBtn);
    expect(onRetry).toHaveBeenCalledTimes(1);
  });

  it('renders video element, controls, and LIVE badge when status is CONNECTED', () => {
    render(<LiveVideoPlayer {...defaultProps} cameraStatus="CONNECTED" />);

    expect(screen.getByText('LIVE')).toBeDefined();
    expect(screen.getByText('Live feed')).toBeDefined();
    expect(screen.getByTitle('Play')).toBeDefined();
    expect(screen.getByTitle('Unmute')).toBeDefined();
    expect(screen.getByTitle('Fullscreen')).toBeDefined();
  });
  it('waits for the authenticated source and sends credentials only for that camera', () => {
    vi.mocked(Hls).mockClear();
    const { rerender } = render(<LiveVideoPlayer cameraId="cam-123" cameraStatus="CONNECTED" />);
    expect(Hls).not.toHaveBeenCalled();
    rerender(<LiveVideoPlayer {...defaultProps} cameraStatus="CONNECTED" />);
    const xhrSetup = vi.mocked(Hls).mock.calls[0][0]!.xhrSetup!;
    const setup = (xhr: XMLHttpRequest, url: string) => xhrSetup(xhr, url, { url, responseType: 'arraybuffer', type: 'manifest' as LoaderContextType });
    const playlist = new XMLHttpRequest();
    const segment = new XMLHttpRequest();
    const unrelated = new XMLHttpRequest();
    const external = new XMLHttpRequest();
    setup(playlist, defaultProps.streamSource.url);
    setup(segment, 'stream42.ts');
    setup(unrelated, '/streams/other/stream42.ts');
    setup(external, 'https://example.com/streams/cam-123/stream42.ts');
    expect(playlist.withCredentials).toBe(true);
    expect(segment.withCredentials).toBe(true);
    expect(unrelated.withCredentials).toBe(false);
    expect(external.withCredentials).toBe(false);
    rerender(<LiveVideoPlayer {...defaultProps} cameraStatus="CONNECTED" />);
    expect(Hls).toHaveBeenCalledTimes(1);
  });

  it('uses the scoped cookie for native playback and leaves external mock streams alone', () => {
    vi.mocked(Hls.isSupported).mockReturnValueOnce(false).mockReturnValueOnce(false);
    const canPlay = vi.spyOn(HTMLMediaElement.prototype, 'canPlayType').mockReturnValue('probably');
    const load = vi.spyOn(HTMLMediaElement.prototype, 'load').mockImplementation(() => {});
    const { rerender, unmount } = render(<LiveVideoPlayer {...defaultProps} cameraStatus="CONNECTED" />);
    const video = screen.getByTestId('video-element') as HTMLVideoElement;
    expect(video.crossOrigin).toBe('use-credentials');
    expect(video.src).toContain(defaultProps.streamSource.url);
    rerender(<LiveVideoPlayer {...defaultProps} cameraStatus="CONNECTED"
      streamSource={{ url: 'https://example.com/mock.m3u8', protocol: 'hls' }} />);
    expect(video.getAttribute('crossorigin')).toBeNull();
    unmount();
    canPlay.mockRestore();
    load.mockRestore();
  });

  it('stops fatal playback failures until an explicit retry', () => {
    vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => {});
    const onRetry = vi.fn();
    render(<LiveVideoPlayer {...defaultProps} cameraStatus="CONNECTED" onRetry={onRetry} />);
    const player = vi.mocked(Hls).mock.results[vi.mocked(Hls).mock.results.length - 1].value;
    const errorHandler = player.on.mock.calls.find((call: any[]) => call[0] === Hls.Events.ERROR)[1];
    act(() => errorHandler(Hls.Events.ERROR, { fatal: true, type: Hls.ErrorTypes.NETWORK_ERROR }));
    expect(player.destroy).toHaveBeenCalledTimes(1);
    expect(player.startLoad).not.toHaveBeenCalled();
    expect(player.recoverMediaError).not.toHaveBeenCalled();
    expect(screen.getByTestId('player-error-state')).toBeDefined();
    expect(screen.queryByTestId('player-buffering-state')).toBeNull();
    fireEvent.click(screen.getByText('Retry Connection'));
    expect(onRetry).toHaveBeenCalledTimes(1);
    expect(vi.mocked(Hls).mock.results[vi.mocked(Hls).mock.results.length - 1].value).toBe(player);
  });

});
