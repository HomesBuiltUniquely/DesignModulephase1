'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import { useAuth } from '../auth/AuthContext';
import { getApiBase } from '@/app/lib/apiBase';
import { isFinance10ApprovalOverdue, type QueueTimelineFields } from '@/app/Leads/[id]/lib/queueOverdueHighlight';
import FinancePaymentDetailsCard, {
  type FinancePaymentDetail,
} from './components/FinancePaymentDetailsCard';
import {
  FinanceAccessDenied,
  FINANCE_QUEUE_QUICK_NAV,
  FinanceModuleShell,
  FinancePageHeader,
  financeQueueTabClass,
} from './components/FinanceModuleShell';

type FinanceLead = QueueTimelineFields & {
  id: number;
  projectName: string;
  status: string;
  canApprove: boolean;
  financeHandlingMode?: string;
  approvedAt?: string;
  approvedBy?: string;
};

type UploadItem = {
  id: number;
  originalName: string;
  uploadedAt: string;
  status: string;
  uploadType?: string;
  s3Url?: string | null;
};

/**
 * Finance 10% payment queue: manual DQC1 path + Easebuzz Auto-approved tab.
 */
export default function Finance10pPage() {
  const { user, sessionId } = useAuth();
  const [leads, setLeads] = useState<FinanceLead[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [uploadingLeadId, setUploadingLeadId] = useState<number | null>(null);
  const [approvingLeadId, setApprovingLeadId] = useState<number | null>(null);
  const fileRef = useRef<HTMLInputElement | null>(null);
  const [targetLeadId, setTargetLeadId] = useState<number | null>(null);
  const [viewLeadId, setViewLeadId] = useState<number | null>(null);
  const [viewUploads, setViewUploads] = useState<UploadItem[]>([]);
  const [viewPayments, setViewPayments] = useState<FinancePaymentDetail[]>([]);
  const [viewLoading, setViewLoading] = useState(false);
  const [queueTab, setQueueTab] = useState<'pending' | 'auto_approved' | 'approved_history'>('pending');

  const authHeaders = useMemo(() => {
    const headers: Record<string, string> = {};
    if (sessionId) headers['Authorization'] = `Bearer ${sessionId}`;
    return headers;
  }, [sessionId]);

  const role = (user?.role || '').toLowerCase();

  const loadLeads = async () => {
    if (!sessionId) {
      setLeads([]);
      setError(null);
      setLoading(false);
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const url =
        queueTab === 'auto_approved'
          ? `${getApiBase()}/api/design-payment/finance-queue?bucket=DESIGN_10&section=AUTO_APPROVED`
          : queueTab === 'approved_history'
            ? `${getApiBase()}/api/design-payment/finance-queue?bucket=DESIGN_10&section=APPROVED_HISTORY`
            : `${getApiBase()}/api/leads/finance-10p-queue`;
      const res = await fetch(url, { headers: { ...authHeaders } });
      const text = await res.text();
      const data = (() => {
        try {
          return JSON.parse(text);
        } catch {
          return null;
        }
      })();
      if (!res.ok) throw new Error(data?.message || 'Failed to load queue');
      setLeads(Array.isArray(data) ? data : []);
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : 'Failed to load queue');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadLeads();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sessionId, queueTab]);

  const onUploadClick = (leadId: number) => {
    setTargetLeadId(leadId);
    fileRef.current?.click();
  };

  const onFileSelected = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0] || null;
    e.target.value = '';
    if (!file || !targetLeadId) return;
    setUploadingLeadId(targetLeadId);
    setError(null);
    try {
      const fd = new FormData();
      fd.append('file', file);
      const res = await fetch(`${getApiBase()}/api/leads/${targetLeadId}/payment-screenshots`, {
        method: 'POST',
        headers: { ...authHeaders },
        body: fd,
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data?.message || 'Upload failed');
      loadLeads();
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : 'Upload failed');
    } finally {
      setUploadingLeadId(null);
      setTargetLeadId(null);
    }
  };

  const onViewScreenshots = async (leadId: number) => {
    setViewLeadId(leadId);
    setViewUploads([]);
    setViewPayments([]);
    setViewLoading(true);
    try {
      const [uploadsRes, payRes] = await Promise.all([
        fetch(`${getApiBase()}/api/leads/${leadId}/uploads`, { headers: { ...authHeaders } }),
        fetch(
          `${getApiBase()}/api/design-payment/cases/${leadId}/finance-view?bucket=DESIGN_10`,
          { headers: { ...authHeaders } },
        ),
      ]);
      const data = await uploadsRes.json().catch(() => []);
      const list = Array.isArray(data) ? data : [];
      const payment = list.filter(
        (u: UploadItem) =>
          u.uploadType === 'payment_10p' ||
          u.uploadType === 'payment_screenshot' ||
          u.uploadType === 'hub_payment_proof',
      );
      setViewUploads(payment);

      const payData = await payRes.json().catch(() => null);
      setViewPayments(Array.isArray(payData?.payments) ? payData.payments : []);
    } catch {
      setViewUploads([]);
      setViewPayments([]);
    } finally {
      setViewLoading(false);
    }
  };

  const openUpload = async (leadId: number, upload: UploadItem) => {
    const external = upload.s3Url && /^https?:\/\//i.test(upload.s3Url);
    if (external) {
      window.open(upload.s3Url!, '_blank', 'noopener,noreferrer');
      return;
    }
    try {
      const res = await fetch(`${getApiBase()}/api/leads/${leadId}/uploads/${upload.id}/download`, {
        headers: { ...authHeaders },
      });
      if (!res.ok) return;
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = upload.originalName || 'download';
      a.click();
      URL.revokeObjectURL(url);
    } catch {
      // ignore
    }
  };

  const onApprove = async (leadId: number) => {
    setApprovingLeadId(leadId);
    setError(null);
    try {
      const res = await fetch(`${getApiBase()}/api/leads/${leadId}/approve-10p-payment`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...authHeaders },
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data?.message || 'Approve failed');
      loadLeads();
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : 'Approve failed');
    } finally {
      setApprovingLeadId(null);
    }
  };

  const isFinance = role === 'finance' || role === 'admin';
  if (role && !isFinance) {
    return <FinanceAccessDenied title="10% Payment" />;
  }

  return (
    <FinanceModuleShell>
        <FinancePageHeader
          title="10% Payment"
          description="Project team uploads screenshots in the lead; you can view them here, then approve. You can also upload (e.g. if received offline). Approved leads move to the next stage."
          onRefresh={() => void loadLeads()}
          loading={loading}
          quickNav={FINANCE_QUEUE_QUICK_NAV}
        />

        <div className="finance-queue-tabs">
          <button
            type="button"
            onClick={() => setQueueTab('pending')}
            className={financeQueueTabClass(queueTab === 'pending', 'pending')}
          >
            Pending (manual)
          </button>
          <button
            type="button"
            onClick={() => setQueueTab('approved_history')}
            className={financeQueueTabClass(queueTab === 'approved_history', 'history')}
          >
            Approved history (manual)
          </button>
          <button
            type="button"
            onClick={() => setQueueTab('auto_approved')}
            className={financeQueueTabClass(queueTab === 'auto_approved', 'easebuzz')}
          >
            Auto-approved (Easebuzz)
          </button>
        </div>

        {error && <div className="finance-error">{error}</div>}

        <div className="finance-table-wrap">
          <div className="finance-table-head finance-payment-queue-grid">
            <div>Lead ID</div>
            <div>Lead name</div>
            <div>Status</div>
            <div>Approved history (manual)</div>
            <div>View</div>
            <div>Upload</div>
            <div>Approve</div>
          </div>
          {leads.length === 0 ? (
            <div className="px-4 py-6 text-sm text-gray-600">
              {loading
                ? 'Loading…'
                : queueTab === 'auto_approved'
                  ? 'No Easebuzz auto-approved Design 10% rows yet.'
                  : queueTab === 'approved_history'
                    ? 'No offline / manually approved Design 10% history yet.'
                    : 'No leads at 10% payment stage. Leads appear here after DQC 1 approval.'}
            </div>
          ) : (
            leads.map((l) => {
              const busyUpload = uploadingLeadId === l.id;
              const busyApprove = approvingLeadId === l.id;
              const isAuto = queueTab === 'auto_approved' || l.financeHandlingMode === 'AUTO_APPROVED';
              const isHistory =
                queueTab === 'approved_history' || l.financeHandlingMode === 'MANUAL_APPROVED';
              const approvalOverdue =
                !isAuto &&
                !isHistory &&
                l.status === 'Pending approval' &&
                isFinance10ApprovalOverdue(l);
              const approvedWhen = l.approvedAt
                ? new Date(l.approvedAt).toLocaleString('en-IN', {
                    day: '2-digit',
                    month: 'short',
                    year: 'numeric',
                    hour: '2-digit',
                    minute: '2-digit',
                    hour12: true,
                  })
                : null;
              return (
                <div
                  key={l.id}
                  className={`finance-table-row finance-payment-queue-grid ${
                    approvalOverdue ? 'bg-[var(--finance-accent)]/10 ring-1 ring-inset ring-[var(--finance-accent)]/25' : ''
                  }`}
                >
                  <div className="text-sm font-semibold text-gray-900">
                    <a href={`/Leads/${l.id}`} className="text-[#32261C] hover:underline">
                      {l.id}
                    </a>
                  </div>
                  <div className="text-sm text-gray-800 truncate" title={l.projectName}>
                    {l.projectName}
                  </div>
                  <div className="text-sm">
                    <span
                      className={
                        isAuto
                          ? 'text-emerald-700 font-medium'
                          : isHistory
                            ? 'text-[#32261C] font-medium'
                            : approvalOverdue
                              ? 'text-[#EF0101] font-semibold'
                              : l.status === 'Pending approval'
                                ? 'text-amber-700 font-medium'
                                : 'text-gray-600'
                      }
                    >
                      {isAuto
                        ? 'AUTO_APPROVED'
                        : isHistory
                          ? 'MANUAL_APPROVED'
                          : approvalOverdue
                            ? 'OVERDUE — approval pending'
                            : l.status}
                    </span>
                  </div>
                  <div className="text-xs text-gray-700 leading-snug">
                    {isAuto || isHistory ? (
                      <>
                        <div className="font-semibold text-gray-900">
                          {l.approvedBy || (isAuto ? 'SYSTEM · Easebuzz' : 'Finance')}
                        </div>
                        <div className="text-gray-500">{approvedWhen || '—'}</div>
                      </>
                    ) : (
                      <span className="text-gray-400">—</span>
                    )}
                  </div>
                  <div className="finance-table-cell-action">
                    <button
                      type="button"
                      onClick={() => onViewScreenshots(l.id)}
                      className="finance-btn finance-btn-outline"
                    >
                      {isAuto ? 'View' : 'View screenshots'}
                    </button>
                  </div>
                  <div className="finance-table-cell-action">
                    {!isAuto && !isHistory && (
                      <button
                        type="button"
                        onClick={() => onUploadClick(l.id)}
                        disabled={!sessionId || busyUpload}
                        className="finance-btn finance-btn-upload disabled:opacity-60"
                      >
                        {busyUpload ? '…' : 'Upload'}
                      </button>
                    )}
                  </div>
                  <div className="finance-table-cell-action">
                    {isAuto ? (
                      <span className="text-[10px] text-emerald-700 font-medium">Easebuzz</span>
                    ) : isHistory ? (
                      <span className="text-[10px] text-gray-500 font-medium">Done</span>
                    ) : (
                      <button
                        type="button"
                        onClick={() => onApprove(l.id)}
                        disabled={!l.canApprove || busyApprove || !sessionId}
                        className="finance-btn finance-btn-primary disabled:opacity-60 disabled:cursor-not-allowed"
                      >
                        {busyApprove ? '…' : 'Approve'}
                      </button>
                    )}
                  </div>
                </div>
              );
            })
          )}
        </div>

        <input
          ref={fileRef}
          type="file"
          accept="image/*,.pdf,application/pdf"
          className="hidden"
          onChange={onFileSelected}
        />

        {viewLeadId != null && (
          <div
            className="finance-modal-overlay fixed inset-0 flex items-center justify-center z-50 p-4"
            onClick={() => setViewLeadId(null)}
          >
            <div
              className="finance-modal-panel shadow-xl max-w-lg w-full max-h-[80vh] overflow-hidden flex flex-col"
              onClick={(e) => e.stopPropagation()}
            >
              <div className="px-4 py-3 border-b border-gray-200 flex items-center justify-between">
                <h2 className="text-lg font-bold text-gray-900">Payment details – Lead {viewLeadId}</h2>
                <button
                  type="button"
                  onClick={() => setViewLeadId(null)}
                  className="text-gray-500 hover:text-gray-700 text-2xl leading-none"
                >
                  &times;
                </button>
              </div>
              <div className="p-4 overflow-auto flex-1 space-y-5">
                {viewLoading ? (
                  <p className="text-sm text-gray-500">Loading…</p>
                ) : (
                  <>
                    <section>
                      <h3 className="mb-2 text-[11px] font-bold uppercase tracking-wide text-gray-500">
                        Online / Easebuzz
                      </h3>
                      <FinancePaymentDetailsCard
                        payments={viewPayments}
                        emptyHint="No online payment recorded for this lead yet."
                      />
                    </section>
                    <section>
                      <h3 className="mb-2 text-[11px] font-bold uppercase tracking-wide text-gray-500">
                        Offline screenshots
                      </h3>
                      {viewUploads.length === 0 ? (
                        <p className="text-sm text-gray-500">No payment screenshots uploaded yet.</p>
                      ) : (
                        <ul className="space-y-2">
                          {viewUploads.map((u) => {
                            const isExternal = !!(u.s3Url && /^https?:\/\//i.test(u.s3Url));
                            return (
                              <li
                                key={u.id}
                                className="flex items-center justify-between gap-2 py-2 border-b border-gray-100 last:border-0"
                              >
                                <span className="text-sm text-gray-800 truncate flex-1" title={u.originalName}>
                                  {u.originalName}
                                </span>
                                <span className="text-xs text-gray-500 flex-shrink-0">{u.status}</span>
                                <button
                                  type="button"
                                  onClick={() => void openUpload(viewLeadId, u)}
                                  className="text-sm text-[#00B0ED] font-semibold hover:underline flex-shrink-0"
                                >
                                  {isExternal ? 'Open' : 'Download'}
                                </button>
                              </li>
                            );
                          })}
                        </ul>
                      )}
                    </section>
                  </>
                )}
              </div>
            </div>
          </div>
        )}
    </FinanceModuleShell>
  );
}
