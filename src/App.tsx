import {
  Activity,
  Award,
  Briefcase,
  Building2,
  Calculator,
  FilePlus2,
  FolderSearch,
  Gavel,
  LayoutDashboard,
  LogOut,
  Moon,
  ShieldCheck,
  SlidersHorizontal,
  Sun,
  Users,
  Workflow,
} from 'lucide-react';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { getUserRoles } from './lib/roles';
import {
  computeEffectiveAccess,
  FUNCTION_PERMISSIONS,
  PAGE_KEYS,
  PAGE_PERMISSIONS,
  type PagePermissionKey,
} from './lib/accessControl';
import { ClientPortalView } from './components/ClientPortalView';
import { ComplianceGovernanceView } from './components/ComplianceGovernanceView';
import { DashboardView } from './components/DashboardView';
import { DynamicFormBuilderModule } from './components/DynamicFormBuilderModule';
import { HouraniWordmark, M365SignInView } from './components/M365SignInView';
import { MonitoringAndAuditView } from './components/MonitoringAndAuditView';
import { NewRequestModal } from './components/NewRequestModal';
import { NexlBdIntelligenceView } from './components/NexlBdIntelligenceView';
import { PartiesAndWallsView } from './components/PartiesAndWallsView';
import { Phase7LifecycleDashboardView } from './components/Phase7LifecycleDashboardView';
import { RequestWorkbench } from './components/RequestWorkbench';
import { ProposalsModuleView } from './components/ProposalsModuleView';
import { ExperienceCredentialsView, ProposalPrecedentsView } from './components/ProposalLibraryViews';
import { PricingCommitteeView, ProposalAdminView } from './components/ProposalGovernanceViews';
import { UserGroupManagementView } from './components/UserGroupManagementView';
import {
  apiRequest,
  BootstrapPayload,
  setActiveAccessToken,
  setActiveDelegateForUserId,
  setAuthTokenRefresher,
} from './lib/api';
import {
  fetchPublicAuthConfig,
  getBrowserSupabaseClient,
  type PublicAuthConfig,
} from './lib/supabaseClient';

type NavSection = PagePermissionKey;

const NAV_META: Record<PagePermissionKey, { Icon: typeof LayoutDashboard; headerTitle: string }> = {
  intake: { Icon: LayoutDashboard, headerTitle: 'Intake Queue' },
  parties_walls: { Icon: Building2, headerTitle: 'Parties, Walls & Synonyms' },
  compliance: { Icon: ShieldCheck, headerTitle: 'Governance Settings, Risk Rules & MLRO' },
  nbi_control_plane: { Icon: Workflow, headerTitle: 'NBI Control Plane' },
  lifecycle: { Icon: Activity, headerTitle: 'Lifecycle, Risk & Tests' },
  nexl_bd: { Icon: Briefcase, headerTitle: 'CRM & BD (NEXL)' },
  proposals: { Icon: Calculator, headerTitle: 'Fee Proposals & Quick Pricing' },
  proposal_precedents: { Icon: FolderSearch, headerTitle: 'Proposal Precedents' },
  proposal_credentials: { Icon: Award, headerTitle: 'Experience & Credentials' },
  pricing_committee: { Icon: Gavel, headerTitle: 'Pricing Committee' },
  proposal_admin: { Icon: SlidersHorizontal, headerTitle: 'Proposal Admin & Rates' },
  users_groups: { Icon: Users, headerTitle: 'User & Group Management' },
  monitoring_audit: { Icon: Activity, headerTitle: 'Audit & Security Console, Break-Glass & Monitoring' },
};

