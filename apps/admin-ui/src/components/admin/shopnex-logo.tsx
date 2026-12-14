import { useState, type CSSProperties } from 'react'
import { cn } from 'cn'

const LOADER_CYCLE_MS = 2200

// The ShopNex mark (from the original ShopNex logo). Drawn in currentColor, so it follows the text color.
export function ShopnexLogo({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 500 500" className={className} fill="none" stroke="currentColor" strokeWidth={30} aria-hidden>
      <path d="M 133.378 269.896 C 133.941 285.788 135.214 302.042 133.832 318.077 C 132.502 333.506 139.573 343.869 150.236 353.143 C 169.572 369.951 199.145 373.621 222.152 361.983 C 225.669 360.205 228.943 357.653 231.759 354.895 C 274.622 312.954 317.39 270.923 360.637 228.644 C 361.177 268.897 362.044 309.441 361.112 349.938 C 360.257 387.259 330.176 415.687 291.967 416.048 C 237.914 416.556 183.84 416.758 129.791 415.94 C 104.256 415.555 82.347 405.937 68.936 383.031 C 60.835 369.188 60.509 354.287 65.15 339.299 C 66.028 336.464 68.485 333.905 70.707 331.695 C 91.383 311.128 112.168 290.664 133.378 269.896 Z" />
      <path d="M 362.087 226.481 C 361.692 214.876 362.625 205.046 362.078 193.596 C 361.888 189.575 361.514 185.355 360.833 180.788 C 357.974 161.519 353.133 147.728 338.935 138.452 C 317.902 124.707 295.178 122.942 272.25 134.69 C 268.749 136.485 265.525 139.091 262.716 141.855 C 220.216 183.698 177.803 225.628 134.913 267.727 C 134.408 226.875 133.669 185.811 134.534 144.783 C 135.286 108.999 165.081 80.854 201.595 80.62 C 258.347 80.255 315.102 80.25 371.848 80.773 C 399.317 81.025 425.22 100.38 431.54 125.324 C 435.609 141.389 434.798 156.681 420.509 169.607 C 400.472 187.733 381.804 207.313 362.087 226.481 Z" />
    </svg>
  )
}

// The mark drawing itself in, then wiping out from the start, in a loop: a loading state for previews and
// other empty panels.
// Stands still (dimmed) for people who prefer reduced motion.
export function ShopnexLoader({ className }: { className?: string }) {
  // Start mid-cycle, where the page's clock is, so a loader that replaces another carries on instead of starting over
  const [phase] = useState(() =>
    typeof document === 'undefined' ? 0 : -((document.timeline.currentTime as number) % LOADER_CYCLE_MS),
  )
  return (
    <svg
      viewBox="0 0 500 500"
      className={cn('shopnex-loader', className)}
      style={{ '--shopnex-phase': `${phase}ms` } as CSSProperties}
      suppressHydrationWarning
      fill="none"
      stroke="currentColor"
      strokeWidth={30}
      strokeLinecap="round"
      strokeLinejoin="round"
      role="status"
      aria-label="Loading"
    >
      <style>{`
        .shopnex-loader path { stroke-dasharray: 1; animation: shopnex-draw ${LOADER_CYCLE_MS}ms ease-in-out infinite; animation-delay: var(--shopnex-phase, 0ms); }
        .shopnex-loader path + path { animation-delay: calc(var(--shopnex-phase, 0ms) + 200ms); }
        @keyframes shopnex-draw {
          0% { stroke-dashoffset: 1; }
          45% { stroke-dashoffset: 0; }
          55% { stroke-dashoffset: 0; }
          100% { stroke-dashoffset: -1; }
        }
        @media (prefers-reduced-motion: reduce) {
          .shopnex-loader path { animation: none; stroke-dashoffset: 0; opacity: 0.4; }
        }
      `}</style>
      <path
        pathLength={1}
        d="M 133.378 269.896 C 133.941 285.788 135.214 302.042 133.832 318.077 C 132.502 333.506 139.573 343.869 150.236 353.143 C 169.572 369.951 199.145 373.621 222.152 361.983 C 225.669 360.205 228.943 357.653 231.759 354.895 C 274.622 312.954 317.39 270.923 360.637 228.644 C 361.177 268.897 362.044 309.441 361.112 349.938 C 360.257 387.259 330.176 415.687 291.967 416.048 C 237.914 416.556 183.84 416.758 129.791 415.94 C 104.256 415.555 82.347 405.937 68.936 383.031 C 60.835 369.188 60.509 354.287 65.15 339.299 C 66.028 336.464 68.485 333.905 70.707 331.695 C 91.383 311.128 112.168 290.664 133.378 269.896 Z"
      />
      <path
        pathLength={1}
        d="M 362.087 226.481 C 361.692 214.876 362.625 205.046 362.078 193.596 C 361.888 189.575 361.514 185.355 360.833 180.788 C 357.974 161.519 353.133 147.728 338.935 138.452 C 317.902 124.707 295.178 122.942 272.25 134.69 C 268.749 136.485 265.525 139.091 262.716 141.855 C 220.216 183.698 177.803 225.628 134.913 267.727 C 134.408 226.875 133.669 185.811 134.534 144.783 C 135.286 108.999 165.081 80.854 201.595 80.62 C 258.347 80.255 315.102 80.25 371.848 80.773 C 399.317 81.025 425.22 100.38 431.54 125.324 C 435.609 141.389 434.798 156.681 420.509 169.607 C 400.472 187.733 381.804 207.313 362.087 226.481 Z"
      />
    </svg>
  )
}

// The mark in a bordered tile, matching the sidebar's "Back to admin" button.
// `size-*!` on the logo beats parents that size every svg, like the sidebar menu button.
export function ShopnexBadge({ size = 'sm' }: { size?: 'sm' | 'lg' }) {
  return (
    <div
      className={cn(
        'flex aspect-square shrink-0 items-center justify-center border',
        size === 'sm' ? 'size-8 rounded-lg' : 'size-12 rounded-xl',
      )}
    >
      <ShopnexLogo className={size === 'sm' ? 'size-5!' : 'size-7!'} />
    </div>
  )
}

// Logo and name, shown above the sign-in, setup, invite and app consent cards
export function ShopnexBrand() {
  return (
    <div className="mb-6 flex flex-col items-center gap-3 text-lg font-semibold">
      <ShopnexBadge size="lg" />
      ShopNex
    </div>
  )
}
