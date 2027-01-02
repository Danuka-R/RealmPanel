// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import App from './App';
import { ErrorBoundary } from './components/ErrorBoundary';
import { setToken } from './api';
import { createFetchMock, type MockApiOptions } from './test/mockApi';

const SERVER_ID = 'srv-1';

class FakeWebSocket {
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSING = 2;
  static readonly CLOSED = 3;

  readonly url: string;
  readyState = FakeWebSocket.CONNECTING;
  onopen: ((ev: Event) => void) | null = null;
  onmessage: ((ev: MessageEvent) => void) | null = null;
  onclose: ((ev: CloseEvent) => void) | null = null;
  onerror: ((ev: Event) => void) | null = null;

  constructor(url: string) {
    this.url = url;
  }

  send(): void {
    /* no-op for render smoke tests */
  }

  close(): void {
    this.readyState = FakeWebSocket.CLOSED;
  }
}

interface RenderOptions extends MockApiOptions {
  signedIn?: boolean;
}

function renderRoute(path: string, options: RenderOptions = {}) {
  const unmatched: string[] = [];
  const signedIn = options.signedIn ?? true;
  window.history.replaceState({}, '', path);
  setToken(signedIn ? 'test-token' : null);
  vi.stubGlobal(
    'fetch',
    vi.fn(createFetchMock({ ...options, onUnmatched: (p) => unmatched.push(p) })),
  );
  render(<App />);
  return { unmatched };
}

async function expectHeadingAndNoCrash(heading: RegExp, unmatched: string[]) {
  expect(await screen.findByRole('heading', { name: heading })).toBeTruthy();
  expect(screen.queryByText('Something went wrong')).toBeNull();
  await waitFor(() => expect(unmatched).toEqual([]));
}

beforeEach(() => {
  vi.stubGlobal('WebSocket', FakeWebSocket);
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  setToken(null);
});

const SMOKE_ROUTES: Array<{ name: string; path: string; heading: RegExp; signedIn?: boolean; needsSetup?: boolean }> = [
  { name: 'dashboard', path: '/', heading: /My Servers/ },
  { name: 'server console', path: `/servers/${SERVER_ID}?tab=console`, heading: /Live console/ },
  { name: 'server performance', path: `/servers/${SERVER_ID}?tab=performance`, heading: /Performance/ },
  { name: 'server files', path: `/servers/${SERVER_ID}?tab=files`, heading: /^Files/ },
  { name: 'server plugins', path: `/servers/${SERVER_ID}?tab=addons`, heading: /^Plugins/ },
  { name: 'server players', path: `/servers/${SERVER_ID}?tab=players`, heading: /Online players/ },
  { name: 'server backups', path: `/servers/${SERVER_ID}?tab=backups`, heading: /^Backups/ },
  { name: 'server world', path: `/servers/${SERVER_ID}?tab=world`, heading: /^World(?! templates)/ },
  { name: 'server datapacks', path: `/servers/${SERVER_ID}?tab=datapacks`, heading: /^Datapacks/ },
  { name: 'server alerts and JVM', path: `/servers/${SERVER_ID}?tab=alerts`, heading: /Discord alerts/ },
  { name: 'server security', path: `/servers/${SERVER_ID}?tab=security`, heading: /Server protection/ },
  { name: 'server properties', path: `/servers/${SERVER_ID}?tab=properties`, heading: /server\.properties/ },
  { name: 'server version', path: `/servers/${SERVER_ID}?tab=version`, heading: /Change version/ },
  { name: 'server schedules', path: `/servers/${SERVER_ID}?tab=schedule`, heading: /Scheduled tasks/ },
  { name: 'server settings', path: `/servers/${SERVER_ID}?tab=settings`, heading: /Server name/ },
  { name: 'admin users', path: '/admin?tab=users', heading: /^Users/ },
  { name: 'admin roles', path: '/admin?tab=roles', heading: /Roles & permissions/ },
  { name: 'admin audit log', path: '/admin?tab=audit', heading: /Audit log/ },
  { name: 'admin security', path: '/admin?tab=security', heading: /Automatic IP blocking/ },
  { name: 'admin panel update', path: '/admin?tab=update', heading: /Panel updates/ },
  { name: 'admin panel settings', path: '/admin?tab=settings', heading: /Panel port/ },
  { name: 'admin VPS stats', path: '/admin?tab=system', heading: /VPS overview/ },
  { name: 'account profile and security', path: '/account', heading: /Profile & Security/ },
  { name: 'login', path: '/login', heading: /Sign in to your panel/, signedIn: false },
  { name: 'setup', path: '/setup', heading: /set up your panel/, signedIn: false, needsSetup: true },
];

