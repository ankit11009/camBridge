import { Test, TestingModule } from '@nestjs/testing';
import { FfmpegService } from './ffmpeg.service';
import * as child_process from 'child_process';
import { EventEmitter } from 'events';
import * as fs from 'fs';
import * as path from 'path';
import { tmpdir } from 'os';

describe('FfmpegService', () => {
  let service: FfmpegService;
  let outputDir: string;

  beforeEach(async () => {
    outputDir = fs.mkdtempSync(path.join(tmpdir(), 'cambridge-ffmpeg-'));
    const module: TestingModule = await Test.createTestingModule({
      providers: [FfmpegService],
    }).compile();

    service = module.get<FfmpegService>(FfmpegService);
  });

  afterEach(() => {
    service.onModuleDestroy();
    jest.restoreAllMocks();
    jest.useRealTimers();
    fs.rmSync(outputDir, { recursive: true, force: true });
  });

  it('should be defined', () => {
    expect(service).toBeDefined();
  });

  it('should spawn ffmpeg process and track its PID', () => {
    const mockProcess = Object.assign(new EventEmitter(), {
      pid: 12345,
      killed: false,
      kill: jest.fn().mockImplementation(() => {
        mockProcess.killed = true;
        return true;
      }),
      stderr: new EventEmitter(),
    });

    const spySpawn = jest
      .spyOn(child_process, 'spawn')
      .mockReturnValue(mockProcess as any);

    const info = service.startStream(
      'cam-1',
      'rtsp://127.0.0.1:8554/live',
      outputDir,
    );

    expect(spySpawn).toHaveBeenCalledWith(
      'ffmpeg',
      expect.arrayContaining(['-i', 'rtsp://127.0.0.1:8554/live', '-f', 'hls']),
      expect.any(Object),
    );
    expect(info.pid).toBe(12345);
    expect(service.isStreaming('cam-1')).toBe(true);

    // Test stopStream
    const stopped = service.stopStream('cam-1');
    expect(stopped).toBe(true);
    expect(mockProcess.kill).toHaveBeenCalledWith('SIGTERM');
    expect(service.isStreaming('cam-1')).toBe(false);

    spySpawn.mockRestore();
  });

  it('should invoke onError callback when process errors', (done) => {
    const mockProcess = Object.assign(new EventEmitter(), {
      pid: 67890,
      killed: false,
      kill: jest.fn(),
      stderr: new EventEmitter(),
    });

    jest.spyOn(child_process, 'spawn').mockReturnValue(mockProcess as any);

    service.startStream('cam-err', 'rtsp://bad-url', outputDir, (err) => {
      expect(err.message).toContain('FFmpeg process error');
      done();
    });

    mockProcess.emit('error', new Error('FFmpeg crash'));
  });
  it('rewrites authenticated loopback hosts and never logs or returns FFmpeg secrets', () => {
    const child = Object.assign(new EventEmitter(), {
      pid: 456,
      stderr: new EventEmitter(),
      kill: jest.fn(),
    });
    const spawn = jest
      .spyOn(child_process, 'spawn')
      .mockReturnValue(child as any);
    const log = jest.spyOn((service as any).logger, 'log');
    const failed = jest.fn();
    const url = 'rtsp://viewer:secret@127.0.0.1:8554/live?token=private';
    const docker = process.env.IS_DOCKER;
    try {
      process.env.IS_DOCKER = 'true';
      service.startStream('cam-1', url, outputDir, failed);
    } finally {
      if (docker === undefined) delete process.env.IS_DOCKER;
      else process.env.IS_DOCKER = docker;
    }
    expect(spawn.mock.calls[0][1]).toContain(
      url.replace('127.0.0.1', 'host.docker.internal'),
    );
    child.stderr.emit('data', Buffer.from(`${url}: 401 Unauthorized`));
    child.emit('exit', 1, null);
    expect(failed.mock.calls[0][0].message).toContain(
      'rejected RTSP authentication',
    );
    expect(failed.mock.calls[0][0].message).not.toMatch(/secret|private/);
    expect(JSON.stringify(log.mock.calls)).not.toMatch(/secret|private/);
  });

  it('notifies once when the first playlist is published', async () => {
    jest.useFakeTimers();
    const child = Object.assign(new EventEmitter(), {
      pid: 42,
      kill: jest.fn(),
    });
    jest.spyOn(child_process, 'spawn').mockReturnValue(child as any);
    const ready = jest.fn();
    const info = service.startStream(
      'cam',
      'rtsp://camera/live',
      outputDir,
      jest.fn(),
      ready,
    );
    await jest.advanceTimersByTimeAsync(500);
    expect(ready).not.toHaveBeenCalled();
    fs.writeFileSync(info.playlistPath, '#EXTM3U\n');
    await jest.advanceTimersByTimeAsync(1000);
    expect(ready).toHaveBeenCalledTimes(1);
  });

  it('ignores a late playlist flushed by the previous FFmpeg process', async () => {
    jest.useFakeTimers();
    const child = () =>
      Object.assign(new EventEmitter(), { pid: 42, kill: jest.fn() });
    jest
      .spyOn(child_process, 'spawn')
      .mockReturnValueOnce(child() as any)
      .mockReturnValueOnce(child() as any);
    const ready = jest.fn();
    const first = service.startStream('cam', 'rtsp://camera/live', outputDir);
    const retry = service.startStream(
      'cam',
      'rtsp://camera/live',
      outputDir,
      jest.fn(),
      ready,
    );
    expect(first.outputDir).not.toBe(retry.outputDir);
    fs.writeFileSync(first.playlistPath, '#EXTM3U\n#EXT-X-ENDLIST\n');
    await jest.advanceTimersByTimeAsync(500);
    expect(ready).not.toHaveBeenCalled();
    fs.writeFileSync(retry.playlistPath, '#EXTM3U\n');
    await jest.advanceTimersByTimeAsync(500);
    expect(ready).toHaveBeenCalledTimes(1);
  });

  it('reports clean source EOF once and ignores exits from replaced streams', () => {
    const makeProcess = () => Object.assign(new EventEmitter(), {
      pid: 123, killed: false, kill: jest.fn(), stderr: new EventEmitter(),
    });
    const oldProcess = makeProcess();
    const newProcess = makeProcess();
    jest.spyOn(child_process, 'spawn')
      .mockReturnValueOnce(oldProcess as any)
      .mockReturnValueOnce(newProcess as any);
    const onError = jest.fn();
    service.startStream('cam-1', 'rtsp://localhost/live', outputDir, onError);
    service.startStream('cam-1', 'rtsp://localhost/live', outputDir, onError);
    oldProcess.emit('exit', 1, null);
    expect(service.isStreaming('cam-1')).toBe(true);
    expect(onError).not.toHaveBeenCalled();
    newProcess.emit('exit', 0, null);
    newProcess.emit('error', new Error('late error'));
    expect(service.isStreaming('cam-1')).toBe(false);
    expect(onError).toHaveBeenCalledTimes(1);
  });

  it('stops a stalled stream after 15 seconds and reports one error', async () => {
    jest.useFakeTimers();
    const process = Object.assign(new EventEmitter(), {
      pid: 12, killed: false, kill: jest.fn(), stderr: new EventEmitter(),
    });
    jest.spyOn(child_process, 'spawn').mockReturnValue(process as any);
    const onError = jest.fn();
    service.startStream(
      'timeout-test',
      'rtsp://camera/live',
      outputDir,
      onError,
    );
    await jest.advanceTimersByTimeAsync(15000);
    expect(process.kill).toHaveBeenCalledWith('SIGTERM');
    expect(service.isStreaming('timeout-test')).toBe(false);
    expect(onError).toHaveBeenCalledWith(expect.objectContaining({ message: expect.stringContaining('timed out') }));
    process.emit('exit', 1, null);
    expect(onError).toHaveBeenCalledTimes(1);
    jest.clearAllTimers();
    jest.useRealTimers();
  });

});
