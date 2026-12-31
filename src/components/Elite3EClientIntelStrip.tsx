import { useEffect, useState } from 'react';
import { AlertTriangle, Building2, Clock, MapPin } from 'lucide-react';
import { apiRequest } from '../lib/api';

export interface ClientIntelSummaryPayload {
  hasVerifiedData: boolean;
  clientIndex: number | null;
  clientNumber: string | null;
  entityNo: number | null;
  unpaidByCurrency: Array<{
    currency: string;
    unpaidAmount: number;
    invoiceCount: number;
    oldestInvDate: string | null;
    maxAgingDays: number;
  }>;
  reversedInvoicesExcluded: number;
  maxAgingDays: number;
  creditHoldRecommended: boolean;
  thirdPartyPayorCount: number;
  thirdPartyPayors: Array<{
    invIndex: number;
    invNumber: string | null;
    payorName: string | null;
    currency: string | null;
    balAmt: number | null;
    reason: string;
  }>;
  verifiedAddresses: Array<{
    addrIndex: number;
    description: string | null;
    formatted: string;
    country: string | null;
    email: string | null;
    isDefault: boolean;
  }>;
  activeWorkingTimekeepers: Array<{
    timekeeperIndex: number;
    lastWorkDate: string | null;
    entryCount: number;
    totalHrs: number;
  }>;
  dormantMattersCount: number;
  note: string;
}

interface Elite3EClientIntelStripProps {
  activeUserId: string;
  clientNumber?: string | null;
  entityNo?: number | string | null;
  compact?: boolean;
  clientStatus?: string;
  overdueAr?: number;
  unbilledWip?: number;
  trustBalance?: number;
  riskBand?: string;
  kycExpiryDate?: string;
  activeWallsCount?: number;
}

