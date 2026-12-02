'use client';

import { Fragment, useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type MouseEvent as ReactMouseEvent } from 'react';
import { useAuth } from '../auth/AuthContext';
import { buildAuthHeaders, getApiBase } from '../lib/apiBase';
import { BRANCH_LOCATIONS, resolveBranchCode } from '../constants/branches';
import CustomSelect from './ui/CustomSelect';
import MeetingSlotPickerModal from '../Leads/[id]/components/popups/MeetingSlotPickerModal';
import { MeetingWizSessionOverlay } from './MeetingWiz/MeetingWizSessionOverlay';
import type { LeadshipTypes } from './Types/Types';
import {
  canShowEndMeetingForBoardMeeting,
  canShowStartMeetingForBoardMeeting,
  getBoardStartMeetingBlockReason,
} from '../lib/leadMeetingSchedule';
import {
  formatHubTimeRange,
  HUB_MEETING_DURATION_MIN,
  HUB_MEETING_TIMELINE_END_MIN,
  HUB_MEETING_TIMELINE_START_MIN,
  hubMeetingDurationForStart,
  minutesToHubTime24,
} from '../../lib/hub-meeting-schedule';
import styles from './meetingManagement.module.css';
import { statusNoteFileProblem } from '../lib/statusNoteFiles';

/** Designer sees their own meetings. Design manager and TDM see the people under them. Admin sees everyone. */
export function canShowMeetingManagement(role: string | undefined | null): boolean {
  const value = (role || '').toLowerCase();
  return value === 'admin' || value === 'designer' || value === 'design_manager' || value === 'territorial_design_manager';
}

/** Pre 10% designer feedback — Design Manager / Super Admin / TDM only (detail popup). */
export function canSeeCrmFeedback(role: string | undefined | null): boolean {
  const value = String(role || '')
    .trim()
    .toLowerCase()
    .replace(/^(role_|crm_)/i, '');
  return (
    value === 'design_manager' ||
    value === 'manager' ||
    value === 'admin' ||
    value === 'super_admin' ||
    value === 'superadmin' ||
    value === 'territorial_design_manager' ||
    value === 'tdm'
  );
}

function formatFeedbackAt(value: string | null | undefined): string {
  const raw = String(value || '').trim();
  if (!raw) return '';
  const parsed = new Date(raw.includes('T') ? raw : raw.replace(' ', 'T'));
  if (Number.isNaN(parsed.getTime())) return raw;
  return parsed.toLocaleString('en-IN', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
    hour12: true,
  });
}

type ScheduledMeeting = {
  id?: number;
  leadId: number;
  projectId: string | null;
  projectName: string | null;
  projectStage: string | null;
  isOnHold: boolean;
  customerName: string;
  phone: string | null;
  salesName: string | null;
  quotationTotal: string | null;
  budget?: string | null;
  designerName: string;
  branchName?: string | null;
  meetingDate: string;
  meetingTime: string | null;
  meetingTimeLabel: string | null;
  meetingType: string | null;
  meetingMode: string | null;
  meetingStatus?: string | null;
  progress?: string | null;
  /** Backend display label, e.g. "Meeting Successful" for design + Pre 10%. */
  progressLabel?: string | null;
  source?: string | null;
  cancelReason?: string | null;
  cancelFiles?: { id: number; name: string; mimeType?: string | null }[] | null;
  reason?: string | null;
  endedAt?: string | null;
  startedAt?: string | null;
  quoteSent?: boolean;
  /** True when a quote code/snapshot exists even if amount parse failed. */
  hasQuote?: boolean;
  quoteFinalAmount?: string | null;
  rescheduleCount?: number | null;
  feedbackDesigner?: string | null;
  feedbackDesignerAt?: string | null;
  feedbackDesignerBy?: string | null;
  crmAppointmentId?: number | null;
  /** True when this CRM row is a Design Refinement Round (DRR) revisit. */
  crmDrrRevisit?: boolean | null;
  personalKey?: string | null;
  personalKind?: 'block' | 'full_day' | null;
  personalReason?: string | null;
  personalApproval?: 'active' | 'pending' | 'approved' | 'cancelled' | 'expired' | null;
  meetingEndTime?: string | null;
};

type MeetingMode = 'online' | 'offline';
type ClientMeetingType = 'pre_10' | 'dqc1_first_cut' | 'dqc2_material_selection' | 'design_signoff';
type TypeFilter = 'all' | ClientMeetingType;
type Venue = 'Showroom visit' | 'Virtual meeting' | 'Site visit';
type ViewStatus = 'scheduled' | 'rescheduled' | 'in_progress' | 'completed' | 'cancelled' | 'abandoned';
/** Filter-only: CRM DRR revisit scheduled / successful after Pre 10%. Does not change row status badges. */
type StatusKey =
  | 'scheduled'
  | 'scheduled_drr'
  | 'rescheduled'
  | 'in_progress'
  | 'completed'
  | 'completed_drr'
  | 'cancelled'
  | 'abandoned';
type DatePreset = 'all' | 'month' | '3m' | '6m' | '1y' | 'prev' | 'custom';
type PersonalKindFilter = 'all' | 'block' | 'full_day';

type ViewMeeting = {
  key: string;
  raw: ScheduledMeeting;
  id?: number;
  leadId: number;
  customer: string;
  phone: string | null;
  designer: string;
  sales: string;
  branchKey: string;
  branchLabel: string;
  venue: string;
  kind: string;
  typeKey: ClientMeetingType | null;
  mode: MeetingMode;
  start: string;
  day: string;
  minutes: number | null;
  status: ViewStatus;
  quote: number | null;
  /** Quote exists but amount could not be resolved — never show as "No quote". */
  quotePending: boolean;
  quoteSent: boolean;
  endedAt: string | null;
  personal: boolean;
  personalKind: 'block' | 'full_day' | null;
  personalReason: string;
  personalApproval: string | null;
  endMinutes: number | null;
  overlapsClient: boolean;
  insideLeave: boolean;
  rescheduleCount?: number;
};

const AVATARS = [
  { bg: '#F8E4E4', fg: '#9A3B3B' },
  { bg: '#E5F4EF', fg: '#138A6B' },
  { bg: '#F3E6DA', fg: '#8A5230' },
  { bg: '#E7EEF6', fg: '#3D5A80' },
  { bg: '#F8EFD6', fg: '#8A6A1F' },
  { bg: '#EEE7F6', fg: '#5C4A86' },
];

const STATUS_LABEL: Record<ViewStatus, string> = {
  scheduled: 'Scheduled',
  rescheduled: 'Meeting Rescheduled',
  in_progress: 'In progress',
  completed: 'Meeting Successful',
  cancelled: 'Cancelled',
  abandoned: 'Meeting never happened',
};

const STEP_LABELS = ['Scheduled', 'In progress', 'Meeting Successful'] as const;
const TYPE_FILTERS: { id: TypeFilter; label: string }[] = [
  { id: 'all', label: 'All' },
  { id: 'pre_10', label: 'Pre 10%' },
  { id: 'dqc1_first_cut', label: 'First cut' },
  { id: 'dqc2_material_selection', label: 'Material selection' },
  { id: 'design_signoff', label: 'Design sign off' },
];
const TYPE_LABEL: Record<ClientMeetingType, string> = {
  pre_10: 'Pre 10%',
  dqc1_first_cut: 'First cut',
  dqc2_material_selection: 'Material selection',
  design_signoff: 'Design sign off',
};
const GRID_START_HOUR = HUB_MEETING_TIMELINE_START_MIN / 60;
const GRID_LAST_HOUR = Math.floor((HUB_MEETING_TIMELINE_END_MIN - HUB_MEETING_DURATION_MIN) / 60);
const HOURS = Array.from({ length: GRID_LAST_HOUR - GRID_START_HOUR + 1 }, (_, index) => GRID_START_HOUR + index);
const WEEKDAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
const PAGE_SIZE = 10;
const QUOTE_DELAY_MS = 4 * 60 * 60 * 1000;

const DATE_PRESETS: { id: DatePreset; label: string }[] = [
  { id: 'month', label: 'This month' },
  { id: 'all', label: 'All time' },
  { id: '3m', label: 'Last 3 months' },
  { id: '6m', label: 'Last 6 months' },
  { id: '1y', label: 'Last 1 year' },
  { id: 'prev', label: 'Previous month' },
  { id: 'custom', label: 'Custom range' },
];

function kolkataTodayIso(): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Kolkata',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date());
}

function kolkataMinutes(now = new Date()): number {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: 'Asia/Kolkata',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(now);
  const pick = (type: string) => Number(parts.find((part) => part.type === type)?.value || 0);
  let hour = pick('hour');
  if (hour === 24) hour = 0;
  return hour * 60 + pick('minute');
}

function addDaysIso(isoDay: string, days: number): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(isoDay);
  if (!match) return isoDay;
  const date = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]) + days));
  return date.toISOString().slice(0, 10);
}

function addMonthsIso(isoDay: string, months: number): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(isoDay);
  if (!match) return isoDay;
  const target = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1 + months, 1));
  const last = new Date(Date.UTC(target.getUTCFullYear(), target.getUTCMonth() + 1, 0)).getUTCDate();
  const day = Math.min(Number(match[3]), last);
  return new Date(Date.UTC(target.getUTCFullYear(), target.getUTCMonth(), day)).toISOString().slice(0, 10);
}

function startOfWeek(isoDay: string): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(isoDay);
  if (!match) return isoDay;
  const date = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])));
  const weekday = date.getUTCDay();
  const diff = weekday === 0 ? -6 : 1 - weekday;
  return addDaysIso(isoDay, diff);
}

function previousMonthBounds(today: string): { from: string; to: string } {
  const to = addDaysIso(`${today.slice(0, 7)}-01`, -1);
  return { from: `${to.slice(0, 7)}-01`, to };
}

function monthBounds(monthKey: string): { from: string; to: string } | null {
  const match = /^(\d{4})-(\d{2})$/.exec(monthKey);
  if (!match) return null;
  const month = Number(match[2]);
  if (month < 1 || month > 12) return null;
  const last = new Date(Date.UTC(Number(match[1]), month, 0)).getUTCDate();
  return {
    from: `${match[1]}-${match[2]}-01`,
    to: `${match[1]}-${match[2]}-${String(last).padStart(2, '0')}`,
  };
}

function dateBounds(
  preset: DatePreset,
  from: string,
  to: string,
  today: string,
  monthKey: string,
): { from: string; to: string } | null {
  // Always return concrete from/to so the API fetches that window (not the default 60-day board).
  if (preset === 'all') {
    return { from: addMonthsIso(today, -36), to: addDaysIso(today, 45) };
  }
  if (preset === 'month') return monthBounds(monthKey) || monthBounds(today.slice(0, 7));
  if (preset === '3m') return { from: addMonthsIso(today, -3), to: today };
  if (preset === '6m') return { from: addMonthsIso(today, -6), to: today };
  if (preset === '1y') return { from: addMonthsIso(today, -12), to: today };
  if (preset === 'prev') return previousMonthBounds(today);
  if (preset === 'custom' && from && to) return from <= to ? { from, to } : { from: to, to: from };
  return null;
}

function parseMinutes(label: string | null | undefined, time?: string | null | undefined): number | null {
  const raw = `${label || ''} ${time || ''}`.trim();
  if (!raw) return null;
  const ampm = raw.match(/(\d{1,2}):(\d{2})\s*([ap]m)/i);
  if (ampm) {
    let hour = Number(ampm[1]) % 12;
    if (ampm[3].toLowerCase() === 'pm') hour += 12;
    return hour * 60 + Number(ampm[2]);
  }
  const hm = raw.match(/(\d{1,2}):(\d{2})/);
  if (!hm) return null;
  const hour = Number(hm[1]);
  const minute = Number(hm[2]);
  if (hour > 23 || minute > 59) return null;
  return hour * 60 + minute;
}

/** Week rows follow the hub day: 10:00 AM through the last 90-minute start. */
function gridHour(minutes: number | null): number | null {
  if (minutes == null || minutes < HUB_MEETING_TIMELINE_START_MIN || minutes >= HUB_MEETING_TIMELINE_END_MIN) return null;
  const hour = Math.floor(minutes / 60);
  if (hour < GRID_START_HOUR || hour > GRID_LAST_HOUR) return null;
  return hour;
}

function slotRangeLabel(startMin: number): string {
  return formatHubTimeRange(startMin, startMin + hubMeetingDurationForStart(startMin));
}

function toStartIso(day: string, minutes: number | null): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(day);
  if (!match) return new Date(0).toISOString();
  const mins = minutes ?? 0;
  const utc = Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]), Math.floor(mins / 60), mins % 60);
  return new Date(utc - 5.5 * 60 * 60 * 1000).toISOString();
}

function formatClock(minutes: number | null): string {
  if (minutes == null) return 'Time not set';
  const hour24 = Math.floor(minutes / 60);
  const minute = minutes % 60;
  const suffix = hour24 >= 12 ? 'PM' : 'AM';
  let hour = hour24 % 12;
  if (hour === 0) hour = 12;
  return `${hour}:${String(minute).padStart(2, '0')} ${suffix}`;
}

function hourLabel(hour: number): string {
  const suffix = hour >= 12 ? 'PM' : 'AM';
  let h = hour % 12;
  if (h === 0) h = 12;
  return `${h} ${suffix}`;
}

function dayHeading(day: string, today: string): string {
  if (day === today) return 'Today';
  if (day === addDaysIso(today, 1)) return 'Tomorrow';
  if (day === addDaysIso(today, -1)) return 'Yesterday';
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(day);
  if (!match) return day;
  const date = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])));
  const weekday = new Intl.DateTimeFormat('en-GB', { weekday: 'short', timeZone: 'UTC' }).format(date);
  const month = new Intl.DateTimeFormat('en-GB', { month: 'short', timeZone: 'UTC' }).format(date);
  return `${weekday}, ${Number(match[3])} ${month}`;
}

function formatFullDate(day: string): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(day);
  if (!match) return day;
  const date = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])));
  return new Intl.DateTimeFormat('en-GB', {
    weekday: 'long',
    day: 'numeric',
    month: 'long',
    year: 'numeric',
    timeZone: 'UTC',
  }).format(date);
}

function prettyDay(iso: string): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso);
  if (!match) return iso;
  const date = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])));
  const month = new Intl.DateTimeFormat('en-GB', { month: 'short', timeZone: 'UTC' }).format(date);
  return `${Number(match[3])} ${month} ${match[1]}`;
}

function weekdayShort(day: string): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(day);
  if (!match) return '';
  const date = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])));
  return new Intl.DateTimeFormat('en-GB', { weekday: 'short', timeZone: 'UTC' }).format(date);
}

function monthAbbrev(day: string): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(day);
  if (!match) return '';
  const date = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])));
  return new Intl.DateTimeFormat('en-GB', { month: 'short', timeZone: 'UTC' }).format(date);
}

function monthTitle(cursor: string): string {
  const match = /^(\d{4})-(\d{2})/.exec(cursor);
  if (!match) return cursor;
  return new Intl.DateTimeFormat('en-GB', { month: 'long', year: 'numeric', timeZone: 'UTC' }).format(
    new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, 1)),
  );
}

function weekTitle(days: string[]): string {
  const a = /^(\d{4})-(\d{2})-(\d{2})/.exec(days[0] || '');
  const b = /^(\d{4})-(\d{2})-(\d{2})/.exec(days[6] || '');
  if (!a || !b) return '';
  const aDate = new Date(Date.UTC(Number(a[1]), Number(a[2]) - 1, Number(a[3])));
  const bDate = new Date(Date.UTC(Number(b[1]), Number(b[2]) - 1, Number(b[3])));
  const aMon = new Intl.DateTimeFormat('en-GB', { month: 'short', timeZone: 'UTC' }).format(aDate);
  const bMon = new Intl.DateTimeFormat('en-GB', { month: 'short', timeZone: 'UTC' }).format(bDate);
  if (a[1] === b[1] && aMon === bMon) return `${Number(a[3])} – ${Number(b[3])} ${bMon} ${b[1]}`;
  if (a[1] === b[1]) return `${Number(a[3])} ${aMon} – ${Number(b[3])} ${bMon} ${b[1]}`;
  return `${Number(a[3])} ${aMon} ${a[1]} – ${Number(b[3])} ${bMon} ${b[1]}`;
}

function formatInr(amount: number): string {
  return new Intl.NumberFormat('en-IN', {
    style: 'currency',
    currency: 'INR',
    maximumFractionDigits: 0,
  }).format(amount);
}

function meetingEndedMs(meeting: { endedAt: string | null; day: string; minutes: number | null }): number | null {
  if (meeting.endedAt) {
    const ended = Date.parse(meeting.endedAt);
    if (Number.isFinite(ended)) return ended;
  }
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(meeting.day);
  if (!match) return null;
  const mins = meeting.minutes ?? 0;
  const utc = Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]), Math.floor(mins / 60), mins % 60);
  return utc - 5.5 * 60 * 60 * 1000;
}

/** Successful meeting whose quote is still not shared to CRM 4 hours later. */
function isQuoteDelayed(meeting: ViewMeeting, nowMs: number): boolean {
  if (meeting.personal || meeting.status !== 'completed' || meeting.quoteSent) return false;
  const ended = meetingEndedMs(meeting);
  if (ended == null) return false;
  return nowMs - ended >= QUOTE_DELAY_MS;
}

function mapQuote(raw: string | null): number | null {
  if (!raw) return null;
  const numeric = Number(String(raw).replace(/,/g, '').replace(/[^\d.]/g, ''));
  if (!Number.isFinite(numeric) || numeric <= 0) return null;
  return numeric;
}

/** Same buckets the meetings are stored in: Pre 10%, First cut, Material selection, Design sign off. */
function clientMeetingType(meeting: ScheduledMeeting): ClientMeetingType | null {
  if ((meeting.source || '').toLowerCase() === 'personal') return null;
  if ((meeting.source || '').toLowerCase() === 'crm') return 'pre_10';
  const key = (meeting.meetingType || '').trim().toLowerCase().replace(/[_-]+/g, ' ').replace(/\s+/g, ' ');
  if (!key || key === 'design meeting') return null;
  if (key === 'pre 10' || key === 'pre10' || key === 'crm appointment') return 'pre_10';
  if (key.includes('first cut') || key.includes('firstcut') || /first.*cut/.test(key)) return 'dqc1_first_cut';
  if (key.includes('material')) return 'dqc2_material_selection';
  if (key.includes('signoff') || key.includes('sign off')) return 'design_signoff';
  return null;
}

function meetingKindLabel(meeting: ScheduledMeeting): string {
  if ((meeting.source || '').toLowerCase() === 'personal') {
    const leave = meeting.personalKind === 'full_day' || (meeting.meetingType || '').includes('full_day');
    if (!leave) return 'Personal';
    if (meeting.personalApproval === 'pending') return 'Leave pending';
    if (meeting.personalApproval === 'expired') return 'Leave expired';
    if (meeting.personalApproval === 'cancelled') return 'Leave cancelled';
    return 'Full-day leave';
  }
  // DRR stays labeled Pre 10% in the MEETING column (same as other CRM visits).
  // DRR is tracked only via crmDrrRevisit / filters — not this badge.
  const type = clientMeetingType(meeting);
  if (type) return TYPE_LABEL[type];
  const raw = (meeting.meetingType || '').trim().toLowerCase().replace(/[_-]+/g, ' ').replace(/\s+/g, ' ');
  // Legacy junk label — never surface "design meeting" on the board.
  if (!raw || raw === 'design meeting' || raw === 'designmeeting') return '—';
  return (meeting.meetingType || '').trim().replace(/[_-]+/g, ' ') || '—';
}

function mapChannel(meeting: ScheduledMeeting): { venue: Venue; mode: MeetingMode } {
  const blob = `${meeting.meetingMode || ''} ${meeting.meetingType || ''}`.toLowerCase();
  if (blob.includes('site')) return { venue: 'Site visit', mode: 'offline' };
  if (blob.includes('online') || blob.includes('virtual')) return { venue: 'Virtual meeting', mode: 'online' };
  return { venue: 'Showroom visit', mode: 'offline' };
}

