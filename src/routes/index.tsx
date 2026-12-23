import { createFileRoute, useNavigate } from '@tanstack/react-router';
import { LandingScreen } from '../screens/LandingScreen';

export const Route = createFileRoute('/')({
  component: IndexRoute,
});

function IndexRoute() {
  const navigate = useNavigate();
  return (
    <LandingScreen
      onHost={() => void navigate({ to: '/host' })}
      onJoin={() => void navigate({ to: '/join' })}
    />
  );
}
