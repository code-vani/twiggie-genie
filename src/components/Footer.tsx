import { ShieldCheck, Sparkles } from 'lucide-react';
import type { AppRoute } from '../utils/routing.ts';

interface FooterProps {
  isAuthenticated: boolean;
  onNavigate: (route: AppRoute) => void;
}

export function Footer({ isAuthenticated, onNavigate }: FooterProps) {
  return (
    <footer className="mt-20 border-t border-[#e6d8ec]/80 bg-white/50 backdrop-blur-md">
      <div className="mx-auto max-w-7xl px-4 sm:px-6 py-10 flex flex-col md:flex-row md:items-center justify-between gap-6">
        <div className="space-y-1.5">
          <div className="flex items-center gap-2 text-[#2c1e35] font-bold">
            <Sparkles className="h-4 w-4 text-[#b37b2c]" />
            <span>Twiggy Genie</span>
          </div>
          <p className="text-xs text-[#695676] max-w-md">
            Constraint-aware culinary discovery and ordering with server-verified dietary boundaries, allergen checks, and single-use Safety Receipts.
          </p>
        </div>

        <nav aria-label="Footer navigation" className="flex flex-wrap items-center gap-5 text-xs font-medium text-[#5f4f6b]">
          <button type="button" onClick={() => onNavigate('home')} className="hover:text-[#2c1e35] cursor-pointer">
            Home
          </button>
          <button type="button" onClick={() => onNavigate('explore')} className="hover:text-[#2c1e35] cursor-pointer">
            Explore
          </button>
          <button type="button" onClick={() => onNavigate('trust-lab')} className="hover:text-[#2c1e35] cursor-pointer inline-flex items-center gap-1">
            <ShieldCheck className="h-3.5 w-3.5 text-[#8c5a20]" />
            Trust Lab
          </button>
          {isAuthenticated ? (
            <>
              <button type="button" onClick={() => onNavigate('genie')} className="hover:text-[#2c1e35] cursor-pointer">
                Genie Chat
              </button>
              <button type="button" onClick={() => onNavigate('orders')} className="hover:text-[#2c1e35] cursor-pointer">
                Orders
              </button>
              <button type="button" onClick={() => onNavigate('profile')} className="hover:text-[#2c1e35] cursor-pointer">
                Profile
              </button>
            </>
          ) : (
            <>
              <button type="button" onClick={() => onNavigate('login')} className="hover:text-[#2c1e35] cursor-pointer">
                Login
              </button>
              <button type="button" onClick={() => onNavigate('signup')} className="hover:text-[#2c1e35] cursor-pointer">
                Sign up
              </button>
            </>
          )}
        </nav>
      </div>
    </footer>
  );
}
