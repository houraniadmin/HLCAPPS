import {
  AlertTriangle,
  CheckCircle2,
  Download,
  ExternalLink,
  FileText,
  Loader2,
  RefreshCw,
  ShieldCheck,
  Sparkles,
  Trash2,
  X,
  XCircle,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { apiRequest, fetchApiBlob, formatGstDateTime } from '../lib/api';
import {
  IntakeRequest,
  KycDocReviewStatus,
  KycDocType,
  KycDocumentReview,
} from '../types/domain';

export const KYC_DOC_TYPE_LABELS: Record<KycDocType, string> = {
  emirates_id: 'Emirates ID',
  passport: 'Passport',
  trade_license_cr: 'Trade License / CR',
  visa: 'Residence Visa',
  sof_statement: 'Source of Funds Statement',
  moa_aoa: 'MoA / AoA',
  ubo_chart: 'UBO Chart / Declaration',
  other: 'Other Document',
};

const DOC_TYPE_OPTIONS = Object.entries(KYC_DOC_TYPE_LABELS) as Array<[KycDocType, string]>;

interface Props {
  userId: string;
  userRole: string;
  requestId: string;
  referenceNumber: string;
  doc: KycDocumentReview;
  canReview: boolean;
  onClose: () => void;
  onUpdated: (doc: KycDocumentReview, updatedRequest?: IntakeRequest, shouldClose?: boolean) => void;
  onDeleted?: (docId: string, updatedRequest?: IntakeRequest) => void;
}

function formatFileSize(bytes: number): string {
  if (!bytes || bytes <= 0) return '—';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function getExpiryAlert(expiryDate?: string): { level: 'expired' | 'soon'; message: string } | null {
  if (!expiryDate || !/^\d{4}-\d{2}-\d{2}$/.test(expiryDate)) return null;
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const exp = new Date(`${expiryDate}T00:00:00`);
  if (Number.isNaN(exp.getTime())) return null;
  const diffDays = Math.ceil((exp.getTime() - today.getTime()) / (1000 * 60 * 60 * 24));
  if (diffDays < 0) {
    return {
      level: 'expired',
      message: `Document expired ${Math.abs(diffDays)} day${Math.abs(diffDays) === 1 ? '' : 's'} ago (${expiryDate}).`,
    };
  }
  if (diffDays <= 30) {
    return {
      level: 'soon',
      message: `Document expires in ${diffDays} day${diffDays === 1 ? '' : 's'} (${expiryDate}).`,
    };
  }
  return null;
}

function ReviewStatusBadge({ status }: { status: KycDocReviewStatus }) {
  if (status === 'verified') {
    return (
      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-medium bg-emerald-100 text-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-800">
        <CheckCircle2 className="w-3 h-3" />
        Verified
      </span>
    );
  }
  if (status === 'rejected') {
    return (
      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-medium bg-red-100 text-red-800 dark:bg-red-950/60 dark:text-red-300 border border-red-200 dark:border-red-800">
        <XCircle className="w-3 h-3" />
        Needs Re-upload
      </span>
    );
  }
  return (
    <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-medium bg-amber-100 text-amber-800 dark:bg-amber-950/60 dark:text-amber-300 border border-amber-200 dark:border-amber-800">
      <AlertTriangle className="w-3 h-3" />
      Pending Review
    </span>
  );
}

const ZOOM_CLASSES = ['w-full max-w-full', 'w-[140%] max-w-none', 'w-[190%] max-w-none'] as const;

export function KycDocumentPreviewModal({
  userId,
  userRole,
  requestId,
  referenceNumber,
  doc,
  canReview,
  onClose,
  onUpdated,
  onDeleted,
}: Props) {
  const [currentDoc, setCurrentDoc] = useState<KycDocumentReview>(doc);
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [previewMime, setPreviewMime] = useState<string>(doc.mimeType || '');
  const [loadingPreview, setLoadingPreview] = useState(true);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const [zoomIdx, setZoomIdx] = useState<0 | 1 | 2>(0);

  // Editable form state (used when canReview === true)
  const [docType, setDocType] = useState<KycDocType>(doc.docType);
  const [holderName, setHolderName] = useState(doc.holderName || '');
  const [documentNumber, setDocumentNumber] = useState(doc.documentNumber || '');
  const [issueDate, setIssueDate] = useState(doc.issueDate || '');
  const [expiryDate, setExpiryDate] = useState(doc.expiryDate || '');
  const [issuingCountry, setIssuingCountry] = useState(doc.issuingCountry || '');
  const [complianceNotes, setComplianceNotes] = useState(doc.complianceNotes || '');

  const [extracting, setExtracting] = useState(false);
  const [saving, setSaving] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [feedback, setFeedback] = useState<{ kind: 'success' | 'error'; text: string } | null>(null);

  useEffect(() => {
    setCurrentDoc(doc);
    setDocType(doc.docType);
    setHolderName(doc.holderName || '');
    setDocumentNumber(doc.documentNumber || '');
    setIssueDate(doc.issueDate || '');
    setExpiryDate(doc.expiryDate || '');
    setIssuingCountry(doc.issuingCountry || '');
    setComplianceNotes(doc.complianceNotes || '');
    setConfirmDelete(false);
    setDeleting(false);
    setFeedback(null);
    setZoomIdx(0);
  }, [doc]);

  useEffect(() => {
    let active = true;
    let objectUrl: string | null = null;
    setLoadingPreview(true);
    setPreviewError(null);
    setPreviewUrl(null);

    fetchApiBlob(`/api/requests/${requestId}/kyc/documents/${doc.id}/content`, userId)
      .then(({ blob, contentType }) => {
        if (!active) return;
        objectUrl = URL.createObjectURL(blob);
        setPreviewUrl(objectUrl);
        setPreviewMime(contentType || doc.mimeType || '');
      })
      .catch((err) => {
        if (!active) return;
        setPreviewError((err as Error).message || 'Preview unavailable.');
      })
      .finally(() => {
        if (active) setLoadingPreview(false);
      });

    return () => {
      active = false;
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [requestId, doc.id, doc.mimeType, userId]);

  useEffect(() => {
    function handleKeyDown(e: KeyboardEvent) {
      if (e.key === 'Escape') onClose();
    }
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [onClose]);

  const effectiveMime = (previewMime || currentDoc.mimeType || '').toLowerCase();
  const isPdf = effectiveMime.includes('pdf') || currentDoc.fileName.toLowerCase().endsWith('.pdf');
  const isImage =
    effectiveMime.startsWith('image/') ||
    /\.(png|jpe?g|webp|gif)$/i.test(currentDoc.fileName);

  const expiryAlert = useMemo(
    () => getExpiryAlert(canReview ? expiryDate : currentDoc.expiryDate),
    [canReview, expiryDate, currentDoc.expiryDate]
  );

  const canRunExtraction =
    userRole !== 'read_only_auditor' && (canReview || currentDoc.reviewStatus !== 'verified');

  async function handleExtract() {
    setExtracting(true);
    setFeedback(null);
    try {
      const res = await apiRequest<{ ok: boolean; document: KycDocumentReview }>(
        `/api/requests/${requestId}/kyc/documents/${currentDoc.id}/extract`,
        userId,
        { method: 'POST' }
      );
      const updated = res.document;
      setCurrentDoc(updated);
      setDocType(updated.docType);
      setHolderName(updated.holderName || '');
      setDocumentNumber(updated.documentNumber || '');
      setIssueDate(updated.issueDate || '');
      setExpiryDate(updated.expiryDate || '');
      setIssuingCountry(updated.issuingCountry || '');
      onUpdated(updated);

      if (updated.extractionStatus === 'extracted') {
        setFeedback({
          kind: 'success',
          text: 'Document fields extracted automatically. Verify values against the document before committing.',
        });
      } else if (updated.extractionStatus === 'partial') {
        setFeedback({
          kind: 'success',
          text: updated.extractionNote || 'Partial fields extracted. Complete any missing fields manually.',
        });
      } else {
        setFeedback({
          kind: 'error',
          text: updated.extractionNote || 'Automatic extraction could not read this document. Please enter fields manually.',
        });
      }
    } catch (err) {
      setFeedback({
        kind: 'error',
        text: (err as Error).message || 'Extraction failed. Please enter fields manually.',
      });
    } finally {
      setExtracting(false);
    }
  }

  async function handleSaveReview(reviewStatus: KycDocReviewStatus) {
    setSaving(true);
    setFeedback(null);
    try {
      const res = await apiRequest<{
        ok: boolean;
        document: KycDocumentReview;
        request?: IntakeRequest;
      }>(`/api/requests/${requestId}/kyc/documents/${currentDoc.id}/review`, userId, {
        method: 'POST',
        body: JSON.stringify({
          docType,
          holderName,
          documentNumber,
          issueDate,
          expiryDate,
          issuingCountry,
          complianceNotes,
          reviewStatus,
        }),
      });
      setCurrentDoc(res.document);
      if (reviewStatus === 'verified') {
        onUpdated(res.document, res.request, true);
        onClose();
        return;
      }
      onUpdated(res.document, res.request, false);
      const label =
        reviewStatus === 'rejected'
          ? 'Marked as needing re-upload and saved.'
          : 'Draft review and comments saved.';
      setFeedback({ kind: 'success', text: label });
    } catch (err) {
      setFeedback({
        kind: 'error',
        text: (err as Error).message || 'Failed to commit document review.',
      });
    } finally {
      setSaving(false);
    }
  }

  async function handleDeleteDocument() {
    setDeleting(true);
    setFeedback(null);
    try {
      const res = await apiRequest<{
        ok: boolean;
        deletedId: string;
        request?: IntakeRequest;
      }>(`/api/requests/${requestId}/kyc/documents/${currentDoc.id}`, userId, {
        method: 'DELETE',
      });
      onDeleted?.(res.deletedId || currentDoc.id, res.request);
      onClose();
    } catch (err) {
      setFeedback({
        kind: 'error',
        text: (err as Error).message || 'Failed to delete document.',
      });
      setConfirmDelete(false);
    } finally {
      setDeleting(false);
    }
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/70 backdrop-blur-[2px] p-3 sm:p-5"
      role="dialog"
      aria-modal="true"
      aria-labelledby="kyc-doc-preview-title"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="w-full max-w-7xl h-[92vh] bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl shadow-2xl flex flex-col overflow-hidden">
        {/* Header */}
        <div className="flex flex-wrap items-center justify-between gap-3 px-5 py-3 border-b border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/80 shrink-0">
          <div className="flex items-center gap-3 min-w-0">
            <div className="w-9 h-9 rounded-lg bg-[#1E3A5F]/10 dark:bg-sky-900/40 text-[#1E3A5F] dark:text-sky-300 flex items-center justify-center shrink-0">
              <FileText className="w-5 h-5" />
            </div>
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <h2
                  id="kyc-doc-preview-title"
                  className="text-sm font-semibold text-slate-900 dark:text-slate-100 truncate max-w-[340px] sm:max-w-[500px]"
                  title={currentDoc.fileName}
                >
                  {currentDoc.fileName}
                </h2>
                <ReviewStatusBadge status={currentDoc.reviewStatus} />
                <span className="px-2 py-0.5 rounded-full text-[11px] font-medium bg-slate-200/80 dark:bg-slate-800 text-slate-700 dark:text-slate-300">
                  {currentDoc.source === 'client_portal' ? 'Client Portal' : 'Internal Upload'}
                </span>
              </div>
              <div className="text-[11px] text-slate-500 font-mono truncate">
                {referenceNumber} · {formatFileSize(currentDoc.sizeBytes)}
                {currentDoc.sha256 ? ` · SHA-256 ${currentDoc.sha256.slice(0, 12)}…` : ''}
              </div>
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            {currentDoc.sharepointUrl && (
              <a
                href={currentDoc.sharepointUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium border border-slate-300 dark:border-slate-700 rounded-md text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800"
              >
                <ExternalLink className="w-3.5 h-3.5" />
                <span>Open in SharePoint</span>
              </a>
            )}
            <button
              type="button"
              onClick={onClose}
              aria-label="Close document preview"
              className="p-1.5 rounded-md text-slate-500 hover:text-slate-900 dark:hover:text-slate-100 hover:bg-slate-200/70 dark:hover:bg-slate-800"
            >
              <X className="w-5 h-5" />
            </button>
          </div>
        </div>

        {/* Split Body */}
        <div className="flex-1 min-h-0 grid grid-cols-1 lg:grid-cols-[minmax(0,1.4fr)_minmax(360px,1fr)]">
          {/* Left: Document Viewer */}
          <div className="flex flex-col min-h-[260px] lg:min-h-0 bg-slate-100 dark:bg-slate-950 border-b lg:border-b-0 lg:border-r border-slate-200 dark:border-slate-800">
            <div className="flex items-center justify-between gap-2 px-4 py-2 border-b border-slate-200 dark:border-slate-800 bg-white/70 dark:bg-slate-900/70 text-[11px] text-slate-600 dark:text-slate-400 shrink-0">
              <span className="truncate">{effectiveMime || 'Document Preview'}</span>
              <div className="flex items-center gap-1.5 shrink-0">
                {isImage && previewUrl && (
                  <>
                    <button
                      type="button"
                      onClick={() => setZoomIdx((z) => (z > 0 ? ((z - 1) as 0 | 1 | 2) : 0))}
                      disabled={zoomIdx === 0}
                      className="p-1 rounded border border-slate-300 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-40"
                      title="Zoom out"
                    >
                      <ZoomOut className="w-3.5 h-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={() => setZoomIdx((z) => (z < 2 ? ((z + 1) as 0 | 1 | 2) : 2))}
                      disabled={zoomIdx === 2}
                      className="p-1 rounded border border-slate-300 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-40"
                      title="Zoom in"
                    >
                      <ZoomIn className="w-3.5 h-3.5" />
                    </button>
                  </>
                )}
                {previewUrl && (
                  <a
                    href={previewUrl}
                    download={currentDoc.fileName}
                    className="inline-flex items-center gap-1 px-2 py-1 rounded border border-slate-300 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-200"
                  >
                    <Download className="w-3 h-3" />
                    <span>Download</span>
                  </a>
                )}
              </div>
            </div>

            <div className="flex-1 min-h-0 overflow-auto flex items-center justify-center">
              {loadingPreview ? (
                <div className="flex flex-col items-center gap-2 text-xs text-slate-500 p-6">
                  <Loader2 className="w-6 h-6 animate-spin text-[#1E3A5F] dark:text-sky-400" />
                  <span>Loading document preview…</span>
                </div>
              ) : previewError || !previewUrl ? (
                <div className="max-w-sm text-center space-y-3 p-6">
                  <FileText className="w-10 h-10 mx-auto text-slate-400" />
                  <div className="text-sm font-medium text-slate-800 dark:text-slate-200">
                    Inline preview unavailable
                  </div>
                  <p className="text-xs text-slate-500">
                    {previewError || 'The binary file could not be loaded for inline preview.'}
                  </p>
                  {currentDoc.sharepointUrl && (
                    <a
                      href={currentDoc.sharepointUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium bg-[#1E3A5F] text-white rounded-md hover:bg-[#162d4b]"
                    >
                      <ExternalLink className="w-3.5 h-3.5" />
                      <span>Open in SharePoint</span>
                    </a>
                  )}
                </div>
              ) : isPdf ? (
                <iframe
                  src={previewUrl}
                  title={currentDoc.fileName}
                  className="w-full h-full bg-white border-0"
                />
              ) : isImage ? (
                <div className="w-full h-full overflow-auto p-4 flex items-start justify-center">
                  <img
                    src={previewUrl}
                    alt={currentDoc.fileName}
                    className={`${ZOOM_CLASSES[zoomIdx]} h-auto rounded shadow border border-slate-200 dark:border-slate-800 bg-white`}
                  />
                </div>
              ) : (
                <div className="max-w-sm text-center space-y-3 p-6">
                  <FileText className="w-10 h-10 mx-auto text-slate-400" />
                  <div className="text-sm font-medium text-slate-800 dark:text-slate-200">
                    Inline rendering not supported for this file type
                  </div>
                  <p className="text-xs text-slate-500">
                    Download the file or open it in SharePoint to inspect its contents, then record the details on the right.
                  </p>
                  <div className="flex flex-wrap items-center justify-center gap-2">
                    <a
                      href={previewUrl}
                      download={currentDoc.fileName}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium bg-[#1E3A5F] text-white rounded-md hover:bg-[#162d4b]"
                    >
                      <Download className="w-3.5 h-3.5" />
                      <span>Download File</span>
                    </a>
                    {currentDoc.sharepointUrl && (
                      <a
                        href={currentDoc.sharepointUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium border border-slate-300 dark:border-slate-700 rounded-md hover:bg-white dark:hover:bg-slate-800"
                      >
                        <ExternalLink className="w-3.5 h-3.5" />
                        <span>Open in SharePoint</span>
                      </a>
                    )}
                  </div>
                </div>
              )}
            </div>
          </div>

          {/* Right: Data Extraction & Compliance Review */}
          <div className="flex flex-col min-h-0 bg-white dark:bg-slate-900">
            <div className="flex-1 min-h-0 overflow-y-auto p-5 space-y-4 text-xs">
              {/* Extraction Status Card */}
              <div
                className={`p-3 rounded-lg border space-y-2 ${
                  currentDoc.extractionStatus === 'extracted'
                    ? 'bg-emerald-50/70 dark:bg-emerald-950/25 border-emerald-200 dark:border-emerald-900 text-emerald-900 dark:text-emerald-200'
                    : currentDoc.extractionStatus === 'partial' || currentDoc.extractionStatus === 'failed'
                      ? 'bg-amber-50 dark:bg-amber-950/25 border-amber-200 dark:border-amber-900 text-amber-900 dark:text-amber-200'
                      : 'bg-slate-50 dark:bg-slate-950/60 border-slate-200 dark:border-slate-800 text-slate-700 dark:text-slate-300'
                }`}
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="flex items-center gap-1.5 font-semibold">
                    <Sparkles className="w-3.5 h-3.5 shrink-0" />
                    <span>
                      {currentDoc.extractionStatus === 'extracted'
                        ? 'Auto-Extracted Fields Ready for Verification'
                        : currentDoc.extractionStatus === 'partial'
                          ? 'Partial Extraction — Verify & Fill Missing Fields'
                          : currentDoc.extractionStatus === 'failed'
                            ? 'Auto-Extraction Failed — Enter Manually'
                            : currentDoc.extractionStatus === 'manual'
                              ? 'Manually Entered / Verified Metadata'
                              : 'Awaiting Extraction or Manual Entry'}
                    </span>
                  </div>
                  {canRunExtraction && (
                    <button
                      type="button"
                      disabled={extracting || saving}
                      onClick={() => void handleExtract()}
                      className="inline-flex items-center gap-1 px-2 py-1 rounded text-[11px] font-medium bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 text-slate-800 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-50 shrink-0"
                    >
                      {extracting ? (
                        <Loader2 className="w-3 h-3 animate-spin" />
                      ) : (
                        <RefreshCw className="w-3 h-3" />
                      )}
                      <span>{extracting ? 'Extracting…' : 'Re-run Auto-Extract'}</span>
                    </button>
                  )}
                </div>
                {currentDoc.extractionNote && (
                  <p className="text-[11px] opacity-90 leading-relaxed">{currentDoc.extractionNote}</p>
                )}
              </div>

              {expiryAlert && (
                <div
                  className={`p-2.5 rounded-lg border text-[11px] font-medium flex items-center gap-2 ${
                    expiryAlert.level === 'expired'
                      ? 'bg-red-50 dark:bg-red-950/30 border-red-200 dark:border-red-900 text-red-800 dark:text-red-300'
                      : 'bg-amber-50 dark:bg-amber-950/30 border-amber-200 dark:border-amber-900 text-amber-800 dark:text-amber-300'
                  }`}
                >
                  <AlertTriangle className="w-4 h-4 shrink-0" />
                  <span>{expiryAlert.message}</span>
                </div>
              )}

              {feedback && (
                <div
                  className={`p-2.5 rounded-lg border text-[11px] font-medium ${
                    feedback.kind === 'success'
                      ? 'bg-emerald-50 dark:bg-emerald-950/30 border-emerald-200 dark:border-emerald-900 text-emerald-800 dark:text-emerald-300'
                      : 'bg-red-50 dark:bg-red-950/30 border-red-200 dark:border-red-900 text-red-800 dark:text-red-300'
                  }`}
                >
                  {feedback.text}
                </div>
              )}

              {canReview ? (
                <div className="space-y-3">
                  <div>
                    <label className="block text-[11px] font-medium text-slate-600 dark:text-slate-400 mb-1">
                      Document Type
                    </label>
                    <select
                      value={docType}
                      onChange={(e) => setDocType(e.target.value as KycDocType)}
                      className="w-full px-2.5 py-1.5 border border-slate-300 dark:border-slate-700 rounded-md bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100"
                    >
                      {DOC_TYPE_OPTIONS.map(([val, label]) => (
                        <option key={val} value={val}>
                          {label}
                        </option>
                      ))}
                    </select>
                  </div>

                  <div>
                    <label className="block text-[11px] font-medium text-slate-600 dark:text-slate-400 mb-1">
                      Holder / Legal Entity Name
                    </label>
                    <input
                      type="text"
                      value={holderName}
                      onChange={(e) => setHolderName(e.target.value)}
                      placeholder="Full name or company name on document"
                      className="w-full px-2.5 py-1.5 border border-slate-300 dark:border-slate-700 rounded-md bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100"
                    />
                  </div>

                  <div>
                    <label className="block text-[11px] font-medium text-slate-600 dark:text-slate-400 mb-1">
                      Document No. (ID / Passport / Trade License)
                    </label>
                    <input
                      type="text"
                      value={documentNumber}
                      onChange={(e) => setDocumentNumber(e.target.value)}
                      placeholder="e.g. 784-1990-1234567-1"
                      className="w-full px-2.5 py-1.5 font-mono border border-slate-300 dark:border-slate-700 rounded-md bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100"
                    />
                  </div>

                  <div className="grid grid-cols-2 gap-3">
                    <div>
                      <label className="block text-[11px] font-medium text-slate-600 dark:text-slate-400 mb-1">
                        Issue Date
                      </label>
                      <input
                        type="date"
                        value={issueDate}
                        onChange={(e) => setIssueDate(e.target.value)}
                        className="w-full px-2.5 py-1.5 border border-slate-300 dark:border-slate-700 rounded-md bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100"
                      />
                    </div>
                    <div>
                      <label className="block text-[11px] font-medium text-slate-600 dark:text-slate-400 mb-1">
                        Expiry Date
                      </label>
                      <input
                        type="date"
                        value={expiryDate}
                        onChange={(e) => setExpiryDate(e.target.value)}
                        className="w-full px-2.5 py-1.5 border border-slate-300 dark:border-slate-700 rounded-md bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100"
                      />
                    </div>
                  </div>

                  <div>
                    <label className="block text-[11px] font-medium text-slate-600 dark:text-slate-400 mb-1">
                      Issuing Country / Authority
                    </label>
                    <input
                      type="text"
                      value={issuingCountry}
                      onChange={(e) => setIssuingCountry(e.target.value)}
                      placeholder="e.g. UAE, DIFC, ADGM, UK"
                      className="w-full px-2.5 py-1.5 border border-slate-300 dark:border-slate-700 rounded-md bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100"
                    />
                  </div>

                  <div>
                    <div className="flex items-center justify-between mb-1">
                      <label className="text-[11px] font-medium text-slate-600 dark:text-slate-400">
                        Compliance Comments / Notes
                      </label>
                      <span className="text-[10px] text-slate-400">
                        Internal · hidden from requester &amp; client
                      </span>
                    </div>
                    <textarea
                      rows={4}
                      value={complianceNotes}
                      onChange={(e) => setComplianceNotes(e.target.value)}
                      placeholder="Record verification checks, discrepancies, or reason for re-upload request…"
                      className="w-full px-2.5 py-1.5 border border-slate-300 dark:border-slate-700 rounded-md bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100 resize-y"
                    />
                  </div>
                </div>
              ) : (
                <div className="space-y-3">
                  <div className="grid grid-cols-2 gap-3 p-3 rounded-lg bg-slate-50 dark:bg-slate-950/60 border border-slate-200 dark:border-slate-800">
                    <div className="col-span-2">
                      <div className="text-[10px] uppercase tracking-wider text-slate-400">Document Type</div>
                      <div className="font-medium text-slate-900 dark:text-slate-100 mt-0.5">
                        {KYC_DOC_TYPE_LABELS[currentDoc.docType] || currentDoc.docType}
                      </div>
                    </div>
                    <div className="col-span-2">
                      <div className="text-[10px] uppercase tracking-wider text-slate-400">Holder / Entity Name</div>
                      <div className="font-medium text-slate-900 dark:text-slate-100 mt-0.5">
                        {currentDoc.holderName || '—'}
                      </div>
                    </div>
                    <div className="col-span-2">
                      <div className="text-[10px] uppercase tracking-wider text-slate-400">Document No.</div>
                      <div className="font-mono text-slate-900 dark:text-slate-100 mt-0.5">
                        {currentDoc.documentNumber || '—'}
                      </div>
                    </div>
                    <div>
                      <div className="text-[10px] uppercase tracking-wider text-slate-400">Issue Date</div>
                      <div className="font-mono text-slate-900 dark:text-slate-100 mt-0.5">
                        {currentDoc.issueDate || '—'}
                      </div>
                    </div>
                    <div>
                      <div className="text-[10px] uppercase tracking-wider text-slate-400">Expiry Date</div>
                      <div className="font-mono text-slate-900 dark:text-slate-100 mt-0.5">
                        {currentDoc.expiryDate || '—'}
                      </div>
                    </div>
                    <div className="col-span-2">
                      <div className="text-[10px] uppercase tracking-wider text-slate-400">Issuing Country</div>
                      <div className="text-slate-900 dark:text-slate-100 mt-0.5">
                        {currentDoc.issuingCountry || '—'}
                      </div>
                    </div>
                  </div>
                  <div className="p-3 rounded-lg border border-slate-200 dark:border-slate-800 text-[11px] text-slate-500 flex items-start gap-2">
                    <ShieldCheck className="w-4 h-4 shrink-0 text-slate-400 mt-0.5" />
                    <span>
                      Read-only view. Verification decisions and internal compliance notes are restricted to Compliance reviewers.
                    </span>
                  </div>
                </div>
              )}

              {/* Provenance Footer inside scroll body */}
              <div className="pt-3 border-t border-slate-200 dark:border-slate-800 grid grid-cols-2 gap-2 text-[11px] text-slate-500">
                <div>
                  <span className="block text-[10px] uppercase tracking-wider text-slate-400">Uploaded</span>
                  <span className="text-slate-700 dark:text-slate-300">{currentDoc.uploadedBy}</span>
                  <span className="block">{formatGstDateTime(currentDoc.uploadedAt)}</span>
                </div>
                <div>
                  <span className="block text-[10px] uppercase tracking-wider text-slate-400">Last Reviewed</span>
                  {currentDoc.reviewedBy ? (
                    <>
                      <span className="text-slate-700 dark:text-slate-300">{currentDoc.reviewedBy}</span>
                      <span className="block">{formatGstDateTime(currentDoc.reviewedAt)}</span>
                    </>
                  ) : (
                    <span>Not yet reviewed</span>
                  )}
                </div>
              </div>
            </div>

            {/* Sticky Action Footer (Delete for wrong non-verified upload + Compliance review commit) */}
            {(canReview || (onDeleted && currentDoc.reviewStatus !== 'verified' && userRole !== 'read_only_auditor')) && (
              <div className="px-5 py-3 border-t border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/80 flex flex-wrap items-center justify-between gap-2 shrink-0">
                <div>
                  {onDeleted && currentDoc.reviewStatus !== 'verified' && userRole !== 'read_only_auditor' && (
                    confirmDelete ? (
                      <div className="inline-flex items-center gap-1.5">
                        <button
                          type="button"
                          disabled={deleting || saving || extracting}
                          onClick={() => void handleDeleteDocument()}
                          className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium bg-red-600 hover:bg-red-700 text-white rounded-md disabled:opacity-50"
                        >
                          {deleting ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Trash2 className="w-3.5 h-3.5" />}
                          <span>{deleting ? 'Deleting…' : 'Confirm Delete'}</span>
                        </button>
                        <button
                          type="button"
                          disabled={deleting}
                          onClick={() => setConfirmDelete(false)}
                          className="px-2 py-1.5 text-xs border border-slate-300 dark:border-slate-700 rounded-md text-slate-600 dark:text-slate-300"
                        >
                          Cancel
                        </button>
                      </div>
                    ) : (
                      <button
                        type="button"
                        disabled={saving || extracting || deleting}
                        onClick={() => setConfirmDelete(true)}
                        className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium border border-red-200 dark:border-red-900 rounded-md text-red-700 dark:text-red-300 hover:bg-red-50 dark:hover:bg-red-950/40 disabled:opacity-50"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                        <span>Delete Wrong File</span>
                      </button>
                    )
                  )}
                </div>
                {canReview && (
                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      disabled={saving || extracting || deleting}
                      onClick={() => void handleSaveReview('pending_review')}
                      className="px-3 py-1.5 text-xs font-medium border border-slate-300 dark:border-slate-700 rounded-md text-slate-700 dark:text-slate-200 hover:bg-white dark:hover:bg-slate-800 disabled:opacity-50"
                    >
                      Save Draft
                    </button>
                    <button
                      type="button"
                      disabled={saving || extracting || deleting}
                      onClick={() => void handleSaveReview('rejected')}
                      className="px-3 py-1.5 text-xs font-medium border border-red-300 dark:border-red-800 rounded-md text-red-700 dark:text-red-300 hover:bg-red-50 dark:hover:bg-red-950/40 disabled:opacity-50"
                    >
                      Request Re-upload
                    </button>
                    <button
                      type="button"
                      disabled={saving || extracting || deleting}
                      onClick={() => void handleSaveReview('verified')}
                      className="inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-medium bg-[#1E3A5F] hover:bg-[#162d4b] text-white rounded-md disabled:opacity-50"
                    >
                      {saving ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <CheckCircle2 className="w-3.5 h-3.5" />}
                      <span>Commit &amp; Verify</span>
                    </button>
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
