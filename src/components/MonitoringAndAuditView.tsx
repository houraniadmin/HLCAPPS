import {
  Activity,
  AlertCircle,
  Bell,
  CheckCircle2,
  KeyRound,
  Link2,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  UserCheck,
  UserPlus,
} from 'lucide-react';
import { useEffect, useState } from 'react';
import { apiRequest, BootstrapPayload, formatGstDateTime } from '../lib/api';
import { BridgerControlsPanel } from './BridgerControlsPanel';
import { SanctionsListsPanel } from './SanctionsListsPanel';
import { Elite3EIntegrationManagement } from './Elite3EIntegrationManagement';
import { Elite3ETableInspectorPanel } from './Elite3ETableInspectorPanel';
import { Elite3EPilotGovernancePanel } from './Elite3EPilotGovernancePanel';
import { NexlIntegrationTestCard } from './NexlIntegrationTestCard';
import { userHasRole } from '../lib/roles';
import {
  ReviewableScreeningHit,
  ScreeningHitsList,
  ScreeningHitsReviewMeta,
  ScreeningHitsReviewModal,
} from './ScreeningHitsReview';
import type { BridgerHitDossier, ScreeningHitDetails, ScreeningMatchDisposition } from '../types/domain';

interface MonitoringAndAuditViewProps {
  data: BootstrapPayload;
  onRefresh: () => void;
}

