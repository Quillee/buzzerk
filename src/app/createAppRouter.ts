import { createRouter, stringifySearchWith, type RouterHistory } from '@tanstack/react-router';
import { routeTree } from '../routeTree.gen';
import type { AppContext } from './context';
import { ErrorFallback } from './ErrorFallback';

export type AppRouterOptions = {
  readonly context: AppContext;
  readonly history: RouterHistory;
  readonly basepath: string;
};

// The default parser turns codes such as 2345 or 2E34 into numbers.
function parseSearch(searchStr: string): Record<string, string | string[]> {
  const params = new URLSearchParams(searchStr);
  return Object.fromEntries(
    [...new Set(params.keys())].map((key) => {
      const values = params.getAll(key);
      const [first = ''] = values;
      return [key, values.length > 1 ? values : first];
    }),
  );
}

const stringifySearch = stringifySearchWith(JSON.stringify);

export function createAppRouter({ context, history, basepath }: AppRouterOptions) {
  return createRouter({
    routeTree,
    context,
    history,
    basepath,
    parseSearch,
    stringifySearch,
    defaultErrorComponent: ErrorFallback,
  });
}