export function Elite3EClientIntelStrip({
  activeUserId,
  clientNumber,
  entityNo,
  compact = false,
  clientStatus,
  overdueAr,
  unbilledWip,
  trustBalance,
  riskBand,
  kycExpiryDate,
  activeWallsCount,
}: Elite3EClientIntelStripProps) {
  const [intel, setIntel] = useState<ClientIntelSummaryPayload | null>(null);
  const [denied, setDenied] = useState(false);

  const cleanClient = (clientNumber ?? '').trim();
  const cleanEntity = entityNo !== null && entityNo !== undefined ? String(entityNo).trim() : '';

  useEffect(() => {
    if (!cleanClient && !cleanEntity) {
      setIntel(null);
      setDenied(false);
      return;
    }
    let active = true;
    setDenied(false);
    const qs = new URLSearchParams();
    if (cleanClient) qs.set('clientNumber', cleanClient);
    if (/^\d+$/.test(cleanEntity)) qs.set('entityNo', cleanEntity);
    apiRequest<ClientIntelSummaryPayload>(
      `/api/elite3e/intelligence/client-summary?${qs.toString()}`,
      activeUserId
    )
      .then((res) => {
        if (!active) return;
        setIntel(res);
      })
      .catch((err: Error) => {
        if (!active) return;
        if (err.message.toLowerCase().includes('ethical wall') || err.message.includes('403')) {
          setDenied(true);
        }
        setIntel(null);
      });
    return () => {
      active = false;
    };
  }, [activeUserId, cleanClient, cleanEntity]);

  const hasContextMetrics =
    Boolean(clientStatus) ||
    overdueAr !== undefined ||
    unbilledWip !== undefined ||
    trustBalance !== undefined ||
    Boolean(riskBand) ||
    Boolean(kycExpiryDate) ||
    activeWallsCount !== undefined;

  if (denied) {
    return (
      <div className="p-2.5 rounded border border-red-200 dark:border-red-900 bg-red-50/70 dark:bg-red-950/30 text-[11px] text-red-700 dark:text-red-300 flex items-center gap-1.5">
        <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
        <span>Verified 3E financial &amp; address details are restricted by an active Ethical Wall.</span>
      </div>
    );
  }

  if ((!intel || !intel.hasVerifiedData) && !hasContextMetrics) return null;

  const hasUnpaid = Boolean(intel && intel.unpaidByCurrency.length > 0);
  const hasAlert =
    Boolean(intel && (intel.creditHoldRecommended || intel.thirdPartyPayorCount > 0)) ||
    (trustBalance !== undefined && trustBalance > 0) ||
    (activeWallsCount !== undefined && activeWallsCount > 0);

  return (
    <div
      className={`rounded-md border text-[11px] space-y-2 ${
        compact ? 'p-2.5' : 'p-3'
      } ${
        hasAlert
          ? 'bg-amber-50/70 dark:bg-amber-950/25 border-amber-200 dark:border-amber-900 text-amber-900 dark:text-amber-200'
          : 'bg-slate-50/80 dark:bg-slate-900/60 border-slate-200 dark:border-slate-800 text-slate-700 dark:text-slate-300'
      }`}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="font-semibold flex items-center gap-1.5">
          <Building2 className="w-3.5 h-3.5 shrink-0" />
          <span>{intel?.hasVerifiedData ? 'Verified 3E Invoice & Address Intelligence' : 'Live 3E Context Header'}</span>
        </div>
        {intel?.hasVerifiedData && (
          <div className="font-mono text-[10px] text-slate-500 dark:text-slate-400">
            {intel.reversedInvoicesExcluded} reversed excluded
          </div>
        )}
      </div>

      {hasContextMetrics && (
        <div className="grid grid-cols-2 sm:grid-cols-4 md:grid-cols-7 gap-2 pt-1 border-t border-slate-200/70 dark:border-slate-700/70 text-[10px]">
          {clientStatus && (
            <div>
              <div className="text-slate-500 dark:text-slate-400">3E Status</div>
              <div className="font-medium text-slate-900 dark:text-slate-100">{clientStatus}</div>
            </div>
          )}
          {overdueAr !== undefined && (
            <div>
              <div className="text-slate-500 dark:text-slate-400">Overdue AR</div>
              <div className="font-mono tabular-nums font-medium">AED {Math.round(overdueAr).toLocaleString()}</div>
            </div>
          )}
          {unbilledWip !== undefined && (
            <div>
              <div className="text-slate-500 dark:text-slate-400">Unbilled WIP</div>
              <div className="font-mono tabular-nums font-medium">AED {Math.round(unbilledWip).toLocaleString()}</div>
            </div>
          )}
          {trustBalance !== undefined && (
            <div>
              <div className="text-slate-500 dark:text-slate-400">Trust Balance</div>
              <div className={`font-mono tabular-nums font-medium ${trustBalance > 0 ? 'text-red-700 dark:text-red-400' : ''}`}>
                AED {trustBalance.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
              </div>
            </div>
          )}
          {riskBand && (
            <div>
              <div className="text-slate-500 dark:text-slate-400">Risk Band</div>
              <div className="font-medium text-slate-900 dark:text-slate-100">{riskBand}</div>
            </div>
          )}
          {kycExpiryDate && (
            <div>
              <div className="text-slate-500 dark:text-slate-400">KYC Expiry</div>
              <div className="font-mono tabular-nums font-medium">{kycExpiryDate}</div>
            </div>
          )}
          {activeWallsCount !== undefined && (
            <div>
              <div className="text-slate-500 dark:text-slate-400">Active Walls</div>
              <div className={`font-mono tabular-nums font-medium ${activeWallsCount > 0 ? 'text-red-700 dark:text-red-400' : ''}`}>
                {activeWallsCount}
              </div>
            </div>
          )}
        </div>
      )}

      {intel?.hasVerifiedData && (
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1 font-mono">
          <span>
            Unpaid:{' '}
            {hasUnpaid
              ? intel.unpaidByCurrency
                  .map((u) => `${u.currency} ${u.unpaidAmount.toLocaleString()} (${u.invoiceCount} inv, ${u.maxAgingDays}d)`)
                  .join(' · ')
              : '0'}
          </span>
          {intel.creditHoldRecommended && (
            <span className="font-semibold text-red-700 dark:text-red-400">
              CREDIT HOLD RECOMMENDED (&gt;90d overdue)
            </span>
          )}
          {intel.thirdPartyPayorCount > 0 && (
            <span className="font-semibold text-amber-800 dark:text-amber-300">
              AML FLAG: {intel.thirdPartyPayorCount} third-party payor invoice(s)
            </span>
          )}
        </div>
      )}

      {!compact && intel && intel.verifiedAddresses.length > 0 && (
        <div className="flex items-start gap-1.5 text-slate-600 dark:text-slate-300">
          <MapPin className="w-3.5 h-3.5 shrink-0 mt-0.5 text-slate-400" />
          <div>
            <span className="font-medium">Verified 3E Site Address:</span>{' '}
            {intel.verifiedAddresses[0].formatted}
            {intel.verifiedAddresses[0].email ? ` · ${intel.verifiedAddresses[0].email}` : ''}
          </div>
        </div>
      )}

      {!compact && intel && (intel.activeWorkingTimekeepers.length > 0 || intel.dormantMattersCount > 0) && (
        <div className="flex items-center gap-1.5 text-slate-600 dark:text-slate-400">
          <Clock className="w-3.5 h-3.5 shrink-0" />
          <span>
            Active fee-earners (TimeCard): {intel.activeWorkingTimekeepers.length}
            {intel.dormantMattersCount > 0 ? ` · ${intel.dormantMattersCount} dormant matter(s) (≥365d)` : ''}
          </span>
        </div>
      )}
    </div>
  );
}
