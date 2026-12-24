import { createMemoryHistory, createRouter, RouterProvider } from '@tanstack/react-router';
import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { RECOVERY_OFF } from '../app/context';
import { createFakeNetwork } from '../transport/fakeTransport';
import { routeTree } from '../routeTree.gen';

describe('index route', () => {
  it('renders the Buzzerk heading at /', async () => {
    const history = createMemoryHistory({ initialEntries: ['/'] });
    const router = createRouter({
      routeTree,
      history,
      context: { transport: createFakeNetwork().createTransport(), recovery: RECOVERY_OFF },
    });

    render(<RouterProvider router={router} />);

    expect(await screen.findByRole('heading', { name: 'Buzzerk' })).toBeInTheDocument();
  });
});
