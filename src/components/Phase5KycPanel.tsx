import {
  AlertTriangle,
  Check,
  CheckCircle2,
  Copy,
  ExternalLink,
  Eye,
  FileText,
  FolderOpen,
  Loader2,
  Lock,
  Mail,
  Pencil,
  Play,
  ShieldAlert,
  Trash2,
  Upload,
  XCircle,
} from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { apiRequest, BootstrapPayload, formatGstDateTime } from '../lib/api';
import { isReadOnlyAuditorOnly, userHasAnyRole, userHasRole } from '../lib/roles';
import {
  IntakeRequest,
  KycCddRecord,
  KycDocumentReview,
  ScreeningMatchDisposition,
} from '../types/domain';
import { KYC_DOC_TYPE_LABELS, KycDocumentPreviewModal } from './KycDocumentPreviewModal';
import {
  ReviewableScreeningHit,
  ScreeningHitsList,
  ScreeningHitsReviewModal,
} from './ScreeningHitsReview';
import { Elite3EClientIntelStrip } from './Elite3EClientIntelStrip';

interface Props {
  data: BootstrapPayload;
  request: IntakeRequest;
  primaryKyc: KycCddRecord;
  busy: boolean;
  runAction: (fn: () => Promise<unknown>, successMsg: string) => Promise<void>;
  onOpenPortal?: (token: string) => void;
}

