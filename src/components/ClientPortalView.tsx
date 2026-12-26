import { CheckCircle2, FileSignature, ShieldCheck, Upload } from 'lucide-react';
import { useEffect, useState } from 'react';

interface PortalData {
  token: string;
  referenceNumber: string;
  matterTitle: string;
  clientName: string;
  status: string;
  expiresAt: string;
  uaePassVerified: boolean;
  uaePassRef?: string;
  sourceOfFunds: string;
  sourceOfWealth: string;
  uboList: Array<{ nameEn: string; role: string; ownershipPct?: number }>;
  engagementStatus: string;
  engagementLetterPreview: string | null;
  retainerAmountAed: number;
  retainerPaymentStatus: string;
}

export function ClientPortalView({ token, onExit }: { token: string; onExit: () => void }) {
  const [portal, setPortal] = useState<PortalData | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [submittedMsg, setSubmittedMsg] = useState<string | null>(null);
  const [sof, setSof] = useState('');
  const [sow, setSow] = useState('');
  const [docExpiry, setDocExpiry] = useState('');
  const [uaePassConfirm, setUaePassConfirm] = useState(false);
  const [uboConfirmed, setUboConfirmed] = useState(false);
  const [signEngagement, setSignEngagement] = useState(false);
  const [confirmRetainer, setConfirmRetainer] = useState(false);
  const [idFile, setIdFile] = useState<{ name: string; b64: string } | null>(null);
  const [sofFile, setSofFile] = useState<{ name: string; b64: string } | null>(null);

  useEffect(() => {
    fetch(`/api/portal/${encodeURIComponent(token)}`)
      .then(async (r) => {
        const j = await r.json();
        if (!r.ok) throw new Error(j.error || 'Unable to load secure portal');
        setPortal(j);
        setSof(j.sourceOfFunds || '');
        setSow(j.sourceOfWealth || '');
        setUaePassConfirm(Boolean(j.uaePassVerified));
      })
      .catch((e) => setError((e as Error).message));
  }, [token]);

  async function readFileAsBase64(file: File): Promise<{ name: string; b64: string }> {
    const buf = await file.arrayBuffer();
    const bytes = new Uint8Array(buf);
    let bin = '';
    for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
    return { name: file.name, b64: btoa(bin) };
  }

  async function handleSubmit() {
    if (!portal) return;
    setBusy(true);
    setError(null);
    setSubmittedMsg(null);
    try {
      const r = await fetch(`/api/portal/${encodeURIComponent(token)}/submit`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          sourceOfFunds: sof,
          sourceOfWealth: sow,
          documentExpiryDate: docExpiry || undefined,
          uaePassConfirm,
          uboConfirmed,
          signEngagement,
          confirmRetainerPayment: confirmRetainer,
          idDocFileName: idFile?.name,
          idDocBase64: idFile?.b64,
          sofDocFileName: sofFile?.name,
          sofDocBase64: sofFile?.b64,
        }),
      });
      const j = await r.json();
      if (!r.ok) throw new Error(j.error || 'Submission failed');
      setSubmittedMsg(
        `Submitted securely. ${j.uaePassRef ? `UAE Pass Ref: ${j.uaePassRef}. ` : ''}${
          j.uploadedFiles?.length ? `Uploaded: ${j.uploadedFiles.join(', ')}. ` : ''
        }Engagement status: ${j.engagementStatus}.`
      );
      setPortal((p) =>
        p ? { ...p, status: 'submitted', uaePassVerified: j.uaePassVerified, uaePassRef: j.uaePassRef, engagementStatus: j.engagementStatus } : p
      );
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="min-h-screen bg-slate-50 dark:bg-[#0B1120] py-10 px-4">
      <div className="max-w-3xl mx-auto space-y-6">
        <div className="bg-[#1E3A5F] text-white rounded-xl p-6 flex flex-wrap items-center justify-between gap-4">
          <div className="space-y-1">
            <div className="flex items-center gap-2 text-xs uppercase tracking-wider text-sky-200 font-medium">
              <ShieldCheck className="w-4 h-4" />
              <span>Hourani Partners · Secure Unified Client Onboarding Portal</span>
            </div>
            <h1 className="text-xl font-semibold">
              {portal ? `${portal.clientName} — ${portal.referenceNumber}` : 'Client Onboarding'}
            </h1>
            {portal && (
              <p className="text-xs text-sky-100">
                Status: <strong className="uppercase">{portal.status.replace(/_/g, ' ')}</strong> · Link expires {new Date(portal.expiresAt).toLocaleDateString()}
              </p>
            )}
          </div>
          <button
            type="button"
            onClick={onExit}
            className="px-3 py-1.5 text-xs bg-white/10 hover:bg-white/20 rounded-md border border-white/25"
          >
            Back to Internal App
          </button>
        </div>

        {error && (
          <div className="p-4 rounded-lg border border-red-300 bg-red-50 text-red-800 text-sm">
            {error}
          </div>
        )}
        {submittedMsg && (
          <div className="p-4 rounded-lg border border-emerald-300 bg-emerald-50 text-emerald-900 text-sm flex items-center gap-2">
            <CheckCircle2 className="w-4 h-4 shrink-0" />
            <span>{submittedMsg}</span>
          </div>
        )}

        {portal && (
          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-6 space-y-6 text-sm">
            {/* Step 1: Identity & UAE Pass */}
            <div className="space-y-3">
              <h2 className="font-semibold text-slate-900 dark:text-slate-100">1. Identity Verification (ID / Passport / UAE Pass)</h2>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-xs">
                <label className="block p-3 border border-slate-200 dark:border-slate-800 rounded-lg cursor-pointer">
                  <span className="flex items-center gap-1.5 font-medium text-slate-700 dark:text-slate-200 mb-1">
                    <Upload className="w-3.5 h-3.5" />
                    <span>Upload Emirates ID / Passport</span>
                  </span>
                  <input
                    type="file"
                    accept=".pdf,.png,.jpg,.jpeg"
                    onChange={async (e) => {
                      const f = e.target.files?.[0];
                      if (f) setIdFile(await readFileAsBase64(f));
                    }}
                    className="text-xs w-full"
                  />
                  {idFile && <div className="mt-1 text-emerald-700">{idFile.name}</div>}
                </label>
                <div className="space-y-2">
                  <label className="block text-slate-600 dark:text-slate-300">ID / Trade Licence Expiry Date</label>
                  <input
                    type="date"
                    value={docExpiry}
                    onChange={(e) => setDocExpiry(e.target.value)}
                    className="w-full px-3 py-2 border border-slate-300 dark:border-slate-700 rounded-md bg-white dark:bg-slate-950"
                  />
                </div>
              </div>
              <label className="flex items-center gap-2 text-xs p-3 bg-sky-50 dark:bg-sky-950/30 border border-sky-200 dark:border-sky-900 rounded-lg cursor-pointer">
                <input type="checkbox" checked={uaePassConfirm} onChange={(e) => setUaePassConfirm(e.target.checked)} className="accent-[#1E3A5F]" />
                <span>Verify identity digitally via <strong>UAE Pass</strong> (Placeholder verification flow for UAT/staging)</span>
              </label>
            </div>

            {/* Step 2: UBO Confirmation */}
            <div className="space-y-3 border-t border-slate-200 dark:border-slate-800 pt-5">
              <h2 className="font-semibold text-slate-900 dark:text-slate-100">2. Beneficial Ownership (UBO) Tree Confirmation</h2>
              {portal.uboList.length === 0 ? (
                <p className="text-xs text-slate-500">No UBO entries pre-loaded yet. Please confirm below that ownership details are complete.</p>
              ) : (
                <ul className="space-y-1 text-xs bg-slate-50 dark:bg-slate-950 p-3 rounded border border-slate-200 dark:border-slate-800">
                  {portal.uboList.map((u, idx) => (
                    <li key={idx} className="flex justify-between">
                      <span>{u.nameEn} ({u.role})</span>
                      <span className="font-mono">{u.ownershipPct != null ? `${u.ownershipPct}%` : 'Fallback SMO'}</span>
                    </li>
                  ))}
                </ul>
              )}
              <label className="flex items-center gap-2 text-xs cursor-pointer">
                <input type="checkbox" checked={uboConfirmed} onChange={(e) => setUboConfirmed(e.target.checked)} className="accent-[#1E3A5F]" />
                <span>I confirm the Beneficial Owners (&ge;25% ownership / Senior Managing Official) shown above are accurate and complete.</span>
              </label>
            </div>

            {/* Step 3: Source of Funds & Wealth */}
            <div className="space-y-3 border-t border-slate-200 dark:border-slate-800 pt-5 text-xs">
              <h2 className="font-semibold text-sm text-slate-900 dark:text-slate-100">3. Source of Funds (SoF) & Source of Wealth (SoW)</h2>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                <div>
                  <label className="block text-slate-600 dark:text-slate-300 mb-1">Source of Funds</label>
                  <input value={sof} onChange={(e) => setSof(e.target.value)} className="w-full px-3 py-2 border border-slate-300 dark:border-slate-700 rounded bg-white dark:bg-slate-950" />
                </div>
                <div>
                  <label className="block text-slate-600 dark:text-slate-300 mb-1">Source of Wealth</label>
                  <input value={sow} onChange={(e) => setSow(e.target.value)} className="w-full px-3 py-2 border border-slate-300 dark:border-slate-700 rounded bg-white dark:bg-slate-950" />
                </div>
              </div>
              <label className="block p-3 border border-slate-200 dark:border-slate-800 rounded-lg cursor-pointer">
                <span className="flex items-center gap-1.5 font-medium mb-1">
                  <Upload className="w-3.5 h-3.5" />
                  <span>Upload Bank Statement / SoF Supporting Document</span>
                </span>
                <input
                  type="file"
                  accept=".pdf,.png,.jpg,.jpeg,.txt"
                  onChange={async (e) => {
                    const f = e.target.files?.[0];
                    if (f) setSofFile(await readFileAsBase64(f));
                  }}
                />
                {sofFile && <div className="mt-1 text-emerald-700">{sofFile.name}</div>}
              </label>
            </div>

            {/* Step 4: Engagement e-Signature & Retainer Placeholder */}
            <div className="space-y-3 border-t border-slate-200 dark:border-slate-800 pt-5 text-xs">
              <h2 className="font-semibold text-sm text-slate-900 dark:text-slate-100 flex items-center gap-1.5">
                <FileSignature className="w-4 h-4" />
                <span>4. Engagement Letter e-Signature & Retainer</span>
              </h2>
              {portal.engagementLetterPreview && (
                <pre className="p-3 bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded text-[11px] whitespace-pre-wrap max-h-48 overflow-auto">
                  {portal.engagementLetterPreview}
                </pre>
              )}
              <div className="flex flex-col gap-2">
                <label className="flex items-center gap-2 cursor-pointer">
                  <input type="checkbox" checked={signEngagement} onChange={(e) => setSignEngagement(e.target.checked)} className="accent-[#1E3A5F]" />
                  <span>I electronically sign the Engagement Letter (status: <strong>{portal.engagementStatus}</strong>)</span>
                </label>
                <label className="flex items-center gap-2 cursor-pointer">
                  <input type="checkbox" checked={confirmRetainer} onChange={(e) => setConfirmRetainer(e.target.checked)} className="accent-[#1E3A5F]" />
                  <span>Confirm retainer payment initiated (AED {portal.retainerAmountAed.toLocaleString()} — placeholder status: {portal.retainerPaymentStatus})</span>
                </label>
              </div>
            </div>

            <div className="pt-3 border-t border-slate-200 dark:border-slate-800 flex justify-end">
              <button
                type="button"
                disabled={busy}
                onClick={handleSubmit}
                className="px-5 py-2.5 bg-[#1E3A5F] text-white rounded-md font-medium hover:bg-[#162b47] disabled:opacity-50"
              >
                {busy ? 'Submitting...' : 'Submit Onboarding Pack Securely'}
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
