'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import { useAuth } from '../auth/AuthContext';
import { getApiBase, buildAuthHeaders } from '../lib/apiBase';
import CustomDatePicker from '@/app/Components/ui/CustomDatePicker';
import CustomSelect from '@/app/Components/ui/CustomSelect';
import { formatUserRoleLabel } from '@/app/lib/formatUserRoleLabel';
import {
  buildDayActivitySummary,
  buildIncentivesFromDealInputs,
  canManageTeamIncentives,
  canSetIncentiveEligibility,
  DESIGN_LEAD_SLAB_DEFS,
  designLeadIncentive,
  TDM_SLAB_DEFS,
  filterDealsByDate,
  formatInr,
  formatInrCompact,
  formatTargetLakhs,
  getCurrentCycleIndex,
  getIncentiveCycleByIndex,
  listFortnightOptions,
  listMonthOptions,
  getCurrentMonthIndex,
  buildIncentiveSubtitle,
  canShowPeriodToggle,
  type MonthOption,
  type DealLedgerRow,
  type DesignerIncentivesData,
  type IncentiveDealInput,
  type IncentiveMeetingRow,
  type IncentiveMember,
  type IncentiveTeam,
  type IncentiveWeightStageId,
  weightStageIdForPartFilter,
  type Part1DisplayKind,
  type TeamIncentiveRow,
  type TeamIncentivesSummary,
} from '../lib/designerIncentives';

const JOURNEY_MARKS = [0, 40, 50, 60, 80, 100] as const;

type ViewMode = 'individual' | 'team';

type WeightedPartFilter = IncentiveWeightStageId | 'part1_crm_token';

const WEIGHTED_PART_META: Record<
  WeightedPartFilter,
  { short: string; title: string; accent: string; ring: string; selected: string }
> = {
  pre_d1_finance_10: {
    short: 'Part 1',
    title: 'Part 1 · Pre-D1 finance 10%',
    accent: 'text-[#32261C]',
    ring: 'border-[#DDCDC1] bg-[#DDCDC1]/20 hover:border-emerald-300',
    selected: 'border-[#EF0101] ring-2 ring-emerald-200 bg-[#DDCDC1]/20',
  },
  post_dqc1_design_10: {
    short: 'Part 2',
    title: 'Part 2 · Post-DQC1 design 10%',
    accent: 'text-[#00B0ED]',
    ring: 'border-[#00B0ED]/20 bg-[#00B0ED]/10 hover:border-[#00B0ED]/50',
    selected: 'border-[#00B0ED] ring-2 ring-[#00B0ED]/20 bg-[#00B0ED]/10',
  },
  part3_forty_percent: {
    short: 'Part 3',
    title: 'Part 3 · 40% payment + upsale',
    accent: 'text-[#32261C]',
    ring: 'border-[#DDCDC1] bg-[#DDCDC1]/20 hover:border-[#EF0101]/50',
    selected: 'border-[#EF0101] ring-2 ring-[#EF0101]/20 bg-[#DDCDC1]/20',
  },
  part1_crm_token: {
    short: 'CRM token',
    title: 'CRM token · Booking & Token (pre-convert)',
    accent: 'text-violet-800',
    ring: 'border-violet-200 bg-violet-50/80 hover:border-violet-300',
    selected: 'border-violet-600 ring-2 ring-violet-200 bg-violet-50/80',
  },
};

function dealsForWeightedPart(
  deals: DealLedgerRow[],
  stageId: IncentiveWeightStageId,
): Array<
  DealLedgerRow & {
    stageWeighted: number;
    stageUpsale: number;
    stageIncentiveEligible: boolean;
    stageExclusionReason: string | null;
    stageExclusionUpdatedAt: string | null;
    stageExclusionUpdatedByName: string | null;
  }
> {
  return deals
    .map((deal) => {
      const stage = deal.stages.find((s) => s.stageId === stageId && s.cleared);
      if (!stage) return null;
      return {
        ...deal,
        stageWeighted: stage.weightedAmount,
        stageUpsale: stage.upsaleAmount,
        stageIncentiveEligible: stage.incentiveEligible !== false,
        stageExclusionReason: stage.incentiveExclusionReason ?? null,
        stageExclusionUpdatedAt: stage.incentiveExclusionUpdatedAt ?? null,
        stageExclusionUpdatedByName: stage.incentiveExclusionUpdatedByName ?? null,
      };
    })
    .filter(
      (
        d,
      ): d is DealLedgerRow & {
        stageWeighted: number;
        stageUpsale: number;
        stageIncentiveEligible: boolean;
        stageExclusionReason: string | null;
        stageExclusionUpdatedAt: string | null;
        stageExclusionUpdatedByName: string | null;
      } => d != null,
    );
}

type Part1LeadRow = DealLedgerRow & {
  stageWeighted: number;
  stageUpsale: number;
  stageIncentiveEligible: boolean;
  stageExclusionReason: string | null;
  stageExclusionUpdatedAt: string | null;
  stageExclusionUpdatedByName: string | null;
};

function part1KindOf(deal: DealLedgerRow): Part1DisplayKind {
  return deal.part1DisplayKind ?? 'booking';
}

function part1LeadsForKind(deals: DealLedgerRow[], kind: Part1DisplayKind): Part1LeadRow[] {
  return dealsForWeightedPart(deals, 'pre_d1_finance_10').filter((d) => part1KindOf(d) === kind);
}

function sumPart1Weighted(leads: Part1LeadRow[]): number {
  return leads.reduce(
    (sum, lead) => sum + (lead.stageIncentiveEligible ? lead.stageWeighted : 0),
    0,
  );
}

function sortPartLeadsByEligibility(rows: Part1LeadRow[]): Part1LeadRow[] {
  return [...rows].sort((a, b) => {
    const aEx = a.stageIncentiveEligible ? 0 : 1;
    const bEx = b.stageIncentiveEligible ? 0 : 1;
    if (aEx !== bEx) return aEx - bEx;
    return a.activityDate.localeCompare(b.activityDate);
  });
}

function MetricCard({
  label,
  value,
  accent,
  badge,
}: {
  label: string;
  value: string;
  accent?: boolean;
  badge?: string;
}) {
  return (
    <div
      className={`rounded-xl border bg-white px-4 py-4 shadow-sm ${
        accent ? 'border-emerald-400 ring-1 ring-emerald-200' : 'border-gray-200'
      }`}
    >
      <p className="text-[11px] font-semibold uppercase tracking-wide text-gray-500">{label}</p>
      <div className="mt-2 flex items-start gap-2">
        <p className={`text-xl font-bold tracking-tight ${accent ? 'text-[#32261C]' : 'text-gray-900'}`}>
          {value}
        </p>
        {badge ? (
          <span className="mt-0.5 rounded-full bg-[#DDCDC1]/20 px-1.5 py-0.5 text-[10px] font-bold text-[#32261C]">
            {badge}
          </span>
        ) : null}
      </div>
    </div>
  );
}

function closureBadgeClass(kind: DealLedgerRow['closureTime']): string {
  if (kind === 'SAME DAY') return 'bg-amber-50 text-amber-700 ring-amber-200';
  if (kind === '48 HOURS') return 'bg-orange-50 text-orange-700 ring-orange-200';
  return 'bg-slate-100 text-slate-600 ring-slate-200';
}

function IncentiveJourney({
  achievementPct,
  currentSlabPct,
}: {
  achievementPct: number;
  currentSlabPct: number;
}) {
  const clamped = Math.min(100, Math.max(0, achievementPct));
  const markerLeft = Math.min(96, Math.max(4, clamped));
  const slabLabel =
    currentSlabPct > 0 ? `${currentSlabPct}% unlocked` : 'Below first slab (40%)';

  return (
    <section className="rounded-xl border border-gray-200 bg-white p-5 shadow-sm">
      <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-sm font-bold uppercase tracking-wide text-gray-800">Incentive Journey</h2>
        <p className="text-xs font-semibold uppercase tracking-wide text-gray-500">
          Current slab:{' '}
          <span className={currentSlabPct > 0 ? 'text-[#32261C]' : 'text-amber-600'}>
            {slabLabel}
          </span>
        </p>
      </div>

      <div className="relative mt-8 mb-2 px-1 pt-8 pb-10">
        <div className="relative h-3 w-full rounded-full bg-gray-100">
          <div
            className="absolute inset-y-0 left-0 rounded-full bg-emerald-400 transition-all"
            style={{ width: `${clamped}%` }}
          />
          {JOURNEY_MARKS.map((m) => (
            <div
              key={m}
              className="absolute top-1/2 z-[1] -translate-x-1/2 -translate-y-1/2"
              style={{ left: `${m}%` }}
            >
              <div
                className={`h-4 w-4 rounded-full border-2 bg-white ${
                  clamped >= m ? 'border-[#EF0101]' : 'border-gray-300'
                }`}
              />
            </div>
          ))}
        </div>

        <div
          className="absolute top-0 z-[2] -translate-x-1/2"
          style={{ left: `${markerLeft}%` }}
        >
          <div className="whitespace-nowrap rounded-md bg-[#EF0101] px-2 py-1 text-[10px] font-bold uppercase text-white shadow">
            You are here ({achievementPct}%)
          </div>
          <div className="mx-auto mt-1 h-4 w-0.5 bg-[#EF0101]" />
        </div>

        <div className="pointer-events-none absolute inset-x-1 bottom-0">
          {JOURNEY_MARKS.map((m) => (
            <span
              key={`label-${m}`}
              className={`absolute -translate-x-1/2 text-[11px] font-semibold ${
                clamped >= m ? 'text-[#32261C]' : 'text-gray-500'
              }`}
              style={{ left: `${m}%` }}
            >
              {m}%
            </span>
          ))}
        </div>
      </div>
    </section>
  );
}

