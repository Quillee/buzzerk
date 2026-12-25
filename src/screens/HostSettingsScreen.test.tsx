import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { DEFAULT_ROOM_SETTINGS } from '../domain/types';
import { HostSettingsScreen } from './HostSettingsScreen';

const LOCK_OUT = 'Lock out and re-open';
const END_QUESTION = 'Wrong answer ends the question';

function renderSettings() {
  const onOpen = vi.fn();
  render(<HostSettingsScreen onOpen={onOpen} />);
  return { onOpen };
}

function cardOf(name: string): HTMLElement {
  const card = screen.getByRole('radio', { name }).closest('label');
  if (card === null) throw new Error(`no card for ${name}`);
  return card;
}

describe('HostSettingsScreen', () => {
  it('offers the two re-buzz rules as option cards', () => {
    renderSettings();

    expect(screen.getByRole('radiogroup', { name: 'When an answer is wrong' })).toBeVisible();
    expect(screen.getByRole('radio', { name: LOCK_OUT })).toBeInTheDocument();
    expect(screen.getByRole('radio', { name: END_QUESTION })).toBeInTheDocument();
    expect(
      screen.getByText('The player is locked out and the others may buzz again.'),
    ).toBeInTheDocument();
    expect(
      screen.getByText('Nobody else gets a turn, and the host arms the next question.'),
    ).toBeInTheDocument();
  });

  it('selects lock out and re-open by default and marks only that card as selected', () => {
    renderSettings();

    expect(screen.getByRole('radio', { name: LOCK_OUT })).toBeChecked();
    expect(screen.getByRole('radio', { name: END_QUESTION })).not.toBeChecked();
    expect(cardOf(LOCK_OUT)).toHaveClass('option-card--selected');
    expect(cardOf(END_QUESTION)).not.toHaveClass('option-card--selected');
  });

  it('moves the selection to the card the host picks', () => {
    renderSettings();

    fireEvent.click(screen.getByText(END_QUESTION));

    expect(screen.getByRole('radio', { name: END_QUESTION })).toBeChecked();
    expect(cardOf(END_QUESTION)).toHaveClass('option-card--selected');
    expect(cardOf(LOCK_OUT)).not.toHaveClass('option-card--selected');
  });

  it('opens the room with the default rule when nothing is changed', () => {
    const { onOpen } = renderSettings();

    fireEvent.click(screen.getByRole('button', { name: 'Open room' }));

    expect(onOpen).toHaveBeenCalledTimes(1);
    expect(onOpen).toHaveBeenCalledWith(DEFAULT_ROOM_SETTINGS);
  });

  it('opens the room with the rule the host picked', () => {
    const { onOpen } = renderSettings();

    fireEvent.click(screen.getByRole('radio', { name: END_QUESTION }));
    fireEvent.click(screen.getByRole('button', { name: 'Open room' }));

    expect(onOpen).toHaveBeenCalledWith({ rebuzzRule: 'wrongEndsQuestion' });
  });

  it('lays out as a phone-width screen, not the wide host screen', () => {
    const { container } = render(<HostSettingsScreen onOpen={vi.fn()} />);

    const main = container.querySelector('main');
    expect(main).toHaveClass('screen');
    expect(main).not.toHaveClass('screen--host');
  });

  it('uses the primary button for opening the room', () => {
    renderSettings();

    expect(screen.getByRole('button', { name: 'Open room' })).toHaveClass(
      'button',
      'button--primary',
    );
  });
});
