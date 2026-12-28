import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { apiClient } from '../api/client';
import { useAuthStore } from '../store/authStore';
import { RegisterPage } from './RegisterPage';

function openForm() {
  const post = vi.spyOn(apiClient, 'post').mockResolvedValue({
    data: { user: { id: 'demo', email: 'demo@example.test' }, accessToken: 'a', refreshToken: 'b' },
  });
  render(
    <MemoryRouter initialEntries={['/register']}>
      <Routes>
        <Route path="/register" element={<RegisterPage />} />
        <Route path="/" element={<p>Signed in</p>} />
      </Routes>
    </MemoryRouter>,
  );
  for (const [name, value] of [
    ['Email address', 'demo@example.test'], ['Password', 'sample password'],
    ['Confirm Password', 'sample password'],
  ]) fireEvent.change(screen.getByLabelText(name), { target: { value } });
  return post;
}

describe('Account creation', () => {
  afterEach(() => {
    cleanup();
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
    useAuthStore.getState().logout();
  });

  it('submits only email and password on the public demo and signs in', async () => {
    vi.stubEnv('VITE_PRIVATE_REGISTRATION', '0');
    const post = openForm();
    expect(screen.queryByLabelText('Registration code')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Create Account' }));
    await screen.findByText('Signed in');
    expect(post.mock.calls[0]).toStrictEqual(['/auth/register', {
      email: 'demo@example.test', password: 'sample password',
    }]);
    expect(useAuthStore.getState().isAuthenticated).toBe(true);
  });

  it('blocks mismatched passwords before sending the request', () => {
    const post = openForm();
    fireEvent.change(screen.getByLabelText('Confirm Password'), { target: { value: 'different' } });
    fireEvent.click(screen.getByRole('button', { name: 'Create Account' }));
    expect(screen.getByRole('alert').textContent).toContain('Passwords do not match');
    expect(post).not.toHaveBeenCalled();
  });

  it('sends the invitation on dedicated private installations', async () => {
    vi.stubEnv('VITE_PRIVATE_REGISTRATION', '1');
    const post = openForm();
    fireEvent.change(screen.getByLabelText('Registration code'), { target: { value: 'private' } });
    fireEvent.click(screen.getByRole('button', { name: 'Create Account' }));
    await waitFor(() => expect(post).toHaveBeenCalledWith('/auth/register', {
      email: 'demo@example.test', password: 'sample password', registrationCode: 'private',
    }));
  });
});
