import { AlertCircle, ExternalLink } from 'lucide-react';
import { useState } from 'react';
import type { PublicAuthConfig } from '../lib/supabaseClient';
import { getBrowserSupabaseClient } from '../lib/supabaseClient';

interface M365SignInViewProps {
  config: PublicAuthConfig;
  authError?: string | null;
  signedInEmail?: string | null;
  onSignOutWrongAccount?: () => Promise<void>;
}

/**
 * Geometric HOURANI wordmark featuring the signature apex-less triangular Λ.
 */
export function HouraniWordmark({
  className = 'w-[248px] sm:w-[276px] h-auto mx-auto select-none text-[#383D32]',
}: {
  className?: string;
}) {
  return (
    <svg
      viewBox="0 0 360 52"
      className={className}
      role="img"
      aria-label="HOURANI"
    >
      <g
        fill="none"
        stroke="currentColor"
        strokeWidth="3.2"
        strokeLinecap="square"
        strokeLinejoin="miter"
      >
        {/* H */}
        <path d="M18 10V42M44 10V42M18 26H44" />
        {/* O */}
        <circle cx="88" cy="26" r="16" />
        {/* U */}
        <path d="M132 10V29C132 37.2 138 42 146 42C154 42 160 37.2 160 29V10" />
        {/* R */}
        <path d="M188 42V10H202C209.2 10 214 14 214 19.8C214 25.6 209.2 29.4 202 29.4H188M201 29.4L214 42" />
        {/* Λ (signature Hourani A without crossbar) */}
        <path d="M238 42L254 11L270 42" />
        {/* N */}
        <path d="M294 42V10L322 42V10" />
        {/* I */}
        <path d="M348 10V42" />
      </g>
    </svg>
  );
}

export function M365SignInView({
  config,
  authError,
  signedInEmail,
  onSignOutWrongAccount,
}: M365SignInViewProps) {
  const [busy, setBusy] = useState(false);
  const [localError, setLocalError] = useState<string | null>(null);
  const [externalAuthUrl, setExternalAuthUrl] = useState<string | null>(null);

  const inIframe =
    typeof window !== 'undefined' && window.self !== window.top;

  const providerBlocked =
    !config.hasAnonKey || (config.providerChecked && !config.azureEnabled);

  async function handleM365SignIn() {
    setLocalError(null);
    setExternalAuthUrl(null);
    setBusy(true);
    try {
      const sb = getBrowserSupabaseClient(config);
      if (!sb) {
        throw new Error(
          'Authentication service is not configured. Missing public Supabase key.'
        );
      }

      // Inside an embedded preview frame, login.microsoftonline.com blocks framing
      // (X-Frame-Options: DENY). Request the OAuth URL without navigating the iframe
      // so the user can launch sign-in cleanly in a top-level browser tab.
      const { data, error } = await sb.auth.signInWithOAuth({
        provider: 'azure',
        options: {
          scopes: 'email openid profile',
          redirectTo: window.location.origin,
          skipBrowserRedirect: inIframe,
          queryParams: {
            prompt: 'select_account',
          },
        },
      });
      if (error) throw error;

      if (inIframe && data?.url) {
        setExternalAuthUrl(data.url);
        setBusy(false);
      }
    } catch (err) {
      setLocalError((err as Error).message);
      setBusy(false);
    }
  }

  const displayError =
    localError ||
    authError ||
    (providerBlocked
      ? config.providerDetail ||
        'Microsoft 365 provider is not yet enabled in Supabase Authentication.'
      : null);

  return (
    <div className="min-h-screen flex items-center justify-center bg-[#F7F6F2] p-6">
      <div className="w-full max-w-[490px] bg-[#FFFFFF] border border-[#E6E4DC] rounded-2xl shadow-[0_1px_2px_rgba(0,0,0,0.03)] px-8 sm:px-11 py-11 sm:py-12 text-center">
        <div className="mb-5">
          <HouraniWordmark />
        </div>

        <h1 className="text-[24px] leading-tight font-medium tracking-[-0.015em] text-[#23261F]">
          Business Applications
        </h1>
        <p className="mt-2 text-[15px] text-[#6E7268]">
          Sign in with your work Microsoft account
        </p>

        {displayError && (
          <div className="mt-6 p-3 rounded-md border border-red-200 bg-red-50 text-left text-xs text-red-800 space-y-1.5">
            <div className="flex items-start gap-2">
              <AlertCircle className="w-4 h-4 shrink-0 mt-0.5 text-red-600" />
              <span className="leading-relaxed">{displayError}</span>
            </div>
            {signedInEmail && onSignOutWrongAccount && (
              <button
                type="button"
                onClick={() => void onSignOutWrongAccount()}
                className="text-[11px] font-medium underline hover:no-underline cursor-pointer"
              >
                Sign out of {signedInEmail} and use another account
              </button>
            )}
          </div>
        )}

        <div className="mt-8 space-y-3">
          {!externalAuthUrl ? (
            <button
              type="button"
              disabled={busy || providerBlocked}
              onClick={() => void handleM365SignIn()}
              className="w-full h-[46px] px-5 rounded-[6px] bg-[#393E33] hover:bg-[#2C3027] active:bg-[#23261F] disabled:bg-[#B8BBB3] text-white text-[15px] font-normal flex items-center justify-center gap-3 transition-colors cursor-pointer disabled:cursor-not-allowed shadow-[0_1px_2px_rgba(0,0,0,0.08)]"
            >
              <svg width="16" height="16" viewBox="0 0 21 21" aria-hidden="true">
                <rect x="1" y="1" width="9" height="9" fill="#F25022" />
                <rect x="11" y="1" width="9" height="9" fill="#7FBA00" />
                <rect x="1" y="11" width="9" height="9" fill="#00A4EF" />
                <rect x="11" y="11" width="9" height="9" fill="#FFB900" />
              </svg>
              <span>
                {busy ? 'Connecting to Microsoft…' : 'Sign in with Microsoft'}
              </span>
            </button>
          ) : (
            <a
              href={externalAuthUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="w-full h-[46px] px-5 rounded-[6px] bg-[#393E33] hover:bg-[#2C3027] text-white text-[15px] font-normal flex items-center justify-center gap-2.5 transition-colors shadow-[0_1px_2px_rgba(0,0,0,0.08)]"
            >
              <svg width="16" height="16" viewBox="0 0 21 21" aria-hidden="true">
                <rect x="1" y="1" width="9" height="9" fill="#F25022" />
                <rect x="11" y="1" width="9" height="9" fill="#7FBA00" />
                <rect x="1" y="11" width="9" height="9" fill="#00A4EF" />
                <rect x="11" y="11" width="9" height="9" fill="#FFB900" />
              </svg>
              <span>Open Microsoft Sign-In in New Tab</span>
              <ExternalLink className="w-3.5 h-3.5 opacity-80" />
            </a>
          )}

          {inIframe && (
            <p className="text-[11px] text-[#6E7268] leading-relaxed">
              Microsoft blocks sign-in inside embedded preview frames.{' '}
              <a
                href={window.location.href}
                target="_blank"
                rel="noopener noreferrer"
                className="underline text-[#393E33] hover:no-underline"
              >
                Open app in a full tab
              </a>{' '}
              to complete SSO seamlessly.
            </p>
          )}
        </div>
      </div>
    </div>
  );
}
