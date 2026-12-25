import type { RebuzzRule } from '../domain/types';

export function ruleText(rule: RebuzzRule): string {
  switch (rule) {
    case 'lockOutAndReopen':
      return 'Lock out and re-open: a wrong answer locks that player out.';
    case 'wrongEndsQuestion':
      return 'Wrong answer ends the question: nobody else gets a turn.';
    default: {
      const unreachable: never = rule;
      return unreachable;
    }
  }
}