export default function App() {
  const [activeUserId, setActiveUserId] = useState(() => {
    try {
      return window.localStorage.getItem('intake_active_user_id') || 'usr-ca-01';
    } catch {
      return 'usr-ca-01';
    }
  });
  const [delegateForId, setDelegateForId] = useState<string>('');
  const [data, setData] = useState<BootstrapPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [section, setSection] = useState<NavSection>(() => {
    try {
      const saved = window.localStorage.getItem('intake_active_section') as NavSection | null;
      return saved && (PAGE_KEYS as string[]).includes(saved) ? saved : 'intake';
    } catch {
      return 'intake';
    }
  });
  const [selectedRequestId, setSelectedRequestId] = useState<string | null>(null);
  const [selectedProposalId, setSelectedProposalId] = useState<string | null>(null);
  const [showNewModal, setShowNewModal] = useState(false);
  const [darkMode, setDarkMode] = useState(() => {
    try {
      return window.localStorage.getItem('intake_dark_mode') === '1';
    } catch {
      return false;
    }
  });
  const [portalToken, setPortalToken] = useState<string | null>(() =>
    typeof window !== 'undefined' ? new URLSearchParams(window.location.search).get('portal') : null
  );
  const [authConfig, setAuthConfig] = useState<PublicAuthConfig | null>(null);
  const [authChecked, setAuthChecked] = useState(false);
  const [sessionEmail, setSessionEmail] = useState<string | null>(null);
  const [sessionToken, setSessionToken] = useState<string | null>(null);
  const [ssoError, setSsoError] = useState<string | null>(null);
  const [showAccessDetails, setShowAccessDetails] = useState(false);

  useEffect(() => {
    if (darkMode) {
      document.documentElement.classList.add('dark');
    } else {
      document.documentElement.classList.remove('dark');
    }
    try {
      window.localStorage.setItem('intake_dark_mode', darkMode ? '1' : '0');
    } catch {
      // ignore storage quota errors
    }
  }, [darkMode]);

  useEffect(() => {
    try {
      window.localStorage.setItem('intake_active_section', section);
    } catch {
      // ignore
    }
  }, [section]);

  useEffect(() => {
    try {
      if (activeUserId && activeUserId !== 'sso') {
        window.localStorage.setItem('intake_active_user_id', activeUserId);
      }
    } catch {
      // ignore
    }
  }, [activeUserId]);

  useEffect(() => {
    if (portalToken) return;
    let active = true;
    let unsubscribe: (() => void) | undefined;

    (async () => {
      try {
        const cfg = await fetchPublicAuthConfig();
        if (!active) return;
        setAuthConfig(cfg);

        if (cfg.ssoRequired) {
          const sb = getBrowserSupabaseClient(cfg);
          if (sb) {
            const { data: sessionData } = await sb.auth.getSession();
            if (!active) return;
            const tok = sessionData.session?.access_token ?? null;
            setActiveAccessToken(tok ?? undefined);
            setSessionToken(tok);
            setSessionEmail(sessionData.session?.user?.email ?? null);
            setAuthTokenRefresher(async () => {
              const { data: refreshed } = await sb.auth.refreshSession().catch(() => ({ data: { session: null } }));
              const nextTok = refreshed?.session?.access_token ?? null;
              if (nextTok) {
                setActiveAccessToken(nextTok);
                setSessionToken(nextTok);
              }
              return nextTok;
            });

            const { data: listener } = sb.auth.onAuthStateChange((_event, nextSession) => {
              const nextTok = nextSession?.access_token ?? null;
              setActiveAccessToken(nextTok ?? undefined);
              setSessionToken(nextTok);
              setSessionEmail(nextSession?.user?.email ?? null);
              if (!nextTok) {
                setData(null);
              }
            });
            unsubscribe = () => {
              setAuthTokenRefresher(undefined);
              listener.subscription.unsubscribe();
            };
          }
        }
      } catch (err) {
        if (active) setError((err as Error).message);
      } finally {
        if (active) setAuthChecked(true);
      }
    })();

    return () => {
      active = false;
      unsubscribe?.();
    };
  }, [portalToken]);

  const loadBootstrap = useCallback(async (userId: string) => {
    setLoading(true);
    setError(null);
    setSsoError(null);
    try {
      const payload = await apiRequest<BootstrapPayload>('/api/bootstrap', userId);
      setData(payload);
      if (payload.ssoRequired || !payload.personas.some((p) => p.id === userId)) {
        setActiveUserId(payload.activeUser.id);
      }
    } catch (err) {
      const e = err as Error & { status?: number };
      if (e.status === 401 || e.status === 403) {
        setData(null);
        setSsoError(e.message);
      } else {
        setError(e.message);
      }
    } finally {
      setLoading(false);
    }
  }, []);

  const ssoRequired = Boolean(authConfig?.ssoRequired);
  const nonSsoUserKey = ssoRequired ? '' : activeUserId;

  useEffect(() => {
    if (!authChecked || portalToken) return;
    if (ssoRequired && !sessionToken) {
      setLoading(false);
      return;
    }
    void loadBootstrap(ssoRequired ? 'sso' : nonSsoUserKey);
  }, [authChecked, ssoRequired, sessionToken, nonSsoUserKey, portalToken, loadBootstrap]);

  async function handleSignOut() {
    try {
      if (sessionToken) {
        await apiRequest('/api/auth/logout-audit', activeUserId, { method: 'POST' }).catch(() => {});
      }
      if (authConfig) {
        const sb = getBrowserSupabaseClient(authConfig);
        if (sb) await sb.auth.signOut();
      }
    } finally {
      setActiveAccessToken(undefined);
      setActiveDelegateForUserId(undefined);
      setSessionToken(null);
      setSessionEmail(null);
      setDelegateForId('');
      setActiveUserId('usr-ca-01');
      setData(null);
      setSsoError(null);
      setSelectedRequestId(null);
    }
  }

  const activeIncomingDelegations = useMemo(() => {
    if (!data) return [];
    const now = Date.now();
    return data.delegations.filter(
      (d) =>
        d.active &&
        d.toUserId === activeUserId &&
        new Date(d.startsAt).getTime() <= now &&
        new Date(d.expiresAt).getTime() >= now
    );
  }, [data, activeUserId]);

  useEffect(() => {
    if (!activeIncomingDelegations.some((d) => d.fromUserId === delegateForId)) {
      setDelegateForId('');
      setActiveDelegateForUserId(undefined);
    } else {
      setActiveDelegateForUserId(delegateForId || undefined);
    }
  }, [activeIncomingDelegations, delegateForId]);

  const effectiveAccess = useMemo(() => {
    if (!data?.activeUser) return null;
    return data.effectiveAccess ?? computeEffectiveAccess(data.activeUser, data.accessMatrix);
  }, [data]);

  const allowedNavItems = useMemo(() => {
    const allItems = PAGE_PERMISSIONS.map((pg) => [pg.key, pg.label, NAV_META[pg.key].Icon] as const);
    if (!effectiveAccess) return allItems.filter(([id]) => id !== 'nexl_bd' && id !== 'users_groups');
    return allItems.filter(([id]) => effectiveAccess.pages[id]);
  }, [effectiveAccess]);

  const userRolesList = useMemo(
    () => (data?.activeUser ? getUserRoles(data.activeUser) : []),
    [data]
  );

  const grantedPagesList = useMemo(
    () =>
      effectiveAccess
        ? PAGE_PERMISSIONS.filter((p) => effectiveAccess.pages[p.key]).map((p) => p.label)
        : [],
    [effectiveAccess]
  );

  const grantedFunctionsList = useMemo(
    () =>
      effectiveAccess
        ? FUNCTION_PERMISSIONS.filter((f) => effectiveAccess.functions[f.key]).map((f) => f.label)
        : [],
    [effectiveAccess]
  );

  useEffect(() => {
    if (!data || !effectiveAccess) return;
    if (!effectiveAccess.pages[section]) {
      const firstAllowed = allowedNavItems[0]?.[0];
      if (firstAllowed && firstAllowed !== section) {
        setSection(firstAllowed);
      }
    }
  }, [data, effectiveAccess, section, allowedNavItems]);

  const selectedRequest =
    data && selectedRequestId ? data.requests.find((r) => r.id === selectedRequestId) ?? null : null;

  if (portalToken) {
    return (
      <ClientPortalView
        token={portalToken}
        onExit={() => {
          setPortalToken(null);
          if (typeof window !== 'undefined' && window.location.search.includes('portal=')) {
            window.history.replaceState({}, '', window.location.pathname);
          }
          void loadBootstrap(activeUserId);
        }}
      />
    );
  }

  if (!authChecked) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-[#F8FAFC] dark:bg-[#0B1120] text-xs font-mono text-slate-500">
        Verifying Microsoft 365 SSO policy…
      </div>
    );
  }

  if (authConfig?.ssoRequired && (!sessionToken || ssoError)) {
    return (
      <M365SignInView
        config={authConfig}
        authError={ssoError}
        signedInEmail={sessionEmail}
        onSignOutWrongAccount={handleSignOut}
      />
    );
  }

  return (
    <div className="min-h-screen flex bg-[#F8FAFC] dark:bg-[#0B1120] text-slate-900 dark:text-slate-100">
      {/* Left Institutional Sidebar */}
      <aside className="hidden md:flex w-68 shrink-0 flex-col border-r border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900">
        <div className="h-16 px-5 border-b border-slate-200 dark:border-slate-800 flex flex-col justify-center">
          <HouraniWordmark className="w-[128px] h-auto select-none text-[#383D32] dark:text-slate-100" />
          <div className="mt-1 text-[10px] font-medium tracking-wide text-slate-500 dark:text-slate-400 truncate">
            Business Applications
          </div>
        </div>

        <nav className="flex-1 overflow-y-auto p-3 space-y-1">
          {allowedNavItems.map(([id, label, Icon]) => {
            const active = section === id;
            return (
              <button
                key={id}
                type="button"
                onClick={() => {
                  setSection(id);
                  setSelectedRequestId(null);
                }}
                className={`w-full px-3 py-2.5 rounded-md text-xs font-medium flex items-center gap-2.5 transition-colors whitespace-nowrap ${
                  active
                    ? 'bg-[#1E3A5F] text-white'
                    : 'text-slate-600 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800 hover:text-slate-900 dark:hover:text-slate-100'
                }`}
              >
                <Icon className="w-4 h-4 shrink-0" />
                <span>{label}</span>
              </button>
            );
          })}
        </nav>

        {/* Dev Role Switcher (Non-Production Only) & User Attributes */}
        {data && (
          <div className="p-4 border-t border-slate-200 dark:border-slate-800 space-y-2.5">
            {data.isNonProduction && (
              <div className="space-y-1.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[10px] font-mono uppercase tracking-wider font-semibold text-amber-700 dark:text-amber-400">
                    Dev Role Switcher · Non-Prod
                  </span>
                  <span className="text-[10px] font-mono text-slate-400">12 Roles</span>
                </div>
                <select
                  value={activeUserId}
                  onChange={(e) => {
                    setActiveUserId(e.target.value);
                    setDelegateForId('');
                    setActiveDelegateForUserId(undefined);
                    setSelectedRequestId(null);
                  }}
                  aria-label="Dev Role Switcher"
                  className="w-full px-2.5 py-2 text-xs bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded-md text-slate-900 dark:text-slate-100"
                >
                  {data.personas.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name} - {p.roleLabel}
                    </option>
                  ))}
                </select>
              </div>
            )}

            {activeIncomingDelegations.length > 0 && (
              <div className="space-y-1 pt-1 border-t border-slate-200 dark:border-slate-800">
                <label className="block text-[10px] font-mono uppercase tracking-wider text-sky-700 dark:text-sky-400 font-semibold">
                  Delegation Context (Audit Stamp)
                </label>
                <select
                  value={delegateForId}
                  onChange={(e) => {
                    setDelegateForId(e.target.value);
                    setActiveDelegateForUserId(e.target.value || undefined);
                  }}
                  className="w-full px-2 py-1.5 text-[11px] bg-sky-50 dark:bg-sky-950/30 border border-sky-200 dark:border-sky-800 rounded text-slate-900 dark:text-slate-100"
                >
                  <option value="">Act as Self ({data.activeUser.name})</option>
                  {activeIncomingDelegations.map((d) => (
                    <option key={d.id} value={d.fromUserId}>
                      Delegate for {d.fromUserName}
                    </option>
                  ))}
                </select>
              </div>
            )}

            <div className="text-[11px] text-slate-500 dark:text-slate-400 space-y-1 pt-1">
              {data.ssoRequired && (
                <div className="text-[10px] font-mono text-emerald-700 dark:text-emerald-400">
                  M365 SSO Verified
                </div>
              )}
              <div>
                {userRolesList.length > 1 ? 'Roles: ' : 'Role: '}
                <span className="font-mono text-slate-700 dark:text-slate-300 break-words">
                  {userRolesList.join(', ')}
                </span>
              </div>
              <div>
                Office: <span className="text-slate-700 dark:text-slate-300">{data.activeUser.office}</span>
              </div>
              <div className="pt-0.5">
                <button
                  type="button"
                  onClick={() => setShowAccessDetails((v) => !v)}
                  className="w-full flex items-center justify-between text-left text-[11px] text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-slate-100"
                >
                  <span>
                    Access: {grantedPagesList.length} pages · {grantedFunctionsList.length} perms
                  </span>
                  <span className="text-[10px] font-mono text-sky-700 dark:text-sky-400">
                    {showAccessDetails ? 'Hide' : 'View'}
                  </span>
                </button>
                {showAccessDetails && (
                  <div className="mt-1.5 max-h-44 overflow-y-auto rounded border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950 p-2 space-y-2 text-[10px]">
                    <div>
                      <div className="font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400 mb-0.5">
                        Roles ({userRolesList.length})
                      </div>
                      <div className="font-mono text-slate-700 dark:text-slate-300 break-words">
                        {userRolesList.join(', ') || 'None'}
                      </div>
                    </div>
                    <div>
                      <div className="font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400 mb-0.5">
                        Pages ({grantedPagesList.length})
                      </div>
                      <ul className="space-y-0.5 text-slate-700 dark:text-slate-300">
                        {grantedPagesList.map((label) => (
                          <li key={label}>{label}</li>
                        ))}
                      </ul>
                    </div>
                    <div>
                      <div className="font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400 mb-0.5">
                        Permissions ({grantedFunctionsList.length})
                      </div>
                      <ul className="space-y-0.5 text-slate-700 dark:text-slate-300">
                        {grantedFunctionsList.map((label) => (
                          <li key={label}>{label}</li>
                        ))}
                      </ul>
                    </div>
                  </div>
                )}
              </div>
              {data.ssoRequired && (
                <button
                  type="button"
                  onClick={() => void handleSignOut()}
                  className="mt-2 w-full px-2.5 py-1.5 rounded border border-slate-200 dark:border-slate-700 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 flex items-center justify-center gap-1.5"
                >
                  <LogOut className="w-3.5 h-3.5" />
                  <span>Sign Out</span>
                </button>
              )}
            </div>
          </div>
        )}
      </aside>

      {/* Main Content Shell */}
      <div className="flex-1 flex flex-col min-w-0">
        {/* Clean 3-Zone Top Header */}
        <header className="h-16 px-6 border-b border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 flex items-center justify-between gap-8">
          <div className="text-xs text-slate-500 dark:text-slate-400 truncate">
            <span>HOURANI · Business Applications</span>
            <span className="mx-2">/</span>
            <span className="font-medium text-slate-900 dark:text-slate-100">
              {selectedRequest ? selectedRequest.referenceNumber : NAV_META[section].headerTitle}
            </span>
            {delegateForId && data && (
              <span className="ml-3 font-mono text-[11px] text-sky-700 dark:text-sky-400">
                [Acting as Delegate for {data.personas.find((u) => u.id === delegateForId)?.name}]
              </span>
            )}
          </div>

          <div className="flex items-center gap-4 shrink-0">
            {/* Mobile Dev Role Switcher */}
            {data && data.isNonProduction && (
              <select
                value={activeUserId}
                onChange={(e) => {
                  setActiveUserId(e.target.value);
                  setDelegateForId('');
                  setActiveDelegateForUserId(undefined);
                  setSelectedRequestId(null);
                }}
                aria-label="Switch active role (non-prod)"
                className="md:hidden px-2 py-1.5 text-xs bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded"
              >
                {data.personas.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.roleLabel}
                  </option>
                ))}
              </select>
            )}

            <button
              type="button"
              onClick={() => setDarkMode((d) => !d)}
              className="p-2 text-slate-500 hover:text-slate-900 dark:hover:text-slate-100 rounded-md border border-slate-200 dark:border-slate-800"
              aria-label="Toggle theme"
            >
              {darkMode ? <Sun className="w-4 h-4" /> : <Moon className="w-4 h-4" />}
            </button>

            {(effectiveAccess?.functions.create_intake ?? true) && (
              <button
                type="button"
                onClick={() => setShowNewModal(true)}
                className="px-4 py-2 text-xs font-medium text-white bg-[#1E3A5F] rounded-md hover:bg-[#162b47] transition-colors flex items-center gap-1.5 whitespace-nowrap shrink-0"
              >
                <FilePlus2 className="w-3.5 h-3.5" />
                <span>New Intake Request</span>
              </button>
            )}
          </div>
        </header>

        <main className="flex-1 p-6 max-w-[1440px] w-full mx-auto">
          {loading && !data && (
            <div className="space-y-4">
              <div className="grid grid-cols-4 gap-4">
                {[1, 2, 3, 4].map((i) => (
                  <div key={i} className="h-24 bg-slate-200/70 dark:bg-slate-800/70 rounded-lg animate-pulse" />
                ))}
              </div>
              <div className="h-80 bg-slate-200/70 dark:bg-slate-800/70 rounded-lg animate-pulse" />
            </div>
          )}

          {error && (
            <div className="p-4 bg-red-50 dark:bg-red-950/30 border border-red-200 dark:border-red-900 rounded-lg text-xs text-red-700 dark:text-red-300">
              {error}
            </div>
          )}

          {data && section === 'intake' && !selectedRequest && (
            <DashboardView
              data={data}
              onOpenRequest={(id) => setSelectedRequestId(id)}
              onOpenNewRequest={() => setShowNewModal(true)}
              onRefresh={() => loadBootstrap(activeUserId)}
            />
          )}

          {data && section === 'intake' && selectedRequest && (
            <RequestWorkbench
              data={data}
              request={selectedRequest}
              onBack={() => setSelectedRequestId(null)}
              onRefresh={() => loadBootstrap(activeUserId)}
              onOpenPortal={(tok) => setPortalToken(tok)}
            />
          )}

          {data && section === 'parties_walls' && (
            <PartiesAndWallsView data={data} onRefresh={() => loadBootstrap(activeUserId)} />
          )}

          {data && section === 'compliance' && (
            <ComplianceGovernanceView data={data} onRefresh={() => loadBootstrap(activeUserId)} />
          )}

          {data && section === 'nbi_control_plane' && (
            <DynamicFormBuilderModule data={data} onRefresh={() => loadBootstrap(activeUserId)} />
          )}

          {data && section === 'lifecycle' && (
            <Phase7LifecycleDashboardView
              data={data}
              onRefresh={() => loadBootstrap(activeUserId)}
              onOpenRequest={(id) => {
                setSection('intake');
                setSelectedRequestId(id);
              }}
            />
          )}

          {data && section === 'nexl_bd' && (
            <NexlBdIntelligenceView
              data={data}
              onOpenIntake={(id) => {
                setSection('intake');
                setSelectedRequestId(id);
              }}
            />
          )}

          {data && section === 'proposals' && (
            <ProposalsModuleView
              activeUserId={activeUserId}
              initialProposalId={selectedProposalId}
              onClearInitialProposal={() => setSelectedProposalId(null)}
              onOpenIntake={(id) => {
                setSection('intake');
                setSelectedRequestId(id);
              }}
            />
          )}

          {data && section === 'proposal_precedents' && (
            <ProposalPrecedentsView activeUserId={activeUserId} />
          )}

          {data && section === 'proposal_credentials' && (
            <ExperienceCredentialsView activeUserId={activeUserId} />
          )}

          {data && section === 'pricing_committee' && (
            <PricingCommitteeView
              activeUserId={activeUserId}
              onOpenProposal={(id) => {
                setSelectedProposalId(id);
                setSection('proposals');
              }}
            />
          )}

          {data && section === 'proposal_admin' && (
            <ProposalAdminView activeUserId={activeUserId} />
          )}

          {data && section === 'users_groups' && (
            <UserGroupManagementView data={data} onRefresh={() => loadBootstrap(activeUserId)} />
          )}

          {data && section === 'monitoring_audit' && (
            <MonitoringAndAuditView data={data} onRefresh={() => loadBootstrap(activeUserId)} />
          )}
        </main>
      </div>

      {data && showNewModal && (
        <NewRequestModal
          data={data}
          onClose={() => setShowNewModal(false)}
          onCreated={(newId) => {
            setShowNewModal(false);
            setSection('intake');
            setSelectedRequestId(newId);
            loadBootstrap(activeUserId);
          }}
        />
      )}
    </div>
  );
}