describe('App render smoke tests', () => {
  it.each(SMOKE_ROUTES)('renders $name with realistic API data and does not crash', async ({ path, heading, ...options }) => {
    const { unmatched } = renderRoute(path, options);
    await expectHeadingAndNoCrash(heading, unmatched);
  });
});

describe('App', () => {
  it('renders the signed-in dashboard inside the toast and confirm providers', async () => {
    const { unmatched } = renderRoute('/');

    expect(await screen.findByRole('heading', { name: 'My Servers' })).toBeTruthy();
    expect(screen.queryByText('Something went wrong')).toBeNull();
    expect(document.querySelector('.toast-stack')).not.toBeNull();
    await waitFor(() => expect(unmatched).toEqual([]));
  });

  it('renders the Roles tab with built-in roles, a custom role and translated permission labels', async () => {
    const { unmatched } = renderRoute('/admin?tab=roles');

    expect(await screen.findByRole('heading', { name: /Roles & permissions/ })).toBeTruthy();
    expect(await screen.findAllByText('Owner')).not.toHaveLength(0);
    expect(screen.getAllByText('Admin')).not.toHaveLength(0);
    expect(screen.getAllByText('Moderator')).not.toHaveLength(0);
    expect(screen.getAllByText('Helper')).not.toHaveLength(0);
    expect(screen.getAllByText('Viewer')).not.toHaveLength(0);
    expect(screen.getByText('User (full server access)')).toBeTruthy();
    expect(screen.getByText('Plugin Manager')).toBeTruthy();
    expect(screen.getAllByText('View and export the audit log').length).toBeGreaterThanOrEqual(2);
    expect(screen.getAllByText('Install plugins and mods').length).toBeGreaterThanOrEqual(2);
    expect(screen.getAllByText('View and export the audit log')[0]!.getAttribute('title')).toBe('panel.audit');
    expect(screen.queryByText('Something went wrong')).toBeNull();
    await waitFor(() => expect(unmatched).toEqual([]));
  });

  it('shows the Access card on server Settings with owner protection and shared role controls', async () => {
    const { unmatched } = renderRoute(`/servers/${SERVER_ID}?tab=settings`);

    const heading = await screen.findByRole('heading', { name: /^Access$/ });
    const card = heading.closest('section');
    expect(card).not.toBeNull();
    await waitFor(() => expect(within(card!).getByText('moduser')).toBeTruthy());
    expect(within(card!).getByText('owner')).toBeTruthy();
    expect(within(card!).getByText('Owner')).toBeTruthy();
    expect(within(card!).getByText(/Shared access/)).toBeTruthy();
    expect((within(card!).getByLabelText(/Access role for moduser/i) as HTMLSelectElement).value).toBe('moderator');
    expect(within(card!).queryByRole('button', { name: /Remove owner's access/i })).toBeNull();
    expect(within(card!).getByRole('button', { name: /Remove moduser's access/i })).toBeTruthy();
    expect(within(card!).getByLabelText(/Panel user/i)).toBeTruthy();
    expect(within(card!).getByLabelText(/Role on this server/i)).toBeTruthy();
    expect(within(card!).getByRole('button', { name: /Share server/i })).toBeTruthy();
    expect(screen.queryByText('Something went wrong')).toBeNull();
    await waitFor(() => expect(unmatched).toEqual([]));
  });

  it('shows the shared role badge in My Servers and hides the Access card from non-owners', async () => {
    const first = renderRoute('/', {
      server: { shared: true, role: 'moderator', roleLabel: 'Moderator', isOwner: false },
    });
    expect(await screen.findByText(/Shared .* Moderator/)).toBeTruthy();
    await waitFor(() => expect(first.unmatched).toEqual([]));
    cleanup();

    const second = renderRoute(`/servers/${SERVER_ID}?tab=settings`, {
      server: { shared: true, role: 'moderator', roleLabel: 'Moderator', isOwner: false, permissions: undefined },
    });
    expect(await screen.findByRole('heading', { name: /Server name/ })).toBeTruthy();
    expect(screen.queryByRole('heading', { name: /^Access$/ })).toBeNull();
    await waitFor(() => expect(second.unmatched).toEqual([]));
  });

  it('shows accessible server counts including shared servers in Admin Users', async () => {
    const { unmatched } = renderRoute('/admin?tab=users');

    expect(await screen.findByRole('heading', { name: /^Users/ })).toBeTruthy();
    const name = await screen.findByText('moduser');
    const row = name.closest('.user-row');
    expect(row).not.toBeNull();
    expect(within(row as HTMLElement).getByText('1 accessible server')).toBeTruthy();
    expect(within(row as HTMLElement).getByText(/0 owned .* 1 shared/)).toBeTruthy();
    await waitFor(() => expect(unmatched).toEqual([]));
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