export function Phase5KycPanel({ data, request, primaryKyc, busy, runAction, onOpenPortal }: Props) {
  const [amlRationale, setAmlRationale] = useState(primaryKyc.amlScopeRationale || '');
  const [inAmlScope, setInAmlScope] = useState(primaryKyc.inAmlScope);
  const [docExpiry, setDocExpiry] = useState(primaryKyc.documentExpiryDate || '');
  const [mlroReason, setMlroReason] = useState('');
  const [mlroTrigger, setMlroTrigger] = useState<'incomplete_cdd_referral' | 'suspicious_activity'>('incomplete_cdd_referral');
  const [hitsOverlayState, setHitsOverlayState] = useState<{ open: boolean; focusHitId?: string }>({ open: false });
  const [storedBusy, setStoredBusy] = useState(false);
  const [storedSubjects, setStoredSubjects] = useState<
    Array<{
      id: string;
      partyId: string;
      name: string;
      role: string;
      roleLabel: string;
      entityType: 'Individual' | 'Business';
      source: string;
      ownershipPct?: number;
      country?: string;
    }>
  >([]);
  const [selectedSubjectKey, setSelectedSubjectKey] = useState<string>('');
  const [customSubjectName, setCustomSubjectName] = useState<string>('');
  const [storedSubjectsError, setStoredSubjectsError] = useState<string | null>(null);
  const [storedRecentRuns, setStoredRecentRuns] = useState<
    Array<{
      id: string;
      environment: string;
      operation: string;
      recordsProcessed: number;
      matchCount: number;
      ok: boolean;
      errorCode?: string;
      createdAt: string;
    }>
  >([]);
  const [storedLookup, setStoredLookup] = useState<{
    queryName: string;
    selectedRoleLabel?: string;
    environment: string;
    totalNumRecords: number;
    alerts: Array<{
      resultId: string;
      runId?: string;
      alertState?: string;
      assignedTo?: string;
      lockedAlert: boolean;
      matchCount: number;
      scoreMin: number | null;
      scoreMax: number | null;
    }>;
    error?: string;
  } | null>(null);
  const [portalResult, setPortalResult] = useState<{
    token: string;
    expiresAt: string;
    clientEmail: string;
  } | null>(
    primaryKyc.externalPortalToken
      ? {
          token: primaryKyc.externalPortalToken,
          expiresAt: primaryKyc.externalPortalExpiresAt || '',
          clientEmail: primaryKyc.externalPortalClientEmail || '',
        }
      : null
  );
  const [showPortalPrompt, setShowPortalPrompt] = useState(false);
  const [portalEmailInput, setPortalEmailInput] = useState(primaryKyc.externalPortalClientEmail || '');
  const [portalEmailError, setPortalEmailError] = useState<string | null>(null);
  const [editingPortalEmail, setEditingPortalEmail] = useState(false);
  const [portalEmailDraft, setPortalEmailDraft] = useState(primaryKyc.externalPortalClientEmail || '');
  const [savingPortalEmail, setSavingPortalEmail] = useState(false);
  const [dispReason, setDispReason] = useState('');
  const [documents, setDocuments] = useState<KycDocumentReview[]>([]);
  const [docsLoading, setDocsLoading] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [docError, setDocError] = useState<string | null>(null);
  const [confirmDeleteDocId, setConfirmDeleteDocId] = useState<string | null>(null);
  const [deletingDocId, setDeletingDocId] = useState<string | null>(null);
  const [canReviewDocs, setCanReviewDocs] = useState(false);
  const [previewDoc, setPreviewDoc] = useState<KycDocumentReview | null>(null);
  const [copiedPortalLink, setCopiedPortalLink] = useState(false);
  const [screeningModeChoice, setScreeningModeChoice] = useState<'rule_default' | 'hybrid' | 'bridger_only' | 'local_lists_only'>(
    () => primaryKyc.lastScreeningMode ?? 'rule_default'
  );
  const isScreeningLocked = Boolean(primaryKyc.screeningCompletedAndLocked);
  const unresolvedScreeningHitsCount = primaryKyc.screeningMatches.filter((m) => m.disposition === 'unresolved').length;
  const isMlro = userHasRole(data.activeUser, 'compliance_mlro') || Boolean(data.mlroStoreAllowed);
  const canRunBridgerScreening =
    userHasAnyRole(data.activeUser, ['kyc_analyst', 'compliance_mlro', 'general_counsel']) || isMlro;
  const canDeleteDocs = !isReadOnlyAuditorOnly(data.activeUser);

  const loadDocuments = useCallback(async () => {
    setDocsLoading(true);
    try {
      const res = await apiRequest<{ canReview: boolean; documents: KycDocumentReview[] }>(
        `/api/requests/${request.id}/kyc/documents`,
        data.activeUser.id
      );
      setCanReviewDocs(Boolean(res.canReview));
      setDocuments(res.documents ?? []);
      setDocError(null);
    } catch (err) {
      setDocError((err as Error).message || 'Could not load uploaded KYC documents.');
    } finally {
      setDocsLoading(false);
    }
  }, [request.id, data.activeUser.id]);

  useEffect(() => {
    void loadDocuments();
  }, [loadDocuments, primaryKyc.sofUploadedFiles?.length]);

  useEffect(() => {
    let active = true;
    setStoredSubjectsError(null);
    apiRequest<{
      subjects: typeof storedSubjects;
      recentAppRuns: typeof storedRecentRuns;
    }>(`/api/requests/${request.id}/kyc/bridger-subjects`, data.activeUser.id)
      .then((res) => {
        if (!active) return;
        const list = res.subjects ?? [];
        setStoredSubjects(list);
        setStoredRecentRuns(res.recentAppRuns ?? []);
        setSelectedSubjectKey((prev) =>
          prev === '__custom__' || list.some((s) => s.id === prev) ? prev : list[0]?.id ?? ''
        );
      })
      .catch((err: Error) => {
        if (!active) return;
        setStoredSubjectsError(err.message || 'Could not load screening subjects.');
      });
    return () => {
      active = false;
    };
  }, [request.id, data.activeUser.id, request.parties.length]);

  useEffect(() => {
    setStoredLookup(null);
    setCustomSubjectName('');
    setStoredSubjectsError(null);
    setSelectedSubjectKey('');
    setAmlRationale(primaryKyc.amlScopeRationale || '');
    setInAmlScope(primaryKyc.inAmlScope);
    setMlroReason('');
    setDispReason('');
    setHitsOverlayState({ open: false });
    setShowPortalPrompt(false);
    setEditingPortalEmail(false);
    setPortalEmailError(null);
    const email = primaryKyc.externalPortalClientEmail || '';
    setPortalEmailInput(email);
    setPortalEmailDraft(email);
    setPortalResult(
      primaryKyc.externalPortalToken
        ? {
            token: primaryKyc.externalPortalToken,
            expiresAt: primaryKyc.externalPortalExpiresAt || '',
            clientEmail: email,
          }
        : null
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [request.id]);

  useEffect(() => {
    setDocExpiry(primaryKyc.documentExpiryDate || '');
  }, [primaryKyc.documentExpiryDate]);

  useEffect(() => {
    setScreeningModeChoice(primaryKyc.lastScreeningMode ?? 'rule_default');
  }, [request.id, primaryKyc.lastScreeningMode]);

  useEffect(() => {
    const email = primaryKyc.externalPortalClientEmail || '';
    setPortalEmailInput((prev) => prev || email);
    setPortalEmailDraft(email);
    if (primaryKyc.externalPortalToken) {
      setPortalResult({
        token: primaryKyc.externalPortalToken,
        expiresAt: primaryKyc.externalPortalExpiresAt || '',
        clientEmail: email,
      });
    }
  }, [primaryKyc.externalPortalToken, primaryKyc.externalPortalExpiresAt, primaryKyc.externalPortalClientEmail]);

  async function handleCopyPortalLink() {
    if (!portalResult) return;
    const shareUrl = `${window.location.origin}/?portal=${encodeURIComponent(portalResult.token)}`;
    try {
      await navigator.clipboard.writeText(shareUrl);
      setCopiedPortalLink(true);
      window.setTimeout(() => setCopiedPortalLink(false), 2500);
    } catch {
      setCopiedPortalLink(false);
    }
  }

  async function handleSofFileUpload(file: File) {
    setDocError(null);
    if (file.size === 0) {
      setDocError(`"${file.name}" is empty (0 bytes).`);
      return;
    }
    if (file.size > 8 * 1024 * 1024) {
      setDocError(`"${file.name}" is ${(file.size / (1024 * 1024)).toFixed(1)} MB. Maximum upload size is 8 MB.`);
      return;
    }
    setUploading(true);
    try {
      const buf = await file.arrayBuffer();
      const bytes = new Uint8Array(buf);
      const chunks: string[] = [];
      const CHUNK_SIZE = 0x8000;
      for (let i = 0; i < bytes.length; i += CHUNK_SIZE) {
        chunks.push(String.fromCharCode(...bytes.subarray(i, i + CHUNK_SIZE)));
      }
      const contentBase64 = btoa(chunks.join(''));
      const res = await apiRequest<{
        ok: boolean;
        document?: KycDocumentReview;
        extractionSummary?: string;
      }>(`/api/requests/${request.id}/kyc/sof-upload`, data.activeUser.id, {
        method: 'POST',
        body: JSON.stringify({ fileName: file.name, contentBase64 }),
      });
      if (res.document) {
        setDocuments((prev) => [res.document!, ...prev.filter((d) => d.id !== res.document!.id)]);
        setPreviewDoc(res.document);
      }
      void loadDocuments();
    } catch (err) {
      setDocError((err as Error).message || `Failed to upload "${file.name}".`);
    } finally {
      setUploading(false);
    }
  }

  async function handleGeneratePortalLink() {
    const trimmed = portalEmailInput.trim();
    if (!trimmed || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(trimmed)) {
      setPortalEmailError('Please enter a valid client email address before generating the link.');
      return;
    }
    setPortalEmailError(null);
    await runAction(async () => {
      const res = await apiRequest<{ token: string; expiresAt: string; clientEmail?: string }>(
        `/api/requests/${request.id}/kyc/portal-link`,
        data.activeUser.id,
        {
          method: 'POST',
          body: JSON.stringify({ clientEmail: trimmed }),
        }
      );
      const savedEmail = res.clientEmail || trimmed;
      setPortalResult({ token: res.token, expiresAt: res.expiresAt, clientEmail: savedEmail });
      setPortalEmailDraft(savedEmail);
      setShowPortalPrompt(false);
      setEditingPortalEmail(false);
    }, 'Secure expiring Client Portal link generated.');
  }

  async function handleSavePortalEmail() {
    const trimmed = portalEmailDraft.trim();
    if (!trimmed || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(trimmed)) {
      setPortalEmailError('Please enter a valid client email address.');
      return;
    }
    setPortalEmailError(null);
    setSavingPortalEmail(true);
    try {
      const res = await apiRequest<{ ok: boolean; clientEmail: string }>(
        `/api/requests/${request.id}/kyc/portal-email`,
        data.activeUser.id,
        {
          method: 'POST',
          body: JSON.stringify({ clientEmail: trimmed }),
        }
      );
      setPortalResult((prev) => (prev ? { ...prev, clientEmail: res.clientEmail } : prev));
      setPortalEmailInput(res.clientEmail);
      setEditingPortalEmail(false);
    } catch (err) {
      setPortalEmailError((err as Error).message || 'Could not update client email.');
    } finally {
      setSavingPortalEmail(false);
    }
  }

  async function handleDeleteDocument(docId: string) {
    setDocError(null);
    setDeletingDocId(docId);
    try {
      await apiRequest(`/api/requests/${request.id}/kyc/documents/${docId}`, data.activeUser.id, {
        method: 'DELETE',
      });
      setDocuments((prev) => prev.filter((d) => d.id !== docId));
      setConfirmDeleteDocId(null);
      if (previewDoc?.id === docId) {
        setPreviewDoc(null);
      }
      void loadDocuments();
    } catch (err) {
      setDocError((err as Error).message || 'Failed to delete document.');
      setConfirmDeleteDocId(null);
    } finally {
      setDeletingDocId(null);
    }
  }

  return (
    <div className="space-y-5">
      {/* Neutral Tipping-Off Safeguard Banner for non-MLRO users */}
      {primaryKyc.tippingOffNeutralStatus && !isMlro && (
        <div className="p-4 rounded-lg border border-amber-300 dark:border-amber-800 bg-amber-50 dark:bg-amber-950/30 text-amber-900 dark:text-amber-200 text-xs flex items-center gap-2">
          <Lock className="w-4 h-4 shrink-0" />
          <span>
            Status: <strong>Under Compliance Review</strong>. Onboarding cannot progress until Compliance completes its review.
          </span>
        </div>
      )}

      {/* AML Scope, CDD & Unified Client Portal */}
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div>
            <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
              AML Scope (Decree-Law 10/2025 & Cabinet Res. 134/2025), CDD & Client Portal
            </h2>
            <p className="mt-0.5 text-xs text-slate-500">
              Sanctions screening runs on every client regardless of AML scope.
            </p>
          </div>
          {request.threeEClientNumber && (
            <div className="w-full pt-1">
              <Elite3EClientIntelStrip
                activeUserId={data.activeUser.id}
                clientNumber={request.threeEClientNumber}
                compact
              />
            </div>
          )}
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={busy}
              onClick={() => {
                setPortalEmailInput(portalResult?.clientEmail || primaryKyc.externalPortalClientEmail || '');
                setPortalEmailError(null);
                setShowPortalPrompt((v) => !v);
              }}
              className="px-3 py-1.5 text-xs font-medium border border-slate-300 dark:border-slate-700 rounded-md flex items-center gap-1.5"
            >
              <ExternalLink className="w-3.5 h-3.5" />
              <span>{portalResult ? 'Regenerate Client Link' : 'Generate Client Portal Link'}</span>
            </button>
            {canRunBridgerScreening && (
              <select
                value={primaryKyc.lastScreeningMode && isScreeningLocked ? primaryKyc.lastScreeningMode : screeningModeChoice}
                disabled={busy || isScreeningLocked}
                onChange={(e) => setScreeningModeChoice(e.target.value as typeof screeningModeChoice)}
                aria-label="Select screening rule mode"
                className="px-2.5 py-1.5 text-xs border border-slate-300 dark:border-slate-700 rounded-md bg-white dark:bg-slate-950 text-slate-800 dark:text-slate-100 disabled:opacity-65 disabled:cursor-not-allowed"
              >
                <option value="rule_default">
                  Rule Default ({(data.complianceSettings?.screeningMode ?? 'hybrid').replace(/_/g, ' ')})
                </option>
                <option value="hybrid">
                  {data.complianceSettings?.includeOfacInLocal === false
                    ? 'Hybrid (UN/UAE + Bridger)'
                    : 'Hybrid (UN/UAE/OFAC + Bridger)'}
                </option>
                <option value="bridger_only">Bridger Only (Original)</option>
                <option value="local_lists_only">
                  {data.complianceSettings?.includeOfacInLocal === false
                    ? 'Local Lists Only (UN + UAE)'
                    : 'Local Lists Only (UN + UAE + OFAC)'}
                </option>
              </select>
            )}
            <button
              type="button"
              disabled={busy || !canRunBridgerScreening || isScreeningLocked}
              title={
                isScreeningLocked
                  ? 'Screening completed and locked by the Compliance team.'
                  : canRunBridgerScreening
                    ? 'Run sanctions & PEP screening'
                    : 'Only KYC Analyst, Compliance/MLRO, or General Counsel may run Bridger screening.'
              }
              onClick={() => {
                if (!canRunBridgerScreening || isScreeningLocked) return;
                const payload: Record<string, unknown> = { includeAdverseMedia: true };
                if (screeningModeChoice !== 'rule_default') {
                  payload.screeningMode = screeningModeChoice;
                }
                const effectiveLabel =
                  screeningModeChoice === 'rule_default'
                    ? (data.complianceSettings?.screeningMode ?? 'hybrid')
                    : screeningModeChoice;
                void runAction(
                  () =>
                    apiRequest(`/api/requests/${request.id}/kyc/screen`, data.activeUser.id, {
                      method: 'POST',
                      body: JSON.stringify(payload),
                    }),
                  `Screening completed (${effectiveLabel.replace(/_/g, ' ')}, fail-closed).`
                );
              }}
              className={`px-3.5 py-1.5 text-xs font-medium rounded-md flex items-center gap-1.5 ${
                isScreeningLocked
                  ? 'bg-emerald-50 dark:bg-emerald-950/40 text-emerald-800 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-800 cursor-not-allowed'
                  : canRunBridgerScreening
                    ? 'bg-[#1E3A5F] text-white hover:bg-[#162d4b]'
                    : 'bg-slate-200 dark:bg-slate-800 text-slate-500 dark:text-slate-400 cursor-not-allowed'
              } disabled:opacity-80`}
            >
              {isScreeningLocked ? (
                <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
              ) : canRunBridgerScreening ? (
                <Play className="w-3.5 h-3.5" />
              ) : (
                <Lock className="w-3.5 h-3.5" />
              )}
              <span>
                {isScreeningLocked
                  ? 'Screening Completed'
                  : screeningModeChoice === 'local_lists_only'
                    ? data.complianceSettings?.includeOfacInLocal === false
                      ? 'Run Local Screening (UN + UAE)'
                      : 'Run Local Screening (UN/UAE/OFAC)'
                    : screeningModeChoice === 'bridger_only'
                      ? 'Run Bridger Screening (4 Lists)'
                      : 'Run Screening'}
              </span>
            </button>
          </div>
        </div>
        {(isScreeningLocked || primaryKyc.lastScreenedAt) && (
          <div
            className={`p-3 rounded-md border text-xs space-y-1 ${
              isScreeningLocked
                ? 'border-emerald-200 dark:border-emerald-900 bg-emerald-50/70 dark:bg-emerald-950/25 text-emerald-950 dark:text-emerald-100'
                : 'border-amber-200 dark:border-amber-900 bg-amber-50/70 dark:bg-amber-950/25 text-amber-950 dark:text-amber-100'
            }`}
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="font-semibold flex items-center gap-1.5">
                {isScreeningLocked ? (
                  <Lock className="w-3.5 h-3.5 text-emerald-700 dark:text-emerald-400 shrink-0" />
                ) : (
                  <AlertTriangle className="w-3.5 h-3.5 text-amber-700 dark:text-amber-400 shrink-0" />
                )}
                <span>
                  {isScreeningLocked
                    ? `Compliance Team Action Saved — ${primaryKyc.screeningDecisionLabel || 'Screening Completed & Locked'}`
                    : unresolvedScreeningHitsCount > 0
                      ? `Screening Recorded — Awaiting Compliance Decision on ${unresolvedScreeningHitsCount} Unresolved Hit${unresolvedScreeningHitsCount === 1 ? '' : 's'}`
                      : 'Screening Recorded — Review Complete (No Unresolved Hits)'}
                </span>
              </div>
              {primaryKyc.lastScreeningMode && (
                <span className="font-mono text-[10px] px-2 py-0.5 rounded bg-white/80 dark:bg-slate-900/70 border border-current/15 uppercase">
                  Source: {primaryKyc.lastScreeningMode.replace(/_/g, ' ')}
                  {primaryKyc.lastScreeningEnvironment ? ` (${primaryKyc.lastScreeningEnvironment})` : ''}
                </span>
              )}
            </div>
            <div className="text-[11px] flex flex-wrap gap-x-4 gap-y-0.5 opacity-90">
              <span>
                <strong>Screened:</strong> {primaryKyc.lastScreenedBy || 'Compliance Team'}
                {primaryKyc.lastScreenedAt ? ` · ${formatGstDateTime(primaryKyc.lastScreenedAt)}` : ''}
              </span>
              {isScreeningLocked && primaryKyc.screeningDecisionBy && (
                <span>
                  <strong>Decision by:</strong> {primaryKyc.screeningDecisionBy}
                  {primaryKyc.screeningDecisionByRole ? ` (${primaryKyc.screeningDecisionByRole})` : ''}
                  {primaryKyc.screeningDecisionAt ? ` · ${formatGstDateTime(primaryKyc.screeningDecisionAt)}` : ''}
                </span>
              )}
              {typeof primaryKyc.lastScreeningSubjectsCount === 'number' && (
                <span>
                  <strong>Coverage:</strong> {primaryKyc.lastScreeningSubjectsCount} subject(s) ·{' '}
                  {primaryKyc.lastScreeningHitCount ?? primaryKyc.screeningMatches.length} hit(s)
                </span>
              )}
            </div>
            {primaryKyc.lastScreeningListsChecked && primaryKyc.lastScreeningListsChecked.length > 0 && (
              <div className="text-[10px] font-mono opacity-80">
                Lists checked: {primaryKyc.lastScreeningListsChecked.join(' · ')}
              </div>
            )}
            {isScreeningLocked && primaryKyc.screeningDecisionReason && !primaryKyc.tippingOffNeutralStatus && (
              <div className="text-[11px] opacity-85">
                <strong>Decision note:</strong> {primaryKyc.screeningDecisionReason}
              </div>
            )}
          </div>
        )}
        {!canRunBridgerScreening && (
          <p className="text-[11px] text-slate-500 flex items-center gap-1.5">
            <Lock className="w-3 h-3 shrink-0" />
            <span>Bridger screening & hit disposition are restricted to KYC Analyst, Compliance/MLRO, or General Counsel.</span>
          </p>
        )}

        {showPortalPrompt && (
          <div className="p-3.5 bg-slate-50 dark:bg-slate-950/70 border border-slate-200 dark:border-slate-800 rounded-md text-xs space-y-2.5">
            <div className="flex items-center justify-between gap-2">
              <label htmlFor={`portal-email-${request.id}`} className="font-semibold text-slate-800 dark:text-slate-100 flex items-center gap-1.5">
                <Mail className="w-3.5 h-3.5 text-[#1E3A5F] dark:text-sky-400" />
                <span>Client Email Address</span>
              </label>
              <span className="text-[11px] text-slate-500">Required before issuing a secure upload link</span>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <input
                id={`portal-email-${request.id}`}
                type="email"
                value={portalEmailInput}
                onChange={(e) => {
                  setPortalEmailInput(e.target.value);
                  if (portalEmailError) setPortalEmailError(null);
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    void handleGeneratePortalLink();
                  }
                }}
                placeholder="client@company.com"
                className="flex-1 min-w-[220px] px-2.5 py-1.5 border border-slate-300 dark:border-slate-700 rounded bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100"
              />
              <button
                type="button"
                disabled={busy}
                onClick={() => void handleGeneratePortalLink()}
                className="px-3 py-1.5 bg-[#1E3A5F] hover:bg-[#162d4b] text-white rounded font-medium disabled:opacity-50"
              >
                {portalResult ? 'Issue New Link' : 'Generate Link'}
              </button>
              <button
                type="button"
                onClick={() => {
                  setShowPortalPrompt(false);
                  setPortalEmailError(null);
                }}
                className="px-2.5 py-1.5 border border-slate-300 dark:border-slate-700 rounded text-slate-600 dark:text-slate-300"
              >
                Cancel
              </button>
            </div>
            {portalEmailError && (
              <p className="text-[11px] text-red-600 dark:text-red-400">{portalEmailError}</p>
            )}
          </div>
        )}

        {portalResult && (
          <div className="p-3 bg-sky-50 dark:bg-sky-950/30 border border-sky-200 dark:border-sky-900 rounded text-xs space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="min-w-0">
                <strong>Secure Client Upload Link:</strong>{' '}
                <span className="font-mono">{portalResult.token}</span>
                {portalResult.expiresAt && ` · Expires ${formatGstDateTime(portalResult.expiresAt)}`}
              </div>
              <div className="flex flex-wrap items-center gap-2 shrink-0">
                <button
                  type="button"
                  onClick={() => void handleCopyPortalLink()}
                  className="inline-flex items-center gap-1 px-2.5 py-1 border border-sky-300 dark:border-sky-700 bg-white dark:bg-slate-900 text-sky-900 dark:text-sky-200 rounded text-[11px] font-medium hover:bg-sky-100 dark:hover:bg-sky-900/40"
                >
                  {copiedPortalLink ? <Check className="w-3.5 h-3.5 text-emerald-600" /> : <Copy className="w-3.5 h-3.5" />}
                  <span>{copiedPortalLink ? 'Link Copied' : 'Copy Client Link'}</span>
                </button>
                {portalResult.clientEmail && (
                  <a
                    href={`mailto:${encodeURIComponent(portalResult.clientEmail)}?subject=${encodeURIComponent(`Secure Document Upload — ${request.referenceNumber}`)}&body=${encodeURIComponent(`Please use this secure expiring link to upload your KYC/KYB documents:\n\n${window.location.origin}/?portal=${encodeURIComponent(portalResult.token)}`)}`}
                    className="inline-flex items-center gap-1 px-2.5 py-1 border border-sky-300 dark:border-sky-700 bg-white dark:bg-slate-900 text-sky-900 dark:text-sky-200 rounded text-[11px] font-medium hover:bg-sky-100 dark:hover:bg-sky-900/40"
                  >
                    <Mail className="w-3.5 h-3.5" />
                    <span>Draft Email</span>
                  </a>
                )}
                {onOpenPortal && (
                  <button
                    type="button"
                    onClick={() => onOpenPortal(portalResult.token)}
                    className="px-2.5 py-1 bg-[#1E3A5F] text-white rounded text-[11px] font-medium"
                  >
                    Preview Client Journey
                  </button>
                )}
              </div>
            </div>
            <div className="flex flex-wrap items-center gap-2 text-[11px]">
              <Mail className="w-3.5 h-3.5 text-sky-700 dark:text-sky-400 shrink-0" />
              {editingPortalEmail ? (
                <div className="flex flex-wrap items-center gap-1.5 flex-1">
                  <input
                    type="email"
                    value={portalEmailDraft}
                    onChange={(e) => {
                      setPortalEmailDraft(e.target.value);
                      if (portalEmailError) setPortalEmailError(null);
                    }}
                    placeholder="client@company.com"
                    aria-label="Update client email address"
                    className="flex-1 min-w-[200px] px-2 py-1 border border-sky-300 dark:border-sky-800 rounded bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100"
                  />
                  <button
                    type="button"
                    disabled={savingPortalEmail}
                    onClick={() => void handleSavePortalEmail()}
                    className="px-2.5 py-1 bg-[#1E3A5F] text-white rounded font-medium disabled:opacity-50"
                  >
                    {savingPortalEmail ? 'Saving…' : 'Save'}
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setEditingPortalEmail(false);
                      setPortalEmailDraft(portalResult.clientEmail || '');
                      setPortalEmailError(null);
                    }}
                    className="px-2 py-1 border border-sky-300 dark:border-sky-800 rounded text-slate-600 dark:text-slate-300"
                  >
                    Cancel
                  </button>
                </div>
              ) : (
                <>
                  <span className="text-slate-700 dark:text-slate-200">
                    Client Email:{' '}
                    {portalResult.clientEmail ? (
                      <strong className="font-mono">{portalResult.clientEmail}</strong>
                    ) : (
                      <span className="italic text-amber-700 dark:text-amber-300">Not added yet</span>
                    )}
                  </span>
                  <button
                    type="button"
                    onClick={() => {
                      setPortalEmailDraft(portalResult.clientEmail || '');
                      setPortalEmailError(null);
                      setEditingPortalEmail(true);
                    }}
                    className="inline-flex items-center gap-1 text-[#1E3A5F] dark:text-sky-400 hover:underline font-medium"
                  >
                    <Pencil className="w-3 h-3" />
                    <span>{portalResult.clientEmail ? 'Update Email' : 'Add Email'}</span>
                  </button>
                </>
              )}
            </div>
            {portalEmailError && !showPortalPrompt && (
              <p className="text-[11px] text-red-600 dark:text-red-400">{portalEmailError}</p>
            )}
            <input
              type="text"
              readOnly
              value={`${window.location.origin}/?portal=${encodeURIComponent(portalResult.token)}`}
              onFocus={(e) => e.currentTarget.select()}
              aria-label="Shareable client upload link"
              className="w-full px-2 py-1 font-mono text-[11px] bg-white dark:bg-slate-950 border border-sky-200 dark:border-sky-900 rounded text-slate-700 dark:text-slate-300"
            />
          </div>
        )}

        <div className="grid grid-cols-1 md:grid-cols-3 gap-4 pt-3 border-t border-slate-200 dark:border-slate-800 text-xs">
          <div className="space-y-2">
            <label className="flex items-center gap-2 font-medium text-slate-900 dark:text-slate-100">
              <input type="checkbox" checked={inAmlScope} onChange={(e) => setInAmlScope(e.target.checked)} className="accent-[#1E3A5F]" />
              <span>In Scope for UAE AML/CFT/PF</span>
            </label>
            <input
              type="text"
              value={amlRationale}
              onChange={(e) => setAmlRationale(e.target.value)}
              placeholder="Mandatory AML scope rationale..."
              className="w-full px-2.5 py-1.5 border border-slate-200 dark:border-slate-700 rounded bg-white dark:bg-slate-950"
            />
            <label className="block text-slate-500">ID / Trade Licence Expiry</label>
            <input
              type="date"
              value={docExpiry}
              onChange={(e) => setDocExpiry(e.target.value)}
              className="w-full px-2.5 py-1.5 border border-slate-200 dark:border-slate-700 rounded bg-white dark:bg-slate-950"
            />
            <button
              type="button"
              disabled={busy}
              onClick={() =>
                runAction(
                  () =>
                    apiRequest(`/api/requests/${request.id}/kyc/update`, data.activeUser.id, {
                      method: 'POST',
                      body: JSON.stringify({
                        inAmlScope,
                        amlScopeRationale: amlRationale,
                        documentExpiryDate: docExpiry || undefined,
                      }),
                    }),
                  'AML scope rationale & document expiry updated.'
                )
              }
              className="px-2.5 py-1 border border-slate-300 dark:border-slate-700 rounded font-medium"
            >
              Save AML Scope & Expiry
            </button>
          </div>

          <div className="space-y-2">
            <div className="flex items-center justify-between gap-2">
              <span className="text-slate-500">KYC / KYB &amp; SoF Documents</span>
              {docsLoading && <Loader2 className="w-3.5 h-3.5 animate-spin text-slate-400" />}
            </div>
            <div className="text-slate-800 dark:text-slate-200">SoF: {primaryKyc.sourceOfFunds}</div>
            <div className="text-slate-800 dark:text-slate-200">SoW: {primaryKyc.sourceOfWealth}</div>
            <div className="flex flex-wrap items-center gap-2">
              <label
                className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 border border-dashed rounded text-slate-800 dark:text-slate-100 ${
                  uploading
                    ? 'border-[#1E3A5F] bg-sky-50 dark:bg-sky-950/30 cursor-wait opacity-80'
                    : 'border-slate-300 dark:border-slate-700 cursor-pointer hover:bg-slate-50 dark:hover:bg-slate-800'
                }`}
              >
                {uploading ? <Loader2 className="w-3.5 h-3.5 animate-spin text-[#1E3A5F] dark:text-sky-400" /> : <Upload className="w-3.5 h-3.5" />}
                <span>{uploading ? 'Uploading & extracting…' : 'Upload Internally'}</span>
                <input
                  type="file"
                  accept=".pdf,.docx,.doc,.txt,.png,.jpg,.jpeg"
                  disabled={uploading}
                  className="hidden"
                  onChange={(e) => {
                    const f = e.target.files?.[0];
                    if (f) void handleSofFileUpload(f);
                    e.target.value = '';
                  }}
                />
              </label>
            </div>
            {docError && (
              <div className="p-2 rounded border border-red-300 dark:border-red-900 bg-red-50 dark:bg-red-950/40 text-[11px] text-red-700 dark:text-red-300">
                {docError}
              </div>
            )}
            <p className="text-[11px] text-slate-500">
              Max 8 MB (PDF, PNG, JPEG, DOCX, TXT). Upload internally or use <strong>Generate Client Portal Link</strong> above to share a secure upload link with the client.
            </p>
          </div>

          <div className="space-y-2">
            <div className="text-slate-500">Verification & Status</div>
            <div className="font-medium text-slate-900 dark:text-slate-100">
              {primaryKyc.cddLevel.toUpperCase()} ·{' '}
              {primaryKyc.tippingOffNeutralStatus && !isMlro
                ? 'Under Compliance Review'
                : primaryKyc.cddStatus.replace(/_/g, ' ')}
            </div>
            <div>Portal: {primaryKyc.externalPortalStatus} {primaryKyc.uaePassVerified ? '· UAE Pass Verified' : ''}</div>
            <button
              type="button"
              disabled={busy}
              onClick={() =>
                runAction(
                  () =>
                    apiRequest(`/api/requests/${request.id}/kyc/update`, data.activeUser.id, {
                      method: 'POST',
                      body: JSON.stringify({
                        cddStatus: 'verified',
                        uboVerified: true,
                        sofVerified: true,
                        eddCompleted: true,
                      }),
                    }),
                  'CDD, UBO (25% threshold) & SoF verified.'
                )
              }
              className="px-3 py-1.5 bg-emerald-700 text-white rounded font-medium hover:bg-emerald-800"
            >
              Mark CDD & UBO Verified
            </button>
          </div>
        </div>

        {/* Full-Width Stored KYC / KYB Documents Table */}
        <div className="pt-4 border-t border-slate-200 dark:border-slate-800 space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <h3 className="text-xs font-semibold text-slate-900 dark:text-slate-100">
                Uploaded Documents &amp; Extracted Data ({documents.length})
              </h3>
              {docsLoading && <Loader2 className="w-3.5 h-3.5 animate-spin text-slate-400" />}
            </div>
            <span className="text-[11px] text-slate-500">
              Extracted fields &amp; review comments are stored once and reused across reviewers
            </span>
          </div>

          {(request.nbiArchiveCode || request.sharePointFolderPath) && (
            <div className="rounded border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950/60 px-3 py-2 flex flex-wrap items-center justify-between gap-2 text-[11px]">
              <div className="flex items-center gap-2 min-w-0">
                <FolderOpen className="w-3.5 h-3.5 text-[#1E3A5F] dark:text-sky-400 shrink-0" />
                {request.nbiArchiveCode && (
                  <span className="px-1.5 py-0.5 rounded border border-sky-200 dark:border-sky-800 bg-sky-50 dark:bg-sky-950/40 font-mono text-[10px] font-semibold text-sky-800 dark:text-sky-300 shrink-0">
                    {request.nbiArchiveCode}
                  </span>
                )}
                <span className="font-mono text-slate-700 dark:text-slate-300 break-all">
                  {request.sharePointFolderPath ?? `/${request.nbiArchiveCode}/${request.threeEClientNumber ?? `PENDING-${request.referenceNumber}`}/KYC/${new Date().getUTCFullYear()}/`}
                </span>
              </div>
              {request.sharePointFolderUrl && /^https?:\/\//i.test(request.sharePointFolderUrl) && (
                <a
                  href={request.sharePointFolderUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1 text-[#1E3A5F] dark:text-sky-400 hover:underline whitespace-nowrap shrink-0"
                >
                  <ExternalLink className="w-3 h-3" />
                  Open SharePoint Folder
                </a>
              )}
            </div>
          )}

          {documents.length === 0 ? (
            <div className="py-4 px-3 rounded-md border border-dashed border-slate-200 dark:border-slate-800 text-xs text-slate-500 text-center">
              No documents uploaded yet. Upload a file internally or share a Client Portal link above.
            </div>
          ) : (
            <div className="overflow-x-auto rounded-md border border-slate-200 dark:border-slate-800">
              <table className="w-full text-left border-collapse text-xs">
                <thead className="bg-slate-50 dark:bg-slate-950/70 text-[11px] uppercase tracking-wider text-slate-500 border-b border-slate-200 dark:border-slate-800">
                  <tr>
                    <th className="py-2 px-3 font-medium">Document &amp; Source</th>
                    <th className="py-2 px-3 font-medium">Type &amp; Holder</th>
                    <th className="py-2 px-3 font-medium">Document No. &amp; Expiry</th>
                    <th className="py-2 px-3 font-medium">Status &amp; Reviewer</th>
                    {canReviewDocs && <th className="py-2 px-3 font-medium">Compliance Comments</th>}
                    <th className="py-2 px-3 font-medium text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200 dark:divide-slate-800 bg-white dark:bg-slate-900">
                  {documents.map((doc) => {
                    const isExpired =
                      Boolean(doc.expiryDate) &&
                      /^\d{4}-\d{2}-\d{2}$/.test(doc.expiryDate || '') &&
                      new Date(`${doc.expiryDate}T00:00:00`).getTime() < new Date().setHours(0, 0, 0, 0);
                    return (
                      <tr key={doc.id} className="hover:bg-slate-50/70 dark:hover:bg-slate-950/40 align-top">
                        <td className="py-2.5 px-3 max-w-[240px]">
                          <div className="flex items-start gap-1.5 min-w-0">
                            <FileText className="w-3.5 h-3.5 text-slate-400 shrink-0 mt-0.5" />
                            <div className="min-w-0">
                              <div
                                className="truncate font-mono text-[11px] font-medium text-slate-900 dark:text-slate-100"
                                title={doc.fileName}
                              >
                                {doc.fileName}
                              </div>
                              <div className="text-[10px] text-slate-500 mt-0.5">
                                {doc.source === 'client_portal' ? 'Client Portal' : doc.uploadedByEaId ? 'EA Renewal' : 'Internal'} · {doc.uploadedBy}
                                {doc.uploadedByEaId && (
                                  <span className="ml-1 px-1 py-0.2 rounded border border-slate-300 dark:border-slate-700 font-mono text-[9px] text-slate-600 dark:text-slate-300">
                                    EA:{doc.uploadedByEaId}
                                  </span>
                                )}
                              </div>
                              {(doc.sharepointFolderPath || doc.nbiArchiveCode) && (
                                <div className="text-[10px] font-mono text-slate-500 dark:text-slate-400 mt-0.5 truncate max-w-[230px]" title={doc.sharepointFolderPath || doc.nbiArchiveCode}>
                                  {doc.sharepointFolderPath || doc.nbiArchiveCode}
                                </div>
                              )}
                            </div>
                          </div>
                        </td>
                        <td className="py-2.5 px-3">
                          <div className="font-medium text-slate-800 dark:text-slate-200">
                            {KYC_DOC_TYPE_LABELS[doc.docType] || doc.docType}
                          </div>
                          <div className="text-[11px] text-slate-500 truncate max-w-[190px]" title={doc.holderName || ''}>
                            {doc.holderName || '—'}
                          </div>
                        </td>
                        <td className="py-2.5 px-3 font-mono text-[11px]">
                          <div className="text-slate-800 dark:text-slate-200">
                            {doc.documentNumber || '—'}
                          </div>
                          <div className={isExpired ? 'text-red-600 dark:text-red-400 font-semibold' : 'text-slate-500'}>
                            {doc.expiryDate ? `Exp ${doc.expiryDate}${isExpired ? ' (Expired)' : ''}` : 'No expiry'}
                          </div>
                        </td>
                        <td className="py-2.5 px-3">
                          {doc.reviewStatus === 'verified' ? (
                            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-medium bg-emerald-100 text-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-300">
                              <CheckCircle2 className="w-3 h-3" />
                              Verified
                            </span>
                          ) : doc.reviewStatus === 'rejected' ? (
                            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-medium bg-red-100 text-red-800 dark:bg-red-950/60 dark:text-red-300">
                              <XCircle className="w-3 h-3" />
                              Re-upload
                            </span>
                          ) : (
                            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-medium bg-amber-100 text-amber-800 dark:bg-amber-950/60 dark:text-amber-300">
                              Pending
                            </span>
                          )}
                          <div className="text-[10px] text-slate-500 mt-1">
                            {doc.reviewedBy ? `${doc.reviewedBy}` : 'Not reviewed yet'}
                          </div>
                        </td>
                        {canReviewDocs && (
                          <td className="py-2.5 px-3 max-w-[260px]">
                            <p className="text-[11px] text-slate-600 dark:text-slate-300 line-clamp-2" title={doc.complianceNotes || ''}>
                              {doc.complianceNotes || <span className="text-slate-400 italic">No comments</span>}
                            </p>
                          </td>
                        )}
                        <td className="py-2.5 px-3 text-right whitespace-nowrap">
                          <div className="inline-flex flex-wrap items-center justify-end gap-1.5">
                            <button
                              type="button"
                              onClick={() => setPreviewDoc(doc)}
                              className="inline-flex items-center gap-1 px-2 py-1 rounded text-[11px] font-medium bg-[#1E3A5F] text-white hover:bg-[#162d4b]"
                            >
                              <Eye className="w-3 h-3" />
                              <span>{canReviewDocs ? 'Preview & Review' : 'Preview'}</span>
                            </button>
                            {canDeleteDocs && doc.reviewStatus !== 'verified' && (
                              confirmDeleteDocId === doc.id ? (
                                <span className="inline-flex items-center gap-1">
                                  <button
                                    type="button"
                                    disabled={deletingDocId === doc.id}
                                    onClick={() => void handleDeleteDocument(doc.id)}
                                    className="inline-flex items-center gap-1 px-2 py-1 rounded text-[11px] font-medium bg-red-600 hover:bg-red-700 text-white disabled:opacity-50"
                                  >
                                    {deletingDocId === doc.id ? <Loader2 className="w-3 h-3 animate-spin" /> : <Trash2 className="w-3 h-3" />}
                                    <span>{deletingDocId === doc.id ? 'Deleting…' : 'Confirm'}</span>
                                  </button>
                                  <button
                                    type="button"
                                    disabled={deletingDocId === doc.id}
                                    onClick={() => setConfirmDeleteDocId(null)}
                                    className="px-1.5 py-1 rounded text-[11px] border border-slate-300 dark:border-slate-700 text-slate-600 dark:text-slate-300"
                                  >
                                    Cancel
                                  </button>
                                </span>
                              ) : (
                                <button
                                  type="button"
                                  onClick={() => setConfirmDeleteDocId(doc.id)}
                                  title="Delete wrong upload"
                                  className="inline-flex items-center gap-1 px-2 py-1 rounded text-[11px] font-medium border border-red-200 dark:border-red-900 text-red-700 dark:text-red-300 hover:bg-red-50 dark:hover:bg-red-950/40"
                                >
                                  <Trash2 className="w-3 h-3" />
                                  <span>Delete</span>
                                </button>
                              )
                            )}
                            {doc.sharepointUrl && /^https?:\/\//i.test(doc.sharepointUrl) && (
                              <a
                                href={doc.sharepointUrl}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="inline-flex items-center gap-1 px-1.5 py-1 text-[11px] text-[#1E3A5F] dark:text-sky-400 hover:underline"
                                title="Open in SharePoint"
                              >
                                <ExternalLink className="w-3 h-3" />
                              </a>
                            )}
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </div>

      {/* Private Escalate to MLRO (Tipping-Off Safeguard) */}
      <div className="bg-white dark:bg-slate-900 border border-red-200 dark:border-red-900/50 rounded-lg p-4 space-y-2 text-xs">
        <div className="font-semibold text-red-800 dark:text-red-300 flex items-center gap-1.5">
          <AlertTriangle className="w-4 h-4" />
          <span>Escalate to MLRO (Suspicion / Incomplete CDD — Tipping-Off Safeguard)</span>
        </div>
        <p className="text-slate-500">
          Creates an isolated record in <code className="font-mono">mlro_restricted_cases</code>, blocks matter opening, and shows only a neutral status (<em>Under Compliance Review</em>) to non-MLRO users.
        </p>
        <div className="flex flex-wrap gap-2">
          <select
            value={mlroTrigger}
            onChange={(e) => setMlroTrigger(e.target.value as typeof mlroTrigger)}
            className="px-2 py-1.5 border border-slate-300 dark:border-slate-700 rounded bg-white dark:bg-slate-950"
          >
            <option value="incomplete_cdd_referral">Incomplete CDD Referral</option>
            <option value="suspicious_activity">Suspicious Activity / STR Trigger</option>
          </select>
          <input
            type="text"
            value={mlroReason}
            onChange={(e) => setMlroReason(e.target.value)}
            placeholder="Confidential rationale (strictly restricted to MLRO store)..."
            className="flex-1 min-w-[220px] px-2.5 py-1.5 border border-slate-300 dark:border-slate-700 rounded bg-white dark:bg-slate-950"
          />
          <button
            type="button"
            disabled={busy || !mlroReason.trim()}
            onClick={() =>
              runAction(
                () =>
                  apiRequest(`/api/requests/${request.id}/kyc/refer-mlro`, data.activeUser.id, {
                    method: 'POST',
                    body: JSON.stringify({ triggerType: mlroTrigger, reason: mlroReason }),
                  }),
                'Escalated confidentially. Neutral status "Under Compliance Review" applied.'
              ).then(() => setMlroReason(''))
            }
            className="px-3 py-1.5 bg-red-700 text-white rounded font-medium disabled:opacity-50"
          >
            Escalate to MLRO
          </button>
        </div>
      </div>

      {/* Bridger Screening Hits */}
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-5 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
            Bridger Insight XG Screening Results (UAE Local, UN Consolidated, PEP & Adverse Media)
          </h3>
          <div className="flex flex-wrap items-center gap-2">
            <select
              value={selectedSubjectKey}
              onChange={(e) => setSelectedSubjectKey(e.target.value)}
              aria-label="Select KYC subject for stored Bridger results lookup"
              className="px-2 py-1 text-[11px] border border-slate-300 dark:border-slate-700 rounded bg-white dark:bg-slate-950 text-slate-800 dark:text-slate-100 max-w-[260px]"
            >
              {storedSubjects.length === 0 && (
                <option value="">{primaryKyc.clientName || request.title} (Primary)</option>
              )}
              {storedSubjects.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name} — {s.roleLabel} ({s.entityType})
                </option>
              ))}
              <option value="__custom__">Custom name lookup...</option>
            </select>
            {selectedSubjectKey === '__custom__' && (
              <input
                type="text"
                value={customSubjectName}
                onChange={(e) => setCustomSubjectName(e.target.value)}
                placeholder="Enter full name / company..."
                aria-label="Custom full name for Bridger stored lookup"
                className="px-2 py-1 text-[11px] border border-slate-300 dark:border-slate-700 rounded bg-white dark:bg-slate-950 text-slate-800 dark:text-slate-100 w-48"
              />
            )}
            <button
              type="button"
              disabled={storedBusy || (selectedSubjectKey === '__custom__' && !customSubjectName.trim())}
              onClick={async () => {
                setStoredBusy(true);
                setStoredLookup(null);
                const chosen = storedSubjects.find((s) => s.id === selectedSubjectKey);
                const queryNameTarget =
                  selectedSubjectKey === '__custom__'
                    ? customSubjectName.trim()
                    : chosen?.name || primaryKyc.clientName || request.title;
                try {
                  const qs = new URLSearchParams();
                  if (selectedSubjectKey !== '__custom__' && chosen) {
                    qs.set('partyId', chosen.partyId);
                    qs.set('fullName', chosen.name);
                  } else if (queryNameTarget) {
                    qs.set('fullName', queryNameTarget);
                  }
                  const res = await apiRequest<{
                    queryName: string;
                    selectedSubject?: { roleLabel?: string } | null;
                    availableSubjects?: typeof storedSubjects;
                    recentAppRuns?: typeof storedRecentRuns;
                    environment: string;
                    search: { totalNumRecords: number; ok: boolean; error?: string };
                    alerts: Array<{
                      resultId: string;
                      runId?: string;
                      alertState?: string;
                      assignedTo?: string;
                      lockedAlert: boolean;
                      matchCount: number;
                      scoreMin: number | null;
                      scoreMax: number | null;
                    }>;
                  }>(
                    `/api/requests/${request.id}/kyc/bridger-stored-results${qs.toString() ? `?${qs.toString()}` : ''}`,
                    data.activeUser.id
                  );
                  if (res.availableSubjects) setStoredSubjects(res.availableSubjects);
                  if (res.recentAppRuns) setStoredRecentRuns(res.recentAppRuns);
                  setStoredLookup({
                    queryName: res.queryName,
                    selectedRoleLabel: res.selectedSubject?.roleLabel ?? (selectedSubjectKey === '__custom__' ? 'Custom Lookup' : chosen?.roleLabel),
                    environment: res.environment,
                    totalNumRecords: res.search.totalNumRecords,
                    alerts: res.alerts ?? [],
                    error: res.search.ok ? undefined : res.search.error,
                  });
                } catch (err) {
                  setStoredLookup({
                    queryName: queryNameTarget,
                    selectedRoleLabel: selectedSubjectKey === '__custom__' ? 'Custom Lookup' : chosen?.roleLabel,
                    environment: data.bridgerConfig.environment,
                    totalNumRecords: 0,
                    alerts: [],
                    error: (err as Error).message,
                  });
                } finally {
                  setStoredBusy(false);
                }
              }}
              className="px-2.5 py-1 text-[11px] font-medium border border-slate-300 dark:border-slate-700 rounded hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-50"
            >
              {storedBusy ? 'Checking...' : 'Check Stored Bridger Results (IResults)'}
            </button>
            {canRunBridgerScreening && (
              <input
                type="text"
                value={dispReason}
                onChange={(e) => setDispReason(e.target.value)}
                placeholder="Disposition rationale (optional override)..."
                className="px-2.5 py-1 text-xs border border-slate-200 dark:border-slate-700 rounded bg-white dark:bg-slate-950 w-60"
              />
            )}
          </div>
        </div>
        {storedSubjectsError && (
          <div className="text-[11px] text-amber-700 dark:text-amber-300">
            Could not load linked UBO/director list: {storedSubjectsError}
          </div>
        )}
        {storedLookup && (
          <div className="p-2.5 rounded border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950 text-[11px] space-y-1">
            <div className="font-mono text-slate-600 dark:text-slate-300">
              IResults [{storedLookup.environment.toUpperCase()}] · Query: &ldquo;{storedLookup.queryName}&rdquo;
              {storedLookup.selectedRoleLabel ? ` (${storedLookup.selectedRoleLabel})` : ''} · TotalNumRecords: <strong>{storedLookup.totalNumRecords}</strong>
            </div>
            {storedLookup.error && (
              <div className="text-red-600 dark:text-red-400">{storedLookup.error}</div>
            )}
            {!storedLookup.error && storedLookup.alerts.length === 0 && (
              <div className="text-slate-500">
                No stored Bridger records returned (empty lookup is never treated as clearance).
              </div>
            )}
            {storedLookup.alerts.map((a) => (
              <div key={a.resultId} className="font-mono text-slate-700 dark:text-slate-200">
                ResultID {a.resultId}
                {a.runId ? ` · Run ${a.runId}` : ''} · State: {a.alertState || 'n/a'} · Assigned: {a.assignedTo || 'Unassigned'} · Matches: {a.matchCount}
                {a.scoreMin !== null ? ` (${a.scoreMin}–${a.scoreMax})` : ''} · Locked: {String(a.lockedAlert)}
              </div>
            ))}
          </div>
        )}
        {storedRecentRuns.length > 0 && (
          <div className="text-[10px] font-mono text-slate-500 dark:text-slate-400 flex flex-wrap items-center gap-x-3 gap-y-1">
            <span>Recent Bridger runs ({storedRecentRuns.length}):</span>
            {storedRecentRuns.slice(0, 3).map((r) => (
              <span key={r.id}>
                [{r.environment.toUpperCase()}] {r.ok ? `${r.recordsProcessed} subj / ${r.matchCount} match(es)` : `ERR ${r.errorCode || ''}`} · {formatGstDateTime(r.createdAt)}
              </span>
            ))}
          </div>
        )}
        {primaryKyc.screeningMatches.length === 0 ? (
          <div className="text-xs text-slate-500 py-4">
            No screening hits recorded. Last screened: {formatGstDateTime(primaryKyc.lastScreenedAt)}
            {primaryKyc.lastScreenedBy ? ` by ${primaryKyc.lastScreenedBy}` : ''}
          </div>
        ) : (() => {
          const reviewHits: ReviewableScreeningHit[] = primaryKyc.screeningMatches.map((m) => ({
            id: m.id,
            subjectName: m.subjectName,
            matchedName: m.matchedName,
            listSource: m.listSource,
            listName: m.details?.listName,
            score: m.confidence,
            evidenceSummary: m.evidenceSummary,
            suggestedDisposition: m.suggestedDisposition,
            disposition: m.disposition,
            dispositionReason: m.dispositionReason,
            aiRelevanceSummary: m.aiRelevanceSummary,
            reviewedBy: m.reviewedBy,
            reviewedAt: m.reviewedAt,
            details: m.details,
          }));
          const handleHitDisposition = (
            hit: ReviewableScreeningHit,
            disp: ScreeningMatchDisposition,
            reason: string
          ) => {
            void runAction(
              () =>
                apiRequest(`/api/requests/${request.id}/kyc/disposition`, data.activeUser.id, {
                  method: 'POST',
                  body: JSON.stringify({
                    matchId: hit.id,
                    disposition: disp,
                    reason,
                  }),
                }),
              disp === 'true_match'
                ? 'Match confirmed. Sanctions hits route directly to MLRO restricted store.'
                : 'Marked as False Positive.'
            );
          };
          return (
            <>
              <ScreeningHitsList
                hits={reviewHits}
                canDisposition={canRunBridgerScreening}
                dispositionBusy={busy}
                defaultReason={dispReason}
                onDisposition={handleHitDisposition}
                onOpenOverlay={(focusHitId) => setHitsOverlayState({ open: true, focusHitId })}
              />
              <ScreeningHitsReviewModal
                open={hitsOverlayState.open}
                onClose={() => setHitsOverlayState({ open: false })}
                hits={reviewHits}
                initialExpandedHitId={hitsOverlayState.focusHitId}
                canDisposition={canRunBridgerScreening}
                dispositionBusy={busy}
                defaultReason={dispReason}
                onDisposition={handleHitDisposition}
                meta={{
                  title: `Compliance Screening Hit Review — ${request.referenceNumber}`,
                  subtitle: `Client: ${primaryKyc.clientName} · Last screened: ${formatGstDateTime(primaryKyc.lastScreenedAt)}${primaryKyc.lastScreenedBy ? ` by ${primaryKyc.lastScreenedBy}` : ''}`,
                }}
              />
            </>
          );
        })()}
      </div>
      {previewDoc && (
        <KycDocumentPreviewModal
          userId={data.activeUser.id}
          userRole={data.activeUser.role}
          requestId={request.id}
          referenceNumber={request.referenceNumber}
          doc={previewDoc}
          canReview={canReviewDocs}
          onClose={() => setPreviewDoc(null)}
          onUpdated={(updatedDoc: KycDocumentReview, updatedRequest?: IntakeRequest, shouldClose?: boolean) => {
            setDocuments((prev) => prev.map((d) => (d.id === updatedDoc.id ? updatedDoc : d)));
            setPreviewDoc(shouldClose ? null : updatedDoc);
            const nextExpiry = updatedRequest?.kycRecords?.[0]?.documentExpiryDate;
            if (nextExpiry) {
              setDocExpiry(nextExpiry);
            }
          }}
          onDeleted={(deletedId: string) => {
            setDocuments((prev) => prev.filter((d) => d.id !== deletedId));
            setPreviewDoc(null);
            setConfirmDeleteDocId(null);
            void loadDocuments();
          }}
        />
      )}
    </div>
  );
}
