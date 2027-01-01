// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import App from './App';
import { setToken } from './api';
import { createFetchMock, type MockApiOptions } from './test/mockApi';

class FakeWebSocket {
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSING = 2;
  static readonly CLOSED = 3;
  readonly url: string;
  readyState = FakeWebSocket.CLOSED;
  onopen: ((ev: Event) => void) | null = null;
  onmessage: ((ev: MessageEvent) => void) | null = null;
  onclose: ((ev: CloseEvent) => void) | null = null;
  onerror: ((ev: Event) => void) | null = null;
  constructor(url: string) {
    this.url = url;
  }
  send(): void {}
  close(): void {}
}

interface RecordedCall {
  method: string;
  path: string;
  body: unknown;
}

function renderSystemTab(options: MockApiOptions = {}) {
  const calls: RecordedCall[] = [];
  const unmatched: string[] = [];
  const base = createFetchMock({ ...options, onUnmatched: (p) => unmatched.push(p) });
  window.history.replaceState({}, '', '/admin?tab=system');
  setToken('test-token');
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const rawUrl = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      const url = new URL(rawUrl, 'http://localhost');
      const method = (init?.method ?? 'GET').toUpperCase();
      if (url.pathname === '/api/system/swap') {
        const body = typeof init?.body === 'string' ? JSON.parse(init.body) : undefined;
        calls.push({ method, path: url.pathname, body });
        if (method === 'POST') {
          return new Response(JSON.stringify({ ok: true, sizeMb: body.sizeMb }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          });
        }
        if (method === 'DELETE') {
          return new Response(JSON.stringify({ ok: true, removedMb: 2048 }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          });
        }
      }
      return base(input, init);
    }),
  );
  render(<App />);
  return { calls, unmatched };
}

beforeEach(() => {
  vi.stubGlobal('WebSocket', FakeWebSocket);
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  setToken(null);
});

describe('VPS swap management', () => {
  it('shows swap usage, choices, custom size and the What is swap? explanation', async () => {
    const { unmatched } = renderSystemTab();

    expect(await screen.findByRole('heading', { name: /VPS overview/ })).toBeTruthy();
    expect(screen.getAllByText(/512 MB/).length).toBeGreaterThanOrEqual(2);
    expect(screen.getByText(/\/ 2 GB/)).toBeTruthy();
    expect(screen.getByRole('button', { name: '1 GB' })).toBeTruthy();
    expect(screen.getByRole('button', { name: '2 GB' })).toBeTruthy();
    expect(screen.getByRole('button', { name: '4 GB' })).toBeTruthy();
    expect(screen.getByRole('heading', { name: /What is swap\?/ })).toBeTruthy();
    expect(screen.getByText(/stays busy/i)).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Custom' }));
    const input = await screen.findByLabelText(/Custom swap size/);
    fireEvent.change(input, { target: { value: '3.5' } });
    expect(await screen.findByText('3.5 GB')).toBeTruthy();
    expect(screen.getByText(/4.5 GB/)).toBeTruthy();
    await waitFor(() => expect(unmatched).toEqual([]));
  });

  it('asks for confirmation explaining swap, disk space and reboot persistence before replacing swap', async () => {
    const { calls, unmatched } = renderSystemTab();
    expect(await screen.findByRole('heading', { name: /VPS overview/ })).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: '4 GB' }));
    fireEvent.click(screen.getByRole('button', { name: 'Add / change swap' }));

    const dialog = await screen.findByRole('alertdialog');
    expect(within(dialog).getByText(/What is swap\?/)).toBeTruthy();
    expect(within(dialog).getByText(/Disk space needed:/)).toBeTruthy();
    expect(within(dialog).getByText(/after every reboot/)).toBeTruthy();
    expect(within(dialog).getByText(/different size and will be replaced/)).toBeTruthy();
    expect(within(dialog).getByText(/Other swap devices or partitions are never touched/)).toBeTruthy();
    expect(calls).toEqual([]);

    fireEvent.click(within(dialog).getByRole('button', { name: 'Replace swap with 4 GB' }));

    await waitFor(() =>
      expect(calls).toEqual([{ method: 'POST', path: '/api/system/swap', body: { sizeMb: 4096, confirmReplace: true } }]),
    );
    await waitFor(() => expect(unmatched).toEqual([]));
  });

  it('confirms removal and warns that only /swapfile is removed', async () => {
    const { calls, unmatched } = renderSystemTab();
    expect(await screen.findByRole('heading', { name: /VPS overview/ })).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Remove swap' }));
    const dialog = await screen.findByRole('alertdialog');
    expect(dialog.textContent).toContain('Only /swapfile is removed');
    expect(dialog.textContent).toContain('Other swap devices or partitions are never touched');
    expect(calls).toEqual([]);

    fireEvent.click(within(dialog).getByRole('button', { name: 'Remove swap' }));
    await waitFor(() => expect(calls).toEqual([{ method: 'DELETE', path: '/api/system/swap', body: undefined }]));
    await waitFor(() => expect(unmatched).toEqual([]));
  });

  it('gracefully shows 0 / No swap on machines without swap', async () => {
    const { unmatched } = renderSystemTab({
      systemStats: {
        swap: {
          totalMb: 0,
          usedMb: 0,
          freeMb: 0,
          percent: 0,
          canManage: true,
          systemOpsEnabled: true,
          ownerAdminOnly: true,
          swapfile: { exists: false, sizeMb: null, active: false },
        },
      },
    });
    expect(await screen.findByRole('heading', { name: /VPS overview/ })).toBeTruthy();
    expect(screen.getAllByText(/No swap/).length).toBeGreaterThanOrEqual(2);
    expect(screen.getByRole('button', { name: 'Add swap' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Remove swap' })).toBeNull();
    await waitFor(() => expect(unmatched).toEqual([]));
  });
});