function mapStatus(meeting: ScheduledMeeting): ViewStatus {
  const meetingStatus = (meeting.meetingStatus || '').toLowerCase();
  const progress = (meeting.progress || '').toLowerCase();
  const progressLabel = String(meeting.progressLabel || '').toLowerCase();
  // Cancelled: trust meetingStatus / label even when progress enum stays "scheduled".
  if (
    meetingStatus === 'cancelled' ||
    progress === 'cancelled' ||
    progressLabel.includes('cancel')
  ) {
    return 'cancelled';
  }
  if (progress === 'completed') return 'completed';
  if (progress === 'meeting_never_happened' || progress === 'meeting_abandoned') return 'abandoned';
  // Rescheduled is its own filter — not merged with abandoned / never happened.
  const rescheduleCount = Number(meeting.rescheduleCount || 0);
  const wasRescheduled = meetingStatus === 'rescheduled' || rescheduleCount > 0;
  if (progress === 'in_progress') return 'in_progress';
  if (wasRescheduled) return 'rescheduled';
  return 'scheduled';
}

function isDesignRefinementText(value?: string | null): boolean {
  const raw = (value || '').trim().toLowerCase();
  if (!raw) return false;
  return (
    raw.includes('design refinement') ||
    raw.includes('refinement round') ||
    /\bdrr\b/.test(raw)
  );
}

/** CRM Design Refinement Round visit only — not other post–Pre 10% design meetings. */
function isDrrCrmMeeting(meeting: ViewMeeting): boolean {
  if (meeting.personal) return false;
  if (meeting.raw.crmDrrRevisit === true) return true;
  return (
    isDesignRefinementText(meeting.raw.meetingType) ||
    isDesignRefinementText(meeting.raw.projectStage)
  );
}

/** DRR row with status Scheduled (DRR) — not in progress / rescheduled DRR. */
function isScheduledDrrStatusMeeting(meeting: ViewMeeting): boolean {
  return isDrrCrmMeeting(meeting) && meeting.status === 'scheduled';
}

/** Design / CRM row with status Meeting Scheduled — excludes DRR. */
function isPlainScheduledMeeting(meeting: ViewMeeting): boolean {
  return meeting.status === 'scheduled' && !isDrrCrmMeeting(meeting);
}

/** Successful DRR visit for the Meeting Successful (DRR) filter only. */
function isSuccessfulDrrMeeting(meeting: ViewMeeting): boolean {
  return isDrrCrmMeeting(meeting) && meeting.status === 'completed';
}

/** Open DRR visit that can take Meeting successful / Meeting never happened. */
function canShowDrrOutcomeActions(meeting: ViewMeeting | null): boolean {
  if (!meeting || !isDrrCrmMeeting(meeting)) return false;
  return (
    meeting.status === 'scheduled' ||
    meeting.status === 'in_progress' ||
    meeting.status === 'rescheduled'
  );
}

/** Maps a scheduled-meetings API row onto the page's view model. */
function toViewMeeting(meeting: ScheduledMeeting, index: number): ViewMeeting | null {
  const day = String(meeting.meetingDate || '').slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return null;
  const personal = (meeting.source || '').toLowerCase() === 'personal';
  const personalKind: 'block' | 'full_day' | null = personal
    ? meeting.personalKind === 'full_day' || (meeting.meetingType || '').includes('full_day')
      ? 'full_day'
      : 'block'
    : null;
  const minutes = parseMinutes(meeting.meetingTime, meeting.meetingTimeLabel);
  const endMinutes = parseMinutes(meeting.meetingEndTime, null);
  const channel = mapChannel(meeting);
  const designer = (meeting.designerName || '').trim();
  const sales = (meeting.salesName || '').trim();
  const branch = branchOf(meeting.branchName);
  const reason = (meeting.personalReason || '').trim();
  return {
    key: meeting.personalKey
      ? `personal-${meeting.personalKey}`
      : meeting.id != null
        ? `id-${meeting.id}`
        : `na-${meeting.leadId}-${day}-${meeting.meetingTime || ''}-${index}`,
    raw: meeting,
    id: personal ? undefined : meeting.id,
    leadId: meeting.leadId,
    customer: meeting.customerName || meeting.projectName || (personal ? 'Personal time' : 'Customer'),
    phone: personal ? null : meeting.phone,
    designer,
    sales,
    branchKey: branch.key,
    branchLabel: branch.label,
    venue: personal
      ? personalKind === 'full_day'
        ? reason || 'Full day'
        : meeting.meetingEndTime
          ? `Until ${meeting.meetingEndTime}`
          : 'Personal time'
      : channel.venue,
    kind: meetingKindLabel(meeting),
    typeKey: clientMeetingType(meeting),
    mode: channel.mode,
    start: toStartIso(day, minutes),
    day,
    minutes,
    status: mapStatus(meeting),
    quote: personal ? null : mapQuote(meeting.quoteFinalAmount || meeting.quotationTotal || null),
    quotePending:
      !personal &&
      mapQuote(meeting.quoteFinalAmount || meeting.quotationTotal || null) == null &&
      (meeting.hasQuote === true || meeting.quoteSent === true),
    quoteSent: !personal && meeting.quoteSent === true,
    endedAt: personal ? null : meeting.endedAt || null,
    personal,
    personalKind,
    personalReason: reason,
    personalApproval: meeting.personalApproval || null,
    endMinutes: endMinutes != null && minutes != null && endMinutes > minutes ? endMinutes : null,
    overlapsClient: false,
    insideLeave: false,
    rescheduleCount: Number(meeting.rescheduleCount || 0),
  };
}

function markOverlaps(rows: ViewMeeting[]): ViewMeeting[] {
  const clients = rows.filter((row) => !row.personal && row.status !== 'cancelled' && row.status !== 'abandoned');
  const leaveDays = new Set(
    rows
      .filter((row) => row.personal && row.personalKind === 'full_day' && row.status !== 'cancelled')
      .map((row) => `${row.designer.trim().toLowerCase()}|${row.day}`),
  );
  return rows.map((row) => {
    if (!row.personal || row.status === 'cancelled') return row;
    const designerKey = row.designer.trim().toLowerCase();
    const overlapsClient = clients.some((client) => {
      if (client.designer.trim().toLowerCase() !== designerKey || client.day !== row.day) return false;
      if (row.personalKind === 'full_day') return true;
      if (row.minutes == null || client.minutes == null) return false;
      const rowEnd = row.endMinutes ?? row.minutes + 30;
      return row.minutes < client.minutes + hubMeetingDurationForStart(client.minutes) && rowEnd > client.minutes;
    });
    const insideLeave = row.personalKind === 'block' && leaveDays.has(`${designerKey}|${row.day}`);
    if (!overlapsClient && !insideLeave) return row;
    return { ...row, overlapsClient, insideLeave };
  });
}

function approvalLabel(value: string | null): string {
  if (value === 'pending') return 'Pending approval';
  if (value === 'approved') return 'Approved';
  if (value === 'expired') return 'Expired';
  if (value === 'cancelled') return 'Cancelled';
  return 'Booked';
}

function personLabel(name: string): string {
  const text = name.trim();
  if (!text || text.toLowerCase() === 'unassigned') return '—';
  return text;
}

