import { useState, type ComponentProps } from 'react';
import type { RoomState } from '../domain/types';
import type { HostState } from '../session/hostStore';
import { ConfirmButton, GuardedButton, type Confirmation } from './GuardedButton';
import { DOUBLE_CLICK_SETTLE_MS, type PressGuard } from './usePressGuard';

type HostControlsProps = {
  readonly room: RoomState;
  readonly actions: HostState;
  readonly guard: PressGuard;
};

export function HostControls({ room, actions, guard }: HostControlsProps) {
  const [confirmation, setConfirmation] = useState<Confirmation | null>(null);
  const asking = { confirmation, setConfirmation };
  switch (room.phase) {
    case 'idle':
      return room.started ? (
        <>
          <ArmButton room={room} actions={actions} guard={guard} />
          <UndoButton room={room} actions={actions} guard={guard} />
          <ConfirmButton
            {...asking}
            guard={guard}
            className="host-controls__end-game"
            label="End game"
            confirmLabel="Press again to end game"
            onConfirm={actions.endGame}
          />
          <CloseRoomButton
            {...asking}
            guard={guard}
            className="host-controls__close-room"
            onConfirm={actions.closeRoom}
          />
        </>
      ) : (
        <>
          <ArmButton room={room} actions={actions} guard={guard} />
          <CloseRoomButton
            {...asking}
            guard={guard}
            className="host-controls__extra"
            onConfirm={actions.closeRoom}
          />
        </>
      );
    case 'armed':
      return (
        <>
          <MainButton guard={guard} settleMs={DOUBLE_CLICK_SETTLE_MS} onPress={actions.endQuestion}>
            End question
          </MainButton>
          <UndoButton room={room} actions={actions} guard={guard} />
        </>
      );
    case 'locked':
      return (
        <>
          <GuardedButton
            guard={guard}
            className="button--correct host-controls__correct"
            onPress={() => {
              actions.judge(room.opening, 'correct');
            }}
          >
            Correct
          </GuardedButton>
          <GuardedButton
            guard={guard}
            className="button--incorrect host-controls__incorrect"
            onPress={() => {
              actions.judge(room.opening, 'incorrect');
            }}
          >
            Incorrect
          </GuardedButton>
          <MainButton guard={guard} onPress={actions.endQuestion}>
            End question
          </MainButton>
        </>
      );
    case 'over':
      return (
        <>
          <MainButton guard={guard} className="button--primary" onPress={actions.startNewGame}>
            Play again
          </MainButton>
          <GuardedButton
            guard={guard}
            className="button--quiet host-controls__extra"
            onPress={actions.closeRoom}
          >
            Close room
          </GuardedButton>
        </>
      );
    default: {
      const unreachable: never = room;
      return unreachable;
    }
  }
}

function ArmButton({ room, actions, guard }: HostControlsProps) {
  return (
    <MainButton
      guard={guard}
      className="button--primary"
      disabled={room.players.length === 0}
      onPress={actions.arm}
    >
      Arm buzzer
    </MainButton>
  );
}

function UndoButton({ room, actions, guard }: HostControlsProps) {
  if (room.lastJudgment === null) return null;
  return (
    <GuardedButton
      guard={guard}
      className="button--quiet host-controls__extra"
      onPress={() => {
        actions.undoJudgment(room.opening);
      }}
    >
      Undo
    </GuardedButton>
  );
}

type MainButtonProps = Omit<ComponentProps<typeof GuardedButton>, 'className' | 'place'> & {
  readonly className?: string;
};

// Arm buzzer, End question and Play again follow each other in this place.
function MainButton({ className = '', ...props }: MainButtonProps) {
  return <GuardedButton {...props} className={`host-controls__main ${className}`} place="main" />;
}

type CloseRoomButtonProps = Omit<ComponentProps<typeof ConfirmButton>, 'label' | 'confirmLabel'>;

function CloseRoomButton(props: CloseRoomButtonProps) {
  return <ConfirmButton {...props} label="Close room" confirmLabel="Press again to close room" />;
}
