import { useEffect, useMemo, useState } from 'react';
import { AlertTriangle, CheckCircle2, Eye, ShieldAlert, X } from 'lucide-react';
import { apiRequest } from '../../lib/api';
import type {
  NbiCategoryVersion,
  NbiEvaluationResult,
  NbiFieldDefinition,
  NbiWizardStep,
} from '../../types/nbiControlPlane';
import {
  type ControlPlaneCatalogContext,
  ControlPlaneFieldsRenderer,
  groupVersionFieldsBySection,
  resolveCategoryWizardSteps,
  resolveFieldWizardStep,
} from '../nbi-intake/ControlPlaneFieldsRenderer';

interface DraftIntakePreviewModalProps {
  userId: string;
  categoryName: string;
  categoryCode: string;
  draft: NbiCategoryVersion;
  fieldDefinitions: NbiFieldDefinition[];
  initialShowArabic: boolean;
  catalogContext?: ControlPlaneCatalogContext;
  onClose: () => void;
}

export function DraftIntakePreviewModal({
  userId,
  categoryName,
  categoryCode,
  draft,
  fieldDefinitions,
  catalogContext,
  onClose,
}: DraftIntakePreviewModalProps) {
  const [clientType, setClientType] = useState('individual');
  const [jurisdiction, setJurisdiction] = useState('DIFC');
  const [riskBand, setRiskBand] = useState<'Low' | 'Medium' | 'High'>('Low');
  const [urgentFlag, setUrgentFlag] = useState(false);
  const [escrowFlag, setEscrowFlag] = useState(false);
  const [kycExpired, setKycExpired] = useState(false);
  const [showArabic] = useState(false);
  const [adminHints, setAdminHints] = useState(false);
  const [activeStepFilter, setActiveStepFilter] = useState<NbiWizardStep | null>(null);
  const [activeSectionKey, setActiveSectionKey] = useState<string | null>(null);

  const [sampleValues, setSampleValues] = useState<Record<string, unknown>>({
    client_type: 'individual',
    jurisdiction: 'DIFC',
    urgency_flag: false,
    is_urgent: false,
    handles_escrow_or_client_funds: false,
  });
  const [evaluation, setEvaluation] = useState<NbiEvaluationResult | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const wizardSteps = useMemo(() => resolveCategoryWizardSteps(draft), [draft]);

  const sections = useMemo(() => {
    const all = groupVersionFieldsBySection(draft);
    if (!activeStepFilter) return all;
    return all
      .map((s) => ({
        ...s,
        fields: s.fields.filter((f) => resolveFieldWizardStep(f, categoryCode) === activeStepFilter),
      }))
      .filter((s) => s.fields.length > 0);
  }, [draft, activeStepFilter, categoryCode]);

  function handleClientTypeChange(val: string) {
    setClientType(val);
    setSampleValues((prev) => ({ ...prev, client_type: val }));
  }

  function handleJurisdictionChange(val: string) {
    setJurisdiction(val);
    setSampleValues((prev) => ({ ...prev, jurisdiction: val }));
  }

  function handleUrgentChange(checked: boolean) {
    setUrgentFlag(checked);
    setSampleValues((prev) => ({ ...prev, urgency_flag: checked, is_urgent: checked }));
  }

  function handleEscrowChange(checked: boolean) {
    setEscrowFlag(checked);
    setSampleValues((prev) => ({ ...prev, handles_escrow_or_client_funds: checked }));
  }

  function handleFormValueChange(key: string, val: unknown) {
    setSampleValues((prev) => {
      const next = { ...prev, [key]: val };
      if (key === 'urgency_flag') next.is_urgent = Boolean(val);
      if (key === 'is_urgent') next.urgency_flag = Boolean(val);
      return next;
    });
    if (key === 'client_type' && typeof val === 'string') setClientType(val);
    else if (key === 'jurisdiction' && typeof val === 'string') setJurisdiction(val);
    else if (key === 'urgency_flag' || key === 'is_urgent') setUrgentFlag(Boolean(val));
    else if (key === 'handles_escrow_or_client_funds') setEscrowFlag(Boolean(val));
  }

  useEffect(() => {
    let active = true;
    const timer = window.setTimeout(() => {
      setLoading(true);
      setError(null);
      apiRequest<{ ok: boolean; evaluation: NbiEvaluationResult }>(
        '/api/nbi-control-plane/simulate-draft',
        userId,
        {
          method: 'POST',
          body: JSON.stringify({
            version: draft,
            form: {
              client_type: clientType,
              jurisdiction,
              urgency_flag: urgentFlag,
              is_urgent: urgentFlag,
              handles_escrow_or_client_funds: escrowFlag,
              ...sampleValues,
              request_type: categoryCode,
            },
            threeE: {
              riskBand,
              kycExpired,
              trustBalance: Number(sampleValues.trust_balance_aed ?? 0),
            },
            context: {
              riskBand,
              showArabicFields: showArabic,
            },
          }),
        }
      )
        .then((res) => {
          if (!active) return;
          setEvaluation(res.evaluation ?? null);
        })
        .catch((err: Error) => {
          if (!active) return;
          setError(err.message);
        })
        .finally(() => {
          if (active) setLoading(false);
        });
    }, 160);
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [
    userId,
    draft,
    sampleValues,
    clientType,
    jurisdiction,
    riskBand,
    urgentFlag,
    escrowFlag,
    kycExpired,
    showArabic,
    categoryCode,
  ]);

  const visibleCount = evaluation?.visibleFieldKeys.length ?? draft.fields.filter((f) => f.isVisible).length;
  const hiddenCount = evaluation?.hiddenFieldKeys.length ?? 0;
  const mandatoryCount = evaluation?.mandatoryFieldKeys.length ?? draft.fields.filter((f) => f.isMandatory).length;
  const matchedRulesCount = (evaluation?.evaluatedRulesLog ?? []).filter((r) => r.matched).length;

  return (
    <div className="fixed inset-0 z-50 bg-slate-950/60 flex items-center justify-center p-4">
      <div className="w-full max-w-5xl max-h-[92vh] bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg shadow-2xl flex flex-col">
        {/* Header */}
        <div className="px-5 py-4 border-b border-slate-200 dark:border-slate-800 flex flex-wrap items-center justify-between gap-3">
          <div>
            <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100 flex items-center gap-2">
              <Eye className="w-4 h-4 text-[#1E3A5F] dark:text-sky-400" />
              <span>Live Draft Intake Preview: {categoryName}</span>
            </h3>
            <p className="text-xs text-slate-500 mt-0.5">
              Interactive preview of your current <span className="font-mono">{draft.versionLabel}</span> edits (unsaved changes included). No request or record is created.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 text-slate-400 hover:text-slate-700 dark:hover:text-slate-200"
            aria-label="Close draft preview"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Simulation Context Controls */}
        <div className="px-5 py-3 border-b border-slate-200 dark:border-slate-800 bg-slate-50/80 dark:bg-slate-950/60 space-y-2.5 text-xs">
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
            <label className="space-y-1">
              <span className="text-[11px] font-medium text-slate-500">Test Client Type</span>
              <select
                value={clientType}
                onChange={(e) => handleClientTypeChange(e.target.value)}
                className="w-full px-2.5 py-1.5 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-md"
              >
                <option value="individual">Individual (Person)</option>
                <option value="private_company">Organization / Private Company</option>
                <option value="listed">Organization / Listed Entity</option>
                <option value="trust_foundation_layered">Trust / Foundation</option>
                <option value="government">Government Entity</option>
              </select>
            </label>
            <label className="space-y-1">
              <span className="text-[11px] font-medium text-slate-500">Test Jurisdiction</span>
              <select
                value={jurisdiction}
                onChange={(e) => handleJurisdictionChange(e.target.value)}
                className="w-full px-2.5 py-1.5 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-md"
              >
                <option value="DIFC">DIFC</option>
                <option value="ADGM">ADGM</option>
                <option value="onshore">UAE Onshore</option>
                <option value="KSA">KSA</option>
                <option value="other">Foreign / Other</option>
              </select>
            </label>
            <label className="space-y-1">
              <span className="text-[11px] font-medium text-slate-500">Test 3E Risk Band</span>
              <select
                value={riskBand}
                onChange={(e) => setRiskBand(e.target.value as 'Low' | 'Medium' | 'High')}
                className="w-full px-2.5 py-1.5 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-md"
              >
                <option value="Low">Low</option>
                <option value="Medium">Medium</option>
                <option value="High">High</option>
              </select>
            </label>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-4 text-[11px] text-slate-700 dark:text-slate-300">
              <label className="inline-flex items-center gap-1.5 cursor-pointer">
                <input type="checkbox" checked={urgentFlag} onChange={(e) => handleUrgentChange(e.target.checked)} />
                <span>Urgent</span>
              </label>
              <label className="inline-flex items-center gap-1.5 cursor-pointer">
                <input type="checkbox" checked={escrowFlag} onChange={(e) => handleEscrowChange(e.target.checked)} />
                <span>Escrow / Funds</span>
              </label>
              <label className="inline-flex items-center gap-1.5 cursor-pointer">
                <input type="checkbox" checked={kycExpired} onChange={(e) => setKycExpired(e.target.checked)} />
                <span>3E KYC Expired</span>
              </label>
              <label className="inline-flex items-center gap-1.5 cursor-pointer">
                <input type="checkbox" checked={adminHints} onChange={(e) => setAdminHints(e.target.checked)} />
                <span>Admin Hints &amp; Hidden Fields</span>
              </label>
            </div>
            <div className="text-[11px] font-mono text-slate-500">
              {loading ? 'Evaluating rules...' : `${visibleCount} visible · ${hiddenCount} hidden · ${mandatoryCount} mandatory · ${matchedRulesCount} rule(s) matched`}
            </div>
          </div>
        </div>

        {/* Wizard Step & Section Switcher */}
        <div className="px-5 py-2 border-b border-slate-200 dark:border-slate-800 space-y-1.5 text-xs">
          <div className="flex items-center gap-1.5 overflow-x-auto">
            <span className="text-[11px] text-slate-500 mr-1 shrink-0">Wizard Step:</span>
            <button
              type="button"
              onClick={() => {
                setActiveStepFilter(null);
                setActiveSectionKey(null);
              }}
              className={`px-2.5 py-1 rounded whitespace-nowrap ${
                activeStepFilter === null
                  ? 'bg-[#1E3A5F] text-white font-medium'
                  : 'text-slate-600 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800'
              }`}
            >
              All Steps
            </button>
            {wizardSteps.map((ws, i) => (
              <button
                key={ws.stepKey}
                type="button"
                onClick={() => {
                  setActiveStepFilter(ws.stepKey);
                  setActiveSectionKey(null);
                }}
                className={`px-2.5 py-1 rounded whitespace-nowrap ${
                  activeStepFilter === ws.stepKey
                    ? 'bg-[#1E3A5F] text-white font-medium'
                    : 'text-slate-600 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800'
                }`}
              >
                {i + 1}. {ws.title}
              </button>
            ))}
          </div>
          {(activeStepFilter === 'step3' || activeStepFilter === null) && sections.length > 1 && (
            <div className="flex items-center gap-1.5 overflow-x-auto">
              <button
                type="button"
                onClick={() => setActiveSectionKey(null)}
                className={`px-2.5 py-0.5 rounded whitespace-nowrap text-[11px] ${
                  activeSectionKey === null
                    ? 'bg-slate-800 text-white dark:bg-slate-200 dark:text-slate-900 font-medium'
                    : 'text-slate-600 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800'
                }`}
              >
                All Sections ({sections.length})
              </button>
              {sections.map((sec, idx) => (
                <button
                  key={sec.sectionKey}
                  type="button"
                  onClick={() => setActiveSectionKey(sec.sectionKey)}
                  className={`px-2.5 py-0.5 rounded whitespace-nowrap text-[11px] ${
                    activeSectionKey === sec.sectionKey
                      ? 'bg-slate-800 text-white dark:bg-slate-200 dark:text-slate-900 font-medium'
                      : 'text-slate-600 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800'
                  }`}
                >
                  {idx + 1}. {sec.sectionTitle}
                </button>
              ))}
            </div>
          )}
        </div>

        {/* Scrollable Form Preview */}
        <div className="flex-1 overflow-y-auto p-5 space-y-4">
          {error && (
            <div className="p-3 rounded-md border border-red-300 dark:border-red-900 bg-red-50 dark:bg-red-950/40 text-xs text-red-700 dark:text-red-300">
              {error}
            </div>
          )}

          {evaluation && (evaluation.hardBlocks.length > 0 || evaluation.warnings.length > 0) && (
            <div className="space-y-2 text-xs">
              {evaluation.hardBlocks.map((b) => (
                <div
                  key={b.ruleKey}
                  className="p-2.5 rounded-md border border-red-300 dark:border-red-900 bg-red-50 dark:bg-red-950/40 text-red-800 dark:text-red-300 flex items-start gap-2"
                >
                  <ShieldAlert className="w-4 h-4 shrink-0 mt-0.5" />
                  <span>
                    <strong>Hard Block ({b.name}):</strong> {b.message}
                  </span>
                </div>
              ))}
              {evaluation.warnings.map((w) => (
                <div
                  key={w.ruleKey}
                  className="p-2.5 rounded-md border border-amber-300 dark:border-amber-900 bg-amber-50 dark:bg-amber-950/40 text-amber-900 dark:text-amber-300 flex items-start gap-2"
                >
                  <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
                  <span>
                    <strong>Warning ({w.name}):</strong> {w.message}
                  </span>
                </div>
              ))}
            </div>
          )}

          {evaluation && (
            <div className="grid grid-cols-3 sm:grid-cols-9 border border-slate-200 dark:border-slate-800 rounded-md divide-x divide-y sm:divide-y-0 divide-slate-200 dark:divide-slate-800 overflow-hidden text-[10px]">
              {evaluation.gates.map((g) => (
                <div
                  key={g.gateId}
                  title={g.reason || g.name}
                  className={`p-2 ${
                    g.status === 'skipped' || g.status === 'disabled'
                      ? 'bg-slate-50 dark:bg-slate-950 text-slate-400'
                      : g.status === 'highlighted'
                        ? 'bg-amber-50 dark:bg-amber-950/40 text-amber-900 dark:text-amber-300'
                        : 'bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-200'
                  }`}
                >
                  <div className="font-mono font-semibold">{g.gateId}</div>
                  <div className="truncate">{g.name}</div>
                  <div className="text-[9px] uppercase tracking-wide mt-0.5">
                    {g.status === 'highlighted' ? 'Triggered' : g.status}
                  </div>
                </div>
              ))}
            </div>
          )}

          <ControlPlaneFieldsRenderer
            version={draft}
            fieldDefinitions={fieldDefinitions}
            values={sampleValues}
            onChangeValue={handleFormValueChange}
            evaluation={evaluation}
            showArabicFields={showArabic}
            adminHints={adminHints}
            activeSectionKey={activeStepFilter === 'step3' || !activeStepFilter ? activeSectionKey : null}
            stepFilter={activeStepFilter}
            categoryCode={categoryCode}
            hideSectionHeaders={Boolean(activeStepFilter && activeStepFilter !== 'step3')}
            catalogContext={catalogContext}
          />

          {evaluation && evaluation.evaluatedRulesLog.length > 0 && (
            <div className="p-3 rounded-md border border-slate-200 dark:border-slate-800 bg-slate-50/60 dark:bg-slate-950/40 text-[11px] space-y-1.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="font-semibold text-slate-700 dark:text-slate-300 flex items-center gap-1.5">
                  <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600" />
                  <span>Matched Rules Trace</span>
                </div>
                <div className="font-mono text-[10px] text-slate-500">
                  client_type={String(sampleValues.client_type ?? clientType)} · jurisdiction={String(sampleValues.jurisdiction ?? jurisdiction)} · riskBand={riskBand}
                </div>
              </div>
              {evaluation.evaluatedRulesLog.map((t) => (
                <div key={t.ruleId} className="flex flex-wrap items-center justify-between gap-2">
                  <span className={t.matched ? 'text-slate-900 dark:text-slate-100 font-medium' : 'text-slate-400'}>
                    {t.name}
                  </span>
                  <span className="font-mono text-slate-500">
                    {t.matched ? t.summary : 'Not matched'}
                  </span>
                </div>
              ))}
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="px-5 py-3 border-t border-slate-200 dark:border-slate-800 flex items-center justify-between text-xs">
          <span className="text-slate-500">
            Changes you publish in NBI Control Plane render identically in the New Request Wizard.
          </span>
          <button
            type="button"
            onClick={onClose}
            className="px-4 py-1.5 bg-[#1E3A5F] text-white font-medium rounded-md hover:bg-[#162b47]"
          >
            Back to Editor
          </button>
        </div>
      </div>
    </div>
  );
}