export function MonitoringAndAuditView({ data, onRefresh }: MonitoringAndAuditViewProps) {
  const isItAdmin = userHasRole(data.activeUser, 'it_admin');
  type MonitoringSubTab = 'audit' | 'access_governance' | 'monitoring' | 'integrations' | 'elite3e' | '3e_inspector' | '3e_pilot';
  const [subTab, setSubTab] = useState<MonitoringSubTab>(() => {
    try {
      const saved = window.localStorage.getItem('intake_monitoring_subtab') as MonitoringSubTab | null;
      const allowed: MonitoringSubTab[] = ['audit', 'access_governance', 'monitoring', 'integrations', 'elite3e', '3e_inspector', '3e_pilot'];
      if (saved && allowed.includes(saved)) {
        if ((saved === '3e_inspector' || saved === '3e_pilot') && !isItAdmin) return 'audit';
        return saved;
      }
    } catch {
      // Ignore storage access errors
    }
    return 'audit';
  });
  useEffect(() => {
    try {
      window.localStorage.setItem('intake_monitoring_subtab', subTab);
    } catch {
      // Ignore storage access errors
    }
  }, [subTab]);
  const [feedback, setFeedback] = useState<{ type: 'success' | 'error'; msg: string } | null>(null);

  // Personal interest form
  const [pidEntityEn, setPidEntityEn] = useState('');
  const [pidEntityAr, setPidEntityAr] = useState('');
  const [pidRelation, setPidRelation] = useState('');

  // Lateral hire form
  const [latName, setLatName] = useState('');
  const [latClients, setLatClients] = useState('');
  const [latAdverse, setLatAdverse] = useState('');

  // Delegation form (with explicit start & expiry date range)
  const defaultStart = new Date().toISOString().slice(0, 10);
  const defaultEnd = new Date(Date.now() + 7 * 86400 * 1000).toISOString().slice(0, 10);
  const [delegateToId, setDelegateToId] = useState(
    data.personas.find((p) => p.id !== data.activeUser.id)?.id ?? 'usr-cc-01'
  );
  const [delegateStartsAt, setDelegateStartsAt] = useState(defaultStart);
  const [delegateExpiresAt, setDelegateExpiresAt] = useState(defaultEnd);
  const [delegateScope, setDelegateScope] = useState('Approvals & Reviews');
  const [delegateReason, setDelegateReason] = useState('');

  // Break-glass form
  const [bgTargetId, setBgTargetId] = useState(data.requests[0]?.id ?? 'req-005');
  const [bgDuration, setBgDuration] = useState(120);
  const [bgReason, setBgReason] = useState('');

  // Audit & RLS verification state
  const [chainReport, setChainReport] = useState<{
    valid: boolean;
    checkedCount: number;
    brokenAtSequence?: number;
    source?: string;
    verifiedAtUtc?: string;
  } | null>(null);
  const [rlsProbe, setRlsProbe] = useState<{
    ok: boolean;
    error: string | null;
    checks: Array<{ name: string; passed: boolean; detail: string }>;
  } | null>(null);

  // Bridger Insight XG Connector & Safe Test Runner
  const [testSubject, setTestSubject] = useState('Ziad Al Barakat');
  const [testBusy, setTestBusy] = useState(false);
  const [testResult, setTestResult] = useState<{
    correlationId: string;
    environment: string;
    screeningMode?: string;
    listsChecked?: string[];
    warnings?: string[];
    matches: Array<{
      id?: string;
      subjectName?: string;
      listSource: string;
      matchedName: string;
      confidence: number;
      evidenceSummary: string;
      aiRelevanceSummary?: string;
      suggestedDisposition?: ScreeningMatchDisposition;
      details?: ScreeningHitDetails;
    }>;
  } | null>(null);
  const [testError, setTestError] = useState<string | null>(null);
  const [bridgerProbeBusy, setBridgerProbeBusy] = useState(false);
  const [bridgerProbe, setBridgerProbe] = useState<{
    connected: boolean;
    ok?: boolean;
    service: string;
    protocol: string;
    apiVersion: string;
    authentication: 'Verified' | 'Failed' | 'Not Configured';
    passwordExpiresInDays?: number;
    errorCode?: string;
    error?: string;
    diagnostics?: {
      clientIdLength: number;
      userIdLength: number;
      passwordLength: number;
      passwordRawLength: number;
      passwordSource?: string;
      hasXmlEntitySequence: boolean;
      hasRawXmlSpecialChar: boolean;
      wasWrappedInQuotes: boolean;
      hasLeadingOrTrailingWhitespace: boolean;
      userSource: string;
      hasLegacyUsernameEnv: boolean;
      envKeys: string[];
    };
    checkedAtUtc: string;
    profile?: { baseHost: string | null; hasBaseUrl: boolean; hasCredentials: boolean; environment: string };
  } | null>(null);
  const [bridgerFilesBusy, setBridgerFilesBusy] = useState(false);
  const [bridgerFiles, setBridgerFiles] = useState<{
    ok: boolean;
    files: Array<{ id: string; name: string; type: string; custom: boolean; publishedDate?: string }>;
    error?: string;
  } | null>(null);
  const [liveEntityName, setLiveEntityName] = useState('');
  const [liveEntityType, setLiveEntityType] = useState<'Individual' | 'Business'>('Individual');
  const [liveSearchNameOverride, setLiveSearchNameOverride] = useState('');
  const [liveWriteDb, setLiveWriteDb] = useState(Boolean(data.bridgerConfig.writeResultsToDatabaseDefault));
  useEffect(() => {
    setLiveWriteDb(Boolean(data.bridgerConfig.writeResultsToDatabaseDefault));
  }, [data.bridgerConfig.writeResultsToDatabaseDefault]);
  const [liveScreenBusy, setLiveScreenBusy] = useState(false);
  const [liveScreenResult, setLiveScreenResult] = useState<{
    ok: boolean;
    correlationId: string;
    searchNameUsed: string;
    writeResultsToDatabase: boolean;
    recordsProcessed: number;
    matches: Array<{
      resultId?: string;
      runId?: string;
      recordId?: string;
      subjectName?: string;
      listName: string;
      listSource: string;
      matchedName: string;
      entityUniqueId?: string;
      matchScore: number;
      bestNameScore?: number;
      entityType?: string;
      listPublishedDate?: string;
      autoFalsePositive?: boolean;
      reasonListed?: string;
      country?: string;
      identifiers?: string[];
      aliases?: string[];
      addresses?: string[];
      datesOfBirth?: string[];
      sanctionsPrograms?: string[];
      pepPositions?: string[];
      adverseMediaItems?: string[];
      enforcementItems?: string[];
      categories?: string[];
      comments?: string;
      additionalFields?: Array<{ label: string; value: string }>;
      dossier?: BridgerHitDossier;
      suggestedDisposition?: ScreeningMatchDisposition;
      disposition?: ScreeningMatchDisposition;
      evidenceSummary: string;
    }>;
    auditStoredRef?: string;
    error?: string;
  } | null>(null);
  const [hitsOverlay, setHitsOverlay] = useState<{
    hits: ReviewableScreeningHit[];
    meta: ScreeningHitsReviewMeta;
    initialExpandedHitId?: string;
  } | null>(null);

  // iManage Cloud (Work REST API v2) probe state (read-only; secrets live in AI Studio Secrets)
  const [iManageProbeBusy, setIManageProbeBusy] = useState(false);
  const [iManageProbe, setIManageProbe] = useState<{
    ok: boolean;
    tokenOk: boolean;
    libraryOk: boolean;
    libraryStatus: number | null;
    libraryName?: string;
    templateOk?: boolean;
    error?: string;
    checkedAtUtc: string;
  } | null>(null);

  // SharePoint Online (Microsoft Graph · Sites.Selected) probe state (reuses Entra ID sync secrets)
  const [spProbeBusy, setSpProbeBusy] = useState(false);
  const [spProbe, setSpProbe] = useState<{
    ok: boolean;
    tokenOk: boolean;
    siteOk: boolean;
    driveOk: boolean;
    tokenRoles: string[];
    hasSitesSelectedOrAll: boolean;
    siteName?: string;
    siteWebUrl?: string;
    driveName?: string;
    rootItemCount?: number;
    error?: string;
    checkedAtUtc: string;
  } | null>(null);

  async function triageAlert(id: string, action: 'reopen' | 'resolve') {
    setFeedback(null);
    await apiRequest(`/api/monitoring/alerts/${id}/triage`, data.activeUser.id, {
      method: 'POST',
      body: JSON.stringify({ action }),
    });
    setFeedback({
      type: 'success',
      msg:
        action === 'reopen'
          ? 'Alert triaged: request reopened for KYC/Conflicts review and Fast Track revoked if active.'
          : 'Monitoring alert resolved.',
    });
    onRefresh();
  }

  async function submitPersonalInterest() {
    setFeedback(null);
    await apiRequest('/api/monitoring/personal-interest', data.activeUser.id, {
      method: 'POST',
      body: JSON.stringify({
        entityNameEn: pidEntityEn,
        entityNameAr: pidEntityAr,
        relationship: pidRelation,
      }),
    });
    setPidEntityEn('');
    setPidEntityAr('');
    setPidRelation('');
    setFeedback({ type: 'success', msg: 'Personal interest declaration logged and indexed for Conflicts Search.' });
    onRefresh();
  }

  async function submitLateralHire() {
    setFeedback(null);
    await apiRequest('/api/monitoring/lateral-hire', data.activeUser.id, {
      method: 'POST',
      body: JSON.stringify({
        candidateName: latName,
        targetPractice: 'Corporate M&A',
        targetOffice: 'DIFC',
        disclosedClientsAndMatters: latClients,
        disclosedAdverseMatters: latAdverse,
      }),
    });
    setLatName('');
    setLatClients('');
    setLatAdverse('');
    setFeedback({ type: 'success', msg: 'Lateral hire disclosure submitted for restricted conflict review.' });
    onRefresh();
  }

  async function toggleVendor(key: keyof BootstrapPayload['vendorStatus']) {
    await apiRequest('/api/integrations/toggle-vendor', data.activeUser.id, {
      method: 'POST',
      body: JSON.stringify({ key }),
    });
    onRefresh();
  }

  async function createDelegation() {
    setFeedback(null);
    try {
      await apiRequest('/api/delegations', data.activeUser.id, {
        method: 'POST',
        body: JSON.stringify({
          toUserId: delegateToId,
          startsAt: delegateStartsAt,
          expiresAt: `${delegateExpiresAt}T23:59:59Z`,
          scope: delegateScope,
          reason: delegateReason,
        }),
      });
      setDelegateReason('');
      setFeedback({ type: 'success', msg: 'Time-limited delegation rule activated and logged to PostgreSQL.' });
      onRefresh();
    } catch (err) {
      setFeedback({ type: 'error', msg: (err as Error).message });
    }
  }

  async function verifyAuditIntegrity() {
    setFeedback(null);
    try {
      const res = await apiRequest<{
        valid: boolean;
        checkedCount: number;
        brokenAtSequence?: number;
        source?: string;
        verifiedAtUtc?: string;
      }>('/api/audit/verify', data.activeUser.id, { method: 'POST' });
      setChainReport(res);
      setFeedback({
        type: res.valid ? 'success' : 'error',
        msg: res.valid
          ? `SHA-256 hash chain verified across ${res.checkedCount} events (${res.source ?? 'postgresql'}).`
          : `Tampering detected at sequence #${res.brokenAtSequence}!`,
      });
    } catch (err) {
      setFeedback({ type: 'error', msg: (err as Error).message });
    }
  }

  async function runRlsProbe() {
    setFeedback(null);
    try {
      const res = await apiRequest<{
        ok: boolean;
        error: string | null;
        checks: Array<{ name: string; passed: boolean; detail: string }>;
      }>('/api/security/rls-probe', data.activeUser.id, { method: 'POST' });
      setRlsProbe(res);
      onRefresh();
    } catch (err) {
      setFeedback({ type: 'error', msg: (err as Error).message });
    }
  }

  async function submitBreakGlass() {
    setFeedback(null);
    try {
      await apiRequest('/api/break-glass', data.activeUser.id, {
        method: 'POST',
        body: JSON.stringify({
          targetRequestId: bgTargetId,
          durationMinutes: Number(bgDuration) || 120,
          reason: bgReason,
        }),
      });
      setBgReason('');
      setFeedback({
        type: 'success',
        msg: 'Break-Glass emergency request logged & high-priority alert dispatched to Compliance.',
      });
      onRefresh();
    } catch (err) {
      setFeedback({ type: 'error', msg: (err as Error).message });
    }
  }

  async function decideBreakGlass(id: string, decision: 'approve' | 'reject') {
    setFeedback(null);
    try {
      await apiRequest(`/api/break-glass/${id}/decide`, data.activeUser.id, {
        method: 'POST',
        body: JSON.stringify({ decision }),
      });
      setFeedback({
        type: 'success',
        msg: `Break-Glass ${id} marked ${decision === 'approve' ? 'approved (time-limited)' : 'rejected'}.`,
      });
      onRefresh();
    } catch (err) {
      setFeedback({ type: 'error', msg: (err as Error).message });
    }
  }

  async function decideRecertification(id: string, status: 'certified' | 'revoked_flagged') {
    setFeedback(null);
    try {
      await apiRequest(`/api/security/recertifications/${id}`, data.activeUser.id, {
        method: 'POST',
        body: JSON.stringify({ status }),
      });
      setFeedback({
        type: 'success',
        msg: `Access recertification updated (${status.replace('_', ' ')}).`,
      });
      onRefresh();
    } catch (err) {
      setFeedback({ type: 'error', msg: (err as Error).message });
    }
  }

  async function switchBridgerEnv(env: 'test' | 'production') {
    setFeedback(null);
    try {
      await apiRequest('/api/integrations/bridger/environment', data.activeUser.id, {
        method: 'POST',
        body: JSON.stringify({ environment: env }),
      });
      setFeedback({ type: 'success', msg: `Bridger Insight XG adapter switched to ${env.toUpperCase()} mode.` });
      onRefresh();
    } catch (err) {
      setFeedback({ type: 'error', msg: (err as Error).message });
    }
  }

  async function probeBridgerHealth() {
    setBridgerProbeBusy(true);
    setFeedback(null);
    try {
      const report = await apiRequest<NonNullable<typeof bridgerProbe>>(
        '/api/integrations/bridger/health',
        data.activeUser.id
      );
      setBridgerProbe(report);
      if (report.connected) {
        setFeedback({
          type: 'success',
          msg: `Bridger SOAP 1.1 (12.1) Verified! Password expires in ${report.passwordExpiresInDays ?? '?'} day(s).`,
        });
      } else {
        setFeedback({ type: 'error', msg: report.error || 'Bridger SOAP connection test failed.' });
      }
      onRefresh();
    } catch (err) {
      setFeedback({ type: 'error', msg: (err as Error).message });
    } finally {
      setBridgerProbeBusy(false);
    }
  }

  async function loadBridgerDataFiles() {
    setBridgerFilesBusy(true);
    setFeedback(null);
    try {
      const res = await apiRequest<NonNullable<typeof bridgerFiles>>(
        '/api/integrations/bridger/data-files',
        data.activeUser.id
      );
      setBridgerFiles(res);
      setFeedback({
        type: 'success',
        msg: `Bridger ISearch/GetDataFileList returned ${res.files.length} active watchlist data file(s).`,
      });
      onRefresh();
    } catch (err) {
      const msg = (err as Error).message;
      setBridgerFiles({ ok: false, files: [], error: msg });
      setFeedback({ type: 'error', msg });
    } finally {
      setBridgerFilesBusy(false);
    }
  }

  async function runBridgerLiveScreen() {
    if (!liveEntityName.trim()) return;
    setLiveScreenBusy(true);
    setLiveScreenResult(null);
    setFeedback(null);
    try {
      const res = await apiRequest<NonNullable<typeof liveScreenResult>>(
        '/api/integrations/bridger/live-screen',
        data.activeUser.id,
        {
          method: 'POST',
          body: JSON.stringify({
            subjectName: liveEntityName.trim(),
            entityType: liveEntityType,
            writeResultsToDatabase: liveWriteDb,
            ...(liveSearchNameOverride.trim() ? { searchNameOverride: liveSearchNameOverride.trim() } : {}),
          }),
        }
      );
      setLiveScreenResult(res);
      setFeedback({
        type: 'success',
        msg: `Live Bridger SOAP 12.1 search completed (${res.matches.length} potential match(es); Compliance review required).`,
      });
      onRefresh();
    } catch (err) {
      const msg = (err as Error).message;
      setLiveScreenResult({
        ok: false,
        correlationId: 'failed',
        searchNameUsed: data.bridgerConfig.searchName || '',
        writeResultsToDatabase: liveWriteDb,
        recordsProcessed: 0,
        matches: [],
        error: msg,
      });
      setFeedback({ type: 'error', msg });
    } finally {
      setLiveScreenBusy(false);
    }
  }

  async function lookupRelatedBridgerEntity(entityName: string): Promise<ReviewableScreeningHit[]> {
    const res = await apiRequest<NonNullable<typeof liveScreenResult>>(
      '/api/integrations/bridger/live-screen',
      data.activeUser.id,
      {
        method: 'POST',
        body: JSON.stringify({
          subjectName: entityName.trim(),
          entityType: 'Business',
          writeResultsToDatabase: false,
          ...(liveSearchNameOverride.trim() ? { searchNameOverride: liveSearchNameOverride.trim() } : {}),
        }),
      }
    );
    return (res.matches ?? []).map((m, idx) => ({
      id: m.resultId ? `rel-${m.resultId}-${idx}` : `rel-${idx}-${m.matchedName}`,
      subjectName: m.subjectName || entityName.trim(),
      matchedName: m.matchedName,
      listSource: m.listSource,
      listName: m.listName,
      score: m.matchScore,
      evidenceSummary: m.evidenceSummary,
      suggestedDisposition: m.suggestedDisposition,
      disposition: m.disposition ?? 'unresolved',
      details: {
        resultId: m.resultId,
        runId: m.runId,
        recordId: m.recordId,
        entityUniqueId: m.entityUniqueId,
        listName: m.listName,
        listPublishedDate: m.listPublishedDate,
        entityType: m.entityType,
        bestNameScore: m.bestNameScore,
        autoFalsePositive: m.autoFalsePositive,
        categories: m.categories,
        reasonListed: m.reasonListed,
        country: m.country,
        identifiers: m.identifiers,
        aliases: m.aliases,
        addresses: m.addresses,
        datesOfBirth: m.datesOfBirth,
        sanctionsPrograms: m.sanctionsPrograms,
        pepPositions: m.pepPositions,
        adverseMediaItems: m.adverseMediaItems,
        enforcementItems: m.enforcementItems,
        comments: m.comments,
        additionalFields: m.additionalFields,
        dossier: m.dossier,
      },
    }));
  }

  async function runBridgerTestScreen() {
    setTestBusy(true);
    setTestError(null);
    setTestResult(null);
    try {
      const res = await apiRequest<{
        environment: string;
        screeningMode?: string;
        listsChecked?: string[];
        warnings?: string[];
        job: { correlationId: string };
        matches: Array<{
          id?: string;
          subjectName?: string;
          listSource: string;
          matchedName: string;
          confidence: number;
          evidenceSummary: string;
          aiRelevanceSummary?: string;
          suggestedDisposition?: ScreeningMatchDisposition;
          details?: ScreeningHitDetails;
        }>;
      }>('/api/integrations/bridger/test-screen', data.activeUser.id, {
        method: 'POST',
        body: JSON.stringify({ subjectName: testSubject }),
      });
      setTestResult({
        correlationId: res.job.correlationId,
        environment: res.environment,
        screeningMode: res.screeningMode,
        listsChecked: res.listsChecked,
        warnings: res.warnings,
        matches: res.matches,
      });
      onRefresh();
    } catch (err) {
      setTestError((err as Error).message);
      onRefresh();
    } finally {
      setTestBusy(false);
    }
  }

  async function probeIManageCloud() {
    setIManageProbeBusy(true);
    setFeedback(null);
    try {
      const report = await apiRequest<NonNullable<typeof iManageProbe>>(
        '/api/integrations/imanage/health',
        data.activeUser.id
      );
      setIManageProbe(report);
    } catch (err) {
      setFeedback({ type: 'error', msg: (err as Error).message });
    } finally {
      setIManageProbeBusy(false);
    }
  }

  async function probeSharePointOnline() {
    setSpProbeBusy(true);
    setFeedback(null);
    try {
      const report = await apiRequest<NonNullable<typeof spProbe>>(
        '/api/integrations/sharepoint/health',
        data.activeUser.id
      );
      setSpProbe(report);
    } catch (err) {
      setFeedback({ type: 'error', msg: (err as Error).message });
    } finally {
      setSpProbeBusy(false);
    }
  }

  const effectiveVerify = chainReport ?? data.auditVerification;

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-xl font-semibold text-slate-900 dark:text-slate-100">
            Audit & Security Console, Access Governance & Monitoring
          </h1>
          <p className="text-xs text-slate-500 dark:text-slate-400">
            SHA-256 hash-chained PostgreSQL audit trail (GST), Break-Glass & Delegations, Quarterly Recertification, and vendor monitoring.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-1 p-1 bg-slate-100 dark:bg-slate-800 rounded-lg">
          {(
            [
              ['audit', `Audit & Security Console (${data.auditLog.length})`],
              ['access_governance', `Break-Glass, Delegations & Recert (${data.breakGlassRequests.length})`],
              ['monitoring', `Monitoring (${data.monitoringAlerts.length})`],
              ['integrations', `Integrations (${data.integrationJobs.length})`],
              ['elite3e', 'Elite 3E Management'],
              ...(isItAdmin
                ? ([
                    ['3e_inspector', '3E Table Columns (IT)'],
                    ['3e_pilot', '3E Pilot & Readiness (IT)'],
                  ] as const)
                : []),
            ] as const
          ).map(([id, label]) => (
            <button
              key={id}
              type="button"
              onClick={() => setSubTab(id)}
              className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
                subTab === id
                  ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 shadow-sm'
                  : 'text-slate-600 dark:text-slate-400'
              }`}
            >
              {label}
            </button>
          ))}
        </div>
      </div>

      {feedback && (
        <div
          className={`p-3 border rounded text-xs ${
            feedback.type === 'error'
              ? 'bg-red-50 dark:bg-red-950/40 border-red-300 dark:border-red-900 text-red-700 dark:text-red-300'
              : 'bg-emerald-50 dark:bg-emerald-950/40 border-emerald-300 dark:border-emerald-900 text-emerald-800 dark:text-emerald-300'
          }`}
        >
          {feedback.msg}
        </div>
      )}

      {subTab === 'audit' && (
        <div className="space-y-6">
          {/* Hash Chain Verification & Live RLS Status Header */}
          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-5 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-4">
              <div className="space-y-1">
                <div className="flex items-center gap-2">
                  {effectiveVerify.valid ? (
                    <ShieldCheck className="w-5 h-5 text-emerald-600 shrink-0" />
                  ) : (
                    <AlertCircle className="w-5 h-5 text-red-600 shrink-0" />
                  )}
                  <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                    {effectiveVerify.valid
                      ? `SHA-256 Hash Chain Intact (${effectiveVerify.checkedCount} events verified)`
                      : `Tampering / Broken Chain Detected at Sequence #${effectiveVerify.brokenAtSequence}`}
                  </h2>
                </div>
                <p className="text-xs text-slate-500 dark:text-slate-400 font-mono">
                  Store: {effectiveVerify.source === 'postgresql' ? 'Supabase PostgreSQL (pgcrypto trigger + UPDATE/DELETE revoked)' : 'In-Memory'} · Displayed in Gulf Standard Time (UTC+4)
                  {chainReport?.verifiedAtUtc && ` · Last verified ${formatGstDateTime(chainReport.verifiedAtUtc)}`}
                </p>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={verifyAuditIntegrity}
                  className="px-3.5 py-2 text-xs font-medium bg-[#1E3A5F] text-white rounded-md hover:bg-[#162b47] flex items-center gap-1.5 whitespace-nowrap shrink-0"
                >
                  <ShieldCheck className="w-3.5 h-3.5" />
                  <span>Verify Hash Chain Integrity</span>
                </button>
                <button
                  type="button"
                  onClick={runRlsProbe}
                  className="px-3.5 py-2 text-xs font-medium border border-slate-300 dark:border-slate-700 rounded-md hover:bg-slate-50 dark:hover:bg-slate-800 flex items-center gap-1.5 whitespace-nowrap shrink-0"
                >
                  <KeyRound className="w-3.5 h-3.5" />
                  <span>Verify Live PostgreSQL RLS</span>
                </button>
              </div>
            </div>

            {rlsProbe && (
              <div className="pt-3 border-t border-slate-200 dark:border-slate-800 space-y-2 text-xs">
                <div className="font-semibold text-slate-900 dark:text-slate-100">
                  Live PostgreSQL `FORCE ROW LEVEL SECURITY` Verification ({rlsProbe.ok ? 'ALL PASSED' : 'ISSUE DETECTED'})
                </div>
                <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
                  {rlsProbe.checks.map((chk) => (
                    <div
                      key={chk.name}
                      className={`p-2.5 rounded border ${
                        chk.passed
                          ? 'bg-emerald-50/60 dark:bg-emerald-950/20 border-emerald-200 dark:border-emerald-900/50'
                          : 'bg-red-50/60 dark:bg-red-950/20 border-red-200 dark:border-red-900/50'
                      }`}
                    >
                      <div className="font-medium text-slate-900 dark:text-slate-100">
                        {chk.passed ? 'PASS' : 'FAIL'} · {chk.name}
                      </div>
                      <div className="font-mono text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
                        {chk.detail}
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>

          {/* Append-Only Event Stream */}
          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-5 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-4 border-b border-slate-200 dark:border-slate-800 pb-3">
              <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100 flex items-center gap-1.5">
                <Activity className="w-4 h-4" />
                <span>Append-Only Immutable Audit Events (Gulf Standard Time UTC+4)</span>
              </h3>
              <span className="text-xs font-mono text-slate-500">
                {data.auditLog.length} visible events
              </span>
            </div>

            <div className="divide-y divide-slate-200 dark:divide-slate-800 max-h-[560px] overflow-y-auto text-xs">
              {data.auditLog.map((ev) => (
                <div key={ev.id} className="py-3 space-y-1">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="font-mono font-semibold text-slate-900 dark:text-slate-100">
                      #{ev.sequence} · {ev.action}
                      {ev.restrictedStore && (
                        <span className="ml-2 text-red-600 dark:text-red-400">[MLRO RESTRICTED]</span>
                      )}
                    </div>
                    <span className="font-mono tabular-nums text-slate-500">{formatGstDateTime(ev.timestampUtc)}</span>
                  </div>
                  <div className="text-slate-700 dark:text-slate-300">
                    Actor: <strong>{ev.actorName}</strong> ({ev.actorRole})
                    {(ev.delegateName || ev.delegateId) && (
                      <span className="text-sky-700 dark:text-sky-400 font-medium">
                        {' '}· Acting as Delegate for: {ev.delegateName ?? ev.delegateId} ({ev.delegateId})
                      </span>
                    )}
                    {' '}· Object: {ev.objectType} / <span className="font-mono">{ev.objectId}</span>
                  </div>
                  {(ev.beforeValue || ev.afterValue || ev.reason) && (
                    <div className="text-slate-500">
                      {ev.beforeValue && `Before: ${ev.beforeValue} · `}
                      {ev.afterValue && `After: ${ev.afterValue} · `}
                      {ev.reason && `Reason: ${ev.reason}`}
                    </div>
                  )}
                  <div className="font-mono text-[11px] text-slate-400 break-all">
                    IP: {ev.ipAddress} · Device: {ev.device} · Corr: {ev.correlationId} · Prev: {ev.prevHash.slice(0, 14)}… · Hash: {ev.hash.slice(0, 20)}…
                  </div>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}

      {subTab === 'access_governance' && (
        <div className="space-y-6">
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
            {/* Delegations with Date Range & Scope */}
            <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-5 space-y-4">
              <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100 flex items-center gap-1.5">
                <UserPlus className="w-4 h-4" />
                <span>Delegations with Expiry (Logged as actor_id + delegate_id)</span>
              </h3>
              <div className="divide-y divide-slate-200 dark:divide-slate-800 text-xs max-h-60 overflow-y-auto">
                {data.delegations.map((d) => (
                  <div key={d.id} className="py-2.5 space-y-0.5">
                    <div className="font-medium text-slate-900 dark:text-slate-100">
                      {d.fromUserName} → {d.toUserName} · <span className="font-mono text-slate-500">{d.scope}</span>
                    </div>
                    <div className="text-slate-500">{d.reason}</div>
                    <div className="font-mono text-[11px] text-slate-400">
                      Active: {formatGstDateTime(d.startsAt)} → {formatGstDateTime(d.expiresAt)}
                    </div>
                  </div>
                ))}
              </div>
              <div className="pt-3 border-t border-slate-200 dark:border-slate-800 space-y-2 text-xs">
                <select
                  value={delegateToId}
                  onChange={(e) => setDelegateToId(e.target.value)}
                  className="w-full px-2.5 py-1.5 bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded"
                >
                  {data.personas
                    .filter((p) => p.id !== data.activeUser.id)
                    .map((p) => (
                      <option key={p.id} value={p.id}>
                        Delegate authority to: {p.name} ({p.roleLabel})
                      </option>
                    ))}
                </select>
                <div className="grid grid-cols-2 gap-2">
                  <div>
                    <label className="block text-[11px] text-slate-500 mb-0.5">Starts On</label>
                    <input
                      type="date"
                      value={delegateStartsAt}
                      onChange={(e) => setDelegateStartsAt(e.target.value)}
                      className="w-full px-2 py-1.5 bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] text-slate-500 mb-0.5">Expires On</label>
                    <input
                      type="date"
                      value={delegateExpiresAt}
                      onChange={(e) => setDelegateExpiresAt(e.target.value)}
                      className="w-full px-2 py-1.5 bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded"
                    />
                  </div>
                </div>
                <input
                  type="text"
                  value={delegateScope}
                  onChange={(e) => setDelegateScope(e.target.value)}
                  placeholder="Scope (e.g. Approvals & Reviews)"
                  className="w-full px-2.5 py-1.5 bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded"
                />
                <input
                  type="text"
                  value={delegateReason}
                  onChange={(e) => setDelegateReason(e.target.value)}
                  placeholder="Coverage reason (mandatory)"
                  className="w-full px-2.5 py-1.5 bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded"
                />
                <button
                  type="button"
                  disabled={!delegateReason.trim()}
                  onClick={createDelegation}
                  className="w-full py-1.5 bg-[#1E3A5F] text-white rounded font-medium flex items-center justify-center gap-1"
                >
                  <CheckCircle2 className="w-3.5 h-3.5" />
                  <span>Activate Time-Limited Delegation</span>
                </button>
              </div>
            </div>

            {/* Break-Glass Emergency Access Workflow */}
            <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-5 space-y-4">
              <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100 flex items-center gap-1.5">
                <ShieldAlert className="w-4 h-4 text-red-600" />
                <span>Break-Glass Emergency Access Workflow</span>
              </h3>
              <p className="text-xs text-slate-500">
                Time-limited access requiring documented justification, second-person sign-off, and high-priority Compliance alert. Programmatically blocked from overriding a legal Ethical Wall without General Counsel approval.
              </p>

              <div className="divide-y divide-slate-200 dark:divide-slate-800 text-xs max-h-60 overflow-y-auto">
                {data.breakGlassRequests.map((bg) => (
                  <div key={bg.id} className="py-3 space-y-1.5">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="font-semibold text-slate-900 dark:text-slate-100">
                        {bg.id} · {bg.requesterName} → <span className="font-mono">{bg.targetReference}</span>
                      </span>
                      <span
                        className={`font-mono uppercase text-[11px] font-semibold ${
                          bg.status === 'approved_active'
                            ? 'text-emerald-600'
                            : bg.status === 'rejected'
                              ? 'text-slate-500'
                              : 'text-amber-600'
                        }`}
                      >
                        {bg.status.replace(/_/g, ' ')}
                      </span>
                    </div>
                    <div className="text-slate-600 dark:text-slate-300">{bg.reason}</div>
                    <div className="font-mono text-[11px] text-slate-400">
                      Duration: {bg.durationMinutes}m · {bg.requiresGcForWall ? 'LEGAL WALL PROTECTED (GC Approval Mandatory)' : 'Standard 2nd-Person Approval'}
                      {bg.expiresAt && ` · Expires: ${formatGstDateTime(bg.expiresAt)}`}
                    </div>
                    {bg.status === 'pending_second_approval' && (
                      <div className="flex gap-2 pt-1">
                        <button
                          type="button"
                          onClick={() => decideBreakGlass(bg.id, 'approve')}
                          className="px-2.5 py-1 bg-[#1E3A5F] text-white rounded text-[11px] font-medium"
                        >
                          {bg.requiresGcForWall ? 'Approve Wall Override (GC Only)' : 'Approve Break-Glass'}
                        </button>
                        <button
                          type="button"
                          onClick={() => decideBreakGlass(bg.id, 'reject')}
                          className="px-2.5 py-1 border border-slate-300 dark:border-slate-700 rounded text-[11px]"
                        >
                          Reject
                        </button>
                      </div>
                    )}
                  </div>
                ))}
              </div>

              <div className="pt-3 border-t border-slate-200 dark:border-slate-800 space-y-2 text-xs">
                <div className="grid grid-cols-3 gap-2">
                  <select
                    value={bgTargetId}
                    onChange={(e) => setBgTargetId(e.target.value)}
                    className="col-span-2 px-2.5 py-1.5 bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded"
                  >
                    {data.requests.map((r) => (
                      <option key={r.id} value={r.id}>
                        {r.referenceNumber} - {r.title.slice(0, 32)}
                      </option>
                    ))}
                    {!data.requests.some((r) => r.id === 'req-005') && (
                      <option value="req-005">NBI-2026-0108 - Walled Restricted Matter (Test Wall Guard)</option>
                    )}
                  </select>
                  <input
                    type="number"
                    min={15}
                    max={480}
                    value={bgDuration}
                    onChange={(e) => setBgDuration(Number(e.target.value))}
                    placeholder="Minutes"
                    className="px-2.5 py-1.5 font-mono bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded"
                  />
                </div>
                <input
                  type="text"
                  value={bgReason}
                  onChange={(e) => setBgReason(e.target.value)}
                  placeholder="Mandatory emergency justification..."
                  className="w-full px-2.5 py-1.5 bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded"
                />
                <button
                  type="button"
                  disabled={!bgReason.trim()}
                  onClick={submitBreakGlass}
                  className="w-full py-1.5 bg-red-700 hover:bg-red-800 text-white rounded font-medium"
                >
                  Request Emergency Break-Glass Access
                </button>
              </div>
            </div>
          </div>

          {/* Quarterly Access Recertification Table */}
          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-5 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-4">
              <div>
                <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100 flex items-center gap-1.5">
                  <UserCheck className="w-4 h-4" />
                  <span>Quarterly Access Recertification (Cycle 2026-Q4)</span>
                </h3>
                <p className="text-xs text-slate-500">
                  Periodic attestation of role assignments, practice/office attributes, Entra Object IDs, and MFA status across all 12 RBAC roles.
                </p>
              </div>
              <span className="font-mono text-xs text-slate-500">
                {data.accessRecertifications.filter((r) => r.status === 'certified').length}/{data.accessRecertifications.length} Certified
              </span>
            </div>

            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="border-b border-slate-200 dark:border-slate-800 text-slate-500">
                    <th className="py-2 pr-4">User & Entra Object</th>
                    <th className="py-2 pr-4">RBAC Role</th>
                    <th className="py-2 pr-4">Office / Practice</th>
                    <th className="py-2 pr-4">MFA</th>
                    <th className="py-2 pr-4">Attestation Status</th>
                    <th className="py-2 text-right">Recertification Action</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                  {data.accessRecertifications.map((rec) => (
                    <tr key={rec.id}>
                      <td className="py-2.5 pr-4">
                        <div className="font-medium text-slate-900 dark:text-slate-100">{rec.userName}</div>
                        <div className="font-mono text-[11px] text-slate-400">{rec.entraObjectId}</div>
                      </td>
                      <td className="py-2.5 pr-4 font-mono text-slate-700 dark:text-slate-300">{rec.userRole}</td>
                      <td className="py-2.5 pr-4 text-slate-600 dark:text-slate-300">
                        {rec.office} · {rec.practice}
                      </td>
                      <td className="py-2.5 pr-4 font-mono">{rec.mfaVerified ? 'Verified' : 'Missing'}</td>
                      <td className="py-2.5 pr-4">
                        <div
                          className={`font-mono uppercase text-[11px] font-semibold ${
                            rec.status === 'certified'
                              ? 'text-emerald-600'
                              : rec.status === 'revoked_flagged'
                                ? 'text-red-600'
                                : 'text-amber-600'
                          }`}
                        >
                          {rec.status.replace(/_/g, ' ')}
                        </div>
                        {rec.reviewerName && (
                          <div className="text-[11px] text-slate-400">
                            {rec.reviewerName} · {formatGstDateTime(rec.reviewedAt)}
                          </div>
                        )}
                      </td>
                      <td className="py-2.5 text-right whitespace-nowrap">
                        <div className="inline-flex gap-1.5">
                          <button
                            type="button"
                            onClick={() => decideRecertification(rec.id, 'certified')}
                            className="px-2.5 py-1 border border-slate-300 dark:border-slate-700 rounded hover:bg-slate-50 dark:hover:bg-slate-800"
                          >
                            Certify
                          </button>
                          <button
                            type="button"
                            onClick={() => decideRecertification(rec.id, 'revoked_flagged')}
                            className="px-2.5 py-1 border border-red-300 dark:border-red-900 text-red-700 dark:text-red-400 rounded hover:bg-red-50 dark:hover:bg-red-950/30"
                          >
                            Flag / Revoke
                          </button>
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {subTab === 'monitoring' && (
        <div className="space-y-6">
          {/* Open Alerts */}
          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-5 space-y-3">
            <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100 flex items-center gap-1.5">
              <Bell className="w-4 h-4" />
              <span>Change Monitoring & Periodic Review Alerts (High 12m · Med 24m · Low 36m)</span>
            </h2>
            <div className="divide-y divide-slate-200 dark:divide-slate-800 text-xs">
              {data.monitoringAlerts.map((alert) => (
                <div key={alert.id} className="py-3 flex flex-wrap items-center justify-between gap-4">
                  <div className="space-y-1">
                    <div className="font-medium text-slate-900 dark:text-slate-100">
                      {alert.clientName} · <span className="font-mono">{alert.matterNumber}</span> ·{' '}
                      <span className={alert.severity === 'high' ? 'text-red-600' : 'text-amber-600'}>
                        {alert.severity.toUpperCase()}
                      </span>
                    </div>
                    <div className="text-slate-600 dark:text-slate-300">{alert.description}</div>
                    <div className="text-slate-400">
                      Due: {alert.dueDate} · Status: {alert.status.replace(/_/g, ' ')}
                    </div>
                  </div>
                  {alert.status === 'open' && (
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() => triageAlert(alert.id, 'reopen')}
                        className="px-3 py-1.5 bg-[#1E3A5F] text-white rounded font-medium"
                      >
                        Reopen Affected Checks
                      </button>
                      <button
                        type="button"
                        onClick={() => triageAlert(alert.id, 'resolve')}
                        className="px-3 py-1.5 border border-slate-300 dark:border-slate-700 rounded"
                      >
                        Mark Resolved
                      </button>
                    </div>
                  )}
                </div>
              ))}
            </div>
          </div>

          {/* Personal Interests & Lateral Hires */}
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
            <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-5 space-y-3">
              <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                Personal Interest Declarations (Searchable in Conflicts)
              </h3>
              <div className="divide-y divide-slate-200 dark:divide-slate-800 text-xs">
                {data.personalInterests.map((p) => (
                  <div key={p.id} className="py-2.5">
                    <div className="font-medium text-slate-900 dark:text-slate-100">
                      {p.entityNameEn} {p.entityNameAr && <span className="ml-1 text-slate-500">({p.entityNameAr})</span>}
                    </div>
                    <div className="text-slate-500">
                      {p.userName} · {p.relationship} · Cycle {p.annualCycle}
                    </div>
                  </div>
                ))}
              </div>
              <div className="pt-3 border-t border-slate-200 dark:border-slate-800 space-y-2 text-xs">
                <div className="grid grid-cols-2 gap-2">
                  <input
                    type="text"
                    value={pidEntityEn}
                    onChange={(e) => setPidEntityEn(e.target.value)}
                    placeholder="Entity Name (English)"
                    className="px-2.5 py-1.5 bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded"
                  />
                  <input
                    type="text"
                    dir="rtl"
                    value={pidEntityAr}
                    onChange={(e) => setPidEntityAr(e.target.value)}
                    placeholder="الاسم بالعربية"
                    className="px-2.5 py-1.5 bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded"
                  />
                </div>
                <input
                  type="text"
                  value={pidRelation}
                  onChange={(e) => setPidRelation(e.target.value)}
                  placeholder="Nature of interest / board seat"
                  className="w-full px-2.5 py-1.5 bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded"
                />
                <button
                  type="button"
                  disabled={!pidEntityEn.trim() || !pidRelation.trim()}
                  onClick={submitPersonalInterest}
                  className="px-3 py-1.5 bg-[#1E3A5F] text-white rounded font-medium"
                >
                  Submit Personal Interest
                </button>
              </div>
            </div>

            <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-5 space-y-3">
              <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                Lateral Hire Conflict Disclosures
              </h3>
              <div className="divide-y divide-slate-200 dark:divide-slate-800 text-xs">
                {data.lateralHires.length === 0 ? (
                  <div className="py-4 text-slate-500">
                    Lateral hire disclosures are restricted to Conflicts, Compliance, GC, and Audit roles.
                  </div>
                ) : (
                  data.lateralHires.map((l) => (
                    <div key={l.id} className="py-2.5 space-y-1">
                      <div className="font-medium text-slate-900 dark:text-slate-100">
                        {l.candidateName} · {l.targetPractice} ({l.targetOffice})
                      </div>
                      <div className="text-slate-600 dark:text-slate-300">
                        Clients: {l.disclosedClientsAndMatters.join(', ')}
                      </div>
                      <div className="text-slate-500">
                        Adverse: {l.disclosedAdverseMatters.join(', ') || 'None'} · Status: {l.restrictedReviewStatus.replace(/_/g, ' ')}
                      </div>
                    </div>
                  ))
                )}
              </div>
              <div className="pt-3 border-t border-slate-200 dark:border-slate-800 space-y-2 text-xs">
                <input
                  type="text"
                  value={latName}
                  onChange={(e) => setLatName(e.target.value)}
                  placeholder="Candidate Name & Title"
                  className="w-full px-2.5 py-1.5 bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded"
                />
                <div className="grid grid-cols-2 gap-2">
                  <input
                    type="text"
                    value={latClients}
                    onChange={(e) => setLatClients(e.target.value)}
                    placeholder="Prior clients (comma separated)"
                    className="px-2.5 py-1.5 bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded"
                  />
                  <input
                    type="text"
                    value={latAdverse}
                    onChange={(e) => setLatAdverse(e.target.value)}
                    placeholder="Prior adverse matters"
                    className="px-2.5 py-1.5 bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded"
                  />
                </div>
                <button
                  type="button"
                  disabled={!latName.trim()}
                  onClick={submitLateralHire}
                  className="px-3 py-1.5 bg-[#1E3A5F] text-white rounded font-medium"
                >
                  Log Lateral Hire Disclosure
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {subTab === 'integrations' && (
        <div className="space-y-6">
          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-5 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-4">
              <div>
                <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                  Bridger Insight XG Connector Profile ({data.bridgerConfig.protocol || 'SOAP 1.1'} · API {data.bridgerConfig.apiVersion || '12.1'})
                </h3>
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  {data.bridgerConfig.environment === 'production'
                    ? 'Connected via verified WCF SOAP 1.1 ClientContext auth (IAccount/GetDaysUntilPasswordExpires & ISearch).'
                    : data.bridgerConfig.hasCredentials
                      ? 'Connected to Staging / Test via WCF SOAP 1.1 ClientContext auth (isolated from Production).'
                      : 'Staging / Test mode - configure BRIDGER_TEST_PASSWORD_B64 to connect live; falls back to local synthetic data for unconfigured tests.'}
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={probeBridgerHealth}
                  disabled={bridgerProbeBusy}
                  className="px-3 py-1.5 text-xs font-medium border border-slate-300 dark:border-slate-700 rounded hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-50 flex items-center gap-1.5"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${bridgerProbeBusy ? 'animate-spin' : ''}`} />
                  <span>{bridgerProbeBusy ? 'Testing...' : 'Test SOAP Connection'}</span>
                </button>
                <button
                  type="button"
                  onClick={loadBridgerDataFiles}
                  disabled={bridgerFilesBusy}
                  className="px-3 py-1.5 text-xs font-medium border border-slate-300 dark:border-slate-700 rounded hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-50 flex items-center gap-1.5"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${bridgerFilesBusy ? 'animate-spin' : ''}`} />
                  <span>{bridgerFilesBusy ? 'Loading...' : 'List Data Files'}</span>
                </button>
                <div className="flex items-center gap-1 p-1 bg-slate-100 dark:bg-slate-800 rounded-md">
                  {(['production', 'test'] as const).map((env) => (
                    <button
                      key={env}
                      type="button"
                      onClick={() => switchBridgerEnv(env)}
                      className={`px-3 py-1 text-xs font-medium rounded transition-colors ${
                        data.bridgerConfig.environment === env
                          ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 shadow-sm'
                          : 'text-slate-500 hover:text-slate-900 dark:hover:text-slate-100'
                      }`}
                    >
                      {env === 'production' ? 'Production (SOAP 12.1)' : 'Staging / Test (SOAP 12.1)'}
                    </button>
                  ))}
                </div>
              </div>
            </div>

            <div className="grid grid-cols-2 md:grid-cols-5 gap-4 pt-3 border-t border-slate-200 dark:border-slate-800 text-xs">
              <div>
                <div className="text-slate-500">
                  {data.bridgerConfig.envKeysMap?.baseUrl ?? (data.bridgerConfig.environment === 'test' ? 'BRIDGER_TEST_BASE_URL' : 'BRIDGER_BASE_URL')}
                </div>
                <div className={`mt-0.5 font-mono font-semibold truncate ${data.bridgerConfig.hasBaseUrl ? 'text-emerald-700 dark:text-emerald-400' : 'text-amber-600'}`}>
                  {data.bridgerConfig.baseHost || 'Not Set'}
                </div>
              </div>
              <div>
                <div className="text-slate-500">
                  {data.bridgerConfig.envKeysMap?.clientId ?? (data.bridgerConfig.environment === 'test' ? 'BRIDGER_TEST_CLIENT_ID' : 'BRIDGER_CLIENT_ID')}
                </div>
                <div className="mt-0.5 font-mono font-semibold text-slate-900 dark:text-slate-100">
                  {data.bridgerConfig.clientId || 'Not Set'}
                </div>
              </div>
              <div>
                <div className="text-slate-500">
                  {data.bridgerConfig.envKeysMap?.userId ?? (data.bridgerConfig.environment === 'test' ? 'BRIDGER_TEST_USER_ID' : 'BRIDGER_USER_ID')}
                </div>
                <div className={`mt-0.5 font-mono font-semibold ${data.bridgerConfig.hasUserId ? 'text-slate-900 dark:text-slate-100' : 'text-amber-600'}`}>
                  {data.bridgerConfig.username || 'Not Set'}
                  {data.bridgerConfig.usingLegacyUsernameFallback ? ' (fallback)' : ''}
                </div>
              </div>
              <div>
                <div className="text-slate-500">
                  {data.bridgerConfig.envKeysMap?.password ?? (data.bridgerConfig.environment === 'test' ? 'BRIDGER_TEST_PASSWORD_B64' : 'BRIDGER_PASSWORD_B64_V2')}
                </div>
                <div className={`mt-0.5 font-mono font-semibold ${data.bridgerConfig.hasCredentials ? 'text-emerald-600 dark:text-emerald-400' : 'text-amber-600'}`}>
                  {data.bridgerConfig.hasCredentials ? 'Configured (Base64)' : 'Not Set'}
                </div>
              </div>
              <div>
                <div className="text-slate-500">
                  {data.bridgerConfig.envKeysMap?.searchName ?? (data.bridgerConfig.environment === 'test' ? 'BRIDGER_TEST_SEARCH_NAME' : 'BRIDGER_SEARCH_NAME_V2')}
                </div>
                <div className={`mt-0.5 font-mono font-semibold truncate ${data.bridgerConfig.hasSearchName ? 'text-emerald-700 dark:text-emerald-400' : 'text-amber-600'}`}>
                  {data.bridgerConfig.searchName || 'Not Set (Needed for Search)'}
                </div>
              </div>
            </div>
            {data.bridgerConfig.urlValidationError && (
              <div className="text-[11px] text-red-600 dark:text-red-400">
                {data.bridgerConfig.urlValidationError}
              </div>
            )}
            {!data.bridgerConfig.hasCredentials && (
              <div className="text-[11px] font-mono text-amber-700 dark:text-amber-400">
                {data.bridgerConfig.missingRequirements?.length
                  ? `Missing: ${data.bridgerConfig.missingRequirements.join(', ')}`
                  : ''}
                {data.bridgerConfig.detectedKeys?.length
                  ? ` · Keys on server: ${data.bridgerConfig.detectedKeys.join(', ')}`
                  : ' · No BRIDGER_* keys detected on server'}
              </div>
            )}

            {bridgerProbe && (
              <div
                className={`p-3 rounded border text-xs space-y-1 ${
                  bridgerProbe.connected
                    ? 'bg-emerald-50/70 dark:bg-emerald-950/20 border-emerald-200 dark:border-emerald-900 text-emerald-800 dark:text-emerald-300'
                    : 'bg-amber-50/70 dark:bg-amber-950/20 border-amber-200 dark:border-amber-900 text-amber-800 dark:text-amber-300'
                }`}
              >
                <div className="font-medium">
                  {bridgerProbe.service} · {bridgerProbe.protocol} / API {bridgerProbe.apiVersion} · Authentication:{' '}
                  <strong>{bridgerProbe.authentication}</strong>
                  {bridgerProbe.connected && bridgerProbe.passwordExpiresInDays !== undefined
                    ? ` · Password expires in ${bridgerProbe.passwordExpiresInDays} day(s)`
                    : ''}
                </div>
                {bridgerProbe.error && <div>{bridgerProbe.error}</div>}
                {bridgerProbe.diagnostics && (
                  <div className="pt-1.5 mt-1 border-t border-amber-200/70 dark:border-amber-900/70 text-[11px] font-mono space-y-0.5 opacity-90">
                    <div>
                      Lengths (no values exposed): ClientID={bridgerProbe.diagnostics.clientIdLength} · UserID={bridgerProbe.diagnostics.userIdLength} ({bridgerProbe.diagnostics.userSource}) · Password={bridgerProbe.diagnostics.passwordLength} (raw={bridgerProbe.diagnostics.passwordRawLength}{bridgerProbe.diagnostics.passwordSource ? `, ${bridgerProbe.diagnostics.passwordSource}` : ''})
                    </div>
                    <div>
                      Flags: xmlEntity={String(bridgerProbe.diagnostics.hasXmlEntitySequence)} · xmlSpecialChar={String(bridgerProbe.diagnostics.hasRawXmlSpecialChar)} · wrappedQuotes={String(bridgerProbe.diagnostics.wasWrappedInQuotes)} · edgeWhitespace={String(bridgerProbe.diagnostics.hasLeadingOrTrailingWhitespace)}
                    </div>
                    <div>
                      Keys: {bridgerProbe.diagnostics.envKeys.join(', ')}
                    </div>
                  </div>
                )}
                <div className="text-[11px] font-mono opacity-80">
                  Checked: {formatGstDateTime(bridgerProbe.checkedAtUtc)}
                  {bridgerProbe.errorCode ? ` · Code: ${bridgerProbe.errorCode}` : ''}
                </div>
              </div>
            )}

            {bridgerFiles && (
              <div className="p-3 rounded border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950 text-xs space-y-1.5">
                <div className="font-medium text-slate-800 dark:text-slate-200">
                  ISearch/GetDataFileList: {bridgerFiles.ok ? `${bridgerFiles.files.length} active watchlist file(s)` : 'Failed'}
                </div>
                {bridgerFiles.error && <div className="text-red-600 dark:text-red-400">{bridgerFiles.error}</div>}
                {bridgerFiles.ok && bridgerFiles.files.length > 0 && (
                  <div className="max-h-40 overflow-y-auto divide-y divide-slate-200 dark:divide-slate-800">
                    {bridgerFiles.files.map((f) => (
                      <div key={f.id || f.name} className="py-1 flex items-center justify-between gap-2 text-[11px]">
                        <span className="font-medium text-slate-800 dark:text-slate-200">
                          {f.name} {f.custom ? '(Custom)' : ''}
                        </span>
                        <span className="font-mono text-slate-500">
                          {f.type}
                          {f.publishedDate ? ` · ${f.publishedDate.slice(0, 10)}` : ''}
                        </span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}

            {/* Live Bridger SOAP 12.1 Screening Test Runner */}
            <div className="pt-3 border-t border-slate-200 dark:border-slate-800 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                <div>
                  <span className="font-medium text-slate-700 dark:text-slate-300">
                    Live Bridger Insight XG 12.1 Screening (ISearch/Search)
                  </span>
                  <div className="text-[11px] text-slate-500 dark:text-slate-400">
                    Runs live SOAP 1.1 screening using <code>{data.bridgerConfig.searchName || 'List Screening'}</code>. Potential matches are never auto-cleared and require Compliance review.
                  </div>
                </div>
                <label className="flex items-center gap-1.5 text-[11px] text-slate-600 dark:text-slate-400">
                  <input
                    type="checkbox"
                    checked={liveWriteDb}
                    onChange={(e) => setLiveWriteDb(e.target.checked)}
                    className="rounded border-slate-300"
                  />
                  Write results to Bridger DB (off by default)
                </label>
              </div>
              <div className="flex flex-wrap gap-2">
                <select
                  value={liveEntityType}
                  onChange={(e) => setLiveEntityType(e.target.value as 'Individual' | 'Business')}
                  className="px-2.5 py-1.5 text-xs bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded"
                >
                  <option value="Individual">Individual</option>
                  <option value="Business">Business / Company</option>
                </select>
                <input
                  type="text"
                  value={liveEntityName}
                  onChange={(e) => setLiveEntityName(e.target.value)}
                  placeholder="Enter approved test entity name for live SOAP 12.1 screening..."
                  className="flex-1 min-w-[220px] px-3 py-1.5 text-xs bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded"
                />
                <input
                  type="text"
                  value={liveSearchNameOverride}
                  onChange={(e) => setLiveSearchNameOverride(e.target.value)}
                  placeholder={`Profile (${data.bridgerConfig.searchName || 'override'})`}
                  title="Optional predefined search profile name to test without changing Secrets"
                  className="w-40 px-2.5 py-1.5 text-xs bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded font-mono"
                />
                <button
                  type="button"
                  onClick={runBridgerLiveScreen}
                  disabled={liveScreenBusy || !liveEntityName.trim() || (!data.bridgerConfig.hasSearchName && !liveSearchNameOverride.trim())}
                  className="px-3.5 py-1.5 text-xs font-medium bg-emerald-700 hover:bg-emerald-800 text-white rounded flex items-center gap-1.5 disabled:opacity-50"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${liveScreenBusy ? 'animate-spin' : ''}`} />
                  <span>{liveScreenBusy ? 'Screening Live...' : 'Run Live Screen'}</span>
                </button>
              </div>
              {!data.bridgerConfig.hasSearchName && (
                <div className="text-[11px] text-amber-700 dark:text-amber-400">
                  Set <code>{data.bridgerConfig.envKeysMap?.searchName ?? (data.bridgerConfig.environment === 'test' ? 'BRIDGER_TEST_SEARCH_NAME' : 'BRIDGER_SEARCH_NAME_V2')}</code> in AI Studio Secrets to enable live <code>ISearch/Search</code> screening.
                  {data.bridgerConfig.detectedKeys && data.bridgerConfig.detectedKeys.length > 0 && (
                    <span className="ml-1 opacity-85">
                      (Detected server keys: <code className="font-mono">{data.bridgerConfig.detectedKeys.join(', ')}</code>)
                    </span>
                  )}
                </div>
              )}
              {liveScreenResult && (() => {
                const liveHits: ReviewableScreeningHit[] = liveScreenResult.matches.map((m, idx) => ({
                  id: m.resultId ? `${m.resultId}-${idx}` : `live-${idx}-${m.matchedName}`,
                  subjectName: m.subjectName || liveEntityName.trim(),
                  matchedName: m.matchedName,
                  listSource: m.listSource,
                  listName: m.listName,
                  score: m.matchScore,
                  evidenceSummary: m.evidenceSummary,
                  suggestedDisposition: m.suggestedDisposition,
                  disposition: m.disposition ?? 'unresolved',
                  details: {
                    resultId: m.resultId,
                    runId: m.runId,
                    recordId: m.recordId,
                    entityUniqueId: m.entityUniqueId,
                    listName: m.listName,
                    listPublishedDate: m.listPublishedDate,
                    entityType: m.entityType,
                    bestNameScore: m.bestNameScore,
                    autoFalsePositive: m.autoFalsePositive,
                    categories: m.categories,
                    reasonListed: m.reasonListed,
                    country: m.country,
                    identifiers: m.identifiers,
                    aliases: m.aliases,
                    addresses: m.addresses,
                    datesOfBirth: m.datesOfBirth,
                    sanctionsPrograms: m.sanctionsPrograms,
                    pepPositions: m.pepPositions,
                    adverseMediaItems: m.adverseMediaItems,
                    enforcementItems: m.enforcementItems,
                    comments: m.comments,
                    additionalFields: m.additionalFields,
                    dossier: m.dossier,
                  },
                }));
                const liveMeta: ScreeningHitsReviewMeta = {
                  title: 'Live Bridger Insight XG 12.1 Screening Hits',
                  subtitle: `Subject: ${liveEntityName.trim()} (${liveEntityType})`,
                  correlationId: liveScreenResult.correlationId,
                  environment: data.bridgerConfig.environment,
                  searchName: liveScreenResult.searchNameUsed,
                  recordsProcessed: liveScreenResult.recordsProcessed,
                  writeResultsToDatabase: liveScreenResult.writeResultsToDatabase,
                  auditStoredRef: liveScreenResult.auditStoredRef,
                };
                return (
                  <div className="p-3 bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded text-xs space-y-2">
                    <div className="font-mono text-slate-600 dark:text-slate-300">
                      {liveScreenResult.ok ? 'OK' : 'FAILED'} · Ref: {liveScreenResult.correlationId} · Records: {liveScreenResult.recordsProcessed} · Matches: {liveScreenResult.matches.length} · WriteDB: {String(liveScreenResult.writeResultsToDatabase)}
                    </div>
                    {liveScreenResult.error && (
                      <div className="space-y-1">
                        <div className="text-red-700 dark:text-red-400">{liveScreenResult.error}</div>
                        {/search configuration .* was not found/i.test(liveScreenResult.error) && (
                          <div className="text-[11px] text-amber-700 dark:text-amber-400">
                            Check the exact predefined search name configured in your {data.bridgerConfig.environment === 'test' ? 'Staging / Test' : 'Production'} Bridger portal (case-sensitive), test it in the <strong>Profile</strong> box above, then save it as{' '}
                            <code className="font-mono">
                              {data.bridgerConfig.envKeysMap?.searchName ?? (data.bridgerConfig.environment === 'test' ? 'BRIDGER_TEST_SEARCH_NAME' : 'BRIDGER_SEARCH_NAME_V2')}
                            </code>.
                          </div>
                        )}
                      </div>
                    )}
                    {liveScreenResult.ok && (
                      <ScreeningHitsList
                        hits={liveHits}
                        emptyMessage="No watchlist matches returned by Bridger Insight XG 12.1."
                        onOpenOverlay={(focusHitId) =>
                          setHitsOverlay({ hits: liveHits, meta: liveMeta, initialExpandedHitId: focusHitId })
                        }
                        onLookupRelatedEntity={lookupRelatedBridgerEntity}
                      />
                    )}
                    {liveScreenResult.auditStoredRef && (
                      <div className="text-[11px] text-slate-500">
                        Encrypted audit XML stored: <span className="font-mono">{liveScreenResult.auditStoredRef}</span>
                      </div>
                    )}
                  </div>
                );
              })()}
            </div>

            {/* Safe Local / Synthetic Screening Test Runner */}
            <div className="pt-3 border-t border-slate-200 dark:border-slate-800 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                <div>
                  <span className="font-medium text-slate-700 dark:text-slate-300">
                    Local / Synthetic Screening Test ({data.bridgerConfig.clientId})
                  </span>
                  <div className="text-[11px] text-slate-500 dark:text-slate-400">
                    Tests local synced UN/UAE/OFAC lists + synthetic keyword matcher without calling live Bridger PROD.
                  </div>
                </div>
                <div className="flex flex-wrap gap-2">
                  {[
                    ['Ziad Al Barakat', 'UAE Sanctions Test Hit'],
                    ['Mohammed Bin Rashid Al Falasi', 'PEP Test Hit'],
                    ['Gulf Horizon Logistics PJSC', 'Clear Entity'],
                  ].map(([name, label]) => (
                    <button
                      key={name}
                      type="button"
                      onClick={() => setTestSubject(name)}
                      className="px-2 py-1 text-[11px] border border-slate-200 dark:border-slate-700 rounded hover:bg-slate-50 dark:hover:bg-slate-800"
                    >
                      {label}
                    </button>
                  ))}
                </div>
              </div>
              <div className="flex gap-2">
                <input
                  type="text"
                  value={testSubject}
                  onChange={(e) => setTestSubject(e.target.value)}
                  placeholder="Enter English or Arabic party name to screen..."
                  className="flex-1 px-3 py-1.5 text-xs bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded"
                />
                <button
                  type="button"
                  onClick={runBridgerTestScreen}
                  disabled={testBusy || !testSubject.trim()}
                  className="px-3.5 py-1.5 text-xs font-medium bg-[#1E3A5F] text-white rounded flex items-center gap-1.5 disabled:opacity-50"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${testBusy ? 'animate-spin' : ''}`} />
                  <span>{testBusy ? 'Screening...' : 'Execute Test Screen'}</span>
                </button>
              </div>
              {testError && (
                <div className="p-2.5 bg-red-50 dark:bg-red-950/30 border border-red-200 dark:border-red-900 rounded text-xs text-red-700 dark:text-red-300">
                  {testError}
                </div>
              )}
              {testResult && (() => {
                const testHits: ReviewableScreeningHit[] = testResult.matches.map((m, idx) => ({
                  id: m.id || `test-${idx}-${m.matchedName}`,
                  subjectName: m.subjectName || testSubject.trim(),
                  matchedName: m.matchedName,
                  listSource: m.listSource,
                  score: m.confidence,
                  evidenceSummary: m.evidenceSummary,
                  aiRelevanceSummary: m.aiRelevanceSummary,
                  suggestedDisposition: m.suggestedDisposition,
                  disposition: 'unresolved',
                  details: m.details,
                }));
                const testMeta: ScreeningHitsReviewMeta = {
                  title: 'Local / Synthetic Screening Test Hits',
                  subtitle: `Subject: ${testSubject.trim()}`,
                  correlationId: testResult.correlationId,
                  environment: testResult.environment,
                  listsChecked: testResult.listsChecked,
                };
                return (
                  <div className="p-3 bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded text-xs space-y-2">
                    <div className="font-mono text-slate-600 dark:text-slate-300">
                      Env: {testResult.environment.toUpperCase()}
                      {testResult.screeningMode ? ` · Mode: ${testResult.screeningMode.replace(/_/g, ' ')}` : ''}
                      {' · '}Correlation: {testResult.correlationId} · {testResult.matches.length} match(es)
                    </div>
                    {testResult.listsChecked && testResult.listsChecked.length > 0 && (
                      <div className="text-[11px] text-slate-500 dark:text-slate-400">
                        Lists checked: {testResult.listsChecked.join(', ')}
                      </div>
                    )}
                    {testResult.warnings && testResult.warnings.length > 0 && (
                      <div className="text-[11px] text-amber-700 dark:text-amber-400">
                        {testResult.warnings.join(' · ')}
                      </div>
                    )}
                    <ScreeningHitsList
                      hits={testHits}
                      emptyMessage="Clear - No matches above threshold across checked lists."
                      onOpenOverlay={(focusHitId) =>
                        setHitsOverlay({ hits: testHits, meta: testMeta, initialExpandedHitId: focusHitId })
                      }
                    />
                  </div>
                );
              })()}
              <ScreeningHitsReviewModal
                open={Boolean(hitsOverlay)}
                onClose={() => setHitsOverlay(null)}
                hits={hitsOverlay?.hits ?? []}
                meta={hitsOverlay?.meta ?? {}}
                initialExpandedHitId={hitsOverlay?.initialExpandedHitId}
                onLookupRelatedEntity={lookupRelatedBridgerEntity}
              />
            </div>
          </div>

          <BridgerControlsPanel
            data={data}
            onRefresh={onRefresh}
            canManage={userHasRole(data.activeUser, 'it_admin') || userHasRole(data.activeUser, 'compliance_mlro') || userHasRole(data.activeUser, 'general_counsel')}
          />

          <SanctionsListsPanel
            activeUserId={data.activeUser.id}
            activeUserRole={data.activeUser.role}
            onSettingsUpdated={onRefresh}
          />

          {data.iManageConfig && (
            <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-5 space-y-4">
              <div className="flex flex-wrap items-start justify-between gap-4">
                <div className="space-y-1">
                  <div className="flex items-center gap-2">
                    <ShieldCheck className="w-4 h-4 text-[#1E3A5F]" />
                    <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                      iManage Cloud (Work REST API v2) &amp; Ethical Wall Connector
                    </h3>
                  </div>
                  <p className="text-xs text-slate-500">
                    Connects via OAuth 2.0 (<span className="font-mono">password</span> service account or <span className="font-mono">client_credentials</span>) for wall-first workspace creation and read-back security verification at G7. All secrets stay server-side in AI Studio Secrets - never in the browser.
                  </p>
                </div>
                <button
                  type="button"
                  disabled={iManageProbeBusy || data.iManageConfig.mode === 'deactivated'}
                  onClick={probeIManageCloud}
                  className="px-3 py-1.5 text-xs font-medium bg-[#1E3A5F] text-white rounded flex items-center gap-1.5 whitespace-nowrap disabled:opacity-50"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${iManageProbeBusy ? 'animate-spin' : ''}`} />
                  <span>{data.iManageConfig.mode === 'deactivated' ? 'Deactivated' : 'Test Connection'}</span>
                </button>
              </div>

              <div className="grid grid-cols-2 md:grid-cols-4 gap-4 pt-3 border-t border-slate-200 dark:border-slate-800 text-xs">
                <div>
                  <div className="text-slate-500">Active Mode</div>
                  <div className={`mt-0.5 font-mono font-semibold ${
                    data.iManageConfig.mode === 'ready_for_live_api'
                      ? 'text-emerald-700 dark:text-emerald-400'
                      : data.iManageConfig.mode === 'invalid_url'
                        ? 'text-red-600'
                        : data.iManageConfig.mode === 'deactivated'
                          ? 'text-slate-500 dark:text-slate-400'
                          : 'text-amber-700 dark:text-amber-400'
                  }`}>
                    {data.iManageConfig.mode === 'ready_for_live_api'
                      ? 'LIVE API READY'
                      : data.iManageConfig.mode === 'invalid_url'
                        ? 'INVALID URL'
                        : data.iManageConfig.mode === 'deactivated'
                          ? 'DEACTIVATED (DEFERRED)'
                          : 'MOCKED SANDBOX'}
                  </div>
                </div>
                <div>
                  <div className="text-slate-500">Cloud Host</div>
                  <div className="mt-0.5 font-mono font-semibold text-slate-900 dark:text-slate-100 truncate">
                    {data.iManageConfig.baseHost ?? 'Not configured'}
                  </div>
                </div>
                <div>
                  <div className="text-slate-500">Customer / Library</div>
                  <div className="mt-0.5 font-mono text-slate-900 dark:text-slate-100 truncate">
                    {data.iManageConfig.customerId && data.iManageConfig.libraryId
                      ? `${data.iManageConfig.customerId} / ${data.iManageConfig.libraryId}`
                      : 'Not configured'}
                  </div>
                </div>
                <div>
                  <div className="text-slate-500">OAuth 2.0 Secrets</div>
                  <div className={`mt-0.5 font-mono ${data.iManageConfig.hasOAuthCredentials ? 'text-emerald-600' : 'text-amber-600'}`}>
                    {data.iManageConfig.hasOAuthCredentials
                      ? data.iManageConfig.grantMode === 'password'
                        ? 'Set · Service Acct'
                        : 'Set · Client Creds'
                      : 'Missing (Secrets)'}
                  </div>
                </div>
              </div>

              {data.iManageConfig.urlValidationError && (
                <div className="p-2.5 bg-red-50 dark:bg-red-950/30 border border-red-200 dark:border-red-900 rounded text-xs text-red-700 dark:text-red-300">
                  {data.iManageConfig.urlValidationError}
                </div>
              )}

              {data.iManageConfig.missingRequirements.length > 0 && (
                <div className="p-3 bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded text-xs space-y-1">
                  <div className="font-semibold text-slate-700 dark:text-slate-300">
                    Pending AI Studio Secrets for Live iManage Cloud:
                  </div>
                  {data.iManageConfig.missingRequirements.map((reqItem) => (
                    <div key={reqItem} className="font-mono text-[11px] text-slate-600 dark:text-slate-400">
                      • {reqItem}
                    </div>
                  ))}
                </div>
              )}

              {iManageProbe && (
                <div className={`p-3 rounded border text-xs space-y-1.5 ${
                  iManageProbe.ok
                    ? 'bg-emerald-50 dark:bg-emerald-950/30 border-emerald-200 dark:border-emerald-900 text-emerald-900 dark:text-emerald-200'
                    : 'bg-amber-50 dark:bg-amber-950/30 border-amber-200 dark:border-amber-900 text-amber-900 dark:text-amber-200'
                }`}>
                  <div className="font-mono">
                    Token: {iManageProbe.tokenOk ? 'OK' : 'Pending/Failed'} · Library: {iManageProbe.libraryOk ? `OK (${iManageProbe.libraryName ?? 'Verified'}, HTTP ${iManageProbe.libraryStatus})` : 'Not verified'}
                    {typeof iManageProbe.templateOk === 'boolean' ? ` · Template: ${iManageProbe.templateOk ? 'OK' : 'Not found'}` : ''} · Checked: {formatGstDateTime(iManageProbe.checkedAtUtc)}
                  </div>
                  {iManageProbe.error && (
                    <div className="break-words whitespace-pre-wrap font-mono text-[11px] leading-relaxed">
                      {iManageProbe.error}
                    </div>
                  )}
                </div>
              )}
            </div>
          )}

          {data.sharePointConfig && (
            <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-5 space-y-4">
              <div className="flex flex-wrap items-start justify-between gap-4">
                <div className="space-y-1">
                  <div className="flex items-center gap-2">
                    <ShieldCheck className="w-4 h-4 text-[#1E3A5F]" />
                    <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                      SharePoint Online (Microsoft Graph · Sites.Selected)
                    </h3>
                  </div>
                  <p className="text-xs text-slate-500">
                    Reuses the same Entra ID Graph app registration and secrets as Users &amp; Groups sync to provision matter folders and archive compliance packs at Gate G7. All credentials remain server-side in AI Studio Secrets.
                  </p>
                </div>
                <button
                  type="button"
                  disabled={spProbeBusy}
                  onClick={probeSharePointOnline}
                  className="px-3 py-1.5 text-xs font-medium bg-[#1E3A5F] text-white rounded flex items-center gap-1.5 whitespace-nowrap"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${spProbeBusy ? 'animate-spin' : ''}`} />
                  <span>Test Connection</span>
                </button>
              </div>

              <div className="grid grid-cols-2 md:grid-cols-4 gap-4 pt-3 border-t border-slate-200 dark:border-slate-800 text-xs">
                <div>
                  <div className="text-slate-500">Active Mode</div>
                  <div className={`mt-0.5 font-mono font-semibold ${
                    data.sharePointConfig.configured
                      ? 'text-emerald-700 dark:text-emerald-400'
                      : 'text-amber-700 dark:text-amber-400'
                  }`}>
                    {data.sharePointConfig.configured ? 'GRAPH READY' : 'PENDING CONFIG'}
                  </div>
                </div>
                <div>
                  <div className="text-slate-500">SharePoint Host</div>
                  <div className="mt-0.5 font-mono font-semibold text-slate-900 dark:text-slate-100 truncate">
                    {data.sharePointConfig.siteHost ?? (data.sharePointConfig.siteIdConfigured ? 'Site ID set' : 'Not configured')}
                  </div>
                </div>
                <div>
                  <div className="text-slate-500">Site Path / Library</div>
                  <div className="mt-0.5 font-mono text-slate-900 dark:text-slate-100 truncate">
                    {data.sharePointConfig.sitePath ? `${data.sharePointConfig.sitePath} · ${data.sharePointConfig.libraryName}` : data.sharePointConfig.libraryName}
                  </div>
                </div>
                <div>
                  <div className="text-slate-500">Graph App Secrets</div>
                  <div className={`mt-0.5 font-mono ${data.sharePointConfig.hasGraphCredentials ? 'text-emerald-600' : 'text-amber-600'}`}>
                    {data.sharePointConfig.hasGraphCredentials ? 'Reusing Entra Sync' : 'Missing (Secrets)'}
                  </div>
                </div>
              </div>

              {data.sharePointConfig.missingRequirements.length > 0 && (
                <div className="p-3 bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded text-xs space-y-1">
                  <div className="font-semibold text-slate-700 dark:text-slate-300">
                    Pending Configuration for Live SharePoint Online:
                  </div>
                  {data.sharePointConfig.missingRequirements.map((reqItem) => (
                    <div key={reqItem} className="font-mono text-[11px] text-slate-600 dark:text-slate-400">
                      • {reqItem}
                    </div>
                  ))}
                </div>
              )}

              {spProbe && (
                <div className={`p-3 rounded border text-xs space-y-1.5 ${
                  spProbe.ok
                    ? 'bg-emerald-50 dark:bg-emerald-950/30 border-emerald-200 dark:border-emerald-900 text-emerald-900 dark:text-emerald-200'
                    : 'bg-amber-50 dark:bg-amber-950/30 border-amber-200 dark:border-amber-900 text-amber-900 dark:text-amber-200'
                }`}>
                  <div className="font-mono">
                    Token: {spProbe.tokenOk ? 'OK' : 'Failed'} · Site: {spProbe.siteOk ? `OK (${spProbe.siteName ?? 'Verified'})` : 'Not verified'} · Drive: {spProbe.driveOk ? `OK (${spProbe.driveName}, ${spProbe.rootItemCount ?? 0} root item(s))` : 'Not verified'} · Checked: {formatGstDateTime(spProbe.checkedAtUtc)}
                  </div>
                  <div className="font-mono text-[11px] opacity-90">
                    Token Roles: {spProbe.tokenRoles.length > 0 ? spProbe.tokenRoles.join(', ') : 'None'}
                  </div>
                  {spProbe.siteWebUrl && (
                    <div className="font-mono text-[11px] break-all">
                      Site URL: {spProbe.siteWebUrl}
                    </div>
                  )}
                  {spProbe.error && (
                    <div className="break-words whitespace-pre-wrap font-mono text-[11px] leading-relaxed">
                      {spProbe.error}
                    </div>
                  )}
                </div>
              )}
            </div>
          )}

          <NexlIntegrationTestCard activeUserId={data.activeUser.id} />

          <div className="bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-900 rounded-lg p-4 text-xs text-amber-900 dark:text-amber-300">
            <strong>Fail-Closed Outage Testing:</strong> Toggle vendor availability below to verify how Elite 3E, Bridger Insight XG, SharePoint, and iManage behave during outages (unavailable Bridger/3E places requests On Hold and never treats missing checks as clear).
          </div>

          <div className="grid grid-cols-2 lg:grid-cols-5 gap-3">
            {(
              [
                ['threeEAvailable', 'Elite 3E Cloud Stage'],
                ['bridgerAvailable', 'Bridger Insight XG'],
                ['iManageAvailable', 'iManage Work'],
                ['sharePointAvailable', 'SharePoint Graph'],
                ['entraIdAvailable', 'Entra ID SSO'],
              ] as Array<[keyof BootstrapPayload['vendorStatus'], string]>
            ).map(([key, label]) => {
              const iManageDeactivated = key === 'iManageAvailable' && data.iManageConfig?.mode === 'deactivated';
              const online = data.vendorStatus[key];
              return (
                <button
                  key={key}
                  type="button"
                  disabled={iManageDeactivated}
                  onClick={() => toggleVendor(key)}
                  className={`p-4 rounded-lg border text-left transition-colors ${
                    iManageDeactivated
                      ? 'bg-slate-50 dark:bg-slate-900/50 border-slate-200 dark:border-slate-800 opacity-80 cursor-not-allowed'
                      : online
                        ? 'bg-white dark:bg-slate-900 border-slate-200 dark:border-slate-800'
                        : 'bg-red-50 dark:bg-red-950/30 border-red-300 dark:border-red-900'
                  }`}
                >
                  <div className="text-xs font-medium text-slate-900 dark:text-slate-100">{label}</div>
                  <div className={`mt-1 text-xs font-mono ${
                    iManageDeactivated
                      ? 'text-slate-500 dark:text-slate-400'
                      : online
                        ? 'text-emerald-600'
                        : 'text-red-600 font-semibold'
                  }`}>
                    {iManageDeactivated
                      ? 'Deactivated (Non-Blocking)'
                      : online
                        ? 'Mock Online (Click to Fail)'
                        : 'Outage Active (Fail-Closed)'}
                  </div>
                </button>
              );
            })}
          </div>

          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-5 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-4">
              <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100 flex items-center gap-1.5">
                <Link2 className="w-4 h-4" />
                <span>Idempotent Integration Outbox & Reconciliation</span>
              </h3>
              <div className="text-xs font-mono text-slate-500">
                Open Matters: {data.reconciliation.openMattersCount} · 3E Synced: {data.reconciliation.reconciled3ECount} · iManage:{' '}
                {data.iManageConfig?.mode === 'deactivated'
                  ? 'Deactivated'
                  : `Synced ${data.reconciliation.reconciledIManageCount}`}{' '}
                · Held Jobs: {data.reconciliation.heldJobsCount}
              </div>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="border-b border-slate-200 dark:border-slate-800 text-slate-500">
                    <th className="py-2 pr-4">System</th>
                    <th className="py-2 pr-4">Logical Operation</th>
                    <th className="py-2 pr-4">Request</th>
                    <th className="py-2 pr-4">Correlation & Idempotency</th>
                    <th className="py-2 pr-4">Status</th>
                    <th className="py-2 pr-4">Timestamp (GST)</th>
                    <th className="py-2">Action</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                  {data.integrationJobs.map((job) => (
                    <tr key={job.id}>
                      <td className="py-2.5 pr-4 font-medium text-slate-900 dark:text-slate-100">{job.system}</td>
                      <td className="py-2.5 pr-4">
                        <div>{job.operation}</div>
                        {job.lastError && <div className="text-red-600">{job.lastError}</div>}
                      </td>
                      <td className="py-2.5 pr-4 font-mono">{job.requestRef ?? '-'}</td>
                      <td className="py-2.5 pr-4 font-mono text-[11px] text-slate-500">
                        {job.correlationId} · {job.idempotencyKey}
                      </td>
                      <td className="py-2.5 pr-4 font-mono">
                        <span className={job.status === 'completed' ? 'text-emerald-600' : 'text-red-600'}>
                          {job.status} (x{job.attempts})
                        </span>
                      </td>
                      <td className="py-2.5 pr-4 font-mono text-slate-500">{formatGstDateTime(job.createdAt)}</td>
                      <td className="py-2.5">
                        <button
                          type="button"
                          onClick={() => {
                            void apiRequest(`/api/integrations/jobs/${job.id}/retry`, data.activeUser.id, { method: 'POST' })
                              .then(() => onRefresh())
                              .catch(() => {});
                          }}
                          className="px-2 py-1 text-[11px] border border-slate-300 dark:border-slate-700 rounded hover:bg-slate-50 dark:hover:bg-slate-800"
                        >
                          Retry
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {subTab === 'elite3e' && (
        <Elite3EIntegrationManagement
          activeUserId={data.activeUser.id}
          activeUserRole={data.activeUser.role}
        />
      )}

      {subTab === '3e_inspector' && isItAdmin && (
        <Elite3ETableInspectorPanel activeUserId={data.activeUser.id} />
      )}

      {subTab === '3e_pilot' && isItAdmin && (
        <Elite3EPilotGovernancePanel activeUserId={data.activeUser.id} />
      )}
    </div>
  );
}