function exportDealsCsv(deals: DealLedgerRow[], filename: string) {
  const header = [
    'Date',
    'Customer',
    'Quote (current)',
    'Quote (at finance 10%)',
    'Gross weighted',
    'Downsale amount',
    'Downsale deduction (50%)',
    'Net weighted revenue',
    'Weight %',
    'Part 1',
    'Part 2',
    'Part 3',
    'Upsale (P3)',
    'Closure Time',
    'Incentive',
  ];
  const rows = deals.map((d) => {
    const p1 = d.stages.find((s) => s.stageId === 'pre_d1_finance_10');
    const p2 = d.stages.find((s) => s.stageId === 'post_dqc1_design_10');
    const p3 = d.stages.find((s) => s.stageId === 'part3_forty_percent');
    return [
      d.activityDate,
      d.customerName,
      String(d.dealValue),
      String(d.quotationAtFinanceApproval),
      String(d.grossWeightedRevenue),
      String(d.downsaleAmount),
      String(d.downsaleDeduction),
      String(d.weightedRevenue),
      String(d.contributionPct),
      p1?.cleared ? String(p1.weightedAmount) : '0',
      p2?.cleared ? String(p2.weightedAmount) : '0',
      p3?.cleared ? String(p3.weightedAmount) : '0',
      p3 ? String(p3.upsaleAmount) : '0',
      d.closureTime,
      String(d.incentive),
    ].join(',');
  });
  const blob = new Blob([[header.join(','), ...rows].join('\n')], { type: 'text/csv;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

function exportTeamCsv(team: TeamIncentivesSummary) {
  const isMonthly = team.period === 30;
  const periodLabel = isMonthly ? 'Monthly' : 'Fortnight';
  const header = [
    'Designer',
    'Role',
    `Target (${periodLabel})`,
    'Revenue Achieved',
    'Achievement %',
    'Meetings',
    'Meeting Gate',
    'Slab',
    'Incentive Earned',
    'On-Spot Bonus',
  ];
  const rows = team.rows.map((r) =>
    [
      `"${(r.designerName || '').replace(/"/g, '""')}"`,
      r.role,
      String(r.totalTarget),
      String(r.revenueAchieved),
      `${r.achievementPct}%`,
      `"${r.meetingsCompleted}/${r.meetingsRequired}"`,
      `"${r.meetingsGateNote || (r.meetingsEligible ? 'Eligible' : 'Locked')}"`,
      `"${r.slabDisplay || (r.currentSlabPct > 0 ? `${r.currentSlabPct}%` : '—')}"`,
      String(r.incentiveEarned),
      String(r.onSpotBonus),
    ].join(','),
  );
  const blob = new Blob([[header.join(','), ...rows].join('\n')], { type: 'text/csv;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;

  const suffix = isMonthly ? '-monthly' : '';
  let filename = `team-incentives${suffix}.csv`;
  if (team.teamInfo) {
    if (team.teamInfo.code === 'ALL') {
      filename = `team-incentives-all-branches${suffix}.csv`;
    } else if (team.teamInfo.managerId === 0 || team.teamInfo.code === 'UNASSIGNED') {
      filename = `team-incentives-unassigned${suffix}.csv`;
    } else {
      const cleanManager = (team.teamInfo.managerName || 'team').trim().replace(/[^a-zA-Z0-9]+/g, '-').toLowerCase();
      const cleanBranch = (team.teamInfo.code || '').trim().replace(/[^a-zA-Z0-9]+/g, '-').toLowerCase();
      filename = cleanBranch
        ? `team-incentives-${cleanManager}-${cleanBranch}${suffix}.csv`
        : `team-incentives-${cleanManager}${suffix}.csv`;
    }
  }
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

function formatIstDate(iso: string | null | undefined): string {
  if (!iso) return '—';
  const day = iso.length <= 10 ? `${iso}T12:00:00+05:30` : iso;
  const d = new Date(day);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleDateString('en-IN', {
    timeZone: 'Asia/Kolkata',
    day: 'numeric',
    month: 'short',
    year: 'numeric',
  });
}

function formatIstTime(iso: string | null | undefined): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleTimeString('en-IN', {
    timeZone: 'Asia/Kolkata',
    hour: 'numeric',
    minute: '2-digit',
  });
}

function IndividualIncentivesPanel({
  data,
  subtitle,
  selectedDate,
  openedFromMonthly,
  canSetEligibility,
  cycleIndex,
  apiBase,
  sessionId,
  onReloadIncentives,
}: {
  data: DesignerIncentivesData;
  subtitle?: string;
  selectedDate: string | null;
  openedFromMonthly?: boolean;
  canSetEligibility: boolean;
  cycleIndex: number;
  apiBase: string;
  sessionId: string;
  onReloadIncentives: () => Promise<void>;
}) {
  const [selectedPart, setSelectedPart] = useState<WeightedPartFilter | null>(null);
  const [meetingsOpen, setMeetingsOpen] = useState(false);
  const [eligibilityModalLead, setEligibilityModalLead] = useState<Part1LeadRow | null>(null);
  const [eligibilityModalPart, setEligibilityModalPart] = useState<WeightedPartFilter | null>(
    null,
  );
  const [eligibilityReason, setEligibilityReason] = useState('');
  const [eligibilitySaving, setEligibilitySaving] = useState(false);
  const [eligibilityError, setEligibilityError] = useState<string | null>(null);
  const visibleDeals = filterDealsByDate(data.deals, selectedDate);
  const dayActivity = selectedDate ? buildDayActivitySummary(data.deals, selectedDate) : null;
  const totalClosures = data.sameDayClosures + data.fortyEightHourClosures;
  const sameDayBar = totalClosures ? (data.sameDayClosures / totalClosures) * 100 : 0;
  const fortyEightBar = totalClosures ? (data.fortyEightHourClosures / totalClosures) * 100 : 0;

  useEffect(() => {
    setSelectedPart(null);
    setMeetingsOpen(false);
  }, [data.designerId, data.cycle.cycleIndex, selectedDate]);

  const part1BookingLeads = useMemo(
    () => part1LeadsForKind(visibleDeals, 'booking'),
    [visibleDeals],
  );
  const part1TokenLeads = useMemo(() => part1LeadsForKind(visibleDeals, 'token'), [visibleDeals]);
  const eligibleOnly = (rows: Part1LeadRow[]) => rows.filter((d) => d.stageIncentiveEligible);
  const part1BookingWeighted = useMemo(
    () => sumPart1Weighted(eligibleOnly(part1BookingLeads)),
    [part1BookingLeads],
  );
  const part1TokenWeighted = useMemo(
    () => sumPart1Weighted(eligibleOnly(part1TokenLeads)),
    [part1TokenLeads],
  );

  const partLeads = useMemo((): Part1LeadRow[] => {
    if (!selectedPart) return [];
    let rows: Part1LeadRow[] = [];
    if (selectedPart === 'part1_crm_token') rows = part1TokenLeads;
    else if (selectedPart === 'pre_d1_finance_10') rows = part1BookingLeads;
    else rows = dealsForWeightedPart(visibleDeals, selectedPart);
    return sortPartLeadsByEligibility(rows);
  }, [selectedPart, visibleDeals, part1BookingLeads, part1TokenLeads]);

  const submitEligibilityChange = async (
    lead: Part1LeadRow,
    part: WeightedPartFilter,
    eligible: boolean,
    reason: string,
  ) => {
    setEligibilitySaving(true);
    setEligibilityError(null);
    try {
      const leadId = Number(lead.id);
      if (!Number.isFinite(leadId)) throw new Error('Invalid lead id');
      const weightStageId = weightStageIdForPartFilter(part);
      const res = await fetch(`${apiBase}/api/incentives/leads/${leadId}/eligibility`, {
        method: 'PATCH',
        headers: {
          ...buildAuthHeaders(sessionId),
          'Content-Type': 'application/json',
        },
        credentials: 'include',
        body: JSON.stringify({
          cycleIndex,
          weightStageId,
          eligible,
          reason: eligible ? undefined : reason.trim(),
        }),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body?.message || 'Failed to update eligibility');
      setEligibilityModalLead(null);
      setEligibilityModalPart(null);
      setEligibilityReason('');
      await onReloadIncentives();
    } catch (err) {
      setEligibilityError(err instanceof Error ? err.message : 'Failed to update eligibility');
    } finally {
      setEligibilitySaving(false);
    }
  };
  const partMeta = selectedPart ? WEIGHTED_PART_META[selectedPart] : null;

  const togglePart = (part: WeightedPartFilter) => {
    setSelectedPart((prev) => (prev === part ? null : part));
  };

  return (
    <div className="space-y-6">
      {openedFromMonthly && (
        <div className="rounded-xl border border-blue-200 bg-blue-50/80 p-4 text-sm text-blue-950 shadow-sm flex items-start gap-3">
          <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 20 20" fill="currentColor" className="w-5 h-5 text-blue-600 shrink-0 mt-0.5">
            <path fillRule="evenodd" d="M18 10a8 8 0 1 1-16 0 8 8 0 0 1 16 0Zm-7-4a1 1 0 1 1-2 0 1 1 0 0 1 2 0ZM9 9a.75.75 0 0 0 0 1.5h.253a.25.25 0 0 1 .244.304l-.459 2.066A1.75 1.75 0 0 0 10.747 15H11a.75.75 0 0 0 0-1.5h-.253a.25.25 0 0 1-.244-.304l.459-2.066A1.75 1.75 0 0 0 9.253 9H9Z" clipRule="evenodd" />
          </svg>
          <div>
            <div className="font-semibold text-blue-900">Fortnight View (Individual Detail)</div>
            <div className="text-blue-800 text-xs mt-0.5">
              Individual milestone progress, weighted collection stages, and meeting gate are evaluated on each 15-day fortnight cycle. Showing <strong>{data.cycle.cycleLabel}</strong>. Switch fortnights in the dropdown above or return to Team view to see combined monthly metrics.
            </div>
          </div>
        </div>
      )}
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="text-xl font-bold tracking-tight text-gray-900">{data.designerName}</h2>
          <p className="mt-1 text-sm text-gray-500">
            {subtitle || 'Individual performance incentives'}
            {' · '}
            <span className="font-medium text-gray-700">
              {data.cycle.cycleDays}-day cycle ({data.cycle.cycleLabel})
              {data.cycle.isCurrent ? '' : ' · past fortnight'}
            </span>
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {data.cycle.isCurrent ? (
            <span className="inline-flex items-center gap-1.5 rounded-full bg-slate-900 px-3 py-1.5 text-[11px] font-bold uppercase tracking-wide text-white">
              {data.cycle.daysRemaining} day{data.cycle.daysRemaining === 1 ? '' : 's'} left
            </span>
          ) : (
            <span className="inline-flex items-center gap-1.5 rounded-full bg-slate-200 px-3 py-1.5 text-[11px] font-bold uppercase tracking-wide text-slate-700">
              Completed cycle
            </span>
          )}
          <span className="inline-flex items-center gap-1.5 rounded-full bg-[#EF0101]/5 px-3 py-1.5 text-[11px] font-bold uppercase tracking-wide text-[#EF0101] ring-1 ring-[#EF0101]/20">
            <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 20 20" fill="currentColor" className="h-3.5 w-3.5">
              <path d="M11.983 1.907a.75.75 0 0 0-1.292-.657l-8.5 9.5A.75.75 0 0 0 2.75 12h6.572l-1.305 6.093a.75.75 0 0 0 1.292.657l8.5-9.5A.75.75 0 0 0 17.25 8h-6.572l1.305-6.093Z" />
            </svg>
            {formatInrCompact(data.amountToNextSlab)} to next slab
          </span>
        </div>
      </div>

      {dayActivity ? (
        <section className="rounded-xl border border-[#DDCDC1] bg-[#DDCDC1]/20 p-4 shadow-sm">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-sm font-bold uppercase tracking-wide text-[#32261C]">
              Activity on {dayActivity.dateLabel}
            </h3>
            <span className="text-xs text-[#32261C]">{dayActivity.dealCount} deal(s)</span>
          </div>
          <div className="mt-3 grid grid-cols-2 gap-3 sm:grid-cols-4">
            <MetricCard label="Day Weighted" value={formatInr(dayActivity.revenue)} />
            <MetricCard label="Day Incentive" value={formatInr(dayActivity.incentive)} accent />
            <MetricCard label="Same Day Closures" value={String(dayActivity.sameDayClosures)} />
            <MetricCard label="48h Closures" value={String(dayActivity.fortyEightHourClosures)} />
          </div>
          {dayActivity.dealCount === 0 ? (
            <p className="mt-3 text-sm text-[#32261C]/70">No deals recorded on this date.</p>
          ) : null}
        </section>
      ) : null}

      <section
        className={`rounded-xl border p-4 shadow-sm ${
          data.meetingsEligible
            ? 'border-[#DDCDC1] bg-[#DDCDC1]/20/50'
            : 'border-amber-200 bg-amber-50/70'
        }`}
      >
        <button
          type="button"
          onClick={() => setMeetingsOpen((open) => !open)}
          className="flex w-full flex-wrap items-center justify-between gap-3 text-left"
          aria-expanded={meetingsOpen}
        >
          <div>
            <p className="text-[11px] font-semibold uppercase tracking-wide text-gray-500">
              Fortnight meetings
            </p>
            <p className="mt-1 text-2xl font-bold text-gray-900">
              {data.meetingsCompleted}
              <span className="text-base font-semibold text-gray-500">
                {' '}
                / {data.meetingsRequired} required
              </span>
            </p>
            <p className="mt-1 text-sm text-gray-600">
              {data.meetingsEligible
                ? 'Meeting gate cleared — incentives are unlocked for this fortnight.'
                : `Complete at least ${data.meetingsRequired} meetings in this fortnight to unlock incentives.`}
              <span className="ml-1 font-medium text-[#32261C]">
                {meetingsOpen ? 'Hide meeting list' : 'Click to view meeting details'}
              </span>
            </p>
          </div>
          <span
            className={`rounded-full px-3 py-1.5 text-[11px] font-bold uppercase tracking-wide ${
              data.meetingsEligible
                ? 'bg-emerald-500 text-white'
                : 'bg-amber-500 text-white'
            }`}
          >
            {data.meetingsEligible ? 'Eligible' : 'Locked'}
          </span>
        </button>
        <div className="mt-3 h-2 rounded-full bg-white/80">
          <div
            className={`h-2 rounded-full ${data.meetingsEligible ? 'bg-emerald-500' : 'bg-amber-400'}`}
            style={{
              width: `${Math.min(
                100,
                (data.meetingsCompleted / Math.max(1, data.meetingsRequired)) * 100,
              )}%`,
            }}
          />
        </div>
        {meetingsOpen ? (
          <div className="mt-4 overflow-hidden rounded-lg border border-[#ece6df] bg-white">
            {data.meetings.length === 0 ? (
              <p className="px-4 py-3 text-sm text-gray-600">
                No completed meetings recorded in this fortnight yet.
              </p>
            ) : (
              <table className="w-full text-left text-sm">
                <thead className="bg-[#faf8f5] text-[11px] font-semibold uppercase tracking-wide text-gray-500">
                  <tr>
                    <th className="px-3 py-2">Client</th>
                    <th className="px-3 py-2">Date</th>
                    <th className="px-3 py-2">Time</th>
                    <th className="px-3 py-2">Duration</th>
                  </tr>
                </thead>
                <tbody>
                  {data.meetings.map((m: IncentiveMeetingRow, idx: number) => (
                    <tr key={`${m.leadId}-${m.completedAt}-${idx}`} className="border-t border-[#ece6df]">
                      <td className="px-3 py-2 font-medium text-gray-900">
                        {m.customerName}
                        {m.projectName && m.projectName !== m.customerName ? (
                          <span className="mt-0.5 block text-xs font-normal text-gray-500">
                            {m.projectName}
                          </span>
                        ) : null}
                      </td>
                      <td className="px-3 py-2 text-gray-700">
                        {formatIstDate(m.meetingDate || m.completedAt)}
                      </td>
                      <td className="px-3 py-2 text-gray-700">
                        {formatIstTime(m.startedAt || m.completedAt)}
                      </td>
                      <td className="px-3 py-2 text-gray-700">{m.durationFormatted || '—'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
        ) : null}
      </section>

      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-6">
        <MetricCard
          label="Total Target (fortnight)"
          value={formatInr(data.totalTarget)}
        />
        <MetricCard
          label="Weighted Revenue"
          value={formatInr(data.revenueAchieved)}
          badge={`+${data.revenueDeltaPct}%`}
        />
        <MetricCard label="Achievement %" value={`${data.achievementPct}%`} />
        <MetricCard
          label="Meetings"
          value={`${data.meetingsCompleted}/${data.meetingsRequired}`}
          badge={data.meetingsEligible ? 'OK' : `Need ${data.meetingsRequired}`}
        />
        <MetricCard
          label="Incentive Earned"
          value={formatInr(data.incentiveEarned)}
          accent={data.meetingsEligible}
        />
        <MetricCard label="On-Spot Bonus" value={formatInr(data.onSpotBonus)} />
      </div>
      {!data.meetingsEligible && data.potentialIncentiveEarned > 0 ? (
        <p className="text-sm text-amber-800">
          Potential incentive (after meeting gate):{' '}
          <strong>{formatInr(data.potentialIncentiveEarned)}</strong>
        </p>
      ) : null}

      <section className="rounded-xl border border-gray-200 bg-white p-5 shadow-sm">
        <div className="mb-4 flex flex-wrap items-end justify-between gap-2">
          <div>
            <h3 className="text-sm font-bold uppercase tracking-wide text-gray-800">
              Weighted collection (CRM token + Parts 1–3)
            </h3>
            <p className="mt-1 text-sm text-gray-500">
              Click a card to see contributing leads. Weighted credit always uses the{' '}
              <strong>quotation at finance approval</strong>, not token cash alone. CRM token is listed
              first for visibility; net weighted and incentive math are unchanged.
            </p>
          </div>
          <div className="text-right text-sm">
            <p className="font-semibold text-[#32261C]">
              Net weighted: {formatInr(data.weightedBreakdown.totalWeighted)}
            </p>
            {data.weightedBreakdown.totalDownsaleDeduction > 0 ? (
              <p className="mt-0.5 text-xs text-[#EF0101]">
                Gross {formatInr(data.weightedBreakdown.totalGrossWeighted)} − downsale{' '}
                {formatInr(data.weightedBreakdown.totalDownsaleDeduction)} (50% of quote drop vs Part
                1 · {data.weightedBreakdown.dealsWithDownsale} deal
                {data.weightedBreakdown.dealsWithDownsale === 1 ? '' : 's'})
              </p>
            ) : null}
          </div>
        </div>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-4">
          <button
            type="button"
            onClick={() => togglePart('part1_crm_token')}
            className={`rounded-lg border p-4 text-left transition ${
              selectedPart === 'part1_crm_token'
                ? WEIGHTED_PART_META.part1_crm_token.selected
                : WEIGHTED_PART_META.part1_crm_token.ring
            }`}
          >
            <p
              className={`text-[11px] font-bold uppercase tracking-wide ${WEIGHTED_PART_META.part1_crm_token.accent}`}
            >
              CRM token · Booking & Token
            </p>
            <p className="mt-2 text-xl font-bold text-gray-900">{formatInr(part1TokenWeighted)}</p>
            <p className="mt-1 text-xs text-gray-600">
              Customer pays a <strong>token</strong> in CRM (before convert-to-booking) → proof syncs to
              Design → <strong>finance approval</strong> in Sales Closure → weighted credit{' '}
              <strong>50%</strong> of the quotation at that approval (Part 1 rule — not the token ₹ alone)
              · {eligibleOnly(part1TokenLeads).length} deal(s)
            </p>
            <p className="mt-2 text-[10px] font-semibold uppercase tracking-wide text-violet-700">
              {selectedPart === 'part1_crm_token' ? 'Showing leads · click to hide' : 'Click to view leads'}
            </p>
          </button>
          <button
            type="button"
            onClick={() => togglePart('pre_d1_finance_10')}
            className={`rounded-lg border p-4 text-left transition ${
              selectedPart === 'pre_d1_finance_10'
                ? WEIGHTED_PART_META.pre_d1_finance_10.selected
                : WEIGHTED_PART_META.pre_d1_finance_10.ring
            }`}
          >
            <p className={`text-[11px] font-bold uppercase tracking-wide ${WEIGHTED_PART_META.pre_d1_finance_10.accent}`}>
              Part 1 · Booking done (10%)
            </p>
            <p className="mt-2 text-xl font-bold text-gray-900">{formatInr(part1BookingWeighted)}</p>
            <p className="mt-1 text-xs text-gray-600">
              CRM <strong>convert to booking</strong> or manual Sales Closure with full 10% collected →{' '}
              <strong>finance approval</strong> → credit <strong>50%</strong> of that quotation ·{' '}
              {eligibleOnly(part1BookingLeads).length} deal(s)
            </p>
            <p className="mt-2 text-[10px] font-semibold uppercase tracking-wide text-[#32261C]">
              {selectedPart === 'pre_d1_finance_10' ? 'Showing leads · click to hide' : 'Click to view leads'}
            </p>
          </button>
          <button
            type="button"
            onClick={() => togglePart('post_dqc1_design_10')}
            className={`rounded-lg border p-4 text-left transition ${
              selectedPart === 'post_dqc1_design_10'
                ? WEIGHTED_PART_META.post_dqc1_design_10.selected
                : WEIGHTED_PART_META.post_dqc1_design_10.ring
            }`}
          >
            <p className={`text-[11px] font-bold uppercase tracking-wide ${WEIGHTED_PART_META.post_dqc1_design_10.accent}`}>
              Part 2 · Post-DQC1 design 10%
            </p>
            <p className="mt-2 text-xl font-bold text-gray-900">
              {formatInr(data.weightedBreakdown.postDqc1Weighted)}
            </p>
            <p className="mt-1 text-xs text-gray-600">
              Collect 10% of current quote (+ revision top-up), then{' '}
              <strong>finance approval</strong> → credit <strong>25%</strong> of the{' '}
              <strong>current quotation</strong> · {data.weightedBreakdown.dealsWithPart2} deal(s)
            </p>
            <p className="mt-2 text-[10px] font-semibold uppercase tracking-wide text-[#00B0ED]">
              {selectedPart === 'post_dqc1_design_10' ? 'Showing leads · click to hide' : 'Click to view leads'}
            </p>
          </button>
          <button
            type="button"
            onClick={() => togglePart('part3_forty_percent')}
            className={`rounded-lg border p-4 text-left transition ${
              selectedPart === 'part3_forty_percent'
                ? WEIGHTED_PART_META.part3_forty_percent.selected
                : WEIGHTED_PART_META.part3_forty_percent.ring
            }`}
          >
            <p className={`text-[11px] font-bold uppercase tracking-wide ${WEIGHTED_PART_META.part3_forty_percent.accent}`}>
              Part 3 · 40% payment + upsale
            </p>
            <p className="mt-2 text-xl font-bold text-gray-900">
              {formatInr(data.weightedBreakdown.part3Weighted)}
            </p>
            <p className="mt-1 text-xs text-gray-600">
              Upsale: <strong>25%</strong> of Part 1 + full <strong>upsale</strong>. Downsale:{' '}
              <strong>25%</strong> of current quote, then <strong>50%</strong> of total downsale is
              deducted from gross · {data.weightedBreakdown.dealsWithPart3} deal(s)
            </p>
            <p className="mt-2 text-[10px] font-semibold uppercase tracking-wide text-[#32261C]">
              {selectedPart === 'part3_forty_percent' ? 'Showing leads · click to hide' : 'Click to view leads'}
            </p>
          </button>
        </div>

        {selectedPart && partMeta ? (
          <div className="mt-4 rounded-lg border border-gray-200 bg-gray-50/80 p-4">
            <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
              <h4 className="text-sm font-bold text-gray-900">
                Leads in {partMeta.short}
                <span className="ml-2 text-xs font-medium text-gray-500">
                  ({partLeads.length} lead{partLeads.length === 1 ? '' : 's'})
                </span>
              </h4>
              <button
                type="button"
                onClick={() => setSelectedPart(null)}
                className="text-xs font-semibold text-gray-500 hover:text-gray-800"
              >
                Close
              </button>
            </div>
            {partLeads.length === 0 ? (
              <p className="text-sm text-gray-500">
                No leads have cleared this part yet
                {selectedDate ? ' for the selected date' : ''}.
              </p>
            ) : (
              <div className="overflow-x-auto">
                <table className="min-w-full text-left text-sm">
                  <thead>
                    <tr className="border-b border-gray-200 text-[11px] uppercase tracking-wide text-gray-500">
                      <th className="pb-2 pr-3 font-semibold">Date</th>
                      <th className="pb-2 pr-3 font-semibold">Lead / Customer</th>
                      <th className="pb-2 pr-3 font-semibold">Part 1 quote</th>
                      <th className="pb-2 pr-3 font-semibold">Current quote</th>
                      {selectedPart === 'part3_forty_percent' ? (
                        <th className="pb-2 pr-3 font-semibold">Upsale</th>
                      ) : null}
                      <th className="pb-2 pr-3 font-semibold">Downsale</th>
                      <th className="pb-2 pr-3 font-semibold">Weighted credit</th>
                      <th className="pb-2 pr-3 font-semibold">Status / reason</th>
                      {canSetEligibility ? (
                        <th className="pb-2 font-semibold">Action</th>
                      ) : null}
                    </tr>
                  </thead>
                  <tbody>
                    {partLeads.map((lead) => {
                      const excluded = !lead.stageIncentiveEligible;
                      return (
                      <tr
                        key={`${selectedPart}-${lead.id}`}
                        className={`border-b border-gray-100 last:border-0 ${excluded ? 'bg-gray-50/90 opacity-80' : ''}`}
                      >
                        <td className="py-2.5 pr-3 text-xs text-gray-600">{lead.activityDate}</td>
                        <td className="py-2.5 pr-3">
                          <div className="flex items-center gap-2">
                            <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-white text-[10px] font-bold text-gray-600 ring-1 ring-gray-200">
                              {lead.initials}
                            </span>
                            <span className="font-medium text-gray-900">{lead.customerName}</span>
                          </div>
                        </td>
                        <td className="py-2.5 pr-3 text-gray-800">
                          {formatInr(lead.quotationAtFinanceApproval)}
                        </td>
                        <td className="py-2.5 pr-3 text-gray-800">{formatInr(lead.dealValue)}</td>
                        {selectedPart === 'part3_forty_percent' ? (
                          <td className="py-2.5 pr-3 text-[#32261C]">
                            {lead.stageUpsale > 0 ? `+${formatInr(lead.stageUpsale)}` : '—'}
                          </td>
                        ) : null}
                        <td className="py-2.5 pr-3 text-[#EF0101]">
                          {lead.downsaleAmount > 0 ? `−${formatInr(lead.downsaleAmount)}` : '—'}
                        </td>
                        <td
                          className={`py-2.5 pr-3 font-semibold ${excluded ? 'text-gray-400 line-through' : 'text-[#32261C]'}`}
                        >
                          {formatInr(lead.stageWeighted)}
                          {excluded ? (
                            <span className="mt-0.5 block text-[10px] font-medium text-gray-500 no-underline">
                              Not counted for this part
                            </span>
                          ) : lead.downsaleDeduction > 0 ? (
                            <span className="mt-0.5 block text-[10px] font-medium text-[#EF0101]">
                              Net deal: {formatInr(lead.weightedRevenue)} (after −
                              {formatInr(lead.downsaleDeduction)} downsale)
                            </span>
                          ) : null}
                        </td>
                        <td className="py-2.5 pr-3 text-xs">
                          {excluded ? (
                            <div className="space-y-1">
                              <span className="inline-flex rounded-full bg-amber-100 px-2 py-0.5 text-[10px] font-bold uppercase text-amber-900">
                                Not eligible
                              </span>
                              <p className="text-gray-700">{lead.stageExclusionReason || '—'}</p>
                              {lead.stageExclusionUpdatedByName ? (
                                <p className="text-[10px] text-gray-500">
                                  By {lead.stageExclusionUpdatedByName}
                                  {lead.stageExclusionUpdatedAt
                                    ? ` · ${formatIstDate(lead.stageExclusionUpdatedAt)}`
                                    : ''}
                                </p>
                              ) : null}
                            </div>
                          ) : (
                            <span className="inline-flex rounded-full bg-emerald-50 px-2 py-0.5 text-[10px] font-bold uppercase text-emerald-800">
                              Eligible
                            </span>
                          )}
                        </td>
                        {canSetEligibility ? (
                          <td className="py-2.5">
                            {excluded ? (
                              <button
                                type="button"
                                disabled={eligibilitySaving}
                                onClick={() => {
                                  if (!selectedPart) return;
                                  void submitEligibilityChange(lead, selectedPart, true, '');
                                }}
                                className="rounded-lg border border-emerald-300 bg-white px-2.5 py-1 text-[10px] font-bold uppercase text-emerald-800 hover:bg-emerald-50 disabled:opacity-50"
                              >
                                Mark eligible
                              </button>
                            ) : (
                              <button
                                type="button"
                                disabled={eligibilitySaving}
                                onClick={() => {
                                  if (!selectedPart) return;
                                  setEligibilityModalLead(lead);
                                  setEligibilityModalPart(selectedPart);
                                  setEligibilityReason('');
                                  setEligibilityError(null);
                                }}
                                className="rounded-lg border border-amber-300 bg-white px-2.5 py-1 text-[10px] font-bold uppercase text-amber-900 hover:bg-amber-50 disabled:opacity-50"
                              >
                                Not eligible
                              </button>
                            )}
                          </td>
                        ) : null}
                      </tr>
                    )})}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        ) : null}

        {eligibilityModalLead && eligibilityModalPart && partMeta ? (
          <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4">
            <div className="w-full max-w-md rounded-xl border border-gray-200 bg-white p-5 shadow-xl">
              <h4 className="text-sm font-bold text-gray-900">Exclude this part only</h4>
              <p className="mt-1 text-xs text-gray-600">
                <strong>{eligibilityModalLead.customerName}</strong> —{' '}
                <strong>{WEIGHTED_PART_META[eligibilityModalPart].title}</strong> will not count toward
                weighted revenue, slabs, or incentive for <strong>{data.cycle.cycleLabel}</strong>. Other
                parts (e.g. Part 3 40%) for the same lead in this fortnight stay eligible unless excluded
                separately.
              </p>
              <label className="mt-4 block text-[11px] font-semibold uppercase tracking-wide text-gray-500">
                Reason (required — visible to designer)
              </label>
              <textarea
                value={eligibilityReason}
                onChange={(e) => setEligibilityReason(e.target.value)}
                rows={3}
                maxLength={512}
                placeholder="Why is this lead excluded from incentives this fortnight?"
                className="mt-1 w-full rounded-lg border border-gray-200 px-3 py-2 text-sm text-gray-900"
              />
              {eligibilityError ? (
                <p className="mt-2 text-xs text-red-700">{eligibilityError}</p>
              ) : null}
              <div className="mt-4 flex justify-end gap-2">
                <button
                  type="button"
                  disabled={eligibilitySaving}
                  onClick={() => {
                    setEligibilityModalLead(null);
                    setEligibilityModalPart(null);
                    setEligibilityReason('');
                    setEligibilityError(null);
                  }}
                  className="rounded-lg border border-gray-200 px-3 py-1.5 text-xs font-semibold text-gray-700"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  disabled={eligibilitySaving || !eligibilityReason.trim()}
                  onClick={() =>
                    void submitEligibilityChange(
                      eligibilityModalLead,
                      eligibilityModalPart,
                      false,
                      eligibilityReason,
                    )
                  }
                  className="rounded-lg bg-amber-700 px-3 py-1.5 text-xs font-bold uppercase text-white disabled:opacity-50"
                >
                  {eligibilitySaving ? 'Saving…' : 'Confirm not eligible'}
                </button>
              </div>
            </div>
          </div>
        ) : null}
      </section>

      <IncentiveJourney achievementPct={data.achievementPct} currentSlabPct={data.currentSlabPct} />

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-5">
        <section className="rounded-xl border border-gray-200 bg-white p-5 shadow-sm lg:col-span-3">
          <h3 className="mb-4 text-sm font-bold uppercase tracking-wide text-gray-800">
            Incentive Slab Structure
          </h3>
          <div className="overflow-x-auto">
            <table className="min-w-full text-left text-sm">
              <thead>
                <tr className="border-b border-gray-100 text-[11px] uppercase tracking-wide text-gray-500">
                  <th className="pb-2 pr-3 font-semibold">Target %</th>
                  <th className="pb-2 pr-3 font-semibold">Revenue</th>
                  <th className="pb-2 pr-3 font-semibold">Incentive %</th>
                  <th className="pb-2 font-semibold">Potential Earned</th>
                </tr>
              </thead>
              <tbody>
                {data.slabs.map((slab) => {
                  const active = data.currentSlabPct > 0 && slab.targetPct === data.currentSlabPct;
                  const reached = data.achievementPct >= slab.targetPct;
                  return (
                    <tr
                      key={slab.targetPct}
                      className={
                        active ? 'bg-[#DDCDC1]/20 text-gray-900' : 'border-b border-gray-50 text-gray-700'
                      }
                    >
                      <td className="py-3 pr-3 font-semibold">
                        <span className="inline-flex items-center gap-2">
                          {slab.targetPct}%
                          {active ? (
                            <span className="rounded-full bg-[#DDCDC1]/20 px-2 py-0.5 text-[10px] font-bold uppercase text-white">
                              Active
                            </span>
                          ) : reached ? (
                            <span className="rounded-full bg-slate-200 px-2 py-0.5 text-[10px] font-bold uppercase text-slate-600">
                              Cleared
                            </span>
                          ) : null}
                        </span>
                      </td>
                      <td className="py-3 pr-3">{formatInr(slab.revenue)}</td>
                      <td className="py-3 pr-3">{slab.incentivePct.toFixed(2)}%</td>
                      <td className="py-3 font-medium">{formatInr(slab.potentialEarned)}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </section>

        <section className="relative flex flex-col rounded-xl bg-slate-900 p-5 text-white shadow-sm lg:col-span-2">
          <h3 className="text-xs font-bold uppercase tracking-wide text-slate-300">Current Payout Math</h3>
          <div className="mt-4 rounded-lg border border-dashed border-slate-600 px-3 py-3">
            <p className="text-[10px] font-semibold uppercase tracking-wide text-slate-400">
              Weighted Revenue
            </p>
            <p className="mt-1 text-lg font-bold">{formatInr(data.revenueAchieved)}</p>
            <p className="mt-1 text-[10px] text-slate-500">
              P1 {formatInr(data.weightedBreakdown.preD1Weighted)} + P2{' '}
              {formatInr(data.weightedBreakdown.postDqc1Weighted)} + P3{' '}
              {formatInr(data.weightedBreakdown.part3Weighted)} ={' '}
              {formatInr(data.weightedBreakdown.totalGrossWeighted)} gross
            </p>
            {data.weightedBreakdown.totalDownsaleDeduction > 0 ? (
              <p className="mt-1 text-[10px] text-[#DDCDC1]">
                − downsale {formatInr(data.weightedBreakdown.totalDownsaleDeduction)} (50% of Part 1
                − current quote)
              </p>
            ) : null}
          </div>
          <dl className="mt-4 space-y-2 text-sm">
            <div className="flex justify-between gap-2">
              <dt className="text-slate-400">Meeting gate</dt>
              <dd className="font-semibold">
                {data.meetingsCompleted}/{data.meetingsRequired}{' '}
                {data.meetingsEligible ? '(passed)' : '(locked)'}
              </dd>
            </div>
            <div className="flex justify-between gap-2">
              <dt className="text-slate-400">Eligible Slab</dt>
              <dd className="font-semibold">
                {data.eligibleSlabPct > 0 ? `${data.eligibleSlabPct}%` : 'None yet'}
              </dd>
            </div>
            <div className="flex justify-between gap-2">
              <dt className="text-slate-400">Incentive Multiplier</dt>
              <dd className="font-semibold text-emerald-400">
                {data.incentiveMultiplierPct > 0 ? `${data.incentiveMultiplierPct}%` : '0%'}
              </dd>
            </div>
          </dl>
          <div className="mt-6 border-t border-slate-700 pt-4">
            <p className="text-[10px] font-semibold uppercase tracking-wide text-slate-400">Total Payout</p>
            <p className="mt-1 text-3xl font-bold text-emerald-400">{formatInr(data.incentiveEarned)}</p>
            {!data.meetingsEligible ? (
              <p className="mt-2 text-[11px] text-amber-300">
                Locked until {data.meetingsRequired} meetings are completed this fortnight.
                Potential: {formatInr(data.potentialIncentiveEarned)}.
              </p>
            ) : (
              <p className="mt-2 text-[11px] italic text-slate-500">
                Calculated on weighted quotation credit. Taxes extra.
              </p>
            )}
          </div>
        </section>
      </div>

      <section>
        <h3 className="mb-3 text-sm font-bold uppercase tracking-wide text-gray-800">
          Speed Bonuses: On-Spot Closures
        </h3>
        <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
          <div className="flex items-center gap-4 rounded-xl border border-gray-200 bg-white p-5 shadow-sm">
            <div className="flex h-12 w-12 items-center justify-center rounded-full bg-slate-100 text-slate-700">
              <svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" strokeWidth={1.5} stroke="currentColor" className="h-6 w-6">
                <path strokeLinecap="round" strokeLinejoin="round" d="M12 6v6h4.5m4.5 0a9 9 0 1 1-18 0 9 9 0 0 1 18 0Z" />
              </svg>
            </div>
            <div>
              <p className="text-[11px] font-semibold uppercase tracking-wide text-gray-500">Total Closures</p>
              <p className="text-3xl font-bold text-gray-900">{String(totalClosures).padStart(2, '0')}</p>
            </div>
          </div>
          <div className="rounded-xl border border-gray-200 bg-white p-5 shadow-sm">
            <p className="mb-3 text-[11px] font-semibold uppercase tracking-wide text-gray-500">Bonus Breakdown</p>
            <div className="space-y-3">
              <div>
                <div className="mb-1 flex justify-between text-sm">
                  <span className="font-medium text-gray-800">
                    Same Day ({String(data.sameDayClosures).padStart(2, '0')})
                  </span>
                  <span className="font-semibold text-gray-900">{formatInr(data.sameDayBonus)}</span>
                </div>
                <div className="h-1.5 rounded-full bg-gray-100">
                  <div className="h-1.5 rounded-full bg-emerald-400" style={{ width: `${sameDayBar}%` }} />
                </div>
              </div>
              <div>
                <div className="mb-1 flex justify-between text-sm">
                  <span className="font-medium text-gray-800">
                    48 Hour ({String(data.fortyEightHourClosures).padStart(2, '0')})
                  </span>
                  <span className="font-semibold text-gray-900">{formatInr(data.fortyEightHourBonus)}</span>
                </div>
                <div className="h-1.5 rounded-full bg-gray-100">
                  <div className="h-1.5 rounded-full bg-slate-400" style={{ width: `${fortyEightBar}%` }} />
                </div>
              </div>
            </div>
          </div>
          <div className="flex items-center justify-between rounded-xl bg-emerald-400 p-5 text-slate-900 shadow-sm">
            <div>
              <p className="text-[11px] font-bold uppercase tracking-wide">Total Speed Bonus</p>
              <p className="mt-1 text-3xl font-bold">{formatInr(data.onSpotBonus)}</p>
            </div>
            <div className="flex h-10 w-10 items-center justify-center rounded-full bg-white/30">
              <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 20 20" fill="currentColor" className="h-5 w-5">
                <path
                  fillRule="evenodd"
                  d="M16.704 4.153a.75.75 0 0 1 .143 1.052l-8 10.5a.75.75 0 0 1-1.127.075l-4.5-4.5a.75.75 0 0 1 1.06-1.06l3.894 3.893 7.48-9.817a.75.75 0 0 1 1.05-.143Z"
                  clipRule="evenodd"
                />
              </svg>
            </div>
          </div>
        </div>
      </section>

      <section className="rounded-xl border border-gray-200 bg-white p-5 shadow-sm">
        <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
          <h3 className="text-sm font-bold uppercase tracking-wide text-gray-800">
            Deal Contribution Ledger
            {selectedDate ? (
              <span className="ml-2 font-medium normal-case tracking-normal text-gray-500">
                · filtered to {selectedDate}
              </span>
            ) : null}
          </h3>
          <button
            type="button"
            onClick={() =>
              exportDealsCsv(
                visibleDeals,
                `incentives-${data.designerId || 'designer'}${selectedDate ? `-${selectedDate}` : ''}.csv`,
              )
            }
            className="inline-flex items-center gap-1.5 rounded-lg border border-gray-200 px-3 py-1.5 text-[11px] font-bold uppercase tracking-wide text-gray-600 hover:bg-gray-50"
          >
            Export Data
          </button>
        </div>
        <div className="overflow-x-auto">
          <table className="min-w-full text-left text-sm">
            <thead>
              <tr className="border-b border-gray-100 text-[11px] uppercase tracking-wide text-gray-500">
                <th className="pb-3 pr-4 font-semibold">Date</th>
                <th className="pb-3 pr-4 font-semibold">Customer</th>
                <th className="pb-3 pr-4 font-semibold">Quotation</th>
                <th className="pb-3 pr-4 font-semibold">Stages</th>
                <th className="pb-3 pr-4 font-semibold">Weighted</th>
                <th className="pb-3 pr-4 font-semibold">Closure</th>
                <th className="pb-3 font-semibold">Incentive</th>
              </tr>
            </thead>
            <tbody>
              {visibleDeals.length === 0 ? (
                <tr>
                  <td colSpan={7} className="py-6 text-center text-sm text-gray-500">
                    No deals for this filter.
                  </td>
                </tr>
              ) : (
                visibleDeals.map((deal) => (
                  <tr key={deal.id} className="border-b border-gray-50 last:border-0">
                    <td className="py-3.5 pr-4 text-xs font-medium text-gray-600">{deal.activityDate}</td>
                    <td className="py-3.5 pr-4">
                      <div className="flex items-center gap-2.5">
                        <span className="flex h-9 w-9 items-center justify-center rounded-lg bg-gray-100 text-xs font-bold text-gray-600">
                          {deal.initials}
                        </span>
                        <span className="font-medium text-gray-900">{deal.customerName}</span>
                      </div>
                    </td>
                    <td className="py-3.5 pr-4">
                      <div className="font-medium text-gray-800">{formatInr(deal.dealValue)}</div>
                      <div className="text-[10px] text-gray-500">
                        {deal.dealValue !== deal.quotationAtFinanceApproval ? (
                          <div>Part 1: {formatInr(deal.quotationAtFinanceApproval)}</div>
                        ) : null}
                        {deal.quotationAtPart2 != null && deal.quotationAtPart2 !== deal.quotationAtFinanceApproval && deal.quotationAtPart2 !== deal.dealValue ? (
                          <div>Part 2: {formatInr(deal.quotationAtPart2)}</div>
                        ) : null}
                      </div>
                    </td>
                    <td className="py-3.5 pr-4">
                      <div className="flex flex-wrap gap-1">
                        {deal.stages.map((s) => {
                            const pendingFinance = s.requestRaised && !s.financeApproved;
                            return (
                            <span
                              key={s.stageId}
                              title={
                                pendingFinance
                                  ? `${s.label}: amount raised — awaiting finance approval (no weighted credit yet)`
                                  : s.stageId === 'post_dqc1_design_10'
                                    ? `${s.label}: collect on current quote${s.revisionTopUp > 0 ? ` (+ top-up ${formatInr(s.revisionTopUp)})` : ''} → finance approve → ${s.weightPct}% of current quote (${formatInr(s.quotationValue)})`
                                    : s.stageId === 'part3_forty_percent'
                                      ? s.upsaleAmount > 0
                                        ? `${s.label}: finance-approve 40% → ${s.weightPct}% of Part 1 (${formatInr(s.quotationValue)}) + upsale ${formatInr(s.upsaleAmount)} = ${formatInr(s.weightedAmount)}`
                                        : `${s.label}: finance-approve 40% → ${s.weightPct}% of current quote (${formatInr(s.quotationValue)}) = ${formatInr(s.weightedAmount)}`
                                      : `${s.label}: collect ${formatInr(s.collectionRequired)} → finance approve → weight ${s.weightPct}%`
                              }
                              className={`rounded-full px-2 py-0.5 text-[10px] font-bold uppercase ${
                                s.cleared
                                  ? 'bg-[#DDCDC1]/40 text-[#32261C]'
                                  : pendingFinance
                                    ? 'bg-amber-100 text-amber-800'
                                    : 'bg-gray-100 text-gray-500'
                              }`}
                            >
                              {s.stageId === 'pre_d1_finance_10'
                                ? pendingFinance
                                  ? 'P1 pending'
                                  : 'P1 50%'
                                : s.stageId === 'post_dqc1_design_10'
                                  ? pendingFinance
                                    ? 'P2 pending'
                                    : 'P2 25%'
                                  : pendingFinance
                                    ? 'P3 pending'
                                    : s.upsaleAmount > 0
                                      ? `P3 +upsale`
                                      : 'P3 25%'}
                            </span>
                            );
                          })}
                      </div>
                      <div className="mt-1 text-[10px] text-gray-500">{deal.contributionPct}% weight</div>
                    </td>
                    <td className="py-3.5 pr-4 font-semibold text-[#32261C]">
                      {formatInr(deal.weightedRevenue)}
                      {deal.downsaleDeduction > 0 ? (
                        <div className="mt-0.5 text-[10px] font-medium text-[#EF0101]">
                          Gross {formatInr(deal.grossWeightedRevenue)} − downsale{' '}
                          {formatInr(deal.downsaleDeduction)}
                        </div>
                      ) : null}
                    </td>
                    <td className="py-3.5 pr-4">
                      <span
                        className={`inline-flex rounded-md px-2 py-1 text-[10px] font-bold uppercase tracking-wide ring-1 ring-inset ${closureBadgeClass(deal.closureTime)}`}
                      >
                        {deal.closureTime}
                      </span>
                    </td>
                    <td className="py-3.5 font-semibold text-gray-900">{formatInr(deal.incentive)}</td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}

function IncentiveSlabTable({
  slabs,
  totalTarget,
  weighted,
  earnedLabel,
}: {
  slabs: { targetPct: number; incentivePct: number }[];
  totalTarget: number;
  weighted: number;
  earnedLabel: string;
}) {
  const achievementPct = totalTarget > 0 ? Math.round((weighted / totalTarget) * 1000) / 10 : 0;
  const tier = [...slabs].reverse().find((slab) => achievementPct >= slab.targetPct);
  const result = {
    achievementPct,
    slabPct: tier?.targetPct ?? 0,
    incentivePct: tier?.incentivePct ?? 0,
  };
  const active = slabs.find((slab) => slab.targetPct === result.slabPct);
  const incentiveEarned = Math.round((weighted * (active?.incentivePct ?? 0)) / 100);
  return (
    <div className="overflow-x-auto rounded-xl border border-gray-200 bg-white">
      <table className="min-w-full text-left text-sm">
        <thead>
          <tr className="border-b border-gray-100 text-[11px] uppercase tracking-wide text-gray-500">
            <th className="px-4 py-3 font-semibold">Target achievement</th>
            <th className="px-4 py-3 font-semibold">Incentives achievement</th>
          </tr>
        </thead>
        <tbody>
          {slabs.map((slab) => {
            const isActive = result.slabPct === slab.targetPct;
            const cleared = result.achievementPct >= slab.targetPct;
            return (
              <tr key={slab.targetPct} className={isActive ? 'bg-[#DDCDC1]/30' : 'border-b border-gray-50'}>
                <td className="px-4 py-3 font-semibold text-gray-900">
                  {slab.targetPct}%
                  {isActive ? (
                    <span className="ml-2 rounded-full bg-slate-900 px-2 py-0.5 text-[10px] font-bold uppercase text-white">
                      Active
                    </span>
                  ) : cleared ? (
                    <span className="ml-2 rounded-full bg-slate-200 px-2 py-0.5 text-[10px] font-bold uppercase text-slate-600">
                      Cleared
                    </span>
                  ) : null}
                </td>
                <td className="px-4 py-3 text-gray-800">{slab.incentivePct.toFixed(2)}%</td>
              </tr>
            );
          })}
        </tbody>
      </table>
      <p className="border-t border-gray-100 px-4 py-3 text-sm text-gray-700">
        Achievement {result.achievementPct}% · incentive {(active?.incentivePct ?? 0).toFixed(2)}% of {earnedLabel} ={' '}
        <strong>{formatInr(incentiveEarned)}</strong>
      </p>
    </div>
  );
}

function DesignManagerTargetSummary({
  totalTarget,
  revenueAchieved,
  weightedLabel,
  note,
  showDesignLeadSlab,
  showTdmSlab,
  managers,
}: {
  totalTarget: number;
  revenueAchieved: number;
  weightedLabel: string;
  note: string;
  showDesignLeadSlab?: boolean;
  showTdmSlab?: boolean;
  managers?: Array<{
    managerId: number;
    managerName: string;
    branch: string;
    totalTarget: number;
    weighted: number;
    incentivePct?: number;
    incentiveEarned?: number;
  }>;
}) {
  return (
    <div className="space-y-3">
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <MetricCard label="Total Target to Achieve" value={formatInr(totalTarget)} />
        <MetricCard label={weightedLabel} value={formatInr(revenueAchieved)} accent />
      </div>
      <p className="text-xs text-gray-500">{note}</p>
      {showDesignLeadSlab ? (
        <IncentiveSlabTable
          slabs={DESIGN_LEAD_SLAB_DEFS}
          totalTarget={totalTarget}
          weighted={revenueAchieved}
          earnedLabel="team weighted"
        />
      ) : null}
      {showTdmSlab ? (
        <IncentiveSlabTable
          slabs={TDM_SLAB_DEFS}
          totalTarget={totalTarget}
          weighted={revenueAchieved}
          earnedLabel="combined weighted"
        />
      ) : null}
      {managers && managers.length > 0 ? (
        <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
          {managers.map((manager) => {
            const slab = designLeadIncentive(manager.totalTarget, manager.weighted);
            return (
              <div key={manager.managerId} className="rounded-lg border border-gray-200 bg-white px-3 py-2">
                <p className="text-xs font-semibold text-gray-900">
                  {manager.managerName}
                  {manager.branch ? ` · ${manager.branch}` : ''}
                </p>
                <p className="mt-1 text-sm font-bold text-gray-800">{formatInr(manager.weighted)}</p>
                <p className="text-[11px] text-gray-500">
                  Team weighted · {slab.achievementPct}% · {slab.incentivePct.toFixed(2)}% · {formatInr(slab.incentiveEarned)}
                </p>
              </div>
            );
          })}
        </div>
      ) : null}
    </div>
  );
}

function TeamIncentivesPanel({
  team,
  scopeLabel,
  onOpenDesigner,
  selectedDate,
  isDesignManager,
}: {
  team: TeamIncentivesSummary;
  scopeLabel: string;
  onOpenDesigner: (designerId: number) => void;
  selectedDate: string | null;
  isDesignManager?: boolean;
}) {
  const isMonthly = team.period === 30;
  const cycleDates = (
    <span className="font-medium text-gray-700">
      {isMonthly
        ? `Monthly cycle (${team.cycle.cycleLabel})`
        : `${team.cycle.cycleDays}-day cycle (${team.cycle.cycleLabel})${team.cycle.isCurrent ? '' : ' · past fortnight'}`}
    </span>
  );

  let teamSubtitlePrefix: string;
  if (isDesignManager) {
    const branch = team.teamInfo?.code && team.teamInfo.code !== 'UNASSIGNED' ? team.teamInfo.code : '';
    teamSubtitlePrefix = branch
      ? `Your team · ${branch} · ${team.memberCount} designer${team.memberCount === 1 ? '' : 's'}`
      : `Your team · ${team.memberCount} designer${team.memberCount === 1 ? '' : 's'}`;
  } else if (team.teamInfo?.managerId === 0 || team.teamInfo?.code === 'UNASSIGNED') {
    teamSubtitlePrefix = `Unassigned Designers · ${team.memberCount} designer${team.memberCount === 1 ? '' : 's'}`;
  } else if (team.teamInfo) {
    teamSubtitlePrefix = `${team.teamInfo.managerName}'s Team · ${team.teamInfo.code} · ${team.memberCount} designer${team.memberCount === 1 ? '' : 's'}`;
  } else {
    teamSubtitlePrefix = `${scopeLabel} · ${team.memberCount} designer${team.memberCount === 1 ? '' : 's'}`;
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="text-xl font-bold tracking-tight text-gray-900">Team Incentives</h2>
          <p className="mt-1 text-sm text-gray-500">
            {teamSubtitlePrefix}
            {' · '}
            {cycleDates}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {team.cycle.isCurrent ? (
            <span className="inline-flex items-center gap-1.5 rounded-full bg-slate-900 px-3 py-1.5 text-[11px] font-bold uppercase tracking-wide text-white">
              {team.cycle.daysRemaining} day{team.cycle.daysRemaining === 1 ? '' : 's'} left
            </span>
          ) : (
            <span className="inline-flex items-center gap-1.5 rounded-full bg-slate-200 px-3 py-1.5 text-[11px] font-bold uppercase tracking-wide text-slate-700">
              Completed cycle
            </span>
          )}
          <button
            type="button"
            onClick={() => exportTeamCsv(team)}
            className="inline-flex items-center gap-1.5 rounded-lg border border-gray-200 bg-white px-3 py-1.5 text-[11px] font-bold uppercase tracking-wide text-gray-600 hover:bg-gray-50"
          >
            Export Team
          </button>
        </div>
      </div>

      {selectedDate ? (
        <div className="rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900">
          Date filter <strong>{selectedDate}</strong> is applied on Individual view. Open a designer
          to see what happened that day.
        </div>
      ) : null}

      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-6">
        <MetricCard label="Team Size" value={String(team.memberCount)} />
        <MetricCard
          label={isMonthly ? "Combined Target (Monthly)" : "Combined Target (Fortnight)"}
          value={formatInr(team.totalTarget)}
        />
        <MetricCard label="Weighted Revenue" value={formatInr(team.revenueAchieved)} />
        <MetricCard label="Team Achievement" value={`${team.achievementPct}%`} />
        <MetricCard
          label="Meeting Gate Passed"
          value={`${isMonthly
            ? team.rows.filter((r) => r.meetingsGateNote ? !r.meetingsGateNote.startsWith('Locked') : r.meetingsEligible).length
            : team.rows.filter((r) => r.meetingsEligible).length}/${team.memberCount}`}
        />
        <MetricCard label="Total Incentives" value={formatInr(team.incentiveEarned)} accent />
      </div>

      <section className="rounded-xl border border-gray-200 bg-white p-5 shadow-sm">
        <h3 className="mb-4 text-sm font-bold uppercase tracking-wide text-gray-800">
          Designer Leaderboard
        </h3>
        {team.rows.length === 0 ? (
          <p className="text-sm text-gray-500">No designers found in your scope.</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="min-w-full text-left text-sm">
              <thead>
                <tr className="border-b border-gray-100 text-[11px] uppercase tracking-wide text-gray-500">
                  <th className="pb-3 pr-4 font-semibold">Designer</th>
                  <th className="pb-3 pr-4 font-semibold">Target</th>
                  <th className="pb-3 pr-4 font-semibold">Revenue</th>
                  <th className="pb-3 pr-4 font-semibold">Achievement</th>
                  <th className="pb-3 pr-4 font-semibold">Meetings</th>
                  <th className="pb-3 pr-4 font-semibold">Slab</th>
                  <th className="pb-3 pr-4 font-semibold">Incentive</th>
                  <th className="pb-3 pr-4 font-semibold">On-Spot</th>
                  <th className="pb-3 font-semibold">View</th>
                </tr>
              </thead>
              <tbody>
                {team.rows.map((row) => (
                  <tr key={row.designerId} className="border-b border-gray-50 last:border-0">
                    <td className="py-3.5 pr-4">
                      <div className="font-medium text-gray-900">{row.designerName}</div>
                      <div className="text-xs text-gray-500">
                        {row.subRole ? `${row.subRole} · ` : ''}
                        {formatUserRoleLabel(row.role)}
                      </div>
                    </td>
                    <td className="py-3.5 pr-4 text-gray-800">{formatInr(row.totalTarget)}</td>
                    <td className="py-3.5 pr-4 text-gray-800">{formatInr(row.revenueAchieved)}</td>
                    <td className="py-3.5 pr-4">
                      <div className="flex min-w-[110px] items-center gap-2">
                        <div className="h-1.5 flex-1 rounded-full bg-gray-100">
                          <div
                            className="h-1.5 rounded-full bg-emerald-400"
                            style={{ width: `${Math.min(100, row.achievementPct)}%` }}
                          />
                        </div>
                        <span className="text-xs font-medium text-gray-600">{row.achievementPct}%</span>
                      </div>
                    </td>
                    <td className="py-3.5 pr-4">
                      <div className="flex flex-col gap-0.5">
                        <span className="font-semibold text-gray-900">
                          {row.meetingsCompleted}/{row.meetingsRequired}
                        </span>
                        <span
                          className={`text-[10px] font-bold uppercase tracking-wide ${
                            row.meetingsEligible
                              ? 'text-[#32261C]'
                              : row.meetingsGateNote && row.meetingsGateNote.includes('1 of 2')
                                ? 'text-amber-600'
                                : 'text-amber-600'
                          }`}
                        >
                          {row.meetingsGateNote || (row.meetingsEligible ? 'Eligible' : 'Locked')}
                        </span>
                      </div>
                    </td>
                    <td className="py-3.5 pr-4">
                      <span className="rounded-full bg-[#DDCDC1]/20 px-2 py-0.5 text-[11px] font-bold text-[#32261C]">
                        {row.slabDisplay || (row.currentSlabPct > 0 ? `${row.currentSlabPct}%` : '—')}
                      </span>
                    </td>
                    <td className="py-3.5 pr-4 font-semibold text-[#32261C]">
                      {formatInr(row.incentiveEarned)}
                    </td>
                    <td className="py-3.5 pr-4 text-gray-800">{formatInr(row.onSpotBonus)}</td>
                    <td className="py-3.5">
                      <button
                        type="button"
                        onClick={() => onOpenDesigner(row.designerId)}
                        className="rounded-lg border border-[#EF0101] px-2.5 py-1 text-xs font-semibold text-[#32261C] hover:bg-[#DDCDC1]/20"
                      >
                        Individual
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}

export default function DesignerIncentivesView() {
  const { user, sessionId } = useAuth();
  const apiBase = getApiBase();
  const isManager = canManageTeamIncentives(user?.role);
  const isDesignManager = (user?.role || '').toLowerCase() === 'design_manager';
  const isTerritorialDesignManager = (user?.role || '').toLowerCase() === 'territorial_design_manager';
  const isDesignerOnly = (user?.role || '').toLowerCase() === 'designer';
  const canTogglePeriod = canShowPeriodToggle(user?.role);

  const getInitialPeriodMode = (): 'fortnight' | 'monthly' => {
    if (!canTogglePeriod || typeof window === 'undefined') return 'fortnight';
    try {
      const params = new URLSearchParams(window.location.search);
      const p = params.get('period')?.toLowerCase();
      if (p === 'monthly' || p === '30') return 'monthly';
      if (p === 'fortnight' || p === '15') return 'fortnight';
      const saved = sessionStorage.getItem('design-incentives-period');
      if (saved === 'monthly' || saved === 'fortnight') return saved;
    } catch {}
    return 'fortnight';
  };

  const getInitialMonthIndex = (): number => {
    const cur = getCurrentMonthIndex();
    if (typeof window === 'undefined') return cur;
    try {
      const params = new URLSearchParams(window.location.search);
      const m = params.get('monthIndex') || params.get('month');
      if (m && Number.isFinite(Number(m)) && Number(m) >= 0) return Number(m);
      const saved = sessionStorage.getItem('design-incentives-monthIndex');
      if (saved && Number.isFinite(Number(saved)) && Number(saved) >= 0) return Number(saved);
    } catch {}
    return cur;
  };

  const getInitialCycleIndex = (): number => {
    const cur = getCurrentCycleIndex();
    if (typeof window === 'undefined') return cur;
    try {
      const params = new URLSearchParams(window.location.search);
      const c = params.get('cycleIndex') || params.get('cycle');
      if (c && Number.isFinite(Number(c)) && Number(c) >= 0) return Number(c);
      const saved = sessionStorage.getItem('design-incentives-cycleIndex');
      if (saved && Number.isFinite(Number(saved)) && Number(saved) >= 0) return Number(saved);
    } catch {}
    return cur;
  };

  const [periodMode, setPeriodMode] = useState<'fortnight' | 'monthly'>(getInitialPeriodMode);
  const [monthIndex, setMonthIndex] = useState<number>(getInitialMonthIndex);
  const [cycleIndex, setCycleIndex] = useState<number>(getInitialCycleIndex);
  const [openedFromMonthly, setOpenedFromMonthly] = useState<boolean>(false);

  const [viewMode, setViewMode] = useState<ViewMode>(isManager ? 'team' : 'individual');
  const [members, setMembers] = useState<IncentiveMember[]>([]);
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [loadingMembers, setLoadingMembers] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [selectedDate, setSelectedDate] = useState<string>('');
  const [individualData, setIndividualData] = useState<DesignerIncentivesData | null>(null);
  const [teamSummary, setTeamSummary] = useState<TeamIncentivesSummary | null>(null);
  const [loadingIncentives, setLoadingIncentives] = useState(false);
  const [incentivesError, setIncentivesError] = useState<string | null>(null);

  const fortnightOptions = useMemo(() => listFortnightOptions(8), []);
  const selectedFortnight = useMemo(
    () => fortnightOptions.find((f) => f.cycleIndex === cycleIndex) || fortnightOptions[0],
    [fortnightOptions, cycleIndex],
  );
  const monthOptions = useMemo(() => listMonthOptions(24), []);
  const selectedMonth = useMemo(
    () => monthOptions.find((m) => m.monthIndex === monthIndex) || monthOptions[0],
    [monthOptions, monthIndex],
  );
  const cycle = useMemo(() => getIncentiveCycleByIndex(cycleIndex), [cycleIndex]);

  const syncStateToUrlAndStorage = (
    nextPeriod: 'fortnight' | 'monthly',
    nextCycle: number,
    nextMonth: number,
  ) => {
    if (typeof window === 'undefined') return;
    try {
      sessionStorage.setItem('design-incentives-period', nextPeriod);
      sessionStorage.setItem('design-incentives-cycleIndex', String(nextCycle));
      sessionStorage.setItem('design-incentives-monthIndex', String(nextMonth));
      const url = new URL(window.location.href);
      if (canTogglePeriod) {
        url.searchParams.set('period', nextPeriod);
        if (nextPeriod === 'monthly') {
          url.searchParams.set('monthIndex', String(nextMonth));
          url.searchParams.delete('cycleIndex');
        } else {
          url.searchParams.set('cycleIndex', String(nextCycle));
          url.searchParams.delete('monthIndex');
        }
      }
      window.history.replaceState(null, '', url.toString());
    } catch {}
  };

  const onPeriodModeChange = (mode: 'fortnight' | 'monthly') => {
    if (!canTogglePeriod) return;
    setPeriodMode(mode);
    setSelectedDate('');
    if (mode === 'monthly') {
      let targetMonth = monthIndex;
      const saved = sessionStorage.getItem('design-incentives-monthIndex');
      if (!saved) {
        targetMonth = getCurrentMonthIndex();
        setMonthIndex(targetMonth);
      }
      syncStateToUrlAndStorage('monthly', cycleIndex, targetMonth);
    } else {
      syncStateToUrlAndStorage('fortnight', cycleIndex, monthIndex);
    }
  };

  const onMonthChange = (nextIndex: number) => {
    setMonthIndex(nextIndex);
    setSelectedDate('');
    syncStateToUrlAndStorage('monthly', cycleIndex, nextIndex);
  };

  const onFortnightChange = (nextIndex: number) => {
    setCycleIndex(nextIndex);
    setSelectedDate('');
    syncStateToUrlAndStorage('fortnight', nextIndex, monthIndex);
  };

  const scopeLabel = useMemo(() => {
    const role = (user?.role || '').toLowerCase();
    if (role === 'design_manager') return 'Your design team';
    if (role === 'territorial_design_manager') return 'Your territory';
    if (role === 'deputy_general_manager' || role === 'admin') return 'All designers';
    return 'Your incentives';
  }, [user?.role]);

  const fetchDesignerIncentives = useCallback(
    async (member: IncentiveMember): Promise<DesignerIncentivesData | null> => {
      if (!sessionId) return null;
      const res = await fetch(
        `${apiBase}/api/incentives/designer/${member.id}?cycleIndex=${cycleIndex}`,
        { headers: buildAuthHeaders(sessionId), credentials: 'include' },
      );
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        throw new Error(body?.message || `Failed to load incentives (${res.status})`);
      }
      const body = await res.json();
      const deals = (Array.isArray(body?.deals) ? body.deals : []) as IncentiveDealInput[];
      const meetingsCompleted = Number(body?.meetingsCompleted) || 0;
      const meetings = (Array.isArray(body?.meetings) ? body.meetings : []) as IncentiveMeetingRow[];
      const resolvedMember: IncentiveMember = {
        id: Number(body?.designer?.id) || member.id,
        name: String(body?.designer?.name || member.name),
        role: String(body?.designer?.role || member.role),
        subRole: body?.designer?.subRole ?? body?.designer?.sub_role ?? member.subRole ?? null,
      };
      return buildIncentivesFromDealInputs(resolvedMember, cycle, deals, meetingsCompleted, {
        meetings,
      });
    },
    [apiBase, cycle, cycleIndex, sessionId],
  );

  const loadMembers = useCallback(async () => {
    if (!user) return;
    if (isDesignerOnly) {
      const self: IncentiveMember = {
        id: user.id,
        name: user.name,
        role: user.role,
        subRole: user.subRole ?? null,
      };
      setMembers([self]);
      setSelectedId(user.id);
      return;
    }
    if (!sessionId) return;
    setLoadingMembers(true);
    setLoadError(null);
    try {
      const headers = buildAuthHeaders(sessionId);
      let list: IncentiveMember[] = [];
      const assignableRes = await fetch(`${apiBase}/api/designers/assignable`, {
        headers,
        credentials: 'include',
      });
      if (assignableRes.ok) {
        const data = await assignableRes.json();
        const raw = (data?.designers || data || []) as {
          id: number;
          name: string;
          role?: string;
          subRole?: string | null;
          sub_role?: string | null;
        }[];
        list = raw
          .filter((d) => Number.isFinite(Number(d.id)))
          .map((d) => ({
            id: Number(d.id),
            name: String(d.name || 'Designer'),
            role: String(d.role || 'designer'),
            subRole: d.subRole ?? d.sub_role ?? null,
          }));
      }
      if (list.length === 0) {
        const designersRes = await fetch(`${apiBase}/api/designers`, {
          headers,
          credentials: 'include',
        });
        if (designersRes.ok) {
          const data = await designersRes.json();
          const raw = (data?.designers || []) as {
            id: number;
            name: string;
            role?: string;
            subRole?: string | null;
            sub_role?: string | null;
          }[];
          list = raw
            .filter((d) => Number.isFinite(Number(d.id)))
            .map((d) => ({
              id: Number(d.id),
              name: String(d.name || 'Designer'),
              role: String(d.role || 'designer'),
              subRole: d.subRole ?? d.sub_role ?? null,
            }));
        }
      }
      let designersFiltered = [
        ...list.filter((m) => m.role === 'designer'),
        ...list.filter((m) => m.role !== 'designer'),
      ];
      if (isDesignManager) {
        designersFiltered = designersFiltered.filter((m) => m.role === 'designer' && m.id !== user?.id);
      }
      setMembers(designersFiltered);
      if (designersFiltered.length) {
        setSelectedId((prev) => prev ?? designersFiltered[0].id);
      }
    } catch {
      setLoadError('Could not load designer list.');
      setMembers([]);
    } finally {
      setLoadingMembers(false);
    }
  }, [apiBase, isDesignManager, isDesignerOnly, sessionId, user]);

  useEffect(() => {
    void loadMembers();
  }, [loadMembers]);

  useEffect(() => {
    if (isDesignerOnly) setViewMode('individual');
  }, [isDesignerOnly]);

  const selectedMember = useMemo(
    () => members.find((m) => m.id === selectedId) || members[0] || null,
    [members, selectedId],
  );

  const canSetEligibility = canSetIncentiveEligibility(user?.role);

  const reloadIndividualIncentives = useCallback(async () => {
    if (!sessionId) return;
    const member =
      selectedMember ||
      (user
        ? ({
            id: user.id,
            name: user.name,
            role: user.role,
            subRole: user.subRole ?? null,
          } as IncentiveMember)
        : null);
    if (!member) return;
    const data = await fetchDesignerIncentives(member);
    if (data) setIndividualData(data);
  }, [fetchDesignerIncentives, selectedMember, sessionId, user]);

  useEffect(() => {
    let cancelled = false;
    const run = async () => {
      if (!sessionId) return;
      const member =
        selectedMember ||
        (user
          ? ({
              id: user.id,
              name: user.name,
              role: user.role,
              subRole: user.subRole ?? null,
            } as IncentiveMember)
          : null);
      if (!member) {
        setIndividualData(null);
        return;
      }
      setLoadingIncentives(true);
      setIncentivesError(null);
      try {
        const data = await fetchDesignerIncentives(member);
        if (!cancelled) setIndividualData(data);
      } catch (err) {
        if (!cancelled) {
          setIndividualData(null);
          setIncentivesError(err instanceof Error ? err.message : 'Failed to load incentives');
        }
      } finally {
        if (!cancelled) setLoadingIncentives(false);
      }
    };
    void run();
    return () => {
      cancelled = true;
    };
  }, [fetchDesignerIncentives, selectedMember, sessionId, user]);

  const [teams, setTeams] = useState<IncentiveTeam[]>([]);
  const [selectedManagerId, setSelectedManagerId] = useState<number | null>(null);
  const [loadingTeams, setLoadingTeams] = useState(false);
  const canSetBranchTarget =
    (user?.role || '').toLowerCase() === 'admin' ||
    (user?.role || '').toLowerCase() === 'territorial_design_manager';
  const [branchTargetInput, setBranchTargetInput] = useState('');
  const [branchTargetLoading, setBranchTargetLoading] = useState(false);
  const [branchTargetSaving, setBranchTargetSaving] = useState(false);
  const [branchTargetError, setBranchTargetError] = useState<string | null>(null);
  const [tdmTotals, setTdmTotals] = useState<{
    totalTarget: number;
    revenueAchieved: number;
    managers: Array<{
      managerId: number;
      managerName: string;
      branch: string;
      totalTarget: number;
      weighted: number;
    }>;
  } | null>(null);

  const loadTeams = useCallback(async () => {
    if (!isManager || !sessionId) return;
    const userRole = (user?.role || '').toLowerCase();
    const preferBranchTeamForTarget =
      userRole === 'admin' || userRole === 'territorial_design_manager';
    setLoadingTeams(true);
    try {
      const res = await fetch(`${apiBase}/api/incentives/teams`, {
        headers: buildAuthHeaders(sessionId),
        credentials: 'include',
      });
      if (res.ok) {
        const body = await res.json();
        const list = (body?.teams || []) as IncentiveTeam[];
        setTeams(list);
        if (list.length > 0) {
          setSelectedManagerId((prev) => {
            if (prev !== null && list.some((t) => t.managerId === prev)) return prev;
            if (preferBranchTeamForTarget) {
              const firstDesignManagerTeam = list.find((t) => t.managerId > 0);
              if (firstDesignManagerTeam) return firstDesignManagerTeam.managerId;
            }
            return list[0].managerId;
          });
        }
      }
    } catch (err) {
      console.error('Failed to load teams', err);
    } finally {
      setLoadingTeams(false);
    }
  }, [apiBase, isManager, sessionId, user?.role]);

  useEffect(() => {
    void loadTeams();
  }, [loadTeams]);

  useEffect(() => {
    if (!canSetBranchTarget || viewMode !== 'team' || !sessionId || selectedManagerId == null || selectedManagerId <= 0) {
      setBranchTargetInput('');
      setBranchTargetError(null);
      setBranchTargetLoading(false);
      return;
    }
    let cancelled = false;
    const run = async () => {
      setBranchTargetLoading(true);
      setBranchTargetError(null);
      try {
        const res = await fetch(
          `${apiBase}/api/incentives/branch-target?managerId=${selectedManagerId}&cycleIndex=${cycleIndex}`,
          { headers: buildAuthHeaders(sessionId), credentials: 'include' },
        );
        const body = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(body?.message || `Failed to load branch target (${res.status})`);
        if (!cancelled) setBranchTargetInput(String(body?.applicableTarget ?? ''));
      } catch (err) {
        if (!cancelled) {
          setBranchTargetInput('');
          setBranchTargetError(err instanceof Error ? err.message : 'Failed to load branch target');
        }
      } finally {
        if (!cancelled) setBranchTargetLoading(false);
      }
    };
    void run();
    return () => {
      cancelled = true;
    };
  }, [apiBase, canSetBranchTarget, cycleIndex, selectedManagerId, sessionId, viewMode]);

  useEffect(() => {
    if (!isTerritorialDesignManager || viewMode !== 'team' || !sessionId) {
      setTdmTotals(null);
      return;
    }
    let cancelled = false;
    const run = async () => {
      try {
        const query = new URLSearchParams();
        query.set('cycleIndex', String(cycleIndex));
        if (periodMode === 'monthly' && canTogglePeriod) {
          query.set('period', '30');
          query.set('monthIndex', String(monthIndex));
        } else {
          query.set('period', '15');
        }
        const res = await fetch(
          `${apiBase}/api/incentives/tdm-totals?${query.toString()}`,
          { headers: buildAuthHeaders(sessionId), credentials: 'include' },
        );
        const body = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(body?.message || `Failed to load combined targets (${res.status})`);
        if (!cancelled) {
          const managers = Array.isArray(body?.managers)
            ? body.managers.map((row: { managerId?: number; managerName?: string; branch?: string; totalTarget?: number; weighted?: number }) => ({
                managerId: Number(row.managerId) || 0,
                managerName: String(row.managerName || 'Design manager'),
                branch: String(row.branch || ''),
                totalTarget: Number(row.totalTarget) || 0,
                weighted: Number(row.weighted) || 0,
              }))
            : [];
          setTdmTotals({
            totalTarget: Number(body?.totalTarget) || 0,
            revenueAchieved: Number(body?.revenueAchieved) || managers.reduce((sum: number, row: { weighted: number }) => sum + row.weighted, 0),
            managers,
          });
        }
      } catch (err) {
        if (!cancelled) {
          setTdmTotals(null);
          setIncentivesError(err instanceof Error ? err.message : 'Failed to load combined targets');
        }
      }
    };
    void run();
    return () => {
      cancelled = true;
    };
  }, [apiBase, canTogglePeriod, cycleIndex, isTerritorialDesignManager, monthIndex, periodMode, sessionId, viewMode]);

  const saveBranchTarget = async () => {
    if (!sessionId || selectedManagerId == null || selectedManagerId <= 0) return;
    const minimumTarget = Number(branchTargetInput);
    if (!Number.isFinite(minimumTarget) || minimumTarget < 0) {
      setBranchTargetError('Enter a target amount in rupees.');
      return;
    }
    setBranchTargetSaving(true);
    setBranchTargetError(null);
    try {
      const res = await fetch(`${apiBase}/api/incentives/branch-target`, {
        method: 'PUT',
        headers: { ...buildAuthHeaders(sessionId), 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({ managerId: selectedManagerId, cycleIndex, minimumTarget }),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body?.message || `Failed to save branch target (${res.status})`);
      setBranchTargetInput(String(body?.applicableTarget ?? minimumTarget));
    } catch (err) {
      setBranchTargetError(err instanceof Error ? err.message : 'Failed to save branch target');
    } finally {
      setBranchTargetSaving(false);
    }
  };

  useEffect(() => {
    let cancelled = false;
    const run = async () => {
      if (!isManager || viewMode !== 'team' || !sessionId) {
        return;
      }
      setLoadingIncentives(true);
      setIncentivesError(null);
      try {
        const queryParams = new URLSearchParams();
        const isMonthly = periodMode === 'monthly' && canTogglePeriod;
        if (isMonthly) {
          queryParams.set('period', '30');
          queryParams.set('monthIndex', String(monthIndex));
        } else {
          queryParams.set('period', '15');
          queryParams.set('cycleIndex', String(cycleIndex));
        }
        if (!isDesignManager && selectedManagerId !== null) {
          queryParams.set('managerId', String(selectedManagerId));
        }

        const teamRes = await fetch(`${apiBase}/api/incentives/team?${queryParams.toString()}`, {
          headers: buildAuthHeaders(sessionId),
          credentials: 'include',
        });
        if (!teamRes.ok) {
          const body = await teamRes.json().catch(() => ({}));
          throw new Error(body?.message || `Failed to load team (${teamRes.status})`);
        }
        const teamData = await teamRes.json();
        const rows = (teamData?.rows || []) as TeamIncentiveRow[];
        const summary = teamData?.summary || {};
        const teamInfo = teamData?.team as IncentiveTeam | undefined;

        if (!cancelled) {
          setTeamSummary({
            memberCount: Number(summary.memberCount) || rows.length,
            totalTarget: Number(summary.totalTarget) || rows.reduce((s, r) => s + r.totalTarget, 0),
            revenueAchieved: Number(summary.revenueAchieved) || rows.reduce((s, r) => s + r.revenueAchieved, 0),
            achievementPct: Number(summary.achievementPct) || 0,
            incentiveEarned: Number(summary.incentiveEarned) || rows.reduce((s, r) => s + r.incentiveEarned, 0),
            onSpotBonus: Number(summary.onSpotBonus) || rows.reduce((s, r) => s + r.onSpotBonus, 0),
            rows,
            cycle: teamData.cycle || cycle,
            teamInfo,
            period: teamData.period || (isMonthly ? 30 : 15),
            monthIndex: teamData.monthIndex ?? monthIndex,
            teamBreakdown: teamData.teamBreakdown,
          });
        }
      } catch (err) {
        if (!cancelled) {
          setTeamSummary(null);
          setIncentivesError(err instanceof Error ? err.message : 'Failed to load team incentives');
        }
      } finally {
        if (!cancelled) setLoadingIncentives(false);
      }
    };
    void run();
    return () => {
      cancelled = true;
    };
  }, [apiBase, canTogglePeriod, cycle, cycleIndex, isDesignManager, isManager, monthIndex, periodMode, selectedManagerId, sessionId, viewMode]);

  const openDesigner = (designerId: number) => {
    setSelectedId(designerId);
    setViewMode('individual');
    if (periodMode === 'monthly') {
      setOpenedFromMonthly(true);
      const curMonth = getCurrentMonthIndex();
      if (monthIndex === curMonth) {
        setCycleIndex(getCurrentCycleIndex());
      } else {
        setCycleIndex(monthIndex * 2);
      }
    } else {
      setOpenedFromMonthly(false);
    }
  };

  return (
    <div className="min-h-[calc(100vh-3.5rem)] bg-[#F1F2F6]">
      <div className="mx-auto max-w-7xl space-y-5 px-4 py-6 sm:px-6 lg:px-8">
        <div className="flex flex-wrap items-end justify-between gap-4">
          <div>
            <h1 className="text-2xl font-bold tracking-tight text-gray-900">Performance Incentives</h1>
            <p className="mt-1 text-sm text-gray-500">
              {viewMode === 'individual' && individualData
                ? `${individualData.subRole || 'ID'} target ${formatTargetLakhs(individualData.totalTarget)} this fortnight (${formatTargetLakhs(individualData.monthlyTarget)} / month)`
                : buildIncentiveSubtitle(periodMode === 'monthly' && canTogglePeriod && viewMode === 'team' ? 30 : 15)}
              {isManager ? ` · ${scopeLabel}` : null}
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-3">
            {isManager ? (
              <div className="inline-flex rounded-lg border border-gray-200 bg-white p-1 shadow-sm">
                <button
                  type="button"
                  onClick={() => {
                    setViewMode('team');
                    setOpenedFromMonthly(false);
                  }}
                  className={`rounded-md px-3 py-1.5 text-xs font-semibold uppercase tracking-wide ${
                    viewMode === 'team'
                      ? 'bg-[#DDCDC1]/200 text-white'
                      : 'text-gray-600 hover:bg-gray-50'
                  }`}
                >
                  Team
                </button>
                <button
                  type="button"
                  onClick={() => setViewMode('individual')}
                  className={`rounded-md px-3 py-1.5 text-xs font-semibold uppercase tracking-wide ${
                    viewMode === 'individual'
                      ? 'bg-[#DDCDC1]/200 text-white'
                      : 'text-gray-600 hover:bg-gray-50'
                  }`}
                >
                  Individual
                </button>
              </div>
            ) : null}

            {isManager && viewMode === 'individual' ? (
              <label className="flex items-center gap-2 text-sm text-gray-600">
                <span className="text-xs font-semibold uppercase tracking-wide text-gray-500">
                  Designer
                </span>
                <CustomSelect
                  value={selectedId ? String(selectedId) : ''}
                  onChange={(val) => setSelectedId(Number(val))}
                  options={members.length === 0 ? [{ value: '', label: 'No designers' }] : members.map((m) => ({ value: String(m.id), label: `${m.name}${m.role !== 'designer' ? ` (${formatUserRoleLabel(m.role)})` : ''}` }))}
                  disabled={loadingMembers || members.length === 0}
                  className="min-w-[200px]"
                />
              </label>
            ) : null}

            {isManager && !isDesignManager && viewMode === 'team' ? (
              <label className="flex items-center gap-2 text-sm text-gray-600">
                <span className="text-xs font-semibold uppercase tracking-wide text-gray-500">
                  Team
                </span>
                <CustomSelect
                  value={selectedManagerId !== null ? String(selectedManagerId) : ''}
                  onChange={(val) => setSelectedManagerId(Number(val))}
                  options={
                    teams.length === 0
                      ? [{ value: '', label: 'No teams' }]
                      : teams.map((t) => ({ value: String(t.managerId), label: t.label }))
                  }
                  disabled={loadingTeams || teams.length <= 1}
                  className="min-w-[200px]"
                />
              </label>
            ) : null}
          </div>
        </div>

        <div className="flex flex-wrap items-end gap-3 rounded-xl border border-gray-200 bg-white p-4 shadow-sm">
          {canTogglePeriod && viewMode === 'team' && (
            <div className="flex flex-col gap-1">
              <span className="text-[11px] font-semibold uppercase tracking-wide text-gray-500">
                Period
              </span>
              <div className="inline-flex rounded-lg border border-gray-200 bg-white p-1 shadow-sm">
                <button
                  type="button"
                  onClick={() => onPeriodModeChange('fortnight')}
                  className={`rounded-md px-3 py-1.5 text-xs font-semibold uppercase tracking-wide transition-colors ${
                    periodMode === 'fortnight'
                      ? 'bg-[#DDCDC1]/200 text-white'
                      : 'text-gray-600 hover:bg-gray-50'
                  }`}
                >
                  Fortnight
                </button>
                <button
                  type="button"
                  onClick={() => onPeriodModeChange('monthly')}
                  className={`rounded-md px-3 py-1.5 text-xs font-semibold uppercase tracking-wide transition-colors ${
                    periodMode === 'monthly'
                      ? 'bg-[#DDCDC1]/200 text-white'
                      : 'text-gray-600 hover:bg-gray-50'
                  }`}
                >
                  Monthly
                </button>
              </div>
            </div>
          )}

          {periodMode === 'monthly' && canTogglePeriod && viewMode === 'team' ? (
            <label className="flex min-w-[240px] flex-1 flex-col gap-1 text-sm text-gray-600">
              <span className="text-[11px] font-semibold uppercase tracking-wide text-gray-500">
                Month
              </span>
              <CustomSelect
                value={String(monthIndex)}
                onChange={(val) => onMonthChange(Number(val))}
                options={monthOptions.map((opt) => ({ value: String(opt.monthIndex), label: opt.label }))}
              />
            </label>
          ) : (
            <label className="flex min-w-[220px] flex-1 flex-col gap-1 text-sm text-gray-600">
              <span className="text-[11px] font-semibold uppercase tracking-wide text-gray-500">
                Fortnight (1–15 / 16–end)
              </span>
              <CustomSelect
                value={String(cycleIndex)}
                onChange={(val) => onFortnightChange(Number(val))}
                options={fortnightOptions.map((opt) => ({ value: String(opt.cycleIndex), label: opt.label }))}
              />
            </label>
          )}

          <label className="flex min-w-[180px] flex-col gap-1 text-sm text-gray-600">
            <span className="text-[11px] font-semibold uppercase tracking-wide text-gray-500">
              Date filter
            </span>
            <CustomDatePicker
              value={selectedDate}
              min={periodMode === 'monthly' && viewMode === 'team' ? selectedMonth?.startIso : selectedFortnight?.startIso}
              max={periodMode === 'monthly' && viewMode === 'team' ? selectedMonth?.endIso : selectedFortnight?.endIso}
              onChange={(date) => setSelectedDate(date)}
            />
          </label>

          <button
            type="button"
            onClick={() => setSelectedDate('')}
            disabled={!selectedDate}
            className="rounded-lg border border-gray-200 px-3 py-2 text-xs font-semibold uppercase tracking-wide text-gray-600 hover:bg-gray-50 disabled:cursor-not-allowed disabled:opacity-40"
          >
            Clear date
          </button>

          <p className="w-full text-xs text-gray-500 sm:w-auto sm:flex-1 sm:text-right">
            {selectedDate
              ? `Showing activity for ${selectedDate}`
              : periodMode === 'monthly' && viewMode === 'team'
                ? `Showing full month ${selectedMonth?.startIso || ''} → ${selectedMonth?.endIso || ''}`
                : `Showing full fortnight ${selectedFortnight?.startIso || ''} → ${selectedFortnight?.endIso || ''}`}
          </p>
        </div>

        {loadError ? (
          <div className="rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-800">
            {loadError}
          </div>
        ) : null}

        {incentivesError ? (
          <div className="rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800">
            {incentivesError}
          </div>
        ) : null}

        {loadingMembers && isManager ? (
          <p className="text-sm text-gray-500">Loading designers…</p>
        ) : null}

        {loadingIncentives ? (
          <p className="text-sm text-gray-500">Loading live incentive data…</p>
        ) : null}

        {viewMode === 'team' && isManager ? (
          <>
            {canSetBranchTarget ? (
              <div className="flex max-w-md flex-col gap-1 rounded-xl border border-gray-200 bg-white p-4 text-sm text-gray-600 shadow-sm">
                <span className="text-[11px] font-semibold uppercase tracking-wide text-gray-500">
                  Branch target
                </span>
                <input
                  type="number"
                  min={0}
                  inputMode="numeric"
                  placeholder="Branch target"
                  value={branchTargetInput}
                  disabled={
                    branchTargetLoading ||
                    branchTargetSaving ||
                    selectedManagerId == null ||
                    selectedManagerId <= 0
                  }
                  onChange={(event) => setBranchTargetInput(event.target.value)}
                  className="rounded-lg border border-gray-200 px-3 py-2 text-sm text-gray-900 disabled:bg-gray-50"
                />
                <button
                  type="button"
                  onClick={() => void saveBranchTarget()}
                  disabled={
                    branchTargetLoading ||
                    branchTargetSaving ||
                    selectedManagerId == null ||
                    selectedManagerId <= 0
                  }
                  className="mt-2 w-fit rounded-lg border border-[#EF0101] px-3 py-1.5 text-xs font-semibold text-[#32261C] disabled:opacity-40"
                >
                  {branchTargetSaving ? 'Saving…' : 'Save target'}
                </button>
                {branchTargetError ? (
                  <p className="text-xs text-red-700">{branchTargetError}</p>
                ) : selectedManagerId == null || selectedManagerId <= 0 ? (
                  <p className="text-xs text-gray-500">
                    Select a design manager team (not All Branches) to set the branch target.
                  </p>
                ) : null}
              </div>
            ) : null}
            {isDesignManager && teamSummary ? (
              <DesignManagerTargetSummary
                totalTarget={teamSummary.totalTarget}
                revenueAchieved={teamSummary.revenueAchieved}
                weightedLabel="Team weighted"
                note="Weighted is the total of this team's weighted revenue. The slab below is the design lead incentive on that total."
                showDesignLeadSlab
              />
            ) : null}
            {isTerritorialDesignManager && tdmTotals ? (
              <DesignManagerTargetSummary
                totalTarget={tdmTotals.totalTarget}
                revenueAchieved={tdmTotals.revenueAchieved}
                weightedLabel="Weighted"
                note="Weighted is the total of the design managers' team weighted amounts. The slab below is the TDM incentive on that combined total."
                showTdmSlab
                managers={tdmTotals.managers}
              />
            ) : null}
            {teamSummary ? (
              <TeamIncentivesPanel
                team={teamSummary}
                scopeLabel={scopeLabel}
                onOpenDesigner={openDesigner}
                selectedDate={selectedDate || null}
                isDesignManager={isDesignManager}
              />
            ) : !loadingIncentives ? (
              <p className="text-sm text-gray-500">No team incentive data available.</p>
            ) : null}
          </>
        ) : individualData ? (
          <IndividualIncentivesPanel
            data={individualData}
            selectedDate={selectedDate || null}
            openedFromMonthly={openedFromMonthly}
            canSetEligibility={canSetEligibility}
            cycleIndex={cycleIndex}
            apiBase={apiBase}
            sessionId={sessionId || ''}
            onReloadIncentives={reloadIndividualIncentives}
            subtitle={
              isDesignerOnly
                ? 'Your personal incentive dashboard (live leads)'
                : 'Individual designer incentive detail (live leads)'
            }
          />
        ) : !loadingIncentives ? (
          <p className="text-sm text-gray-500">No incentive data available for this fortnight.</p>
        ) : null}
      </div>
    </div>
  );
}
