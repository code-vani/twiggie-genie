/**
 * Global ambient 3D purple & rose-pink backdrop featuring multi-layer flowing
 * silk waves, translucent 3D rings, glowing bokeh orbs, and subtle floating
 * geometric culinary discs. Compositor-only transforms + prefers-reduced-motion safe.
 */
export function AmbientBackdrop() {
  return (
    <div
      aria-hidden="true"
      className="pointer-events-none fixed inset-0 -z-10 overflow-hidden select-none"
    >
      {/* Luminous atmospheric aurora glows */}
      <div className="tg-orb-drift-a absolute -top-36 -left-28 h-[34rem] w-[34rem] rounded-full bg-gradient-to-br from-[#c084fc]/45 via-[#e879f9]/30 to-transparent blur-3xl" />
      <div className="tg-orb-drift-b absolute top-[14%] -right-32 h-[32rem] w-[32rem] rounded-full bg-gradient-to-bl from-[#f472b6]/42 via-[#d946ef]/25 to-transparent blur-3xl" />
      <div className="tg-orb-drift-c absolute -bottom-40 left-[22%] h-[36rem] w-[36rem] rounded-full bg-gradient-to-tr from-[#a855f7]/32 via-[#f9a8d4]/30 to-transparent blur-3xl" />

      {/* Subtle 3D frosted torus ring (top-right) */}
      <div className="tg-float-3d-a hidden md:block absolute top-[16%] right-[5%] h-36 w-36 rounded-full border-[18px] border-white/35 bg-gradient-to-br from-[#e879f9]/15 to-[#8b5cf6]/10 shadow-[0_24px_60px_-16px_rgba(147,51,234,0.28),inset_0_4px_14px_rgba(255,255,255,0.75)] backdrop-blur-sm" />

      {/* Floating 3D glass prism square (mid-left) */}
      <div className="tg-float-3d-b hidden lg:block absolute top-[46%] left-[2.5%] h-24 w-24 rounded-3xl border border-white/55 bg-gradient-to-br from-white/45 via-[#f5d0fe]/25 to-[#c084fc]/20 shadow-[0_20px_50px_-15px_rgba(192,38,211,0.25),inset_0_2px_10px_rgba(255,255,255,0.85)] backdrop-blur-md" />

      {/* Soft glossy pink pearl sphere (bottom-right) */}
      <div className="tg-float-3d-c hidden md:block absolute bottom-[18%] right-[9%] h-20 w-20 rounded-full bg-[radial-gradient(circle_at_32%_28%,rgba(255,255,255,0.95),rgba(249,168,212,0.55)_42%,rgba(168,85,247,0.38)_100%)] shadow-[0_18px_42px_-12px_rgba(168,85,247,0.32)]" />

      {/* Delicate floating mini lavender orb (top-left) */}
      <div className="tg-float-slow hidden sm:block absolute top-[28%] left-[12%] h-10 w-10 rounded-full bg-[radial-gradient(circle_at_30%_30%,rgba(255,255,255,0.95),rgba(192,132,252,0.5)_60%,rgba(126,34,206,0.25)_100%)] shadow-[0_10px_24px_-8px_rgba(126,34,206,0.3)]" />

      {/* Multi-layer flowing silk waves at bottom */}
      <svg
        className="tg-wave-shift-slow absolute bottom-0 left-0 w-[115%] h-[230px] sm:h-[290px] -ml-[7.5%] opacity-85"
        viewBox="0 0 1440 320"
        preserveAspectRatio="none"
      >
        <defs>
          <linearGradient id="tgWaveBack" x1="0%" y1="0%" x2="100%" y2="0%">
            <stop offset="0%" stopColor="#d8b4fe" stopOpacity="0.45" />
            <stop offset="50%" stopColor="#f5d0fe" stopOpacity="0.4" />
            <stop offset="100%" stopColor="#fbcfe8" stopOpacity="0.48" />
          </linearGradient>
          <linearGradient id="tgWaveMid" x1="0%" y1="0%" x2="100%" y2="0%">
            <stop offset="0%" stopColor="#c084fc" stopOpacity="0.28" />
            <stop offset="45%" stopColor="#e879f9" stopOpacity="0.22" />
            <stop offset="100%" stopColor="#f472b6" stopOpacity="0.28" />
          </linearGradient>
          <linearGradient id="tgWaveFront" x1="0%" y1="0%" x2="100%" y2="0%">
            <stop offset="0%" stopColor="#f3e8ff" stopOpacity="0.72" />
            <stop offset="50%" stopColor="#fdf2f8" stopOpacity="0.65" />
            <stop offset="100%" stopColor="#fae8ff" stopOpacity="0.75" />
          </linearGradient>
        </defs>
        <path
          fill="url(#tgWaveBack)"
          d="M0,192L60,176C120,160,240,128,360,138.7C480,149,600,203,720,208C840,213,960,171,1080,154.7C1200,139,1320,149,1380,154.7L1440,160L1440,320L0,320Z"
        />
        <path
          fill="url(#tgWaveMid)"
          d="M0,224L80,202.7C160,181,320,139,480,154.7C640,171,800,245,960,245.3C1120,245,1280,171,1360,133.3L1440,96L1440,320L0,320Z"
        />
        <path
          fill="url(#tgWaveFront)"
          d="M0,256L60,261.3C120,267,240,277,360,261.3C480,245,600,203,720,197.3C840,192,960,224,1080,240C1200,256,1320,256,1380,256L1440,256L1440,320L0,320Z"
        />
      </svg>

      {/* Delicate top silk ribbon wave */}
      <svg
        className="tg-wave-shift-top absolute top-0 left-0 w-[112%] h-[120px] -ml-[6%] opacity-55"
        viewBox="0 0 1440 160"
        preserveAspectRatio="none"
      >
        <defs>
          <linearGradient id="tgWaveTop" x1="0%" y1="0%" x2="100%" y2="0%">
            <stop offset="0%" stopColor="#a855f7" stopOpacity="0.18" />
            <stop offset="50%" stopColor="#ec4899" stopOpacity="0.14" />
            <stop offset="100%" stopColor="#c084fc" stopOpacity="0.18" />
          </linearGradient>
        </defs>
        <path
          fill="url(#tgWaveTop)"
          d="M0,96L90,112C180,128,360,160,540,138.7C720,117,900,43,1080,37.3C1260,32,1350,96,1440,112L1440,0L0,0Z"
        />
      </svg>
    </div>
  );
}
