import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { LandingScreen } from './LandingScreen';

describe('LandingScreen', () => {
  it('shows the wordmark and tagline', () => {
    render(<LandingScreen onHost={vi.fn()} onJoin={vi.fn()} />);

    const heading = screen.getByRole('heading', { level: 1, name: 'Buzzerk' });
    expect(heading).toHaveClass('wordmark');
    expect(screen.getByText('First press wins, on any phone.')).toBeInTheDocument();
  });

  it('calls onHost for Host a game', async () => {
    const user = userEvent.setup();
    const onHost = vi.fn();
    const onJoin = vi.fn();
    render(<LandingScreen onHost={onHost} onJoin={onJoin} />);

    await user.click(screen.getByRole('button', { name: 'Host a game' }));

    expect(onHost).toHaveBeenCalledTimes(1);
    expect(onJoin).not.toHaveBeenCalled();
  });

  it('calls onJoin for Join a game', async () => {
    const user = userEvent.setup();
    const onHost = vi.fn();
    const onJoin = vi.fn();
    render(<LandingScreen onHost={onHost} onJoin={onJoin} />);

    await user.click(screen.getByRole('button', { name: 'Join a game' }));

    expect(onJoin).toHaveBeenCalledTimes(1);
    expect(onHost).not.toHaveBeenCalled();
  });
});
