import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { HostGoneScreen } from './HostGoneScreen';

const SETTLE_MS = 600;
const leave = () => screen.getByRole('button', { name: 'Join another room' });
const wait = (ms: number) => {
  act(() => {
    vi.advanceTimersByTime(ms);
  });
};

function tap(element: HTMLElement, holdMs = 0) {
  fireEvent.pointerDown(element);
  wait(holdMs);
  fireEvent.pointerUp(element);
  fireEvent.click(element, { detail: 1 });
}

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

describe('HostGoneScreen', () => {
  it('says the host disconnected and the room closed', () => {
    render(<HostGoneScreen onLeave={vi.fn()} />);

    expect(
      screen.getByRole('heading', { level: 1, name: 'Host disconnected' }),
    ).toBeInTheDocument();
    expect(screen.getByText('The room has closed.')).toBeInTheDocument();
  });

  it('calls onLeave once when joining another room', () => {
    const onLeave = vi.fn();
    render(<HostGoneScreen onLeave={onLeave} />);

    wait(SETTLE_MS);
    tap(leave());

    expect(onLeave).toHaveBeenCalledTimes(1);
  });

  it('ignores every tap that starts in the first 600 ms, also when it ends later', () => {
    const onLeave = vi.fn();
    render(<HostGoneScreen onLeave={onLeave} />);

    for (let elapsed = 0; elapsed < SETTLE_MS; elapsed += 60) {
      tap(leave());
      wait(60);
    }
    expect(onLeave).not.toHaveBeenCalled();
    tap(leave());
    expect(onLeave).toHaveBeenCalledTimes(1);
  });

  it('ignores a tap that starts at 599 ms and ends after 600 ms', () => {
    const onLeave = vi.fn();
    render(<HostGoneScreen onLeave={onLeave} />);
    wait(SETTLE_MS - 1);

    tap(leave(), 50);

    expect(onLeave).not.toHaveBeenCalled();
  });

  it('ignores a finger that was down before the screen appeared, however late it lifts', () => {
    const onLeave = vi.fn();
    render(<HostGoneScreen onLeave={onLeave} />);
    wait(SETTLE_MS * 2);

    fireEvent.pointerUp(leave());
    fireEvent.click(leave(), { detail: 1 });
    expect(onLeave).not.toHaveBeenCalled();

    tap(leave());
    expect(onLeave).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['a key', () => fireEvent.keyDown(leave(), { key: 'Enter' })],
    ['assistive technology', () => undefined],
  ])('works with %s after 600 ms and not before', (_, before) => {
    const onLeave = vi.fn();
    render(<HostGoneScreen onLeave={onLeave} />);
    wait(SETTLE_MS - 1);
    before();
    fireEvent.click(leave());
    expect(onLeave).not.toHaveBeenCalled();
    wait(1);

    before();
    fireEvent.click(leave());

    expect(onLeave).toHaveBeenCalledTimes(1);
  });
});
