import { createFileRoute } from '@tanstack/react-router';
import { usePlayerSession } from '../app/usePlayerSession';
import { parseRoomCode } from '../domain/roomCode';
import type { RoomCode } from '../domain/types';
import { PlayerScreen } from '../screens/PlayerScreen';

type JoinSearch = {
  readonly code?: RoomCode | undefined;
};

function validateJoinSearch(search: Record<string, unknown>): JoinSearch {
  const parsed = parseRoomCode(typeof search.code === 'string' ? search.code : '');
  return { code: parsed.success ? parsed.data : undefined };
}

export const Route = createFileRoute('/join')({
  validateSearch: validateJoinSearch,
  component: JoinRoute,
});

function JoinRoute() {
  const { transport, recovery, sound } = Route.useRouteContext();
  const { code } = Route.useSearch();
  const store = usePlayerSession(transport, recovery);
  if (store === null) return null;
  return (
    <PlayerScreen
      store={store}
      initialCode={code}
      now={recovery.kind === 'on' ? recovery.clock : undefined}
      sound={sound}
    />
  );
}
