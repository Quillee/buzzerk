import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { RoomCode } from '../domain/types';
import { HostStartScreen, type StartScreenPlan } from './HostStartScreen';

const CODE = 'ABCD' as RoomCode;

function renderStart(plan: StartScreenPlan) {
  const onResume = vi.fn();
  const onStartNew = vi.fn();
  const { container } = render(
    <HostStartScreen plan={plan} onResume={onResume} onStartNew={onStartNew} />,
  );
  return { container, onResume, onStartNew };
}

describe('HostStartScreen', () => {
  it('says the saved room is gone when it vanished before it could be resumed', () => {
    const { onStartNew } = renderStart({ kind: 'cannotResume', reason: 'missing' });

    expect(screen.getByText('The saved room is gone, so it cannot be resumed.')).toBeVisible();
    expect(screen.queryByRole('button', { name: /Resume room/ })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Start a new room' }));
    expect(onStartNew).toHaveBeenCalledTimes(1);
  });

  it('shows nothing for a new room', () => {
    const { container } = renderStart({ kind: 'newRoom' });

    expect(container).toBeEmptyDOMElement();
  });

  it('shows nothing for an automatic resume', () => {
    const { container } = renderStart({
      kind: 'resume',
      code: CODE,
      playerCount: 2,
      automatic: true,
    });

    expect(container).toBeEmptyDOMElement();
  });

  it('offers to resume or start a new room', () => {
    const { onResume, onStartNew } = renderStart({
      kind: 'resume',
      code: CODE,
      playerCount: 2,
      automatic: false,
    });

    expect(screen.getByText('This browser saved a room with 2 players.')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Resume room ABCD' }));
    fireEvent.click(screen.getByRole('button', { name: 'Start a new room' }));

    expect(onResume).toHaveBeenCalledTimes(1);
    expect(onStartNew).toHaveBeenCalledTimes(1);
  });

  it('says the room is open in another tab and offers only a new room', () => {
    const { onStartNew } = renderStart({ kind: 'openElsewhere', code: CODE });

    expect(screen.getByText('Room ABCD is open in another tab.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Resume/ })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Start a new room' }));

    expect(onStartNew).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['corrupt', 'The saved room could not be read, so it cannot be resumed.'],
    ['wrongVersion', 'The saved room could not be read, so it cannot be resumed.'],
    ['invalidRoom', 'The saved room could not be read, so it cannot be resumed.'],
    ['expired', 'The saved room is older than 12 hours, so it cannot be resumed.'],
    ['clockSkew', 'The saved room is dated in the future, so it cannot be resumed.'],
    ['storageUnavailable', 'This browser cannot read the saved room, so it cannot be resumed.'],
    ['locksUnavailable', 'This page cannot lock the room, so it cannot be resumed here.'],
  ] as const)('explains why the room cannot be resumed for %s', (reason, message) => {
    const { onStartNew } = renderStart({ kind: 'cannotResume', reason });

    expect(screen.getByText(message)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Resume/ })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Start a new room' }));

    expect(onStartNew).toHaveBeenCalledTimes(1);
  });
});
