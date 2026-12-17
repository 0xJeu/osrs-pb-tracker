import { act, renderHook } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { routeFromPath, useRoute, type Route } from '../src/hooks/useRoute';

afterEach(() => {
  vi.unstubAllGlobals();
  history.replaceState({}, '', '/');
});

const routes: [string, Route][] = [
  ['/clans', { name: 'clans' }],
  ['/docs/clans', { name: 'clanDocs', page: 'start' }],
  ['/docs/clans/api', { name: 'clanDocs', page: 'api' }],
  ['/docs/clans/webhooks', { name: 'clanDocs', page: 'webhooks' }],
];

it.each(routes)('round trips %s', (path, route) => {
  vi.stubGlobal('scrollTo', vi.fn());
  const hook = renderHook(useRoute);
  act(() => hook.result.current.navigate(route));
  expect(location.pathname).toBe(path);
  expect(routeFromPath()).toEqual(route);
  hook.unmount();
});

it.each(['/docs/clans/nope', '/clans/', '/clans/login'])('leaves %s unmatched', path => {
  history.replaceState({}, '', path);
  expect(routeFromPath()).toEqual({ name: 'home' });
});
