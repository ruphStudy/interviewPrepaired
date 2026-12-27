import { describe, expect, it } from 'vitest';
import { screen } from '@testing-library/react';
import { renderApp } from '../../test/render';
import { SESSIONS, API } from '../../test/fakeBackend';
import { API_BASE_URL } from '../../config/api.config';
import net from 'node:net';

describe('frontend test harness', () => {
  it('uses the reserved .invalid API host', () => {
    expect(API_BASE_URL).toBe(API);
  });
  it('refuses every TCP connection, loopback included', () => {
    expect(() => net.connect({ host: '127.0.0.1', port: 5000 })).toThrow(/may not open network connections/);
  });
  it('renders the real app for a guest', async () => {
    SESSIONS.GUEST();
    renderApp('/login');
    expect(await screen.findByRole('heading', { name: /welcome back/i })).toBeInTheDocument();
  });
});
