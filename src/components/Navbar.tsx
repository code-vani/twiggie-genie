import { useState } from 'react';
import {
  Compass,
  Home,
  LogOut,
  Menu,
  Package,
  ShieldCheck,
  ShoppingBag,
  Sparkles,
  User,
  Users,
  X,
} from 'lucide-react';
import type { UserProfileDTO } from '../../shared/types/auth.ts';
import type { AppRoute } from '../utils/routing.ts';

interface NavbarProps {
  activeRoute: AppRoute;
  isAuthenticated: boolean;
  userProfile: UserProfileDTO | null;
  cartCount: number;
  onNavigate: (route: AppRoute) => void;
  onOpenCartDrawer: () => void;
  onLogout: () => void;
}

export function Navbar({
  activeRoute,
  isAuthenticated,
  userProfile,
  cartCount,
  onNavigate,
  onOpenCartDrawer,
  onLogout,
}: NavbarProps) {
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);

  function go(route: AppRoute) {
    setMobileMenuOpen(false);
    onNavigate(route);
  }

  const navLinkClass = (route: AppRoute) =>
    `inline-flex items-center gap-1.5 rounded-xl px-2.5 xl:px-3 py-1.5 text-[13px] font-medium transition-all cursor-pointer whitespace-nowrap shrink-0 ${
      activeRoute === route
        ? 'bg-gradient-to-r from-[#4c1d95] via-[#7e22ce] to-[#be185d] text-white shadow-sm shadow-[#7e22ce]/30'
        : 'text-[#4e3366] hover:bg-white/80 hover:text-[#2a153a]'
    }`;

  return (
    <header className="sticky top-0 z-40 border-b border-[#e5cef3]/85 bg-white/70 backdrop-blur-2xl shadow-[0_8px_32px_-24px_rgba(107,33,168,0.35)]">
      <div className="mx-auto flex max-w-[1400px] items-center justify-between gap-2 xl:gap-4 px-3 sm:px-5 py-2.5 min-w-0">
        {/* Left: Brand */}
        <button
          type="button"
          onClick={() => go('home')}
          className="flex items-center gap-2.5 text-left group cursor-pointer shrink-0"
        >
          <span className="flex h-9 w-9 items-center justify-center rounded-2xl bg-gradient-to-br from-[#6d28d9] via-[#a855f7] to-[#ec4899] text-white shadow-md shadow-[#9333ea]/30 transition-transform group-hover:scale-105 group-hover:rotate-3">
            <Sparkles className="h-4 w-4" />
          </span>
          <span className="hidden sm:block">
            <span className="block text-[15px] xl:text-[17px] font-extrabold tracking-tight text-[#251234] leading-none whitespace-nowrap">
              Twiggy Genie
            </span>
            <span className="mt-0.5 block text-[9.5px] font-semibold tracking-[0.14em] uppercase text-[#a21caf] whitespace-nowrap">
              Culinary Sanctuary
            </span>
          </span>
        </button>

        {/* Center: Primary Navigation */}
        <nav
          className="hidden lg:flex items-center gap-0.5 xl:gap-1 min-w-0"
          aria-label="Primary navigation"
        >
          <button type="button" onClick={() => go('home')} className={navLinkClass('home')}>
            <Home className="h-3.5 w-3.5 shrink-0" />
            <span>Home</span>
          </button>
          {isAuthenticated && (
            <button type="button" onClick={() => go('genie')} className={navLinkClass('genie')}>
              <Sparkles className="h-3.5 w-3.5 shrink-0" />
              <span>Genie</span>
            </button>
          )}
          <button type="button" onClick={() => go('explore')} className={navLinkClass('explore')}>
            <Compass className="h-3.5 w-3.5 shrink-0" />
            <span>Explore</span>
          </button>
          {isAuthenticated && (
            <>
              <button type="button" onClick={() => go('cart')} className={navLinkClass('cart')}>
                <ShoppingBag className="h-3.5 w-3.5 shrink-0" />
                <span>Cart</span>
                {cartCount > 0 && (
                  <span className="ml-0.5 rounded-full bg-[#db2777] px-1.5 py-0.5 text-[10px] font-bold text-white tabular-nums leading-none">
                    {cartCount}
                  </span>
                )}
              </button>
              <button type="button" onClick={() => go('groups')} className={navLinkClass('groups')}>
                <Users className="h-3.5 w-3.5 shrink-0" />
                <span>Groups</span>
              </button>
              <button type="button" onClick={() => go('orders')} className={navLinkClass('orders')}>
                <Package className="h-3.5 w-3.5 shrink-0" />
                <span>Orders</span>
              </button>
              <button
                type="button"
                onClick={() => go('profile')}
                className={navLinkClass('profile')}
              >
                <User className="h-3.5 w-3.5 shrink-0" />
                <span>Profile</span>
              </button>
            </>
          )}
          <button
            type="button"
            onClick={() => go('trust-lab')}
            className={navLinkClass('trust-lab')}
          >
            <ShieldCheck className="h-3.5 w-3.5 shrink-0" />
            <span>Trust Lab</span>
          </button>
        </nav>

        {/* Right: Auth / Cart / Mobile Menu */}
        <div className="flex items-center gap-1.5 xl:gap-2 shrink-0">
          {isAuthenticated ? (
            <>
              <button
                type="button"
                onClick={onOpenCartDrawer}
                aria-label="Open quick cart drawer"
                title="Quick Cart Drawer"
                className="relative inline-flex items-center gap-1.5 rounded-xl border border-[#dfc5f2] bg-white/85 px-2.5 xl:px-3 py-1.5 text-[13px] font-medium text-[#2a153a] shadow-sm hover:bg-white hover:border-[#c084fc] transition-all cursor-pointer shrink-0 whitespace-nowrap"
              >
                <ShoppingBag className="h-3.5 w-3.5 text-[#a21caf]" />
                <span className="hidden xl:inline">Drawer</span>
                {cartCount > 0 && (
                  <span className="flex h-4.5 min-w-4.5 items-center justify-center rounded-full bg-gradient-to-r from-[#7e22ce] to-[#db2777] px-1 text-[10px] font-bold text-white tabular-nums">
                    {cartCount}
                  </span>
                )}
              </button>

              {userProfile && (
                <button
                  type="button"
                  onClick={() => go('profile')}
                  className="hidden sm:inline-flex items-center gap-1.5 rounded-xl border border-[#e6d0f5] bg-[#faf2ff]/90 px-2.5 py-1.5 text-[11.5px] font-medium text-[#4a2b63] hover:bg-white transition-colors cursor-pointer shrink-0 whitespace-nowrap max-w-[140px]"
                >
                  <span className="font-bold text-[#251234] truncate">
                    {userProfile.name.split(' ')[0]}
                  </span>
                  <span className="text-[#a786c2]">·</span>
                  <span className="uppercase text-[10.5px] text-[#7e22ce]">
                    {userProfile.diet}
                  </span>
                </button>
              )}

              <button
                type="button"
                onClick={() => {
                  setMobileMenuOpen(false);
                  onLogout();
                }}
                aria-label="Logout"
                className="hidden lg:inline-flex items-center gap-1.5 rounded-xl border border-[#e3c8f2] bg-white/80 px-2.5 xl:px-3 py-1.5 text-[13px] font-medium text-[#55386e] hover:bg-rose-50 hover:border-rose-200 hover:text-rose-800 transition-colors cursor-pointer shrink-0 whitespace-nowrap"
              >
                <LogOut className="h-3.5 w-3.5" />
                <span>Logout</span>
              </button>
            </>
          ) : (
            <div className="hidden sm:flex items-center gap-1.5">
              <button
                type="button"
                onClick={() => go('login')}
                className={`rounded-xl px-3.5 py-1.5 text-[13px] font-semibold transition-colors cursor-pointer whitespace-nowrap ${
                  activeRoute === 'login'
                    ? 'bg-white text-[#251234] shadow-sm'
                    : 'text-[#52346b] hover:text-[#251234] hover:bg-white/60'
                }`}
              >
                Login
              </button>
              <button
                type="button"
                onClick={() => go('signup')}
                className="rounded-xl bg-gradient-to-r from-[#5b21b6] via-[#9333ea] to-[#db2777] px-4 py-1.5 text-[13px] font-semibold text-white shadow-md shadow-[#9333ea]/25 hover:opacity-95 transition-opacity cursor-pointer whitespace-nowrap"
              >
                Sign up
              </button>
            </div>
          )}

          <button
            type="button"
            onClick={() => setMobileMenuOpen((prev) => !prev)}
            aria-label="Toggle mobile navigation"
            className="lg:hidden inline-flex h-9 w-9 items-center justify-center rounded-xl border border-[#e0c6f0] bg-white/85 text-[#251234] cursor-pointer shrink-0"
          >
            {mobileMenuOpen ? <X className="h-4.5 w-4.5" /> : <Menu className="h-4.5 w-4.5" />}
          </button>
        </div>
      </div>

      {/* Mobile Navigation Drawer */}
      {mobileMenuOpen && (
        <div className="lg:hidden border-t border-[#e7d1f4] bg-white/95 backdrop-blur-2xl px-4 py-4 space-y-2">
          <div className="grid grid-cols-2 gap-2">
            <button type="button" onClick={() => go('home')} className={navLinkClass('home')}>
              <Home className="h-4 w-4" />
              <span>Home</span>
            </button>
            <button type="button" onClick={() => go('explore')} className={navLinkClass('explore')}>
              <Compass className="h-4 w-4" />
              <span>Explore</span>
            </button>
            {isAuthenticated && (
              <>
                <button type="button" onClick={() => go('genie')} className={navLinkClass('genie')}>
                  <Sparkles className="h-4 w-4" />
                  <span>Genie</span>
                </button>
                <button type="button" onClick={() => go('cart')} className={navLinkClass('cart')}>
                  <ShoppingBag className="h-4 w-4" />
                  <span>Cart ({cartCount})</span>
                </button>
                <button type="button" onClick={() => go('groups')} className={navLinkClass('groups')}>
                  <Users className="h-4 w-4" />
                  <span>Groups</span>
                </button>
                <button type="button" onClick={() => go('orders')} className={navLinkClass('orders')}>
                  <Package className="h-4 w-4" />
                  <span>Orders</span>
                </button>
                <button type="button" onClick={() => go('profile')} className={navLinkClass('profile')}>
                  <User className="h-4 w-4" />
                  <span>Profile</span>
                </button>
              </>
            )}
            <button type="button" onClick={() => go('trust-lab')} className={navLinkClass('trust-lab')}>
              <ShieldCheck className="h-4 w-4" />
              <span>Trust Lab</span>
            </button>
          </div>

          <div className="pt-2 border-t border-[#ead6f6] flex items-center gap-2">
            {isAuthenticated ? (
              <button
                type="button"
                onClick={() => {
                  setMobileMenuOpen(false);
                  onLogout();
                }}
                className="w-full inline-flex items-center justify-center gap-2 rounded-xl border border-[#e3c8f2] bg-white px-4 py-2.5 text-sm font-medium text-[#251234] cursor-pointer"
              >
                <LogOut className="h-4 w-4" />
                Logout
              </button>
            ) : (
              <>
                <button
                  type="button"
                  onClick={() => go('login')}
                  className="flex-1 rounded-xl border border-[#e3c8f2] bg-white px-4 py-2.5 text-sm font-medium text-[#251234] cursor-pointer"
                >
                  Login
                </button>
                <button
                  type="button"
                  onClick={() => go('signup')}
                  className="flex-1 rounded-xl bg-gradient-to-r from-[#5b21b6] via-[#9333ea] to-[#db2777] px-4 py-2.5 text-sm font-semibold text-white cursor-pointer"
                >
                  Sign up
                </button>
              </>
            )}
          </div>
        </div>
      )}
    </header>
  );
}
