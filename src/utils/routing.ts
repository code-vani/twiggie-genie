export type AppRoute =
  | 'home'
  | 'explore'
  | 'login'
  | 'signup'
  | 'genie'
  | 'cart'
  | 'groups'
  | 'orders'
  | 'profile'
  | 'trust-lab';

export const PROTECTED_ROUTES = new Set<AppRoute>([
  'genie',
  'cart',
  'groups',
  'orders',
  'profile',
]);

const PATH_TO_ROUTE: Record<string, AppRoute> = {
  '/': 'home',
  '/home': 'home',
  '/explore': 'explore',
  '/login': 'login',
  '/signup': 'signup',
  '/genie': 'genie',
  '/chat': 'genie',
  '/cart': 'cart',
  '/groups': 'groups',
  '/group': 'groups',
  '/orders': 'orders',
  '/profile': 'profile',
  '/trust-lab': 'trust-lab',
};

const ROUTE_TO_PATH: Record<AppRoute, string> = {
  home: '/',
  explore: '/explore',
  login: '/login',
  signup: '/signup',
  genie: '/genie',
  cart: '/cart',
  groups: '/groups',
  orders: '/orders',
  profile: '/profile',
  'trust-lab': '/trust-lab',
};

export function routeFromPathname(pathname: string): AppRoute {
  const cleaned = pathname.trim().toLowerCase().replace(/\/+$/, '') || '/';
  return PATH_TO_ROUTE[cleaned] ?? 'home';
}

export function pathnameFromRoute(route: AppRoute): string {
  return ROUTE_TO_PATH[route];
}

export function isProtectedRoute(route: AppRoute): boolean {
  return PROTECTED_ROUTES.has(route);
}

export function resolveNavigationTarget(
  targetRoute: AppRoute,
  isAuthenticated: boolean
): {
  nextRoute: AppRoute;
  returnToRoute: AppRoute | null;
} {
  if (!isAuthenticated && isProtectedRoute(targetRoute)) {
    return {
      nextRoute: 'login',
      returnToRoute: targetRoute,
    };
  }
  if (isAuthenticated && (targetRoute === 'login' || targetRoute === 'signup')) {
    return {
      nextRoute: 'genie',
      returnToRoute: null,
    };
  }
  return {
    nextRoute: targetRoute,
    returnToRoute: null,
  };
}
