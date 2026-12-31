// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import App from './App';
import { ErrorBoundary } from './components/ErrorBoundary';
import { setToken } from './api';

const owner = {
  id: 'user-1',
  username: 'owner',
  role: 'owner',
  createdAt: '2026-01-01T00:00:00.000Z',
  lastLoginAt: null,
  permissions: ['*'],
};

function jsonResponse(body: unknown): Response {
  return new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } });
}

beforeEach(() => {
  setToken('test-token');
  window.history.replaceState({}, '', '/');
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (url === '/api/health') return jsonResponse({ ok: true, needsSetup: false });
      if (url === '/api/auth/me') return jsonResponse({ user: owner, panelVersion: '1.0.0' });
      if (url === '/api/roles') return jsonResponse({ roles: [] });
      if (url === '/api/servers') return jsonResponse({ servers: [] });
      return jsonResponse({});
    }),
  );
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  setToken(null);
});

describe('App', () => {
  it('renders the signed-in dashboard inside the toast and confirm providers', async () => {
    render(<App />);

    expect(await screen.findByRole('heading', { name: 'My Servers' })).toBeTruthy();
    expect(screen.queryByText('Something went wrong')).toBeNull();
    expect(document.querySelector('.toast-stack')).not.toBeNull();
  });
});

describe('ErrorBoundary', () => {
  it('shows a readable message and a reload button when a page crashes', () => {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
    function Bomb(): never {
      throw new Error('boom');
    }

    try {
      render(
        <ErrorBoundary>
          <Bomb />
        </ErrorBoundary>,
      );

      expect(screen.getByRole('alert').textContent).toContain('Something went wrong');
      expect(screen.getByRole('button', { name: /reload panel/i })).toBeTruthy();
    } finally {
      consoleError.mockRestore();
    }
  });
});