/** Collapse CRM spelling noise so "Somashekar_V" and "Somashekar V" filter as one person. */
function normalizePersonKey(name: string): string {
  return name
    .trim()
    .toLocaleLowerCase()
    .replace(/[_.]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function uniqueNames(values: string[]): string[] {
  const seen = new Map<string, string>();
  for (const value of values) {
    const text = value.replace(/[_]+/g, ' ').replace(/\s+/g, ' ').trim();
    if (!text || text.toLowerCase() === 'unassigned') continue;
    const key = normalizePersonKey(text);
    if (!key) continue;
    const current = seen.get(key);
    // Prefer the longer/cleaner display label when variants collide.
    if (!current || text.length > current.length || (!current.includes(' ') && text.includes(' '))) {
      seen.set(key, text);
    }
  }
  return Array.from(seen.values()).sort((a, b) => a.localeCompare(b, undefined, { sensitivity: 'base' }));
}

/**
 * Prefer the real Pre 10% visit when the same lead has duplicate rows for one day.
 * Completed must beat stuck In progress — otherwise an orphan "design meeting" row
 * hides the successful CRM meeting after End Meeting / wizard complete.
 */
const PRE10_STATUS_RANK: Record<ViewStatus, number> = {
  completed: 6,
  in_progress: 5,
  rescheduled: 4,
  scheduled: 4,
  abandoned: 2,
  cancelled: 1,
};

function isOrphanDesignMeetingLabel(meeting: ViewMeeting): boolean {
  // CRM Pre 10% is never junk — even if meetingType was mislabeled.
  if ((meeting.raw.source || '').toLowerCase() === 'crm') return false;
  if (meeting.typeKey === 'pre_10' || meeting.typeKey === 'dqc1_first_cut' || meeting.typeKey === 'dqc2_material_selection' || meeting.typeKey === 'design_signoff') {
    return false;
  }
  const type = (meeting.raw.meetingType || '').trim().toLowerCase().replace(/[_-]+/g, ' ').replace(/\s+/g, ' ');
  if (type === 'design meeting' || type === 'designmeeting') return true;
  // Untyped design_module rows with no real milestone also hide Successful Pre 10% visits.
  if ((meeting.raw.source || '').toLowerCase() === 'design_module' && !meeting.typeKey) return true;
  return false;
}

function isPre10Meeting(meeting: ViewMeeting): boolean {
  if (meeting.personal) return false;
  // Junk backfill rows — never treat as Pre 10% (that made "design meeting" reappear on Pre 10% leads).
  if (isOrphanDesignMeetingLabel(meeting)) return false;
  if (meeting.typeKey === 'pre_10') return true;
  if ((meeting.raw.source || '').toLowerCase() === 'crm') return true;
  return false;
}

function preferPre10Meeting(a: ViewMeeting, b: ViewMeeting): ViewMeeting {
  const aCrm = (a.raw.source || '').toLowerCase() === 'crm' || a.typeKey === 'pre_10' ? 1 : 0;
  const bCrm = (b.raw.source || '').toLowerCase() === 'crm' || b.typeKey === 'pre_10' ? 1 : 0;
  if (aCrm !== bCrm) return aCrm > bCrm ? a : b;
  const rankDiff = PRE10_STATUS_RANK[a.status] - PRE10_STATUS_RANK[b.status];
  if (rankDiff !== 0) return rankDiff > 0 ? a : b;
  // Prefer the visit that was actually started (real Successful) over a leftover date row.
  const aStarted = a.raw.startedAt ? 1 : 0;
  const bStarted = b.raw.startedAt ? 1 : 0;
  if (aStarted !== bStarted) return aStarted > bStarted ? a : b;
  if (a.day !== b.day) return a.day >= b.day ? a : b;
  const aTimed = a.minutes != null ? 1 : 0;
  const bTimed = b.minutes != null ? 1 : 0;
  if (aTimed !== bTimed) return aTimed > bTimed ? a : b;
  const aId = a.id ?? 0;
  const bId = b.id ?? 0;
  if (aId !== bId) return aId > bId ? a : b;
  return a.key >= b.key ? a : b;
}

/** CRM-style board card: one per lead+kind, latest on face, older attempts in history. */
type MeetingCard = {
  key: string;
  attemptKind: 'pre10' | 'drr' | 'single';
  latest: ViewMeeting;
  history: ViewMeeting[];
  attempts: ViewMeeting[];
};

function sortAttemptsNewestFirst(rows: ViewMeeting[]): ViewMeeting[] {
  return [...rows].sort((a, b) => {
    if (a.day !== b.day) return a.day < b.day ? 1 : -1;
    if (a.minutes == null && b.minutes == null) return (b.id ?? 0) - (a.id ?? 0);
    if (a.minutes == null) return 1;
    if (b.minutes == null) return -1;
    if (a.minutes !== b.minutes) return a.minutes < b.minutes ? 1 : -1;
    return (b.id ?? 0) - (a.id ?? 0);
  });
}

function toSingleMeetingCard(meeting: ViewMeeting): MeetingCard {
  return {
    key: `single|${meeting.key}`,
    attemptKind: 'single',
    latest: meeting,
    history: [],
    attempts: [meeting],
  };
}

/**
 * Same as CRM Meeting Management:
 * - Pre-10 / DRR → one grouped card per lead+kind (latest + expandable history)
 * - other meetings / personal → one card per row
 * Orphan "design meeting" junk is dropped.
 */
function buildMeetingCards(rows: ViewMeeting[]): MeetingCard[] {
  const withoutOrphans = rows.filter((meeting) => !isOrphanDesignMeetingLabel(meeting));
  const grouped = new Map<string, ViewMeeting[]>();
  const singles: MeetingCard[] = [];

  for (const meeting of withoutOrphans) {
    if (meeting.personal || meeting.leadId <= 0 || !isPre10Meeting(meeting)) {
      singles.push(toSingleMeetingCard(meeting));
      continue;
    }
    const attemptKind: 'pre10' | 'drr' = isDrrCrmMeeting(meeting) ? 'drr' : 'pre10';
    const groupKey = `${attemptKind}|${meeting.leadId}`;
    const list = grouped.get(groupKey);
    if (list) list.push(meeting);
    else grouped.set(groupKey, [meeting]);
  }

  const cards: MeetingCard[] = [...singles];
  for (const [groupKey, attempts] of grouped) {
    const latest = attempts.reduce((best, row) => preferPre10Meeting(best, row));
    const history = sortAttemptsNewestFirst(attempts.filter((row) => row.key !== latest.key));
    cards.push({
      key: groupKey,
      attemptKind: groupKey.startsWith('drr|') ? 'drr' : 'pre10',
      latest,
      history,
      attempts: [latest, ...history],
    });
  }
  return cards;
}

function orderMeetingCards(cards: MeetingCard[], today: string): MeetingCard[] {
  const upcoming = cards
    .filter((card) => card.latest.day >= today)
    .sort((a, b) => compareMeetings(a.latest, b.latest, 1));
  const past = cards
    .filter((card) => card.latest.day < today)
    .sort((a, b) => compareMeetings(a.latest, b.latest, -1));
  return [...upcoming, ...past];
}

function groupCardsByDay(cards: MeetingCard[]): { day: string; cards: MeetingCard[] }[] {
  const groups: { day: string; cards: MeetingCard[] }[] = [];
  for (const card of cards) {
    const day = card.latest.day;
    const last = groups[groups.length - 1];
    if (!last || last.day !== day) groups.push({ day, cards: [card] });
    else last.cards.push(card);
  }
  return groups;
}

type CardDaySlice = { day: string; cards: MeetingCard[]; continued: boolean };
type MeetingCardPage = { kind: 'today' | 'rest'; slices: CardDaySlice[] };

function chunkMeetingCards(cards: MeetingCard[], pageSize: number): MeetingCardPage[] {
  const pages: MeetingCardPage[] = [];
  for (let offset = 0; offset < cards.length; offset += pageSize) {
    const slice = cards.slice(offset, offset + pageSize);
    pages.push({
      kind: 'rest',
      slices: groupCardsByDay(slice).map((group, index) => ({
        day: group.day,
        cards: group.cards,
        continued: index === 0 && offset > 0 && cards[offset - 1]?.latest.day === group.day,
      })),
    });
  }
  return pages;
}

function buildMeetingCardPages(cards: MeetingCard[], today: string, pageSize: number): MeetingCardPage[] {
  const todayCards = cards.filter((card) => card.latest.day === today);
  if (todayCards.length > 0 && todayCards.length < pageSize) {
    return chunkMeetingCards(cards, pageSize);
  }
  const rest = cards.filter((card) => card.latest.day !== today);
  const pages: MeetingCardPage[] = [];
  if (todayCards.length > 0) {
    pages.push({
      kind: 'today',
      slices: groupCardsByDay(todayCards).map((group) => ({
        day: group.day,
        cards: group.cards,
        continued: false,
      })),
    });
  }
  pages.push(...chunkMeetingCards(rest, pageSize));
  return pages;
}

function attemptHistoryLabel(meeting: ViewMeeting): string {
  if (meeting.status === 'abandoned') return 'Meeting never happened';
  if (meeting.status === 'cancelled') return 'Cancelled';
  if (meeting.status === 'completed') {
    return isDrrCrmMeeting(meeting) ? 'Meeting Successful (DRR)' : 'Meeting Successful';
  }
  if (meeting.status === 'in_progress') {
    return isDrrCrmMeeting(meeting) ? 'In progress (DRR)' : 'In progress';
  }
  if (meeting.status === 'rescheduled') {
    const count = Math.max(1, meeting.rescheduleCount || 1);
    return isDrrCrmMeeting(meeting) ? `Meeting Rescheduled ${count} (DRR)` : `Meeting Rescheduled ${count}`;
  }
  return isDrrCrmMeeting(meeting) ? 'Scheduled (DRR)' : 'Meeting Scheduled';
}

function sameName(a: string, b: string): boolean {
  // Friday-accurate: exact person match after normalizing CRM spelling noise (_ vs space).
  const left = normalizePersonKey(a);
  const right = normalizePersonKey(b);
  return Boolean(left && right && left === right);
}

function branchOf(raw: string | null | undefined): { key: string; label: string } {
  const text = (raw || '').trim();
  const code = resolveBranchCode(text);
  if (code) {
    return { key: code, label: BRANCH_LOCATIONS[code].label };
  }
  const generic = !text || text.toLowerCase() === 'experience center' || text.toLowerCase() === 'experience centre';
  if (generic) return { key: '', label: '' };
  return { key: text.toLocaleUpperCase(), label: text };
}

function compareMeetings(a: ViewMeeting, b: ViewMeeting, dir: 1 | -1): number {
  if (a.day !== b.day) return a.day < b.day ? -dir : dir;
  if (a.minutes == null && b.minutes == null) return a.key < b.key ? -1 : 1;
  if (a.minutes == null) return 1;
  if (b.minutes == null) return -1;
  if (a.minutes !== b.minutes) return a.minutes < b.minutes ? -dir : dir;
  return a.key < b.key ? -1 : 1;
}

function orderMeetings(rows: ViewMeeting[], today: string): ViewMeeting[] {
  const upcoming = rows.filter((meeting) => meeting.day >= today).sort((a, b) => compareMeetings(a, b, 1));
  const past = rows.filter((meeting) => meeting.day < today).sort((a, b) => compareMeetings(a, b, -1));
  return [...upcoming, ...past];
}

function pageWindow(current: number, total: number): (number | 'gap')[] {
  if (total <= 7) return Array.from({ length: total }, (_, index) => index);
  const items: (number | 'gap')[] = [0];
  const start = Math.max(1, current - 1);
  const end = Math.min(total - 2, current + 1);
  if (start > 1) items.push('gap');
  for (let index = start; index <= end; index += 1) items.push(index);
  if (end < total - 2) items.push('gap');
  items.push(total - 1);
  return items;
}

function canManageMeeting(meeting: ScheduledMeeting): boolean {
  if (!meeting.id) return false;
  if ((meeting.meetingStatus || '').toLowerCase() === 'cancelled') return false;
  if ((meeting.progress || '').toLowerCase() === 'completed') return false;
  return true;
}

function ownSlotLabel(meeting: ScheduledMeeting): string {
  const label = String(meeting.meetingTimeLabel || meeting.meetingTime || '').trim();
  const clocks = label.match(/\d{1,2}:\d{2}/g) || [];
  if (clocks.length >= 2) return label;
  const mins = parseMinutes(meeting.meetingTime, meeting.meetingTimeLabel);
  if (mins == null) return 'Time not set';
  return slotRangeLabel(mins);
}

function slotHasPassed(meeting: ViewMeeting, today: string, nowMinutes: number): boolean {
  if (meeting.day < today) return true;
  if (meeting.day > today) return false;
  if (meeting.minutes == null) return false;
  return meeting.minutes <= nowMinutes;
}

function canAct(meeting: ViewMeeting, today: string, nowMinutes: number): boolean {
  if (meeting.personal) return false;
  if (slotHasPassed(meeting, today, nowMinutes)) return false;
  if (meeting.status !== 'scheduled' && meeting.status !== 'rescheduled' && meeting.status !== 'in_progress') {
    return false;
  }
  if ((meeting.raw.source || '').toLowerCase() === 'crm') return false;
  return canManageMeeting(meeting.raw);
}

function clockToMinutes(value: string | null | undefined): number | null {
  const match = String(value || '').trim().match(/(\d{1,2}):(\d{2})\s*([ap]m)?/i);
  if (!match) return null;
  let hour = Number(match[1]);
  const minute = Number(match[2]);
  const mer = (match[3] || '').toLowerCase();
  if (!Number.isFinite(hour) || !Number.isFinite(minute) || minute > 59 || hour > 23) return null;
  if (mer === 'pm' && hour < 12) hour += 12;
  if (mer === 'am' && hour === 12) hour = 0;
  return hour * 60 + minute;
}

function rescheduleProblem(date: string, time: string, currentDate: string, currentTime: string | null): string | null {
  if (!date || !time) return 'Choose the new date and time.';
  const mins = clockToMinutes(time);
  if (mins == null) return 'Choose a valid time.';
  const today = kolkataTodayIso();
  if (date < today || (date === today && mins <= kolkataMinutes())) {
    return 'Pick a date and time that is still ahead.';
  }
  const currentMins = clockToMinutes(currentTime);
  if (date === currentDate && currentMins != null && mins === currentMins) {
    return 'Pick a different date or time.';
  }
  return null;
}

function avatarFor(name: string) {
  let hash = 0;
  for (let i = 0; i < name.length; i += 1) hash = (hash + name.charCodeAt(i) * (i + 1)) % AVATARS.length;
  return AVATARS[hash];
}

function initial(name: string): string {
  const trimmed = name.trim();
  if (!trimmed) return '?';
  const ch = Array.from(trimmed)[0] || '?';
  return ch.toLocaleUpperCase();
}

function Avatar({ name }: { name: string }) {
  const tone = avatarFor(name);
  return (
    <span className={styles.avatar} style={{ background: tone.bg, color: tone.fg }} aria-hidden>
      {initial(name)}
    </span>
  );
}

function StatusPill({ status, meeting }: { status: ViewStatus; meeting?: ViewMeeting }) {
  const rawLabel = (meeting?.raw.progressLabel || '').trim();
  const rawMeetingStatus = (meeting?.raw.meetingStatus || '').toLowerCase();
  // Backend may keep progress=scheduled while meetingStatus/progressLabel say cancelled.
  const treatCancelled =
    status === 'cancelled' ||
    rawMeetingStatus === 'cancelled' ||
    rawLabel.toLowerCase().includes('cancel');
  let label = rawLabel || STATUS_LABEL[status];
  let pillStatus: string = treatCancelled ? 'cancelled' : status;
  // Prefer backend progressLabel for all client meetings (design Material selection + Pre 10%).
  if (meeting && !meeting.personal) {
    const openDrr =
      isDrrCrmMeeting(meeting) &&
      !treatCancelled &&
      status !== 'completed' &&
      status !== 'abandoned';
    if (openDrr) {
      if (status === 'in_progress') {
        label = (meeting.raw.progressLabel || '').trim() || 'In progress (DRR)';
        pillStatus = 'in_progress';
      } else if (status === 'rescheduled') {
        const count = Math.max(1, meeting.rescheduleCount || 1);
        label = `Meeting Rescheduled ${count} (DRR)`;
        pillStatus = 'rescheduled';
      } else {
        label = 'Scheduled (DRR)';
        pillStatus = status;
      }
    } else if (treatCancelled) {
      label = rawLabel || 'Meeting Cancelled';
      pillStatus = 'cancelled';
    } else if (status === 'completed') {
      label =
        isDrrCrmMeeting(meeting)
          ? 'Meeting Successful (DRR)'
          : rawLabel || 'Meeting Successful';
      pillStatus = 'completed';
    } else if (status === 'abandoned') {
      label = (meeting.raw.progressLabel || '').trim() || 'Meeting never happened';
      pillStatus = 'abandoned';
    } else if (status === 'in_progress') {
      // Current progress wins — don't label as rescheduled just because rescheduleCount > 0.
      label = (meeting.raw.progressLabel || '').trim() || 'In progress';
      pillStatus = 'in_progress';
    } else if (
      status === 'rescheduled' ||
      meeting.raw.meetingStatus === 'rescheduled' ||
      (meeting.rescheduleCount && meeting.rescheduleCount > 0)
    ) {
      const count = Math.max(1, meeting.rescheduleCount || 1);
      label = `Meeting Rescheduled ${count}`;
      pillStatus = 'rescheduled';
    } else if (status === 'scheduled') {
      label = (meeting.raw.progressLabel || '').trim() || 'Meeting Scheduled';
      pillStatus = 'scheduled';
    }
  }
  return (
    <span className={styles.pill} data-status={pillStatus}>
      {label}
    </span>
  );
}

function ModeTag({ mode }: { mode: MeetingMode }) {
  return (
    <span className={styles.modeTag} data-mode={mode}>
      {mode === 'online' ? 'Online' : 'Offline'}
    </span>
  );
}

function SearchIcon() {
  return (
    <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 20 20" fill="currentColor" width="16" height="16" aria-hidden>
      <path fillRule="evenodd" d="M9 3.5a5.5 5.5 0 1 0 3.48 9.74l3.14 3.14a.75.75 0 1 0 1.06-1.06l-3.14-3.14A5.5 5.5 0 0 0 9 3.5ZM5 9a4 4 0 1 1 8 0 4 4 0 0 1-8 0Z" clipRule="evenodd" />
    </svg>
  );
}

function RefreshIcon() {
  return (
    <svg className={styles.rot} xmlns="http://www.w3.org/2000/svg" viewBox="0 0 20 20" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden>
      <path d="M16.4 10a6.4 6.4 0 1 1-1.7-4.3" strokeLinecap="round" />
      <path d="M16.6 3.4V6.6h-3.2" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

function ChevronIcon() {
  return (
    <svg className={styles.chevron} xmlns="http://www.w3.org/2000/svg" viewBox="0 0 20 20" width="16" height="16" fill="currentColor" aria-hidden>
      <path fillRule="evenodd" d="M7.21 14.77a.75.75 0 0 1 .02-1.06L11.168 10 7.23 6.29a.75.75 0 1 1 1.04-1.08l4.5 4.25a.75.75 0 0 1 0 1.08l-4.5 4.25a.75.75 0 0 1-1.06-.02Z" clipRule="evenodd" />
    </svg>
  );
}

export default function MeetingManagementView() {
  const { sessionId, user } = useAuth();
  const apiBase = getApiBase();
  const showCrmFeedback = canSeeCrmFeedback(user?.role);
  const [meetings, setMeetings] = useState<ScheduledMeeting[]>([]);
  const [personalWarning, setPersonalWarning] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const [view, setView] = useState<'list' | 'calendar'>('list');
  const [viewDir, setViewDir] = useState<'next' | 'prev' | 'none'>('none');
  const [typeFilter, setTypeFilter] = useState<TypeFilter>('all');
  const [typeOpen, setTypeOpen] = useState(false);
  const [statusOpen, setStatusOpen] = useState(false);
  const [designerFilter, setDesignerFilter] = useState('');
  const [salesFilter, setSalesFilter] = useState('');
  const [branchFilter, setBranchFilter] = useState('');
  const [statusFilters, setStatusFilters] = useState<StatusKey[]>([]);
  const [personalKind, setPersonalKind] = useState<PersonalKindFilter>('all');
  const [quoteOnly, setQuoteOnly] = useState(false);
  const [quoteDelayedOnly, setQuoteDelayedOnly] = useState(false);
  const [datePreset, setDatePreset] = useState<DatePreset>('month');
  const [customFrom, setCustomFrom] = useState('');
  const [customTo, setCustomTo] = useState('');
  const [dateOpen, setDateOpen] = useState(false);
  const [filterOpen, setFilterOpen] = useState(false);
  const [draftPreset, setDraftPreset] = useState<DatePreset>('month');
  const [draftMonthKey, setDraftMonthKey] = useState('');
  const [draftFrom, setDraftFrom] = useState('');
  const [draftTo, setDraftTo] = useState('');
  const [dateError, setDateError] = useState<string | null>(null);
  const [page, setPage] = useState(0);
  const [liveExpanded, setLiveExpanded] = useState(false);
  const [selected, setSelected] = useState<ViewMeeting | null>(null);
  const [panelPhase, setPanelPhase] = useState<'in' | 'out' | null>(null);
  const [actionMeeting, setActionMeeting] = useState<ScheduledMeeting | null>(null);
  const [actionKind, setActionKind] = useState<'reschedule' | 'cancel' | null>(null);
  const [nextDate, setNextDate] = useState('');
  const [nextTime, setNextTime] = useState('');
  const [actionReason, setActionReason] = useState('');
  const [cancelFiles, setCancelFiles] = useState<File[]>([]);
  const [actionError, setActionError] = useState<string | null>(null);
  const [actionStep, setActionStep] = useState<'details' | 'form' | 'confirm'>('details');
  const [nextStartMin, setNextStartMin] = useState<number | null>(null);
  const [slotPickerOpen, setSlotPickerOpen] = useState(false);
  const [savingAction, setSavingAction] = useState(false);
  const [nowMinutes, setNowMinutes] = useState(kolkataMinutes);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const dateRef = useRef<HTMLDivElement>(null);
  const filterRef = useRef<HTMLDivElement>(null);
  const statusRef = useRef<HTMLDivElement>(null);
  const typeRef = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const followLiveMonth = useRef(true);
  const loadSeqRef = useRef(0);
  const loadAbortRef = useRef<AbortController | null>(null);
  const closeRef = useRef<HTMLButtonElement>(null);
  const [today, setToday] = useState(kolkataTodayIso);
  const todayMonth = today.slice(0, 7);
  const [viewMonth, setViewMonth] = useState(todayMonth);
  const [panelLead, setPanelLead] = useState<LeadshipTypes | null>(null);
  const [panelHistory, setPanelHistory] = useState<Array<{
    taskName?: string;
    timestamp?: string;
    meta?: Record<string, unknown> | null;
  }> | null>(null);
  const [panelLeadLoading, setPanelLeadLoading] = useState(false);
  const [startMeetingBusy, setStartMeetingBusy] = useState(false);
  const [endMeetingBusy, setEndMeetingBusy] = useState(false);
  const [drrOutcomeBusy, setDrrOutcomeBusy] = useState<'successful' | 'never_happened' | null>(null);
  const [pre10ActionError, setPre10ActionError] = useState<string | null>(null);
  const [meetingWizOpen, setMeetingWizOpen] = useState(false);
  const [meetingWizLead, setMeetingWizLead] = useState<LeadshipTypes | null>(null);
  /** UI-only abandon feedback — not persisted. */
  const [abandonedFeedbackByKey, setAbandonedFeedbackByKey] = useState<Record<string, string>>({});
  /** Pre-10% designer feedback draft (admin) — min 50 / max 4000. */
  const [designerFeedbackDraft, setDesignerFeedbackDraft] = useState('');
  const [designerFeedbackBusy, setDesignerFeedbackBusy] = useState(false);
  const [designerFeedbackError, setDesignerFeedbackError] = useState<string | null>(null);
  const [designerFeedbackOk, setDesignerFeedbackOk] = useState<string | null>(null);

  const loadMeetings = useCallback(async (opts?: { bustCache?: boolean }) => {
    if (!sessionId) return;
    loadAbortRef.current?.abort();
    const controller = new AbortController();
    loadAbortRef.current = controller;
    const seq = ++loadSeqRef.current;
    setLoading(true);
    setError(null);

    const range = dateBounds(datePreset, customFrom, customTo, kolkataTodayIso(), viewMonth);
    const bustCache = opts?.bustCache === true;

    const fetchBoard = async (timeoutMs: number) => {
      const timeoutId = window.setTimeout(() => controller.abort(), timeoutMs);
      try {
        const params = new URLSearchParams();
        if (range) {
          params.set('from', range.from);
          params.set('to', range.to);
        }
        if (bustCache) params.set('refresh', '1');
        const qs = params.toString();
        const res = await fetch(`${apiBase}/api/meetings/scheduled${qs ? `?${qs}` : ''}`, {
          headers: buildAuthHeaders(sessionId),
          credentials: 'include',
          signal: controller.signal,
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) {
          throw new Error(data?.message || 'Failed to load scheduled meetings');
        }
        return data;
      } finally {
        window.clearTimeout(timeoutId);
      }
    };

    try {
      let data: Record<string, unknown>;
      try {
        // Board API is hard-budgeted server-side. Keep client abort above that with headroom.
        data = await fetchBoard(25000);
      } catch (firstErr) {
        if (seq !== loadSeqRef.current) return;
        const aborted = firstErr instanceof DOMException && firstErr.name === 'AbortError';
        const networkFail =
          firstErr instanceof TypeError ||
          (firstErr instanceof Error && /failed to fetch|networkerror|load failed/i.test(firstErr.message));
        if (!aborted && !networkFail) throw firstErr;
        // One automatic retry — hosted/DB can be cold on the first hit after deploy.
        data = await fetchBoard(25000);
      }
      if (seq !== loadSeqRef.current) return;
      setMeetings(Array.isArray(data?.meetings) ? (data.meetings as ScheduledMeeting[]) : []);
      setPersonalWarning(
        typeof data?.personalWarning === 'string' && String(data.personalWarning).trim()
          ? String(data.personalWarning)
          : null,
      );
    } catch (err) {
      if (seq !== loadSeqRef.current) return;
      const aborted = err instanceof DOMException && err.name === 'AbortError';
      const networkFail =
        err instanceof TypeError ||
        (err instanceof Error && /failed to fetch|networkerror|load failed/i.test(err.message));
      // Ignore aborts from a newer loadMeetings call (date/filter change).
      if (aborted && seq !== loadSeqRef.current) return;
      setPersonalWarning(null);
      setError(
        aborted
          ? 'Meeting Management timed out. Retry — the board should load within a few seconds.'
          : networkFail
            ? 'Could not reach the server for Meeting Management. Check your connection and retry.'
            : err instanceof Error
              ? err.message
              : 'Failed to load scheduled meetings',
      );
      if (!aborted && !networkFail) setMeetings([]);
    } finally {
      if (seq === loadSeqRef.current) setLoading(false);
    }
  }, [apiBase, sessionId, datePreset, customFrom, customTo, viewMonth]);

  useEffect(() => {
    void loadMeetings();
  }, [loadMeetings]);

  useEffect(() => {
    if (!selected || selected.personal || selected.typeKey !== 'pre_10' || !sessionId) {
      setPanelLead(null);
      setPanelHistory(null);
      setPanelLeadLoading(false);
      setPre10ActionError(null);
      return;
    }
    let cancelled = false;
    const leadId = selected.leadId;
    setPanelLeadLoading(true);
    setPre10ActionError(null);
    const headers = buildAuthHeaders(sessionId);
    Promise.all([
      fetch(`${apiBase}/api/leads/${leadId}`, { headers, credentials: 'include' }).then(async (res) => {
        const data = await res.json().catch(() => null);
        if (!res.ok) throw new Error(data?.message || 'Could not load lead');
        return data as LeadshipTypes;
      }),
      fetch(`${apiBase}/api/leads/${leadId}/history`, { headers, credentials: 'include' }).then(async (res) => {
        const data = await res.json().catch(() => null);
        if (!res.ok) return [] as Array<{ taskName?: string; timestamp?: string; meta?: Record<string, unknown> | null }>;
        const events = Array.isArray(data)
          ? data
          : Array.isArray(data?.events)
            ? data.events
            : Array.isArray(data?.history)
              ? data.history
              : [];
        return events as Array<{ taskName?: string; timestamp?: string; meta?: Record<string, unknown> | null }>;
      }),
    ])
      .then(([lead, history]) => {
        if (cancelled) return;
        setPanelLead(lead);
        setPanelHistory(history);
      })
      .catch(() => {
        if (cancelled) return;
        setPanelLead(null);
        setPanelHistory(null);
      })
      .finally(() => {
        if (!cancelled) setPanelLeadLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [apiBase, selected?.key, selected?.leadId, selected?.personal, selected?.typeKey, sessionId]);

  const closeAction = () => {
    if (savingAction) return;
    setActionMeeting(null);
    setActionKind(null);
    setActionStep('details');
    setSlotPickerOpen(false);
    setActionReason('');
    setCancelFiles([]);
    setActionError(null);
  };

  const openAction = (kind: 'reschedule' | 'cancel', meeting: ScheduledMeeting) => {
    const mins = parseMinutes(meeting.meetingTime, meeting.meetingTimeLabel);
    setActionKind(kind);
    setActionMeeting(meeting);
    setActionStep('details');
    setNextDate(meeting.meetingDate || '');
    setNextStartMin(mins);
    setNextTime(mins == null ? '' : minutesToHubTime24(mins));
    setSlotPickerOpen(false);
    setActionReason('');
    setCancelFiles([]);
    setActionError(null);
  };

  const reviewAction = () => {
    if (!actionMeeting || !actionKind) return;
    const reason = actionReason.trim();
    if (!reason) {
      setActionError(actionKind === 'reschedule' ? 'A reschedule reason is required.' : 'A cancel reason is required.');
      return;
    }
    if (reason.length > 500) {
      setActionError('Reason must be 500 characters or less.');
      return;
    }
    if (actionKind === 'reschedule') {
      if (nextStartMin == null) {
        setActionError('Choose a time slot for this designer.');
        return;
      }
      const chosenTime = minutesToHubTime24(nextStartMin);
      setNextTime(chosenTime);
      const issue = rescheduleProblem(
        nextDate,
        chosenTime,
        actionMeeting.meetingDate,
        actionMeeting.meetingTimeLabel || actionMeeting.meetingTime,
      );
      setActionError(issue);
      if (issue) return;
    } else {
      const fileIssue = statusNoteFileProblem(cancelFiles);
      if (fileIssue) {
        setActionError(fileIssue);
        return;
      }
    }
    setActionError(null);
    setActionStep('confirm');
  };

  const submitAction = async () => {
    if (!sessionId || !actionMeeting?.id || !actionKind) return;
    setSavingAction(true);
    setActionError(null);
    try {
      const path = actionKind === 'reschedule' ? 'reschedule' : 'cancel';
      const cancelBody = new FormData();
      if (actionKind === 'cancel') {
        cancelBody.append('reason', actionReason.trim());
        cancelFiles.forEach((file) => cancelBody.append('files', file));
      }
      const res = await fetch(`${apiBase}/api/meetings/${actionMeeting.id}/${path}`, {
        method: 'POST',
        headers: actionKind === 'cancel'
          ? buildAuthHeaders(sessionId)
          : buildAuthHeaders(sessionId, { 'Content-Type': 'application/json' }),
        credentials: 'include',
        body: actionKind === 'cancel'
          ? cancelBody
          : JSON.stringify({ meetingDate: nextDate, meetingTime: nextTime, reason: actionReason }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data?.message || 'Could not update the meeting');
      setActionMeeting(null);
      setActionKind(null);
      await loadMeetings({ bustCache: true });
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Could not update the meeting');
    } finally {
      setSavingAction(false);
    }
  };

  const mapped = useMemo(
    () => markOverlaps(meetings.map(toViewMeeting).filter((meeting): meeting is ViewMeeting => meeting != null)),
    [meetings],
  );

  const meetingCards = useMemo(() => buildMeetingCards(mapped), [mapped]);

  useEffect(() => {
    setSelected((current) => {
      if (!current) return current;
      for (const card of meetingCards) {
        const found = card.attempts.find((meeting) => meeting.key === current.key);
        if (found) return found;
      }
      return mapped.find((meeting) => meeting.key === current.key) ?? null;
    });
  }, [meetingCards, mapped]);

  useEffect(() => {
    setDesignerFeedbackDraft((selected?.raw.feedbackDesigner || '').trim());
    setDesignerFeedbackError(null);
    setDesignerFeedbackOk(null);
  }, [selected?.key, selected?.raw.feedbackDesigner]);

  const submitDesignerFeedback = async (opts?: { silentOk?: boolean }): Promise<boolean> => {
    if (!sessionId || !selected?.id) return false;
    const text = designerFeedbackDraft.trim();
    if (!text) {
      setDesignerFeedbackError('Write a short note');
      setDesignerFeedbackOk(null);
      return false;
    }
    if (text.length > 50) {
      setDesignerFeedbackError('Keep feedback under 50 characters');
      setDesignerFeedbackOk(null);
      return false;
    }
    // Already saved — treat as success (e.g. DRR outcome auto-submit path).
    if ((selected.raw.feedbackDesigner || '').trim()) return true;
    setDesignerFeedbackBusy(true);
    setDesignerFeedbackError(null);
    setDesignerFeedbackOk(null);
    try {
      const res = await fetch(`${apiBase}/api/meetings/${selected.id}/feedback-designer`, {
        method: 'POST',
        headers: buildAuthHeaders(sessionId, { 'Content-Type': 'application/json' }),
        credentials: 'include',
        body: JSON.stringify({
          feedbackDesigner: text,
          feedbackBy: user?.name || undefined,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        if (res.status === 409 && data?.alreadySubmitted) {
          const existing = String(data?.feedbackDesigner || '').trim();
          setMeetings((prev) =>
            prev.map((meeting) =>
              meeting.id === selected.id
                ? {
                    ...meeting,
                    feedbackDesigner: existing || meeting.feedbackDesigner,
                    feedbackDesignerAt: data?.feedbackDesignerAt ?? meeting.feedbackDesignerAt,
                    feedbackDesignerBy: data?.feedbackDesignerBy ?? meeting.feedbackDesignerBy,
                  }
                : meeting,
            ),
          );
          setDesignerFeedbackError(null);
          setDesignerFeedbackOk(null);
          return true;
        }
        throw new Error(data?.message || 'Could not save feedback');
      }
      const saved = String(data?.feedbackDesigner || text).trim();
      setDesignerFeedbackDraft(saved);
      setMeetings((prev) =>
        prev.map((meeting) =>
          meeting.id === selected.id
            ? {
                ...meeting,
                feedbackDesigner: saved,
                feedbackDesignerAt: data?.feedbackDesignerAt ?? meeting.feedbackDesignerAt,
                feedbackDesignerBy: data?.feedbackDesignerBy ?? user?.name ?? meeting.feedbackDesignerBy,
                crmAppointmentId:
                  data?.crmAppointmentId != null ? Number(data.crmAppointmentId) : meeting.crmAppointmentId,
              }
            : meeting,
        ),
      );
      if (!opts?.silentOk) setDesignerFeedbackOk(null);
      return true;
    } catch (err) {
      setDesignerFeedbackError(err instanceof Error ? err.message : 'Could not save feedback');
      return false;
    } finally {
      setDesignerFeedbackBusy(false);
    }
  };

  const designers = useMemo(
    () => uniqueNames(meetingCards.map((card) => card.latest.designer)),
    [meetingCards],
  );
  const salesPeople = useMemo(
    () => uniqueNames(meetingCards.map((card) => card.latest.sales)),
    [meetingCards],
  );
  const designerOptions = useMemo(
    () => [{ value: '', label: 'All designers' }, ...designers.map((name) => ({ value: name, label: name }))],
    [designers],
  );
  const salesOptions = useMemo(
    () => [{ value: '', label: 'All sales' }, ...salesPeople.map((name) => ({ value: name, label: name }))],
    [salesPeople],
  );
  const branchOptions = useMemo(() => {
    const known = ['HBR', 'SJR', 'JPN'] as const;
    const extras = new Map<string, string>();
    for (const card of meetingCards) {
      const meeting = card.latest;
      if (!meeting.branchKey || (known as readonly string[]).includes(meeting.branchKey)) continue;
      extras.set(meeting.branchKey, meeting.branchLabel || meeting.branchKey);
    }
    return [
      { value: '', label: 'All branches' },
      ...known.map((code) => ({ value: code, label: BRANCH_LOCATIONS[code].label })),
      ...Array.from(extras, ([value, label]) => ({ value, label })).sort((a, b) => a.label.localeCompare(b.label, undefined, { sensitivity: 'base' })),
    ];
  }, [meetingCards]);
  const statusChoices: { id: StatusKey; label: string }[] = [
    { id: 'scheduled', label: 'Scheduled' },
    { id: 'scheduled_drr', label: 'Scheduled (DRR)' },
    { id: 'rescheduled', label: 'Meeting Rescheduled' },
    { id: 'in_progress', label: 'In progress' },
    { id: 'completed', label: 'Meeting Successful' },
    { id: 'completed_drr', label: 'Meeting Successful (DRR)' },
    { id: 'cancelled', label: 'Cancelled' },
    { id: 'abandoned', label: 'Meeting never happened' },
  ];
  const statusClosedLabel =
    statusFilters.length === 0
      ? 'All'
      : statusFilters.length === 1
        ? statusChoices.find((item) => item.id === statusFilters[0])?.label || 'Status'
        : `${statusFilters.length} selected`;
  const typeClosedLabel = TYPE_FILTERS.find((item) => item.id === typeFilter)?.label ?? 'All';

  useEffect(() => {
    const id = window.setInterval(() => {
      const next = kolkataTodayIso();
      setToday((current) => (current === next ? current : next));
      setNowMinutes(kolkataMinutes());
      setNowMs(Date.now());
    }, 30000);
    return () => window.clearInterval(id);
  }, []);

  useEffect(() => {
    if (!followLiveMonth.current) return;
    setViewMonth(todayMonth);
  }, [todayMonth]);

  const matchesClientFilters = useCallback((meeting: ViewMeeting, range: { from: string; to: string } | null) => {
    if (meeting.personal) return false;
    const q = query.trim().toLowerCase();
    if (typeFilter !== 'all' && meeting.typeKey !== typeFilter) return false;
    if (designerFilter && !sameName(meeting.designer, designerFilter)) return false;
    if (salesFilter && !sameName(meeting.sales, salesFilter)) return false;
    if (branchFilter) {
      const meetingBranch = meeting.branchKey || resolveBranchCode(meeting.branchLabel) || '';
      if (meetingBranch !== branchFilter) return false;
    }
    if (range && (meeting.day < range.from || meeting.day > range.to)) return false;
    if (!q) return true;
    const haystack = [meeting.customer, meeting.phone || '', meeting.designer, meeting.sales, meeting.branchLabel, meeting.branchKey, String(meeting.leadId)]
      .join(' ')
      .toLowerCase();
    return haystack.includes(q);
  }, [query, typeFilter, designerFilter, salesFilter, branchFilter]);

  const matchesPersonalFilters = useCallback((meeting: ViewMeeting, range: { from: string; to: string } | null) => {
    if (!meeting.personal) return false;
    if (designerFilter && !sameName(meeting.designer, designerFilter)) return false;
    if (range && (meeting.day < range.from || meeting.day > range.to)) return false;
    const q = query.trim().toLowerCase();
    if (!q) return true;
    const haystack = [meeting.customer, meeting.designer, meeting.personalReason, meeting.kind, meeting.branchLabel, 'personal', meeting.personalKind === 'full_day' ? 'leave' : 'block']
      .join(' ')
      .toLowerCase();
    return haystack.includes(q);
  }, [query, designerFilter]);

  const activeRange = useMemo(
    () => dateBounds(datePreset, customFrom, customTo, today, viewMonth),
    [datePreset, customFrom, customTo, today, viewMonth],
  );

  const baseFilteredCards = useMemo(
    () =>
      meetingCards.filter((card) => {
        if (card.latest.personal) return false;
        // Identity filters use the latest (visible) attempt.
        if (!matchesClientFilters(card.latest, null)) return false;
        // Date range: keep card if latest OR any attempt falls in range (Never Happen history).
        if (!activeRange) return true;
        return card.attempts.some(
          (meeting) => meeting.day >= activeRange.from && meeting.day <= activeRange.to,
        );
      }),
    [meetingCards, matchesClientFilters, activeRange],
  );

  const personalBase = useMemo(
    () =>
      orderMeetings(
        meetingCards
          .filter((card) => card.latest.personal)
          .map((card) => card.latest)
          .filter((meeting) => matchesPersonalFilters(meeting, activeRange)),
        today,
      ),
    [meetingCards, matchesPersonalFilters, activeRange, today],
  );

  const focusMonth = datePreset === 'month'
    ? viewMonth
    : activeRange
      ? activeRange.from.slice(0, 7)
      : todayMonth;

  const matchesStatus = useCallback((meeting: ViewMeeting) => {
    if (statusFilters.length === 0) return true;
    return statusFilters.some((want) => {
      if (want === 'scheduled_drr') return isScheduledDrrStatusMeeting(meeting);
      if (want === 'completed_drr') return isSuccessfulDrrMeeting(meeting);
      if (want === 'scheduled') return isPlainScheduledMeeting(meeting);
      if (want === 'completed') {
        return meeting.status === 'completed' && !isSuccessfulDrrMeeting(meeting);
      }
      if (want === 'rescheduled') {
        return meeting.status === 'rescheduled' && !isDrrCrmMeeting(meeting);
      }
      return meeting.status === want;
    });
  }, [statusFilters]);

  const filteredCards = useMemo(() => {
    let cards = baseFilteredCards.filter((card) => {
      // Status filter matches any attempt so Never Happen history still surfaces the card.
      if (statusFilters.length === 0) return true;
      return card.attempts.some((meeting) => matchesStatus(meeting));
    });
    if (quoteOnly) cards = cards.filter((card) => card.latest.quoteSent);
    if (quoteDelayedOnly) cards = cards.filter((card) => isQuoteDelayed(card.latest, nowMs));
    return orderMeetingCards(cards, today);
  }, [baseFilteredCards, matchesStatus, statusFilters.length, quoteOnly, quoteDelayedOnly, nowMs, today]);

  /** Flat latest rows for calendar / live chips (one pin per lead+kind). */
  const filtered = useMemo(() => filteredCards.map((card) => card.latest), [filteredCards]);

  const calendarMeetings = filtered;

  const personalListed = useMemo(() => {
    const rows = personalKind === 'all' ? personalBase : personalBase.filter((meeting) => meeting.personalKind === personalKind);
    return rows.filter(matchesStatus);
  }, [personalBase, personalKind, matchesStatus]);

  const stats = useMemo(() => {
    let scheduled = 0;
    let scheduledToday = 0;
    let successful = 0;
    let cancelled = 0;
    let quotes = 0;
    let quoteDelayed = 0;
    for (const card of baseFilteredCards) {
      const meeting = card.latest;
      if (meeting.status === 'scheduled' || meeting.status === 'rescheduled') {
        scheduled += 1;
        if (meeting.day === today) scheduledToday += 1;
      } else if (meeting.status === 'completed') successful += 1;
      else if (meeting.status === 'cancelled') cancelled += 1;
      if (meeting.quoteSent) quotes += 1;
      if (isQuoteDelayed(meeting, nowMs)) quoteDelayed += 1;
    }
    const pct = baseFilteredCards.length === 0 ? 0 : Math.round((cancelled / baseFilteredCards.length) * 100);
    return { scheduled, scheduledToday, successful, cancelled, pct, quotes, quoteDelayed };
  }, [baseFilteredCards, today, nowMs]);

  const inProgress = useMemo(
    () => filtered.filter((meeting) => meeting.status === 'in_progress').sort((a, b) => compareMeetings(a, b, 1)),
    [filtered],
  );

  useEffect(() => {
    setPage(0);
    if (listRef.current) listRef.current.scrollTop = 0;
  }, [query, typeFilter, designerFilter, salesFilter, branchFilter, statusFilters, quoteOnly, quoteDelayedOnly, personalKind, datePreset, customFrom, customTo, viewMonth]);

  useEffect(() => {
    if (!dateOpen && !filterOpen && !statusOpen && !typeOpen) return;
    const onDismiss = (event: MouseEvent) => {
      const target = event.target as HTMLElement;
      if (target.closest('.custom-select-dropdown')) return;
      if (dateOpen && dateRef.current && !dateRef.current.contains(target)) setDateOpen(false);
      if (filterOpen && filterRef.current && !filterRef.current.contains(target)) setFilterOpen(false);
      if (statusOpen && statusRef.current && !statusRef.current.contains(target)) setStatusOpen(false);
      if (typeOpen && typeRef.current && !typeRef.current.contains(target)) setTypeOpen(false);
    };
    document.addEventListener('click', onDismiss);
    return () => document.removeEventListener('click', onDismiss);
  }, [dateOpen, filterOpen, statusOpen, typeOpen]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      if (actionMeeting) {
        if (savingAction) return;
        if (actionStep === 'confirm') {
          setActionStep('form');
          return;
        }
        closeAction();
        return;
      }
      if (filterOpen) {
        setFilterOpen(false);
        return;
      }
      if (dateOpen) {
        setDateOpen(false);
        return;
      }
      if (statusOpen) {
        setStatusOpen(false);
        return;
      }
      if (typeOpen) {
        setTypeOpen(false);
        return;
      }
      if (selected && panelPhase !== 'out') closePanel();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [actionMeeting, actionStep, dateOpen, filterOpen, statusOpen, typeOpen, selected, panelPhase, savingAction]);

  useEffect(() => {
    if (!selected) return;
    closeRef.current?.focus();
  }, [selected?.key]);

  const dateIsDefault = datePreset === 'month' && viewMonth === todayMonth;
  const filtersActive =
    query.trim() !== '' ||
    typeFilter !== 'all' ||
    designerFilter !== '' ||
    salesFilter !== '' ||
    branchFilter !== '' ||
    statusFilters.length > 0 ||
    personalKind !== 'all' ||
    quoteOnly ||
    quoteDelayedOnly ||
    !dateIsDefault;

  const showCurrentMonth = () => {
    followLiveMonth.current = true;
    setViewMonth(todayMonth);
    setDatePreset('month');
    setCustomFrom('');
    setCustomTo('');
    setDraftPreset('month');
    setDraftMonthKey(todayMonth);
    setDraftFrom('');
    setDraftTo('');
    setDateError(null);
    setDateOpen(false);
  };

  const showMonth = (isoDay: string) => {
    if (datePreset !== 'month') return;
    const key = isoDay.slice(0, 7);
    if (!monthBounds(key)) return;
    followLiveMonth.current = key === todayMonth;
    setViewMonth(key);
    setDatePreset('month');
    setCustomFrom('');
    setCustomTo('');
    setDraftPreset('month');
    setDraftMonthKey(key);
    setDraftFrom('');
    setDraftTo('');
    setDateError(null);
  };

  const clearAll = () => {
    setQuery('');
    setTypeFilter('all');
    setDesignerFilter('');
    setSalesFilter('');
    setBranchFilter('');
    setStatusFilters([]);
    setPersonalKind('all');
    setQuoteOnly(false);
    setQuoteDelayedOnly(false);
    showCurrentMonth();
  };

  const switchView = (next: 'list' | 'calendar') => {
    if (next === view) return;
    setViewDir(next === 'calendar' ? 'next' : 'prev');
    setFilterOpen(false);
    setDateOpen(false);
    setView(next);
  };

  /** One status at a time — matches header dropdown; click again to clear. */
  const pickStatusFilter = (status: StatusKey) => {
    setStatusFilters((current) => (
      current.length === 1 && current[0] === status ? [] : [status]
    ));
  };

  const applyStatusFilter = (status: StatusKey | 'all') => {
    setStatusFilters(status === 'all' ? [] : [status]);
    setStatusOpen(false);
  };

  const applyTypeFilter = (next: TypeFilter) => {
    setTypeFilter(next);
    setTypeOpen(false);
  };

  const toggleQuotes = () => {
    setQuoteOnly((on) => !on);
    setQuoteDelayedOnly(false);
  };

  const toggleQuoteDelayed = () => {
    setQuoteDelayedOnly((on) => !on);
    setQuoteOnly(false);
  };

  const openDate = () => {
    setDraftPreset(datePreset);
    setDraftMonthKey(datePreset === 'month' ? viewMonth : '');
    setDraftFrom(customFrom);
    setDraftTo(customTo);
    setDateError(null);
    setDateOpen((open) => !open);
  };

  const applyDate = () => {
    if (draftPreset === 'custom') {
      if (!draftFrom || !draftTo) {
        setDateError('Choose a from and to date');
        return;
      }
      setCustomFrom(draftFrom <= draftTo ? draftFrom : draftTo);
      setCustomTo(draftFrom <= draftTo ? draftTo : draftFrom);
      followLiveMonth.current = false;
    } else if (draftPreset === 'month') {
      // Use the month chosen in the popover (draftMonthKey), not the previous viewMonth.
      const key = (draftMonthKey && monthBounds(draftMonthKey) ? draftMonthKey : null)
        || todayMonth;
      followLiveMonth.current = key === todayMonth;
      setViewMonth(key);
      setCustomFrom('');
      setCustomTo('');
    } else {
      followLiveMonth.current = false;
      setCustomFrom('');
      setCustomTo('');
    }
    setDatePreset(draftPreset);
    setDateError(null);
    setDateOpen(false);
  };

  const clearDate = () => {
    showCurrentMonth();
  };

  const rangeNote = (() => {
    if (datePreset === 'month') return monthTitle(viewMonth);
    if (datePreset === 'prev') return monthTitle(previousMonthBounds(today).from);
    if (datePreset === 'custom' && customFrom && customTo) return `${prettyDay(customFrom)} – ${prettyDay(customTo)}`;
    return DATE_PRESETS.find((preset) => preset.id === datePreset)?.label || 'This month';
  })();

  const openMeeting = (meeting: ViewMeeting) => {
    setSelected(meeting);
    setPanelPhase('in');
  };

  const closePanel = () => {
    if (!selected || panelPhase === 'out') return;
    setPanelPhase('out');
  };

  useEffect(() => {
    if (panelPhase !== 'out') return;
    const id = window.setTimeout(() => {
      setSelected(null);
      setPanelPhase(null);
    }, 260);
    return () => window.clearTimeout(id);
  }, [panelPhase]);

  const pages = useMemo(() => buildMeetingCardPages(filteredCards, today, PAGE_SIZE), [filteredCards, today]);
  const pageCount = pages.length;
  const safePage = pageCount === 0 ? 0 : Math.min(page, pageCount - 1);
  const currentPage = pages[safePage];
  const pageGroups = currentPage?.slices ?? [];
  const listTotal = filteredCards.length;
  const shownBefore = pages.slice(0, safePage).reduce((total, entry) => (
    total + entry.slices.reduce((count, slice) => count + slice.cards.length, 0)
  ), 0);
  const pageIsTodayOnly = !!currentPage
    && currentPage.slices.length > 0
    && currentPage.slices.every((slice) => slice.day === today);
  const shownOnPage = pageGroups.reduce((count, slice) => count + slice.cards.length, 0);
  const goToPage = (next: number) => {
    setPage(next);
    if (listRef.current) listRef.current.scrollTop = 0;
  };
  const liveChips = liveExpanded ? inProgress : inProgress.slice(0, 4);
  const liveHidden = Math.max(0, inProgress.length - 4);

  const selectedIsDrr = selected ? isDrrCrmMeeting(selected) : false;
  const showPre10Start =
    !!selected &&
    !selectedIsDrr &&
    !panelLeadLoading &&
    canShowStartMeetingForBoardMeeting(selected.raw, panelLead, panelHistory, today);
  const showPre10End =
    !!selected && !selectedIsDrr && canShowEndMeetingForBoardMeeting(selected.raw);
  /** Feedback composer unlocks at meeting start (e.g. 5 PM today) and stays until one-time submit. */
  const feedbackAlreadySubmitted = !!(selected?.raw.feedbackDesigner || '').trim();
  const feedbackMeetingReached = (() => {
    if (!selected || selected.typeKey !== 'pre_10') return false;
    if (selected.day < today) return true;
    if (selected.day > today) return false;
    const startMins = parseMinutes(selected.raw.meetingTime, selected.raw.meetingTimeLabel);
    if (startMins == null) return true;
    return nowMinutes >= startMins;
  })();
  // Never-happened already has its own feedback note — do not show Designer feedback too.
  const showDesignerFeedbackPanel =
    showCrmFeedback &&
    !!selected &&
    !selectedIsDrr &&
    selected.status !== 'abandoned' &&
    selected.typeKey === 'pre_10' &&
    !!selected.id &&
    (feedbackAlreadySubmitted || feedbackMeetingReached);
  const pre10StartBlock = selected
    ? getBoardStartMeetingBlockReason(selected.raw, panelLead, panelHistory, today, {
        loading: panelLeadLoading,
      })
    : null;

  const pre10StartBlockMessage = (() => {
    switch (pre10StartBlock) {
      case 'loading':
        return 'Checking Pre 10% dashboard rules for this visit…';
      case 'future':
        return 'Start meeting appears on the meeting day — same as the Pre 10% dashboard.';
      case 'past':
        return 'This Pre 10% slot has passed. Reschedule stays in CRM.';
      case 'not_today':
        return 'Start meeting is only for today’s Pre 10% visit.';
      case 'completed':
        return 'This Pre 10% meeting is already successful. Start returns after a newer schedule.';
      case 'abandoned':
        return 'This meeting never happened. Schedule a new Pre 10% visit to start again.';
      case 'cancelled':
        return 'This meeting is cancelled, so Start meeting stays hidden.';
      case 'phase_passed':
        return 'Lead is past Pre 10%, so Start meeting is locked — same as the Pre 10% dashboard.';
      case 'wiz_done':
        return 'Meeting wizard already completed for this schedule. Start returns after a newer reschedule.';
      case 'no_lead':
        return 'Could not load lead details to verify Start meeting rules.';
      case 'not_pre10':
        return null;
      default:
        return null;
    }
  })();

  const resolvePanelLead = async (): Promise<LeadshipTypes | null> => {
    if (panelLead) return panelLead;
    if (!selected?.leadId || !sessionId) return null;
    const res = await fetch(`${apiBase}/api/leads/${selected.leadId}`, {
      headers: buildAuthHeaders(sessionId),
      credentials: 'include',
    });
    const data = await res.json().catch(() => null);
    if (!res.ok || !data) return null;
    const lead = data as LeadshipTypes;
    setPanelLead(lead);
    return lead;
  };

  const openPre10StartMeeting = async () => {
    if (!selected || !sessionId || startMeetingBusy) return;
    setPre10ActionError(null);
    setStartMeetingBusy(true);
    try {
      const lead = await resolvePanelLead();
      if (!lead) {
        throw new Error('Lead details are needed to open the meeting.');
      }
      if (!canShowStartMeetingForBoardMeeting(selected.raw, lead, panelHistory, today)) {
        throw new Error('Start meeting is locked by the same Pre 10% dashboard rules.');
      }
      const meetingId = selected.id ?? selected.raw.id;
      if (meetingId != null) {
        const startRes = await fetch(`${apiBase}/api/meetings/${meetingId}/start`, {
          method: 'POST',
          headers: buildAuthHeaders(sessionId),
          credentials: 'include',
        });
        const startData = await startRes.json().catch(() => ({}));
        if (!startRes.ok) {
          throw new Error(startData?.message || 'Could not start this meeting.');
        }
      }
      // Same CRM kickoff the Pre 10% dashboard uses before opening the wizard.
      void fetch(`${apiBase}/api/leads/${selected.leadId}/crm-meeting/start`, {
        method: 'POST',
        headers: buildAuthHeaders(sessionId),
        credentials: 'include',
      }).catch(() => undefined);
      setMeetingWizLead(lead);
      setMeetingWizOpen(true);
      await loadMeetings({ bustCache: true });
      setSelected((prev) =>
        prev && prev.key === selected.key
          ? {
              ...prev,
              status: 'in_progress',
              raw: { ...prev.raw, progress: 'in_progress' },
            }
          : prev,
      );
    } catch (err) {
      setPre10ActionError(err instanceof Error ? err.message : 'Could not start meeting.');
    } finally {
      setStartMeetingBusy(false);
    }
  };

  const endPre10Meeting = async () => {
    if (!selected || !sessionId || endMeetingBusy) return;
    if (!canShowEndMeetingForBoardMeeting(selected.raw)) return;
    const meetingId = selected.id ?? selected.raw.id;
    if (meetingId == null) {
      setPre10ActionError('This meeting has no id to end.');
      return;
    }
    if (!window.confirm('End this Pre 10% meeting now? Mark it successful only when the visit is done.')) {
      return;
    }
    setPre10ActionError(null);
    setEndMeetingBusy(true);
    try {
      const res = await fetch(`${apiBase}/api/meetings/${meetingId}/end`, {
        method: 'POST',
        headers: buildAuthHeaders(sessionId),
        credentials: 'include',
      });
      const data = await res.json().catch(() => ({}));
      const endedLocally = data?.meeting != null || res.status === 200 || res.status === 502;
      if (endedLocally) {
        await loadMeetings({ bustCache: true });
        setSelected((prev) =>
          prev && prev.key === selected.key
            ? {
                ...prev,
                status: 'completed',
                raw: {
                  ...prev.raw,
                  progress: 'completed',
                  progressLabel: 'Meeting Successful',
                  crmAppointmentId:
                    data?.crmAppointmentId != null
                      ? Number(data.crmAppointmentId)
                      : prev.raw.crmAppointmentId,
                },
              }
            : prev,
        );
      }
      if (!res.ok && data?.meeting == null) {
        throw new Error(
          data?.message ||
            (data?.crmMilestoneUpdated === false
              ? 'Meeting ended here, but CRM milestone was not updated to Meeting Successful.'
              : 'Could not end this meeting.'),
        );
      }
      // CRM Meeting Management Progress requires appointment meeting-outcome.
      if (data?.crmAppointmentOutcomeSynced !== true) {
        setPre10ActionError(
          data?.message ||
            data?.crmSyncError ||
            'Meeting ended here, but CRM Progress was not updated (meeting-outcome). Check Hub appointment id.',
        );
      } else {
        setPre10ActionError(null);
      }
    } catch (err) {
      setPre10ActionError(err instanceof Error ? err.message : 'Could not end meeting.');
    } finally {
      setEndMeetingBusy(false);
    }
  };

  const submitDrrOutcome = async (outcome: 'successful' | 'never_happened') => {
    if (!selected || !sessionId || drrOutcomeBusy || designerFeedbackBusy) return;
    if (!canShowDrrOutcomeActions(selected)) return;
    const draft = designerFeedbackDraft.trim();
    const alreadyHasFeedback = !!(selected.raw.feedbackDesigner || '').trim();
    if (!alreadyHasFeedback && !draft) {
      setPre10ActionError('Enter designer feedback, then choose Meeting successful or Meeting never happened.');
      return;
    }
    if (!alreadyHasFeedback && draft.length > 50) {
      setPre10ActionError('Keep feedback under 50 characters.');
      return;
    }
    const meetingId = selected.id ?? selected.raw.id;
    if (meetingId == null) {
      setPre10ActionError('This meeting has no id to update.');
      return;
    }
    const confirmText =
      outcome === 'successful'
        ? 'Save feedback and mark this Design Refinement Round as Meeting successful?'
        : 'Save feedback and mark this Design Refinement Round as Meeting never happened?';
    if (!window.confirm(confirmText)) return;

    setPre10ActionError(null);
    setDrrOutcomeBusy(outcome);
    try {
      // Feedback auto-submits with the outcome — no separate Submit while buttons are available.
      if (!alreadyHasFeedback) {
        const feedbackOk = await submitDesignerFeedback({ silentOk: true });
        if (!feedbackOk) {
          setPre10ActionError('Could not save feedback — outcome was not applied.');
          return;
        }
      }

      const res = await fetch(`${apiBase}/api/meetings/${meetingId}/drr-outcome`, {
        method: 'POST',
        headers: {
          ...buildAuthHeaders(sessionId),
          'Content-Type': 'application/json',
        },
        credentials: 'include',
        body: JSON.stringify({ outcome }),
      });
      const data = await res.json().catch(() => ({}));
      const savedLocally = data?.meeting != null || data?.ok === true || res.ok;
      if (savedLocally) {
        await loadMeetings({ bustCache: true });
        setSelected((prev) =>
          prev && prev.key === selected.key
            ? {
                ...prev,
                status: outcome === 'successful' ? 'completed' : 'abandoned',
                raw: {
                  ...prev.raw,
                  feedbackDesigner: draft || prev.raw.feedbackDesigner,
                  progress: outcome === 'successful' ? 'completed' : 'meeting_never_happened',
                  progressLabel:
                    outcome === 'successful'
                      ? 'Meeting Successful (DRR)'
                      : 'Meeting never happened',
                },
              }
            : prev,
        );
        // Design saved — CRM miss is a warning, not a hard failure (hosted often hits this).
        if (data?.crmSynced === false) {
          setPre10ActionError(
            data?.message ||
              `Saved here, but CRM progress was not updated${data?.crmSyncError ? `: ${data.crmSyncError}` : '.'}`,
          );
        } else {
          setPre10ActionError(null);
        }
        return;
      }
      throw new Error(data?.message || 'Could not save DRR meeting outcome.');
    } catch (err) {
      setPre10ActionError(err instanceof Error ? err.message : 'Could not save DRR meeting outcome.');
    } finally {
      setDrrOutcomeBusy(null);
    }
  };

  const showDrrOutcome = selected ? canShowDrrOutcomeActions(selected) : false;
  /** DRR panel stays after outcome so feedback can still be viewed/submitted; outcome buttons hide. */
  const showDrrPanel =
    !!selected &&
    selectedIsDrr &&
    selected.status !== 'cancelled' &&
    (showDrrOutcome ||
      selected.status === 'completed' ||
      selected.status === 'abandoned');
  /** While outcome buttons exist: feedback submits with the choice. After options gone (e.g. 4h): show Submit. */
  const showDrrFeedbackSubmit = !showDrrOutcome && !feedbackAlreadySubmitted;
  const drrOutcomeUnlocked =
    feedbackAlreadySubmitted || designerFeedbackDraft.trim().length > 0;
  const drrOutcomeSettled =
    !!selected &&
    selectedIsDrr &&
    (selected.status === 'completed' || selected.status === 'abandoned');

  return (
    <div className={styles.root}>
      <header className={styles.pageHead}>
          <div className={styles.titleBlock}>
            <div className={styles.titleRow}>
              <h1 className={styles.title}>Meeting management</h1>
              <span className={styles.monthChip}>{rangeNote}</span>
          </div>
            <p className={styles.subtitle}>India time · design and CRM meetings</p>
          </div>
        <div className={styles.headActions}>
          <div className={styles.dateWrap} ref={statusRef}>
            <button
              type="button"
              className={styles.rangeBtn}
              data-on={statusFilters.length > 0}
              data-open={statusOpen}
              aria-expanded={statusOpen}
              aria-haspopup="listbox"
              onClick={() => {
                setStatusOpen((was) => {
                  const next = !was;
                  if (next) {
                    setTypeOpen(false);
                    setFilterOpen(false);
                    setDateOpen(false);
                  }
                  return next;
                });
              }}
            >
              {statusClosedLabel}
              <svg className={styles.rangeCaret} xmlns="http://www.w3.org/2000/svg" viewBox="0 0 20 20" width="14" height="14" fill="currentColor" aria-hidden>
                <path fillRule="evenodd" d="M5.22 7.22a.75.75 0 0 1 1.06 0L10 10.94l3.72-3.72a.75.75 0 1 1 1.06 1.06l-4.25 4.25a.75.75 0 0 1-1.06 0L5.22 8.28a.75.75 0 0 1 0-1.06Z" clipRule="evenodd" />
              </svg>
            </button>
            {statusOpen ? (
              <div
                className={`${styles.popover} ${styles.popoverEnd} ${styles.dateMenu} ${styles.choiceMenu}`}
                role="listbox"
                aria-label="Meeting status"
                onMouseDown={(event) => event.preventDefault()}
              >
                <button
                  type="button"
                  className={styles.popOption}
                  role="option"
                  aria-selected={statusFilters.length === 0}
                  data-on={statusFilters.length === 0}
                  onClick={() => applyStatusFilter('all')}
                >
                  <i className={styles.popMark} aria-hidden="true" />
                  All statuses
                </button>
                {statusChoices.map((status) => (
                  <button
                    key={status.id}
                    type="button"
                    className={styles.popOption}
                    role="option"
                    aria-selected={statusFilters.length === 1 && statusFilters[0] === status.id}
                    data-on={statusFilters.length === 1 && statusFilters[0] === status.id}
                    onClick={() => applyStatusFilter(status.id)}
                  >
                    <i className={styles.popMark} aria-hidden="true" />
                    {status.label}
                  </button>
                ))}
              </div>
            ) : null}
          </div>
          <div className={styles.dateWrap} ref={typeRef}>
            <button
              type="button"
              className={styles.rangeBtn}
              data-on={typeFilter !== 'all'}
              data-open={typeOpen}
              aria-expanded={typeOpen}
              aria-haspopup="listbox"
              onClick={() => {
                setTypeOpen((was) => {
                  const next = !was;
                  if (next) {
                    setStatusOpen(false);
                    setFilterOpen(false);
                    setDateOpen(false);
                  }
                  return next;
                });
              }}
            >
              {typeClosedLabel}
              <svg className={styles.rangeCaret} xmlns="http://www.w3.org/2000/svg" viewBox="0 0 20 20" width="14" height="14" fill="currentColor" aria-hidden>
                <path fillRule="evenodd" d="M5.22 7.22a.75.75 0 0 1 1.06 0L10 10.94l3.72-3.72a.75.75 0 1 1 1.06 1.06l-4.25 4.25a.75.75 0 0 1-1.06 0L5.22 8.28a.75.75 0 0 1 0-1.06Z" clipRule="evenodd" />
              </svg>
            </button>
            {typeOpen ? (
              <div
                className={`${styles.popover} ${styles.popoverEnd} ${styles.dateMenu} ${styles.choiceMenu}`}
                role="listbox"
                aria-label="Meeting type"
                onMouseDown={(event) => event.preventDefault()}
              >
                {TYPE_FILTERS.map((type) => (
                  <button
                    key={type.id}
                    type="button"
                    className={styles.popOption}
                    role="option"
                    aria-selected={typeFilter === type.id}
                    data-on={typeFilter === type.id}
                    onClick={() => applyTypeFilter(type.id)}
                  >
                    <i className={styles.popMark} aria-hidden="true" />
                    {type.label}
                  </button>
                ))}
              </div>
            ) : null}
          </div>
          <div className={styles.dateWrap} ref={filterRef}>
              <button
                type="button"
              className={styles.rangeBtn}
              data-on={designerFilter !== '' || salesFilter !== '' || branchFilter !== ''}
              data-open={filterOpen}
              aria-expanded={filterOpen}
              aria-haspopup="dialog"
              onClick={() => setFilterOpen((open) => !open)}
            >
              <svg className={styles.rangeIcon} xmlns="http://www.w3.org/2000/svg" viewBox="0 0 20 20" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="1.7" aria-hidden>
                <path d="M3 4.5h14l-5.2 6.1v4.2l-3.6 1.6V10.6L3 4.5Z" strokeLinejoin="round" />
              </svg>
              Filter
              <svg className={styles.rangeCaret} xmlns="http://www.w3.org/2000/svg" viewBox="0 0 20 20" width="14" height="14" fill="currentColor" aria-hidden>
                <path fillRule="evenodd" d="M5.22 7.22a.75.75 0 0 1 1.06 0L10 10.94l3.72-3.72a.75.75 0 1 1 1.06 1.06l-4.25 4.25a.75.75 0 0 1-1.06 0L5.22 8.28a.75.75 0 0 1 0-1.06Z" clipRule="evenodd" />
              </svg>
              </button>
            {filterOpen ? (
              <div className={`${styles.popover} ${styles.popoverEnd} ${styles.filterMenu}`} role="dialog" aria-label="Filter meetings">
                <div className={styles.filterFields}>
                  <label>
                    Designer
                    <CustomSelect value={designerFilter} onChange={setDesignerFilter} options={designerOptions} placeholder="All designers" buttonClassName={styles.filterSelect} />
                  </label>
                  <label>
                    Sales
                    <CustomSelect value={salesFilter} onChange={setSalesFilter} options={salesOptions} placeholder="All sales" buttonClassName={styles.filterSelect} />
                  </label>
                  <label>
                    Branch / EC
                    <CustomSelect value={branchFilter} onChange={setBranchFilter} options={branchOptions} placeholder="All branches" buttonClassName={styles.filterSelect} />
                  </label>
                </div>
              </div>
            ) : null}
          </div>
          <div className={styles.dateWrap} ref={dateRef}>
              <button
                type="button"
                className={styles.rangeBtn}
                data-on={!dateIsDefault}
                data-open={dateOpen}
                aria-expanded={dateOpen}
                aria-haspopup="dialog"
                onClick={openDate}
              >
                <svg className={styles.rangeIcon} xmlns="http://www.w3.org/2000/svg" viewBox="0 0 20 20" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="1.7" aria-hidden>
                  <rect x="3" y="4.5" width="14" height="12" rx="2" />
                  <path d="M3 8h14M7 3.2v2.6M13 3.2v2.6" strokeLinecap="round" />
                </svg>
                Date range
                <svg className={styles.rangeCaret} xmlns="http://www.w3.org/2000/svg" viewBox="0 0 20 20" width="14" height="14" fill="currentColor" aria-hidden>
                  <path fillRule="evenodd" d="M5.22 7.22a.75.75 0 0 1 1.06 0L10 10.94l3.72-3.72a.75.75 0 1 1 1.06 1.06l-4.25 4.25a.75.75 0 0 1-1.06 0L5.22 8.28a.75.75 0 0 1 0-1.06Z" clipRule="evenodd" />
                </svg>
              </button>
            {dateOpen ? (
              <div className={`${styles.popover} ${styles.popoverEnd} ${styles.dateMenu}`} role="dialog" aria-label="Date range">
                {DATE_PRESETS.map((preset) => (
            <button
                    key={preset.id}
              type="button"
                    className={styles.popOption}
                    data-on={preset.id === 'month' ? draftPreset === 'month' && draftMonthKey === todayMonth : draftPreset === preset.id}
                    onClick={() => {
                      setDraftPreset(preset.id);
                      if (preset.id === 'month') setDraftMonthKey(todayMonth);
                    }}
                  >
                    <i className={styles.popMark} aria-hidden="true" />
                    {preset.label}
            </button>
                ))}
                {draftPreset === 'custom' ? (
                  <div className={styles.popDates}>
                    <label>
                      From
                      <input type="date" value={draftFrom} onChange={(event) => setDraftFrom(event.target.value)} />
                    </label>
                    <label>
                      To
                      <input type="date" value={draftTo} onChange={(event) => setDraftTo(event.target.value)} />
                    </label>
          </div>
                ) : null}
                {dateError ? <p className={styles.popError}>{dateError}</p> : null}
                <div className={styles.menuActions}>
                  <button type="button" className={styles.menuClear} onClick={clearDate}>Clear</button>
                  <button type="button" className={styles.menuApply} onClick={applyDate}>Apply</button>
        </div>
              </div>
        ) : null}
          </div>
          <div className={styles.viewToggle} data-view={view} role="group" aria-label="Meeting view">
            <span className={styles.viewGlide} aria-hidden="true" />
            <button type="button" data-on={view === 'list'} onClick={() => switchView('list')}>
              List
            </button>
            <button type="button" data-on={view === 'calendar'} onClick={() => switchView('calendar')}>
                Calendar
              </button>
            </div>
        </div>
      </header>

      <section className={styles.stats} aria-label="Meeting totals">
        <button type="button" className={styles.stat} data-static="false" data-on={statusFilters.length === 1 && statusFilters[0] === 'scheduled'} aria-pressed={statusFilters.length === 1 && statusFilters[0] === 'scheduled'} onClick={() => pickStatusFilter('scheduled')}>
          <span className={styles.statLabel}>Scheduled</span>
          <span className={styles.statValue}>{loading ? '—' : stats.scheduled}</span>
          <span className={styles.statSub}>{loading ? '' : `${stats.scheduledToday} today`}</span>
        </button>
        <button type="button" className={styles.stat} data-static="false" data-on={statusFilters.length === 1 && statusFilters[0] === 'completed'} aria-pressed={statusFilters.length === 1 && statusFilters[0] === 'completed'} onClick={() => pickStatusFilter('completed')}>
          <span className={styles.statLabel}>Meeting Successful</span>
          <span className={styles.statValue}>{loading ? '—' : stats.successful}</span>
          <span className={styles.statSub}>{'\u00a0'}</span>
        </button>
        <button type="button" className={styles.stat} data-static="false" data-on={statusFilters.length === 1 && statusFilters[0] === 'cancelled'} aria-pressed={statusFilters.length === 1 && statusFilters[0] === 'cancelled'} onClick={() => pickStatusFilter('cancelled')}>
          <span className={styles.statLabel}>Cancelled</span>
          <span className={styles.statValue}>{loading ? '—' : stats.cancelled}</span>
          <span className={styles.statSub}>{loading ? '' : `${stats.pct}% of meetings`}</span>
        </button>
        <button type="button" className={styles.stat} data-static="false" data-on={quoteOnly} aria-pressed={quoteOnly} onClick={toggleQuotes}>
          <span className={styles.statLabel}>Quotes sent</span>
          <span className={styles.statValue}>{loading ? '—' : stats.quotes}</span>
          <span className={styles.statSub}>Shared to CRM</span>
        </button>
        <button type="button" className={styles.stat} data-static="false" data-on={quoteDelayedOnly} aria-pressed={quoteDelayedOnly} onClick={toggleQuoteDelayed}>
          <span className={styles.statLabel}>Quote delayed</span>
          <span className={styles.statValue}>{loading ? '—' : stats.quoteDelayed}</span>
          <span className={styles.statSub}>Still open after 4 hours</span>
        </button>
      </section>

      {inProgress.length > 0 ? (
        <div className={styles.live}>
          <span className={styles.liveLabel}>
            <span className={styles.pulse} aria-hidden />
            In progress
            </span>
          <div className={styles.liveChips}>
            {liveChips.map((meeting) => (
              <button key={meeting.key} type="button" className={styles.liveChip} data-personal={meeting.personal ? meeting.personalKind || 'block' : undefined} onClick={() => openMeeting(meeting)}>
                <span>{meeting.customer}</span>
                <span>{formatClock(meeting.minutes)}</span>
              </button>
            ))}
            {liveHidden > 0 ? (
                              <button
                                type="button"
                className={styles.liveChip}
                aria-expanded={liveExpanded}
                onClick={() => setLiveExpanded((open) => !open)}
                              >
                {liveExpanded ? 'Show less' : `+${liveHidden} more`}
                              </button>
            ) : null}
          </div>
        </div>
      ) : null}

      {error ? <div className={styles.err}>{error}</div> : null}

      <div key={view} className={styles.viewStage} data-dir={viewDir}>
      {view === 'list' ? (
      <>
      <section className={styles.card}>
        <div className={styles.tools}>
          <div className={styles.toolRow}>
            <label className={styles.search}>
              <span className={styles.sr}>Search meetings</span>
              <SearchIcon />
              <input
                type="search"
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                placeholder="Customer, lead ID, designer, sales"
              />
            </label>
                              <button
                                type="button"
              className={styles.iconBtn}
              data-loading={loading}
              aria-label="Refresh meetings"
              onClick={() => void loadMeetings({ bustCache: true })}
            >
              <RefreshIcon />
                              </button>
            <span
              className={styles.count}
              title={
                loading
                  ? 'Loading meetings'
                  : `${filteredCards.length.toLocaleString('en-IN')} cards of ${meetingCards.length.toLocaleString('en-IN')} loaded`
              }
            >
              {loading
                ? '…'
                : filteredCards.length === meetingCards.length
                  ? filteredCards.length.toLocaleString('en-IN')
                  : `${filteredCards.length.toLocaleString('en-IN')} / ${meetingCards.length.toLocaleString('en-IN')}`}
            </span>
            {filtersActive ? (
              <button type="button" className={styles.textBtn} onClick={clearAll}>Clear all</button>
                          ) : null}
                        </div>
        </div>

        {view === 'list' ? (
          loading && meetingCards.length === 0 ? (
            <div className={styles.empty}><p>Loading meetings…</p></div>
          ) : filteredCards.length === 0 ? (
            <div className={styles.empty}>
              <p>
                {meetingCards.length === 0
                  ? 'No meetings yet.'
                  : query.trim() || typeFilter !== 'all' || designerFilter || salesFilter || branchFilter || statusFilters.length > 0 || quoteOnly || quoteDelayedOnly || datePreset !== 'month'
                    ? 'No meetings match these filters.'
                    : 'No meetings in this month.'}
              </p>
              {filtersActive ? (
                <button type="button" className={styles.moreBtn} onClick={clearAll}>Clear all filters</button>
              ) : null}
            </div>
        ) : (
        <>
              <div className={styles.tableWrap} ref={listRef}>
                <table className={styles.table}>
                  <caption className={styles.sr}>Meetings</caption>
                  <thead>
                    <tr>
                      <th scope="col">Customer</th>
                      <th scope="col">Designer</th>
                      <th scope="col">Sales</th>
                      <th scope="col">Meeting</th>
                      <th scope="col">When</th>
                      <th scope="col">Status</th>
                      <th scope="col">Quote</th>
                      <th scope="col"><span className={styles.sr}>Open</span></th>
                    </tr>
            </thead>
            <tbody>
                    {pageGroups.map((group) => (
                      <GroupRows
                        key={`${group.day}-${group.continued ? 'more' : 'start'}`}
                        day={group.day}
                        today={today}
                        cards={group.cards}
                        continued={group.continued}
                        onOpen={openMeeting}
                      />
                    ))}
            </tbody>
          </table>
        </div>
              <nav className={styles.pager} aria-label="Meeting pages">
                  <span className={styles.pagerMeta}>
                    {pageIsTodayOnly ? (
                      <>Today · {shownOnPage.toLocaleString('en-IN')}</>
                    ) : (
                      <>{listTotal === 0 ? 0 : shownBefore + 1}–{shownBefore + shownOnPage} of {listTotal.toLocaleString('en-IN')}</>
                    )}
                    <span className={styles.pagerHint}>
                      {pageIsTodayOnly
                        ? 'Only today'
                        : currentPage?.slices.some((slice) => slice.day === today)
                          ? 'Today and upcoming'
                          : 'Other days'}
                    </span>
                  </span>
                  <div className={styles.pagerBtns}>
                    {pageCount > 1 ? (
                      <>
                        <button type="button" className={styles.pageBtn} aria-label="Previous page" disabled={safePage === 0} onClick={() => goToPage(safePage - 1)}>‹</button>
                        {pageWindow(safePage, pageCount).map((item, index) => (
                          item === 'gap' ? (
                            <span key={`gap-${index}`} className={styles.pageGap} aria-hidden="true">…</span>
                          ) : (
            <button
                              key={item}
              type="button"
                              className={styles.pageBtn}
                              data-on={item === safePage}
                              aria-label={pages[item]?.kind === 'today' ? 'Today' : `Page ${item + 1}`}
                              aria-current={item === safePage ? 'page' : undefined}
                              onClick={() => goToPage(item)}
                            >
                              {pages[item]?.kind === 'today' ? 'Today' : item + 1}
            </button>
                          )
                        ))}
                        <button type="button" className={styles.pageBtn} aria-label="Next page" disabled={safePage >= pageCount - 1} onClick={() => goToPage(safePage + 1)}>›</button>
                      </>
                    ) : null}
                  </div>
                </nav>
            </>
          )
        ) : null}
      </section>
      </>
      ) : null}

      {view === 'calendar' ? (
        <CalendarBoard
          meetings={calendarMeetings}
          personalMeetings={personalListed}
          personalKind={personalKind}
          onPersonalKind={setPersonalKind}
          personalWarning={personalWarning}
          today={today}
          focusMonth={focusMonth}
          onMonthChange={showMonth}
          onOpen={openMeeting}
        />
      ) : null}
      </div>

      {selected ? (
        <>
          <div className={styles.overlay} data-phase={panelPhase || 'in'} onClick={closePanel} />
          <aside className={styles.panel} data-phase={panelPhase || 'in'} role="dialog" aria-modal="true" aria-label="Meeting details">
            <div className={styles.panelHead}>
              <button ref={closeRef} type="button" className={styles.closeBtn} aria-label="Close meeting details" onClick={closePanel}>
                ×
            </button>
              <div className={styles.panelKicker}>{selected.personal ? (selected.personalKind === 'full_day' ? 'Full-day leave' : 'Personal appointment') : dayHeading(selected.day, today)}</div>
              <p className={styles.panelTime}>
                {selected.personal && selected.endMinutes != null
                  ? `${formatClock(selected.minutes)} – ${formatClock(selected.endMinutes)}`
                  : formatClock(selected.minutes)}
              </p>
              <p className={styles.panelDate}>{formatFullDate(selected.day)}</p>
          </div>
            <div className={styles.custCard} data-personal={selected.personal ? selected.personalKind || 'block' : undefined}>
              <Avatar name={selected.personal ? selected.designer : selected.customer} />
              <div className={styles.custBody}>
                <span className={styles.custName}>{selected.customer}</span>
                <span className={styles.sub}>
                  {selected.personal
                    ? `${personLabel(selected.designer)} · ${approvalLabel(selected.personalApproval)}`
                    : `Lead ${selected.leadId}`}
                </span>
                <div className={styles.tags}>
                  {selected.personal ? (
                    <span className={styles.modeTag} data-personal={selected.personalKind || 'block'}>
                      {selected.personalKind === 'full_day' ? 'Leave' : 'Personal'}
                    </span>
                  ) : (
                    <ModeTag mode={selected.mode} />
                  )}
                  <span className={styles.venue}>{selected.venue}</span>
                  <span className={styles.kind}>
                    {!selected.personal && isDrrCrmMeeting(selected) ? 'DRR' : selected.kind}
                  </span>
                  <StatusPill status={selected.status} meeting={selected} />
        </div>
              </div>
            </div>
            <div className={styles.panelBody}>
              {selected.personal && selected.personalApproval === 'pending' ? (
                <div className={styles.note}>
                  <p>Waiting for leave approval</p>
                  <p className={styles.noteSub}>This day stays blocked until the request is approved or rejected.</p>
                </div>
              ) : selected.status === 'cancelled' || selected.status === 'abandoned' ? (
                <div className={styles.note}>
                  <p>
                    {selected.personal && selected.personalApproval === 'expired'
                      ? 'This leave request expired'
                      : selected.personal && selected.status === 'cancelled'
                        ? 'This personal time was cancelled'
                        : selected.status === 'cancelled'
                          ? 'This meeting was cancelled'
                          : 'This meeting never happened'}
                  </p>
                  {selected.status === 'abandoned' ? (
                    <p className={styles.noteSub}>
                      The slot end plus 4 hours passed and this meeting was never started.
                    </p>
                  ) : null}
                  {(selected.raw.reason || selected.raw.cancelReason) ? (
                    <p className={styles.noteSub}>{selected.raw.reason || selected.raw.cancelReason}</p>
                          ) : null}
                  {selected.status === 'cancelled' && selected.raw.cancelFiles?.length ? (
                    <ul className={styles.attachList}>
                      {selected.raw.cancelFiles.map((file) => (
                        <li key={file.id}>
                          <a
                            href={`${apiBase}/api/leads/${selected.leadId}/uploads/${file.id}/download`}
                            target="_blank"
                            rel="noreferrer"
                          >
                            {file.name}
                          </a>
                        </li>
                      ))}
                    </ul>
                  ) : null}
                  {selected.status === 'abandoned' && selected.typeKey === 'pre_10' ? (
                    <div className={styles.abandonFeedback}>
                      <label className={styles.abandonFeedbackLabel} htmlFor={`abandon-feedback-${selected.key}`}>
                        Feedback
                        <span className={styles.abandonFeedbackOptional}>Optional</span>
                      </label>
                      <textarea
                        id={`abandon-feedback-${selected.key}`}
                        className={styles.abandonFeedbackInput}
                        rows={3}
                        placeholder="Why did this Pre 10% meeting never happen?"
                        value={abandonedFeedbackByKey[selected.key] ?? ''}
                        onChange={(e) => {
                          const value = e.target.value;
                          setAbandonedFeedbackByKey((prev) => ({ ...prev, [selected.key]: value }));
                        }}
                      />
                      <p className={styles.abandonFeedbackHint}>Not saved — for your notes only.</p>
                    </div>
                  ) : null}
                        </div>
              ) : (
                <ol className={styles.steps}>
                  {STEP_LABELS.map((label, index) => {
                    const active = selected.status === 'completed' ? 2 : selected.status === 'in_progress' ? 1 : 0;
                    return (
                      <li
                        key={label}
                        className={styles.step}
                        data-on={index <= active}
                        data-current={index === active}
                        data-next={index < active}
                      >
                        <span className={styles.dot} />
                        {label}
                      </li>
                    );
                  })}
                </ol>
              )}
              {selected.overlapsClient ? (
                <div className={styles.note} data-tone="overlap">
                  <p>Overlaps a client meeting for this designer</p>
                </div>
              ) : null}
              {selected.insideLeave ? (
                <div className={styles.note} data-tone="leave">
                  <p>This block sits inside a full-day leave</p>
                </div>
              ) : null}
              <div className={styles.metaGrid}>
                <div className={styles.metaItem}>
                  <span className={styles.metaLabel}>Designer</span>
                  <span className={styles.metaValue}>{personLabel(selected.designer)}</span>
      </div>
                {selected.personal ? (
                  <div className={styles.metaItem}>
                    <span className={styles.metaLabel}>Reason</span>
                    <span className={styles.metaValue}>{selected.personalReason || selected.customer}</span>
                  </div>
                ) : (
                  <div className={styles.metaItem}>
                    <span className={styles.metaLabel}>Sales</span>
                    <span className={styles.metaValue}>{personLabel(selected.sales)}</span>
                  </div>
                )}
                <div className={styles.metaItem}>
                  <span className={styles.metaLabel}>{selected.personal ? 'Type' : 'Meeting type'}</span>
                  <span className={styles.metaValue}>{selected.kind}</span>
        </div>
                <div className={styles.metaItem}>
                  <span className={styles.metaLabel}>{selected.personal ? 'Approval' : 'Lead ID'}</span>
                  <span className={styles.metaValue}>{selected.personal ? approvalLabel(selected.personalApproval) : selected.leadId}</span>
                </div>
                {!selected.personal ? (
                  <div className={styles.metaItem}>
                    <span className={styles.metaLabel}>Hub appointment</span>
                    <span className={styles.metaValue}>
                      {selected.raw.crmAppointmentId != null && Number(selected.raw.crmAppointmentId) > 0
                        ? String(selected.raw.crmAppointmentId)
                        : 'Not linked'}
                    </span>
                  </div>
                ) : null}
                {!selected.personal ? (
                  <div className={styles.metaItem}>
                    <span className={styles.metaLabel}>Kind</span>
                    <span className={styles.metaValue}>
                      {isDrrCrmMeeting(selected)
                        ? 'DRR'
                        : selected.typeKey === 'pre_10' || selected.raw.source === 'crm'
                          ? 'Pre 10%'
                          : selected.kind}
                    </span>
                  </div>
                ) : null}
                {!selected.personal && (selected.raw.reason || selected.raw.cancelReason) ? (
                  <div className={`${styles.metaItem} ${styles.metaItemWide}`}>
                    <span className={styles.metaLabel}>Reason</span>
                    <span className={styles.metaValue}>{selected.raw.reason || selected.raw.cancelReason}</span>
                  </div>
                ) : null}
              </div>
              {selected.personal ? null : (
              <div className={styles.leadQuote} data-empty={selected.quote == null && !selected.quotePending}>
                <span className={styles.metaLabel}>Lead quote</span>
                {selected.quote != null ? (
                  <span className={styles.leadAmount}>{formatInr(selected.quote)}</span>
                ) : selected.quotePending ? (
                  <span className={styles.leadAmount}>Quoted</span>
                ) : (
                  <span className={styles.metaValue}>No quote yet</span>
        )}
      </div>
              )}
              {showDesignerFeedbackPanel ? (
                <div className={styles.crmFeedback}>
                  <div className={styles.crmFeedbackTop}>
                    <span className={styles.crmFeedbackTitle}>Designer feedback</span>
                    <span className={styles.crmFeedbackBadge}>
                      {feedbackAlreadySubmitted ? 'One-time done' : 'One-time'}
                    </span>
                  </div>
                  {feedbackAlreadySubmitted ? (
                    <>
                      <p className={styles.crmFeedbackOnceNote}>Your one-time feedback is done</p>
                      <p className={styles.crmFeedbackBody}>{(selected.raw.feedbackDesigner || '').trim()}</p>
                      {(selected.raw.feedbackDesignerBy || selected.raw.feedbackDesignerAt) ? (
                        <p className={styles.crmFeedbackMeta}>
                          {[
                            (selected.raw.feedbackDesignerBy || '').trim(),
                            formatFeedbackAt(selected.raw.feedbackDesignerAt),
                          ]
                            .filter(Boolean)
                            .join(' · ')}
                        </p>
                      ) : null}
                    </>
                  ) : (
                    <label className={styles.crmFeedbackComposer} htmlFor={`designer-feedback-${selected.key}`}>
                      <span className={styles.crmFeedbackComposerLabel}>Note for designer</span>
                      <textarea
                        id={`designer-feedback-${selected.key}`}
                        className={styles.crmFeedbackTextarea}
                        rows={2}
                        maxLength={50}
                        placeholder="Short note (max 50)…"
                        value={designerFeedbackDraft}
                        disabled={designerFeedbackBusy}
                        onChange={(e) => {
                          setDesignerFeedbackDraft(e.target.value.slice(0, 50));
                          setDesignerFeedbackError(null);
                          setDesignerFeedbackOk(null);
                        }}
                      />
                      <div className={styles.crmFeedbackComposerFoot}>
                        <span
                          className={styles.crmFeedbackCount}
                          data-ready={designerFeedbackDraft.trim().length > 0 ? '1' : '0'}
                        >
                          {designerFeedbackDraft.trim().length}/50
                        </span>
                        <button
                          type="button"
                          className={styles.crmFeedbackSubmit}
                          disabled={
                            designerFeedbackBusy ||
                            !designerFeedbackDraft.trim() ||
                            designerFeedbackDraft.trim().length > 50
                          }
                          onClick={() => void submitDesignerFeedback()}
                        >
                          <span className={styles.crmFeedbackSubmitShine} aria-hidden="true" />
                          <span className={styles.crmFeedbackSubmitLabel}>
                            {designerFeedbackBusy ? '…' : 'Submit'}
                          </span>
                        </button>
                      </div>
                      {designerFeedbackError ? (
                        <p className={styles.crmFeedbackError}>{designerFeedbackError}</p>
                      ) : null}
                      {designerFeedbackOk ? (
                        <p className={styles.crmFeedbackSuccess}>{designerFeedbackOk}</p>
                      ) : null}
                    </label>
                  )}
                </div>
              ) : null}
            </div>
            {canAct(selected, today, nowMinutes) ? (
              <div className={styles.foot}>
                <button type="button" className={`${styles.actBtn} ${styles.actReschedule}`} onClick={() => openAction('reschedule', selected.raw)}>
                  Reschedule
                </button>
                <button type="button" className={`${styles.actBtn} ${styles.actCancel}`} onClick={() => openAction('cancel', selected.raw)}>
                  Cancel meeting
                </button>
              </div>
            ) : selected.personal ? (
              <div className={styles.foot}>
                <p className={styles.crmHint}>
                  Personal time is booked by the designer. Change or cancel it from Personal Appointments.
                </p>
              </div>
            ) : showDrrPanel ? (
              <div className={`${styles.foot} ${styles.pre10Foot}`}>
                <div
                  className={styles.pre10ActionCard}
                  data-state={drrOutcomeSettled ? 'locked' : 'live'}
                >
                  <div className={styles.pre10ActionShine} aria-hidden="true" />
                  <div className={styles.pre10ActionTop}>
                    <span className={styles.pre10Badge}>
                      <span className={styles.pre10BadgeDot} aria-hidden="true" />
                      Design Refinement Round
                    </span>
                    {selected.day === today ? (
                      <span className={styles.pre10TodayChip}>Today</span>
                    ) : null}
                  </div>
                  <div className={styles.pre10ActionBody}>
                    <p className={styles.pre10ActionTitle}>
                      {drrOutcomeSettled
                        ? selected.status === 'completed'
                          ? 'Meeting Successful (DRR)'
                          : 'Meeting never happened'
                        : 'How did this DRR visit go?'}
                    </p>
                    <p className={styles.pre10ActionSub}>
                      {drrOutcomeSettled
                        ? 'Outcome is set (cannot flip Successful ↔ Never Happened). Feedback stays available.'
                        : showDrrOutcome
                          ? 'Enter feedback, then choose Meeting successful or Meeting never happened — feedback saves with that choice.'
                          : 'Outcome options are no longer available. You can still submit designer feedback.'}
                    </p>
                  </div>
                  <div className={styles.crmFeedback} style={{ marginBottom: 12 }}>
                    <div className={styles.crmFeedbackTop}>
                      <span className={styles.crmFeedbackTitle}>Feedback</span>
                      <span className={styles.crmFeedbackBadge}>
                        {feedbackAlreadySubmitted
                          ? 'One-time done'
                          : showDrrOutcome
                            ? 'Required'
                            : 'Optional'}
                      </span>
                    </div>
                    {feedbackAlreadySubmitted ? (
                      <>
                        <p className={styles.crmFeedbackOnceNote}>Your one-time feedback is done</p>
                        <p className={styles.crmFeedbackBody}>{(selected.raw.feedbackDesigner || '').trim()}</p>
                      </>
                    ) : (
                      <label className={styles.crmFeedbackComposer} htmlFor={`drr-feedback-${selected.key}`}>
                        <span className={styles.crmFeedbackComposerLabel}>Designer feedback</span>
                        <textarea
                          id={`drr-feedback-${selected.key}`}
                          className={styles.crmFeedbackTextarea}
                          rows={2}
                          maxLength={50}
                          placeholder="Short note (max 50)…"
                          value={designerFeedbackDraft}
                          disabled={designerFeedbackBusy || drrOutcomeBusy != null}
                          onChange={(e) => {
                            setDesignerFeedbackDraft(e.target.value.slice(0, 50));
                            setDesignerFeedbackError(null);
                            setDesignerFeedbackOk(null);
                            setPre10ActionError(null);
                          }}
                        />
                        <div className={styles.crmFeedbackComposerFoot}>
                          <span
                            className={styles.crmFeedbackCount}
                            data-ready={designerFeedbackDraft.trim().length > 0 ? '1' : '0'}
                          >
                            {designerFeedbackDraft.trim().length}/50
                          </span>
                          {showDrrFeedbackSubmit ? (
                            <button
                              type="button"
                              className={styles.crmFeedbackSubmit}
                              disabled={
                                designerFeedbackBusy ||
                                !designerFeedbackDraft.trim() ||
                                designerFeedbackDraft.trim().length > 50
                              }
                              onClick={() => void submitDesignerFeedback()}
                            >
                              <span className={styles.crmFeedbackSubmitShine} aria-hidden="true" />
                              <span className={styles.crmFeedbackSubmitLabel}>
                                {designerFeedbackBusy ? '…' : 'Submit'}
                              </span>
                            </button>
                          ) : null}
                        </div>
                      </label>
                    )}
                    {designerFeedbackError ? (
                      <p className={styles.crmFeedbackError}>{designerFeedbackError}</p>
                    ) : null}
                    {designerFeedbackOk ? (
                      <p className={styles.crmFeedbackSuccess}>{designerFeedbackOk}</p>
                    ) : null}
                  </div>
                  {showDrrOutcome ? (
                    <>
                      <div className={`${styles.pre10ActionRow} ${styles.pre10ActionRowSplit}`}>
                        <button
                          type="button"
                          className={`${styles.actBtn} ${styles.actEnd}`}
                          disabled={
                            drrOutcomeBusy != null ||
                            designerFeedbackBusy ||
                            !drrOutcomeUnlocked
                          }
                          onClick={() => void submitDrrOutcome('successful')}
                        >
                          {drrOutcomeBusy === 'successful' ? 'Saving…' : 'Meeting successful'}
                        </button>
                        <button
                          type="button"
                          className={`${styles.actBtn} ${styles.actCancel}`}
                          disabled={
                            drrOutcomeBusy != null ||
                            designerFeedbackBusy ||
                            !drrOutcomeUnlocked
                          }
                          onClick={() => void submitDrrOutcome('never_happened')}
                        >
                          {drrOutcomeBusy === 'never_happened' ? 'Saving…' : 'Meeting never happened'}
                        </button>
                      </div>
                      {!drrOutcomeUnlocked ? (
                        <p className={styles.pre10ActionSub} style={{ marginTop: 8 }}>
                          Enter feedback above, then choose an outcome — feedback saves automatically.
                        </p>
                      ) : null}
                    </>
                  ) : null}
                  {pre10ActionError ? <p className={styles.pre10ActionError}>{pre10ActionError}</p> : null}
                </div>
              </div>
            ) : selected.typeKey === 'pre_10' && (selected.status === 'scheduled' || selected.status === 'rescheduled' || selected.status === 'in_progress' || selected.status === 'completed' || selected.status === 'abandoned') ? (
              <div className={`${styles.foot} ${styles.pre10Foot}`}>
                <div
                  className={styles.pre10ActionCard}
                  data-state={showPre10End ? 'live' : showPre10Start ? 'ready' : 'locked'}
                >
                  <div className={styles.pre10ActionShine} aria-hidden="true" />
                  <div className={styles.pre10ActionTop}>
                    <span className={styles.pre10Badge}>
                      <span className={styles.pre10BadgeDot} aria-hidden="true" />
                      {showPre10End ? 'In progress' : showPre10Start ? 'Ready now' : 'Pre 10%'}
                    </span>
                    {selected.day === today ? (
                      <span className={styles.pre10TodayChip}>Today</span>
                    ) : null}
                  </div>
                  <div className={styles.pre10ActionBody}>
                    <p className={styles.pre10ActionTitle}>
                      {showPre10End
                        ? 'Finish this visit when you’re done'
                        : showPre10Start
                          ? selected.status === 'in_progress'
                            ? 'Continue the meeting'
                            : 'Ready to begin?'
                          : 'Start meeting locked'}
                    </p>
                    <p className={styles.pre10ActionSub}>
                      {showPre10Start || showPre10End
                        ? showPre10End
                          ? 'Open the wizard to keep going, or end the meeting once the visit is complete.'
                          : 'Opens the Pre 10% meeting wizard for this lead — same rules as the dashboard.'
                        : pre10StartBlockMessage || 'Same Pre 10% dashboard rules apply here.'}
                    </p>
                  </div>
                  {(showPre10Start || showPre10End) ? (
                    <div
                      className={`${styles.pre10ActionRow}${showPre10Start && showPre10End ? ` ${styles.pre10ActionRowSplit}` : ''}`}
                    >
                      {showPre10Start ? (
                        <button
                          type="button"
                          className={`${styles.actBtn} ${styles.actStart}`}
                          disabled={startMeetingBusy || panelLeadLoading}
                          onClick={() => void openPre10StartMeeting()}
                        >
                          <svg className={styles.pre10BtnIcon} viewBox="0 0 20 20" width="16" height="16" aria-hidden="true">
                            <path fill="currentColor" d="M6.5 4.8c0-.7.8-1.1 1.4-.7l7.2 4.7c.6.4.6 1.2 0 1.5l-7.2 4.7c-.6.4-1.4 0-1.4-.7V4.8Z" />
                          </svg>
                          {startMeetingBusy
                            ? 'Opening…'
                            : selected.status === 'in_progress'
                              ? 'Continue meeting'
                              : 'Start meeting'}
                        </button>
                      ) : null}
                      {showPre10End ? (
                        <button
                          type="button"
                          className={`${styles.actBtn} ${styles.actEnd}`}
                          disabled={endMeetingBusy}
                          onClick={() => void endPre10Meeting()}
                        >
                          <svg className={styles.pre10BtnIcon} viewBox="0 0 20 20" width="16" height="16" aria-hidden="true">
                            <rect x="5" y="5" width="10" height="10" rx="2" fill="currentColor" />
                          </svg>
                          {endMeetingBusy ? 'Ending…' : 'End meeting'}
                        </button>
                      ) : null}
                    </div>
                  ) : null}
                  {pre10ActionError ? <p className={styles.pre10ActionError}>{pre10ActionError}</p> : null}
                </div>
              </div>
            ) : null}
          </aside>
        </>
      ) : null}

      <MeetingWizSessionOverlay
        open={meetingWizOpen}
        lead={meetingWizLead}
        onLeadUpdated={(updated) => {
          setMeetingWizLead(updated);
          setPanelLead(updated);
        }}
        onClose={() => {
          setMeetingWizOpen(false);
          if (meetingWizLead) setPanelLead(meetingWizLead);
          setMeetingWizLead(null);
          void loadMeetings({ bustCache: true });
          // Refresh history so “wizard completed” edge case matches the dashboard.
          if (selected?.leadId && sessionId && selected.typeKey === 'pre_10' && !selected.personal) {
            const leadId = selected.leadId;
            fetch(`${apiBase}/api/leads/${leadId}/history`, {
              headers: buildAuthHeaders(sessionId),
              credentials: 'include',
            })
              .then(async (res) => {
                const data = await res.json().catch(() => null);
                if (!res.ok) return;
                const events = Array.isArray(data)
                  ? data
                  : Array.isArray(data?.events)
                    ? data.events
                    : Array.isArray(data?.history)
                      ? data.history
                      : [];
                setPanelHistory(events);
              })
              .catch(() => undefined);
          }
        }}
      />

      {actionMeeting && actionKind ? (
        <div className={styles.modal} onClick={(event) => { if (event.target === event.currentTarget) closeAction(); }}>
          <div className={styles.modalCard} role="dialog" aria-modal="true" aria-labelledby="meeting-action-title" data-kind={actionKind}>
            <p className={styles.actionKicker}>
              {actionStep === 'details' ? 'Confirm current meeting' : actionStep === 'confirm' ? 'Confirm' : actionKind === 'reschedule' ? 'Reschedule' : 'Cancel meeting'}
            </p>
            <h2 id="meeting-action-title">{actionMeeting.customerName}</h2>
            <div className={styles.actionChips}>
              <span className={styles.kind}>{meetingKindLabel(actionMeeting)}</span>
              <span className={styles.venue}>{mapChannel(actionMeeting).venue}</span>
            </div>
            {actionStep === 'details' ? (
              <div className={styles.currentSlot}>
                <span>Current slot</span>
                <strong>{formatFullDate(actionMeeting.meetingDate)}</strong>
                <em>{ownSlotLabel(actionMeeting)}</em>
              </div>
            ) : null}
            {actionStep === 'form' && actionKind === 'reschedule' ? (
              <div className={styles.fields}>
                <div className={styles.currentSlot}>
                  <span>Current slot</span>
                  <strong>{formatFullDate(actionMeeting.meetingDate)}</strong>
                  <em>{ownSlotLabel(actionMeeting)}</em>
                </div>
                <label>
                  New date
                  <input type="date" value={nextDate} min={today} onChange={(event) => { setNextDate(event.target.value); setActionError(null); }} />
                </label>
                <div className={styles.slotField}>
                  <span>New slot</span>
                  <button
                    type="button"
                    className={styles.slotPick}
                    data-empty={nextStartMin == null ? 'true' : 'false'}
                    disabled={!nextDate || !actionMeeting.designerName}
                    onClick={() => setSlotPickerOpen(true)}
                  >
                    <span>
                      {nextStartMin == null
                        ? 'Choose this designer’s slot'
                        : slotRangeLabel(nextStartMin)}
                    </span>
                    <span className={styles.slotPickHint}>{nextStartMin == null ? 'Select' : 'Change'}</span>
                  </button>
                </div>
                <label className={styles.reasonField}>
                  Reason
                  <textarea
                    value={actionReason}
                    onChange={(event) => { setActionReason(event.target.value); setActionError(null); }}
                    rows={3}
                    maxLength={500}
                    placeholder="Why is this meeting being rescheduled?"
                  />
                </label>
              </div>
            ) : null}
            {actionStep === 'form' && actionKind === 'cancel' ? (
              <>
                <div className={styles.currentSlot}>
                  <span>Current slot</span>
                  <strong>{formatFullDate(actionMeeting.meetingDate)}</strong>
                  <em>{ownSlotLabel(actionMeeting)}</em>
                </div>
                <label className={styles.reasonField}>
                  Reason
                  <textarea
                    value={actionReason}
                    onChange={(event) => { setActionReason(event.target.value); setActionError(null); }}
                    rows={3}
                    maxLength={500}
                    placeholder="Why is this meeting cancelled?"
                  />
                </label>
                <label className={styles.filePick}>
                  Attach images or PDFs
                  <input
                    type="file"
                    accept="image/*,.pdf,application/pdf"
                    multiple
                    onChange={(event) => {
                      const picked = Array.from(event.target.files || []);
                      event.target.value = '';
                      if (!picked.length) return;
                      const next = [...cancelFiles, ...picked];
                      const problem = statusNoteFileProblem(next);
                      if (problem) {
                        setActionError(problem);
                        return;
                      }
                      setActionError(null);
                      setCancelFiles(next);
                    }}
                  />
                </label>
                {cancelFiles.length > 0 ? (
                  <ul className={styles.fileNames}>
                    {cancelFiles.map((file, index) => (
                      <li key={`${file.name}-${file.size}-${index}`}>
                        <span>{file.name}</span>
                        <button
                          type="button"
                          onClick={() => setCancelFiles((current) => current.filter((_, fileIndex) => fileIndex !== index))}
                        >
                          Remove
                        </button>
                      </li>
                    ))}
                  </ul>
                ) : null}
              </>
            ) : null}
            {actionStep === 'confirm' && actionKind === 'reschedule' && nextStartMin != null ? (
              <div className={styles.cancelReview}>
                <div className={styles.move}>
                  <div>
                    <span className={styles.metaLabel}>Now</span>
                    <strong>{formatFullDate(actionMeeting.meetingDate)}</strong>
                    <span className={styles.moveTime}>{ownSlotLabel(actionMeeting)}</span>
                  </div>
                  <span className={styles.moveArrow} aria-hidden>→</span>
                  <div>
                    <span className={styles.metaLabel}>New slot</span>
                    <strong>{formatFullDate(nextDate)}</strong>
                    <span className={styles.moveTime}>{slotRangeLabel(nextStartMin)}</span>
                  </div>
                </div>
                <p>This meeting will be moved to the new slot.</p>
                <blockquote>{actionReason.trim()}</blockquote>
              </div>
            ) : null}
            {actionStep === 'confirm' && actionKind === 'cancel' ? (
              <div className={styles.cancelReview}>
                <div className={styles.currentSlot}>
                  <span>Cancelling</span>
                  <strong>{formatFullDate(actionMeeting.meetingDate)}</strong>
                  <em>{ownSlotLabel(actionMeeting)}</em>
                </div>
                <p>This meeting will be marked cancelled.</p>
                <blockquote>{actionReason.trim()}</blockquote>
                {cancelFiles.length > 0 ? (
                  <ul className={styles.fileNames}>
                    {cancelFiles.map((file) => (
                      <li key={`${file.name}-${file.size}`}><span>{file.name}</span></li>
                    ))}
                  </ul>
                ) : null}
              </div>
            ) : null}
            {actionError ? <p className={styles.popError}>{actionError}</p> : null}
            <div className={styles.modalActions}>
              {actionStep === 'details' ? (
                <>
                  <button type="button" className={styles.btn} onClick={closeAction}>Close</button>
                  <button type="button" className={`${styles.btn} ${styles.btnPrimary}`} onClick={() => { setActionError(null); setActionStep('form'); }}>
                    {actionKind === 'reschedule' ? 'Change this meeting' : 'Continue'}
                  </button>
                </>
              ) : actionStep === 'form' ? (
                <>
                  <button type="button" className={styles.btn} onClick={() => { setActionError(null); setSlotPickerOpen(false); setActionStep('details'); }}>Back</button>
                  <button type="button" className={`${styles.btn} ${styles.btnPrimary}`} onClick={reviewAction}>
                    {actionKind === 'reschedule' ? 'Review new slot' : 'Review cancellation'}
                  </button>
                </>
              ) : (
                <>
                  <button type="button" className={styles.btn} disabled={savingAction} onClick={() => setActionStep('form')}>Back</button>
                  <button
                    type="button"
                    className={`${styles.btn} ${actionKind === 'reschedule' ? styles.btnPrimary : styles.btnStop}`}
                    disabled={savingAction}
                    onClick={() => void submitAction()}
                  >
                    {savingAction ? 'Saving…' : actionKind === 'reschedule' ? 'Confirm reschedule' : 'Confirm cancel'}
                  </button>
                </>
              )}
            </div>
          </div>
          {actionKind === 'reschedule' && actionMeeting.designerName ? (
            <MeetingSlotPickerModal
              open={slotPickerOpen}
              onClose={() => setSlotPickerOpen(false)}
              onConfirm={(startMin) => {
                setNextStartMin(startMin);
                setNextTime(minutesToHubTime24(startMin));
                setActionError(null);
              }}
              apiBase={apiBase}
              designerName={actionMeeting.designerName}
              meetingDate={nextDate}
              initialStartMin={nextStartMin}
              durationMin={HUB_MEETING_DURATION_MIN}
              sessionId={sessionId}
            />
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

function GroupRows({
  day,
  today,
  cards,
  continued = false,
  onOpen,
}: {
  day: string;
  today: string;
  cards: MeetingCard[];
  continued?: boolean;
  onOpen: (meeting: ViewMeeting) => void;
}) {
  const [expandedKeys, setExpandedKeys] = useState<Record<string, boolean>>({});

  const toggleHistory = (cardKey: string, event: ReactMouseEvent | ReactKeyboardEvent) => {
    event.stopPropagation();
    event.preventDefault();
    setExpandedKeys((prev) => ({ ...prev, [cardKey]: !prev[cardKey] }));
  };

  return (
    <>
      <tr className={styles.dayRow}>
        <th colSpan={8} scope="colgroup">
          {dayHeading(day, today)}
          {continued ? <span className={styles.continued}>continued</span> : null}
        </th>
      </tr>
      {cards.map((card) => {
        const meeting = card.latest;
        const historyCount = card.history.length;
        const expanded = Boolean(expandedKeys[card.key]);
        const kindLabel =
          card.attemptKind === 'drr'
            ? 'DRR'
            : card.attemptKind === 'pre10'
              ? 'Pre 10%'
              : meeting.kind;
        return (
          <Fragment key={card.key}>
            <tr
              className={styles.row}
              data-mode={meeting.personal ? undefined : meeting.mode}
              data-personal={meeting.personal ? meeting.personalKind || 'block' : undefined}
              data-overlap={meeting.overlapsClient || meeting.insideLeave ? 'true' : undefined}
              data-grouped={card.attemptKind !== 'single' ? 'true' : undefined}
              tabIndex={0}
              aria-label={
                meeting.personal
                  ? `Open personal time for ${meeting.designer}`
                  : `Open ${kindLabel} meeting for ${meeting.customer}`
              }
              onClick={() => onOpen(meeting)}
              onKeyDown={(event) => {
                if (event.key === 'Enter' || event.key === ' ') {
                  event.preventDefault();
                  onOpen(meeting);
                }
              }}
            >
              <td className={styles.customerCell}>
                <div className={styles.person}>
                  <Avatar name={meeting.customer} />
                  <div className={styles.personText}>
                    <span className={styles.name} title={meeting.customer}>{meeting.customer}</span>
                    {meeting.personal ? (
                      <span className={styles.personalMark} data-kind={meeting.personalKind || 'block'}>
                        {meeting.personalKind === 'full_day' ? 'Full-day leave' : 'Personal'}
                        {meeting.overlapsClient ? ' · overlaps a client meeting' : ''}
                        {meeting.insideLeave ? ' · inside full-day leave' : ''}
                      </span>
                    ) : historyCount > 0 ? (
                      <button
                        type="button"
                        className={styles.historyToggle}
                        aria-expanded={expanded}
                        onClick={(event) => toggleHistory(card.key, event)}
                      >
                        {expanded ? 'Hide history' : `History (${historyCount})`}
                      </button>
                    ) : null}
                  </div>
                </div>
              </td>
              <td className={styles.nameCell}>
                <span className={styles.cellText} title={personLabel(meeting.designer)}>{personLabel(meeting.designer)}</span>
              </td>
              <td className={styles.nameCell}>
                <span className={styles.cellText} title={personLabel(meeting.sales)}>{personLabel(meeting.sales)}</span>
              </td>
              <td className={styles.meetCell}>
                <div className={styles.meetBox}>
                  <div className={styles.meetTags}>
                    {meeting.personal ? (
                      <span className={styles.modeTag} data-personal={meeting.personalKind || 'block'}>
                        {meeting.personalKind === 'full_day' ? 'Leave' : 'Personal'}
                      </span>
                    ) : (
                      <ModeTag mode={meeting.mode} />
                    )}
                    <span className={styles.kind} data-kind={card.attemptKind}>
                      {kindLabel}
                    </span>
                  </div>
                  <span className={styles.venue}>{meeting.venue}</span>
                </div>
              </td>
              <td className={styles.whenCell}>
                <div className={styles.whenTime}>{formatClock(meeting.minutes)}</div>
                <div className={styles.whenDay}>{dayHeading(meeting.day, today)}</div>
              </td>
              <td className={styles.statusCell}><StatusPill status={meeting.status} meeting={meeting} /></td>
              <td className={styles.quoteCell}>
                {meeting.personal ? (
                  <span className={styles.moneyNone}>Personal</span>
                ) : meeting.quote != null ? (
                  <span className={styles.money}>{formatInr(meeting.quote)}</span>
                ) : meeting.quotePending ? (
                  <span className={styles.money}>Quoted</span>
                ) : (
                  <span className={styles.moneyNone}>No quote</span>
                )}
              </td>
              <td className={styles.chevronCell}><ChevronIcon /></td>
            </tr>
            {expanded
              ? card.history.map((past) => (
                  <tr
                    key={`${card.key}|hist|${past.key}`}
                    className={styles.row}
                    data-history="true"
                    data-mode={past.mode}
                    tabIndex={0}
                    aria-label={`Open history attempt for ${past.customer}`}
                    onClick={() => onOpen(past)}
                    onKeyDown={(event) => {
                      if (event.key === 'Enter' || event.key === ' ') {
                        event.preventDefault();
                        onOpen(past);
                      }
                    }}
                  >
                    <td className={styles.customerCell}>
                      <div className={styles.historyIndent}>
                        <span className={styles.historyMark}>History</span>
                        <span className={styles.historyDetail}>
                          {prettyDay(past.day)} · {formatClock(past.minutes)}
                          {past.raw.crmAppointmentId != null && Number(past.raw.crmAppointmentId) > 0
                            ? ` · Hub ${past.raw.crmAppointmentId}`
                            : ''}
                        </span>
                      </div>
                    </td>
                    <td className={styles.nameCell}>
                      <span className={styles.cellText} title={personLabel(past.designer)}>{personLabel(past.designer)}</span>
                    </td>
                    <td className={styles.nameCell}>
                      <span className={styles.cellText} title={personLabel(past.sales)}>{personLabel(past.sales)}</span>
                    </td>
                    <td className={styles.meetCell}>
                      <div className={styles.meetBox}>
                        <div className={styles.meetTags}>
                          <ModeTag mode={past.mode} />
                          <span className={styles.kind} data-kind={card.attemptKind}>
                            {card.attemptKind === 'drr' ? 'DRR' : 'Pre 10%'}
                          </span>
                        </div>
                        <span className={styles.venue}>{attemptHistoryLabel(past)}</span>
                      </div>
                    </td>
                    <td className={styles.whenCell}>
                      <div className={styles.whenTime}>{formatClock(past.minutes)}</div>
                      <div className={styles.whenDay}>{dayHeading(past.day, today)}</div>
                    </td>
                    <td className={styles.statusCell}><StatusPill status={past.status} meeting={past} /></td>
                    <td className={styles.quoteCell}>
                      <span className={styles.moneyNone}>—</span>
                    </td>
                    <td className={styles.chevronCell}><ChevronIcon /></td>
                  </tr>
                ))
              : null}
          </Fragment>
        );
      })}
    </>
  );
}

function isPersonalUpcoming(meeting: ViewMeeting, today: string): boolean {
  if (meeting.status === 'cancelled' || meeting.status === 'completed') return false;
  return meeting.day >= today;
}

function PersonalBoard({
  meetings,
  today,
  kind,
  onKind,
  warning,
  loading = false,
  onOpen,
  compact = false,
}: {
  meetings: ViewMeeting[];
  today: string;
  kind: PersonalKindFilter;
  onKind: (kind: PersonalKindFilter) => void;
  warning: string | null;
  loading?: boolean;
  onOpen: (meeting: ViewMeeting) => void;
  compact?: boolean;
}) {
  const upcoming = meetings.filter((meeting) => isPersonalUpcoming(meeting, today));
  const past = meetings.filter((meeting) => !isPersonalUpcoming(meeting, today));
  const groups = [
    { id: 'upcoming', label: 'Upcoming', rows: upcoming },
    { id: 'past', label: 'Past', rows: past },
  ];
  return (
    <section className={compact ? styles.personalSide : styles.personalBoard} aria-label="Personal appointments">
      <div className={styles.personalHead}>
        <div>
          <h2 className={styles.personalTitle}>Personal appointments</h2>
          <p className={styles.personalSub}>
            {loading ? 'Loading designer time…' : `${upcoming.length} upcoming · ${past.length} past`}
          </p>
        </div>
        <div className={styles.seg} role="group" aria-label="Personal appointment type">
          {([
            ['all', 'All'],
            ['block', 'Blocks'],
            ['full_day', 'Leave'],
          ] as const).map(([id, label]) => (
            <button key={id} type="button" data-on={kind === id} onClick={() => onKind(id)}>
              {label}
            </button>
          ))}
        </div>
      </div>
      {meetings.length === 0 ? (
        <p className={styles.quiet}>
          {warning ? 'Personal time blocks are waiting on the calendar service.' : 'No personal appointments in this range.'}
        </p>
      ) : (
        <div className={styles.personalGroups}>
          {groups.map((group) => (
            <div key={group.id} className={styles.personalGroup} data-group={group.id}>
              <div className={styles.personalGroupLabel}>
                {group.label}
                <span>{group.rows.length}</span>
              </div>
              {group.rows.length === 0 ? (
                <p className={styles.personalEmpty}>{group.id === 'upcoming' ? 'Nothing coming up.' : 'Nothing earlier in this range.'}</p>
              ) : (
                group.rows.map((meeting) => (
                  <button
                    key={meeting.key}
                    type="button"
                    className={styles.personalItem}
                    data-kind={meeting.personalKind || 'block'}
                    data-overlap={meeting.overlapsClient || meeting.insideLeave ? 'true' : undefined}
                    onClick={() => onOpen(meeting)}
                  >
                    <span className={styles.personalWhen}>
                      <strong>{meeting.personalKind === 'full_day' ? 'Full day' : formatClock(meeting.minutes)}</strong>
                      <span>{dayHeading(meeting.day, today)}</span>
                    </span>
                    <span className={styles.personalBody}>
                      <span className={styles.personalName}>{meeting.personalKind === 'full_day' ? (meeting.personalReason || 'Full-day leave') : meeting.customer}</span>
                      <span className={styles.personalMeta}>
                        {personLabel(meeting.designer)}
                        {meeting.endMinutes != null && meeting.personalKind !== 'full_day' ? ` · until ${formatClock(meeting.endMinutes)}` : ''}
                        {meeting.overlapsClient ? ' · overlaps a client meeting' : ''}
                      </span>
                    </span>
                    <span className={styles.modeTag} data-personal={meeting.personalKind || 'block'}>
                      {meeting.personalKind === 'full_day' ? 'Leave' : 'Personal'}
                    </span>
                    <StatusPill status={meeting.status} meeting={meeting} />
                  </button>
                ))
              )}
            </div>
          ))}
        </div>
      )}
    </section>
  );
}

function CalendarBoard({
  meetings,
  personalMeetings,
  personalKind,
  onPersonalKind,
  personalWarning,
  today,
  focusMonth,
  onMonthChange,
  onOpen,
}: {
  meetings: ViewMeeting[];
  personalMeetings: ViewMeeting[];
  personalKind: PersonalKindFilter;
  onPersonalKind: (kind: PersonalKindFilter) => void;
  personalWarning: string | null;
  today: string;
  focusMonth: string;
  onMonthChange: (isoDay: string) => void;
  onOpen: (meeting: ViewMeeting) => void;
}) {
  const [cursor, setCursor] = useState(() => (focusMonth === today.slice(0, 7) ? today : `${focusMonth}-01`));
  const [span, setSpan] = useState<'week' | 'month'>('week');
  const [clock, setClock] = useState<number | null>(null);
  const [motion, setMotion] = useState<{ dir: 'next' | 'prev'; id: number } | null>(null);

  useEffect(() => {
    const update = () => setClock(kolkataMinutes());
    update();
    const id = window.setInterval(update, 60000);
    return () => window.clearInterval(id);
  }, []);

  useEffect(() => {
    setCursor((current) => {
      if (current.slice(0, 7) === focusMonth) return current;
      return focusMonth === today.slice(0, 7) ? today : `${focusMonth}-01`;
    });
  }, [focusMonth, today]);

  const weekDays = useMemo(() => Array.from({ length: 7 }, (_, index) => addDaysIso(startOfWeek(cursor), index)), [cursor]);
  const monthDays = useMemo(() => {
    const first = `${cursor.slice(0, 7)}-01`;
    const start = startOfWeek(first);
    return Array.from({ length: 42 }, (_, index) => addDaysIso(start, index));
  }, [cursor]);

  const byDay = useMemo(() => {
    const map = new Map<string, ViewMeeting[]>();
    for (const meeting of meetings) {
      const list = map.get(meeting.day) || [];
      list.push(meeting);
      map.set(meeting.day, list);
    }
    for (const list of map.values()) list.sort((a, b) => compareMeetings(a, b, 1));
    return map;
  }, [meetings]);

  const todayMeetings = byDay.get(today) || [];
  const inProgress = meetings.filter((meeting) => meeting.status === 'in_progress').sort((a, b) => compareMeetings(a, b, 1));
  const live = inProgress.find((meeting) => meeting.day === today) || inProgress[0] || null;
  const nextToday = todayMeetings.find((meeting) => {
    if (meeting.status !== 'scheduled' && meeting.status !== 'rescheduled') return false;
    if (clock == null || meeting.minutes == null) return true;
    return meeting.minutes >= clock;
  });
  const spotlight = live || nextToday || null;

  const jumpMonth = (day: string) => {
    setMotion(null);
    setSpan('month');
    setCursor(day);
    if (day.slice(0, 7) !== focusMonth) onMonthChange(day);
  };

  const shiftCalendar = (direction: 1 | -1) => {
    const next = span === 'week' ? addDaysIso(cursor, direction * 7) : addMonthsIso(cursor, direction);
    setMotion({ dir: direction > 0 ? 'next' : 'prev', id: Date.now() });
    setCursor(next);
    if (next.slice(0, 7) !== focusMonth) onMonthChange(next);
  };

  return (
    <div className={styles.calLayout}>
      <div className={styles.calFrame}>
        <button
          type="button"
          key={motion?.dir === 'prev' ? `prev-${motion.id}` : 'prev-idle'}
          className={styles.edgeBtn}
          data-side="left"
          data-go={motion?.dir === 'prev' ? 'true' : 'false'}
          aria-label={span === 'week' ? 'Previous week' : 'Previous month'}
          onClick={() => shiftCalendar(-1)}
        >
          ‹
        </button>
        <section className={styles.calCard}>
          <div className={styles.calHead}>
            <h2 className={styles.calTitle}>{span === 'week' ? weekTitle(weekDays) : monthTitle(cursor)}</h2>
            <div className={styles.calTools}>
              <button type="button" className={styles.todayBtn} onClick={() => { setMotion(null); setCursor(today); if (today.slice(0, 7) !== focusMonth) onMonthChange(today); }}>Today</button>
              <div className={styles.seg} role="group" aria-label="Calendar span">
                <button type="button" data-on={span === 'week'} onClick={() => { setMotion(null); setSpan('week'); }}>Week</button>
                <button type="button" data-on={span === 'month'} onClick={() => { setMotion(null); setSpan('month'); }}>Month</button>
              </div>
            </div>
          </div>
          <div key={motion?.id ?? 'still'} className={styles.calMotion} data-slide={motion?.dir || 'none'}>
        {span === 'week' ? (
          <div className={styles.weekWrap}>
            <div className={styles.week}>
              <div className={styles.corner} />
              {weekDays.map((day) => {
                const outside = day.slice(0, 7) !== weekDays[0].slice(0, 7);
                const nextStart = outside && day.endsWith('-01');
                return (
                  <div key={day} className={styles.weekHead} data-today={day === today} data-out={outside} data-next-start={nextStart}>
                    <span>{weekdayShort(day)}</span>
                    <span className={styles.dateNum} data-today={day === today} data-next-start={nextStart}>{Number(day.slice(8))}</span>
                    {nextStart ? <span className={styles.monthMark}>{monthAbbrev(day)}</span> : null}
                  </div>
                );
              })}
              {HOURS.map((hour) => (
                <HourRow key={hour} hour={hour} days={weekDays} today={today} anchorMonth={weekDays[0].slice(0, 7)} byDay={byDay} onOpen={onOpen} onMore={jumpMonth} />
              ))}
            </div>
          </div>
        ) : (
          <div className={styles.monthWrap}>
            <div className={styles.month}>
              {WEEKDAYS.map((label) => (
                <div key={label} className={styles.monthHead}>{label}</div>
              ))}
              {monthDays.map((day) => {
                const events = byDay.get(day) || [];
                const extra = events.length - 3;
                const shownMonth = cursor.slice(0, 7);
                const outside = !day.startsWith(shownMonth);
                const nextStart = outside && day.endsWith('-01') && day.slice(0, 7) > shownMonth;
                return (
                  <div key={day} className={styles.monthCell} data-today={day === today} data-out={outside} data-next-start={nextStart}>
                    <span className={styles.dateLine}>
                      <span className={styles.dateNum} data-today={day === today} data-next-start={nextStart}>{Number(day.slice(8))}</span>
                      {nextStart ? <span className={styles.monthMark}>{monthAbbrev(day)}</span> : null}
                    </span>
                    {events.slice(0, 3).map((meeting) => (
                      <EventChip key={meeting.key} meeting={meeting} onOpen={onOpen} />
                    ))}
                    {extra > 0 ? <span className={styles.moreQuiet}>+{extra} more</span> : null}
                  </div>
                );
              })}
            </div>
          </div>
        )}
          </div>
        <div className={styles.legend}>
          <span><i className={styles.swatch} data-mode="offline" /> Offline</span>
          <span><i className={styles.swatch} data-mode="online" /> Online</span>
          <span><i className={styles.statusDot} data-status="scheduled" /> Scheduled</span>
          <span><i className={styles.statusDot} data-status="rescheduled" /> Meeting Rescheduled</span>
          <span><i className={styles.statusDot} data-status="in_progress" /> In progress</span>
          <span><i className={styles.statusDot} data-status="completed" /> Meeting Successful</span>
          <span><i className={styles.statusDot} data-status="abandoned" /> Meeting never happened</span>
        </div>
        </section>
        <button
          type="button"
          key={motion?.dir === 'next' ? `next-${motion.id}` : 'next-idle'}
          className={styles.edgeBtn}
          data-side="right"
          data-go={motion?.dir === 'next' ? 'true' : 'false'}
          aria-label={span === 'week' ? 'Next week' : 'Next month'}
          onClick={() => shiftCalendar(1)}
        >
          ›
        </button>
      </div>
      <aside className={styles.side}>
        <div className={styles.liveCard} data-live={live ? 'true' : 'false'}>
          <div className={styles.liveKicker}>
            {live ? <span className={styles.pulse} aria-hidden /> : null}
            {live ? 'Happening now' : 'Up next'}
          </div>
          {spotlight ? (
            <button type="button" className={styles.liveBody} onClick={() => onOpen(spotlight)}>
              <span className={styles.liveTime}>{spotlight.minutes == null ? 'Time not on this booking' : formatClock(spotlight.minutes)}</span>
              <span className={styles.liveName}>{spotlight.customer}</span>
              <span className={styles.liveMeta}>
                {personLabel(spotlight.designer)}
                {spotlight.venue ? ` · ${spotlight.venue}` : ''}
              </span>
              <span className={styles.tags}>
                <ModeTag mode={spotlight.mode} />
                <StatusPill status={spotlight.status} meeting={spotlight} />
              </span>
            </button>
          ) : (
            <p className={styles.liveEmpty}>No meeting is in progress, and nothing else is scheduled today.</p>
          )}
        </div>
        <PersonalBoard
          meetings={personalMeetings}
          today={today}
          kind={personalKind}
          onKind={onPersonalKind}
          warning={personalWarning}
          onOpen={onOpen}
          compact
        />
        <div className={styles.sideCard}>
          <div className={styles.sideLabel}>
            Today&apos;s schedule
            <span className={styles.badge}>{todayMeetings.length}</span>
          </div>
          {todayMeetings.length === 0 ? (
            <p className={styles.quiet}>Nothing scheduled today.</p>
          ) : (
            <div className={styles.timeline}>
              {todayMeetings.map((meeting) => (
                <button key={meeting.key} type="button" className={styles.tlBtn} data-personal={meeting.personal ? meeting.personalKind || 'block' : undefined} onClick={() => onOpen(meeting)}>
                  <span className={styles.tlTime}>{meeting.minutes == null ? '—' : formatClock(meeting.minutes)}</span>
                  <span className={styles.tlName}>{meeting.customer}</span>
                  <StatusPill status={meeting.status} meeting={meeting} />
                </button>
              ))}
            </div>
          )}
        </div>
      </aside>
    </div>
  );
}

function HourRow({
  hour,
  days,
  today,
  anchorMonth,
  byDay,
  onOpen,
  onMore,
}: {
  hour: number;
  days: string[];
  today: string;
  anchorMonth: string;
  byDay: Map<string, ViewMeeting[]>;
  onOpen: (meeting: ViewMeeting) => void;
  onMore: (day: string) => void;
}) {
  return (
    <>
      <div className={styles.hourLabel}>{hourLabel(hour)}</div>
      {days.map((day) => {
        const events = (byDay.get(day) || []).filter((meeting) => gridHour(meeting.minutes) === hour);
        const extra = events.length - 3;
        const outside = !day.startsWith(anchorMonth);
        const nextStart = outside && day.endsWith('-01');
        return (
          <div key={`${day}-${hour}`} className={styles.weekCell} data-today={day === today} data-out={outside} data-next-start={nextStart}>
            {events.slice(0, 3).map((meeting) => (
              <EventChip key={meeting.key} meeting={meeting} onOpen={onOpen} />
            ))}
            {extra > 0 ? (
              <button type="button" className={styles.moreLink} onClick={() => onMore(day)}>
                +{extra} more
              </button>
            ) : null}
          </div>
        );
      })}
    </>
  );
}

function EventChip({ meeting, onOpen }: { meeting: ViewMeeting; onOpen: (meeting: ViewMeeting) => void }) {
  const when = meeting.minutes == null ? meeting.customer : `${formatClock(meeting.minutes)} ${meeting.customer}`;
  const channel = meeting.personal
    ? meeting.personalKind === 'full_day'
      ? 'Full-day leave'
      : 'Personal'
    : meeting.mode === 'online'
      ? 'Online'
      : 'Offline';
  return (
    <button
      type="button"
      className={styles.chip}
      data-mode={meeting.personal ? undefined : meeting.mode}
      data-personal={meeting.personal ? meeting.personalKind || 'block' : undefined}
      data-overlap={meeting.overlapsClient || meeting.insideLeave ? 'true' : undefined}
      data-status={meeting.status}
      aria-label={`${when}, ${channel} ${meeting.venue}, ${STATUS_LABEL[meeting.status]}${meeting.overlapsClient ? ', overlaps a client meeting' : ''}`}
      title={when}
      onClick={() => onOpen(meeting)}
    >
      <i className={styles.statusDot} data-status={meeting.status} aria-hidden="true" />
      <span className={styles.chipLabel}>{when}</span>
    </button>
  );
}
