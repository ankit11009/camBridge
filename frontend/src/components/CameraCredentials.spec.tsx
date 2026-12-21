import { afterEach, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { Camera, camerasApi } from '../api/cameras.api';
import { CreateCameraModal } from './CreateCameraModal';
import { OnvifCredentialsForm } from './OnvifCredentialsForm';

vi.mock('../api/cameras.api', () => ({
  camerasApi: { create: vi.fn(), update: vi.fn(), connect: vi.fn() },
}));

afterEach(() => { vi.clearAllMocks(); });

it('submits RTSP credentials separately and clears them when choosing a preset', async () => {
  render(<QueryClientProvider client={new QueryClient()}>
    <CreateCameraModal isOpen onClose={vi.fn()} />
  </QueryClientProvider>);
  fireEvent.change(screen.getByPlaceholderText(/Front Door/), { target: { value: 'Door' } });
  fireEvent.change(screen.getByRole('combobox'), { target: { value: 'RTSP' } });
  const password = screen.getByLabelText('RTSP password') as HTMLInputElement;
  expect(password.type).toBe('password');
  fireEvent.change(password, { target: { value: 'discard' } });
  fireEvent.click(screen.getByText(/MediaMTX Sample/));
  expect(password.value).toBe('');
  fireEvent.change(screen.getByLabelText('RTSP username'), { target: { value: 'operator' } });
  fireEvent.change(password, { target: { value: 'p@ss#1' } });
  fireEvent.click(screen.getByRole('button', { name: 'Create Camera' }));
  await waitFor(() => expect(camerasApi.create).toHaveBeenCalledWith({
    name: 'Door', pluginType: 'RTSP',
    connectionConfig: { rtspUrl: 'rtsp://localhost:8554/sample', username: 'operator', password: 'p@ss#1' },
  }));
});

it('saves ONVIF edits without replaying hidden credentials or flags', async () => {
  const camera: Camera = {
    id: 'front', ownerId: 'owner', name: 'Front', pluginType: 'ONVIF',
    status: 'DISCONNECTED', createdAt: '', updatedAt: '', connectionConfig: {
    username: 'operator', hasPassword: true, hasEndpoint: true,
    },
  };
  render(<QueryClientProvider client={new QueryClient()}>
    <OnvifCredentialsForm camera={camera} />
  </QueryClientProvider>);
  const password = screen.getByLabelText('ONVIF password') as HTMLInputElement;
  expect(password.value).toBe('');
  expect(password.required).toBe(false);
  fireEvent.click(screen.getByRole('button', { name: 'Save and reconnect' }));
  await waitFor(() => expect(camerasApi.update).toHaveBeenCalledWith('front', {
    connectionConfig: { username: 'operator' },
  }));
  expect(camerasApi.connect).toHaveBeenCalledWith('front');
  fireEvent.change(screen.getByLabelText('ONVIF service URL'), { target: { value: 'http://other/device' } });
  expect(password.required).toBe(true);
});
