import { useCallback, useEffect, useState } from 'react';

export type Route = 'live' | 'teams' | 'pools' | 'finals' | 'more';
export const ROUTES: Route[] = ['live', 'teams', 'pools', 'finals', 'more'];
const BASE = '/admin';

function parse(): Route | null {
  const seg = window.location.pathname.replace(/\/+$/, '').split('/');
  const r = seg[1] === 'admin' ? seg[2] : undefined;
  return ROUTES.includes(r as Route) ? (r as Route) : null;
}

export function useRoute(): [Route | null, (r: Route, replace?: boolean) => void] {
  const [route, setRoute] = useState<Route | null>(parse);
  useEffect(() => {
    const onPop = () => setRoute(parse());
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, []);
  const go = useCallback((r: Route, replace = false) => {
    const url = `${BASE}/${r}`;
    if (replace) window.history.replaceState(null, '', url);
    else if (window.location.pathname !== url) window.history.pushState(null, '', url);
    setRoute(r);
    window.scrollTo(0, 0);
  }, []);
  return [route, go];
}

export const hrefFor = (r: Route) => `${BASE}/${r}`;
