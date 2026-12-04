// app/Components/Types/Types.tsx
export type ConfigScopeRoomUnit = {
    label?: string;
    selected?: boolean;
};

export type ConfigScopeRoom = {
    roomName?: string;
    /** Short theme / summary line shown on Meeting Wizard Design Scope */
    theme?: string | null;
    units?: ConfigScopeRoomUnit[];
    unitsRequired?: string[];
    falseCeilingRequired?: boolean;
    notes?: string | null;
};

export type ConfigScopeReferenceFile = {
    id?: string;
    fileName?: string;
    mimeType?: string | null;
    viewUrl?: string | null;
};

export type ConfigScopeSummary = {
    propertyName?: string | null;
    bookingType?: string | null;
    designStylePreference?: string | null;
    expectedTimeline?: string | null;
    projectUnderstanding?: string | null;
    /** CRM: Family Size & Details */
    familySizeDetails?: string | null;
    kitchenLayout?: string | null;
    materialFinish?: string | null;
    selectedRoomNames?: string[];
    selectedRooms?: ConfigScopeRoom[];
    familyContactName?: string | null;
    familyContactRelationship?: string | null;
    familyContactPhone?: string | null;
    designHandoffNotes?: string | null;
    salesRiskNotes?: string | null;
    miscAddOns?: string[];
    wfhSetup?: boolean;
    petFriendly?: boolean;
    referenceInspiration?: {
        aestheticNotes?: string | null;
        references?: ConfigScopeReferenceFile[];
    } | null;
    financialGuardrails?: {
        investmentRange?: string | null;
        sensitivity?: string | null;
        financing?: string | null;
    } | null;
    internalExecutiveNotes?: {
        personalityType?: string | null;
        competition?: string | null;
        executiveSummary?: string | null;
        internalNotes?: string | null;
        closureProbability?: string | null;
    } | null;
};

export type PhaseSummaryBag = Record<string, unknown>;

export type StatusAttachment = {
    id: number;
    name: string;
    mimeType?: string | null;
};

export type LeadshipTypes = {
    id: number;
    pid: string;
    projectName: string;
    projectStage: string;
    createAt: string;
    updateAt: string;
    contactNo?: string; // client contact from sales closure (for WhatsApp group)
    clientEmail?: string | null; // client email from sales closure (for mail chain)
    /** Secondary client email when primary is missing or for CC / backup */
    alternateClientEmail?: string | null;
    isOnHold?: boolean;
    resumeAt?: string | null;
    /** Why the project is on hold, with optional image/PDF attachments */
    holdNote?: string | null;
    holdFiles?: StatusAttachment[] | null;
    /** Why the project was cancelled, with optional image/PDF attachments */
    cancelNote?: string | null;
    cancelFiles?: StatusAttachment[] | null;
    designerName?: string | null; // from sales closure payload (for DQC review panel)
    revision?: string | null; // for DQC review panel
    /** Current milestone name from task completions (e.g. "D1 SITE MEASUREMENT", "10% PAYMENT") */
    currentMilestoneName?: string | null;
    currentMilestoneIndex?: number;
    /** Progress within current milestone 0–100 (tasks completed in that milestone) */
    currentMilestoneProgress?: number | null;
    assigned_designer_id?: number | null;
    assigned_project_manager_id?: number | null;
    /** Prolance Origin project ID after designer creates project from this lead */
    prolanceProjectId?: number | null;
    /** Last Prolance quotation ID from Get Quote (optional, for reference) */
    prolanceQuoteId?: number | null;
    /** Temp testing: Hub Pass — admin can bypass milestones when enabled */
    hubPass?: boolean;
    projectManagerName?: string | null;
    /** Sales closure experience center / branch (from lead payload) */
    experienceCenter?: string | null;
    experience_center?: string | null;
    sales_closure_ec?: string | null;
    branch?: string | null;
    designerBranch?: string | null;
    projectBranch?: string | null;
    fallbackBranch?: string | null;
    /** CRM / intake appointment date (from payload) */
    appointmentDate?: string | null;
    /** CRM / intake appointment slot (from payload) */
    appointmentSlot?: string | null;
    /** Latest design-module meeting invite date (YYYY-MM-DD) from payload.designScheduledMeeting */
    scheduledMeetingDate?: string | null;
    /** Latest design-module meeting invite time / slot label */
    scheduledMeetingSlot?: string | null;
    /** When designScheduledMeeting was last written (ISO). Used to re-enable Start Meeting after reschedule. */
    designScheduledMeetingUpdatedAt?: string | null;
    /** Set when Meeting Wizard "Meeting Completed" is clicked; hides Start Meeting until a newer schedule. */
    meetingWizLastCompleted?: {
        at: string;
        meetingDate: string;
    } | null;
    /** Latest CRM Pre 10% meeting progress from lead_meetings (queue enrichment). */
    crmMeetingProgress?: string | null;
    /** Latest CRM Pre 10% meeting date (YYYY-MM-DD) from lead_meetings. */
    crmMeetingDate?: string | null;
    /** Latest CRM visit is a Design Refinement Round — Start meeting stays on the first Pre 10% only. */
    crmMeetingIsDrr?: boolean | null;
    /** External intake customer name (formData.customer_name) */
    intakeCustomerName?: string | null;
    /** External intake configuration (e.g. rawPayload.configuration) */
    intakeConfiguration?: string | null;
    /** External intake notes (e.g. rawPayload.propertyNotes) */
    intakeNotes?: string | null;
    intakeBudget?: string | null;
    intakeLanguage?: string | null;
    intakeBookingType?: string | null;
    intakePropertyLocation?: string | null;
    intakeMeetingType?: string | null;
    floorPlanPublicLink?: string | null;
    /** All CRM floor plans for this lead (ordered by index). */
    floorPlans?: Array<{
        index: number;
        filename: string;
        publicUrl: string;
    }> | null;
    salesExecutive?: string | null;
    intakePincode?: string | null;
    intakeLeadSource?: string | null;
    intakePossessionDate?: string | null;
    intakeAltPhone?: string | null;
    configScopeSummary?: ConfigScopeSummary | null;
    experienceSummary?: PhaseSummaryBag | null;
    decisionSummary?: PhaseSummaryBag | null;
    financeApprovedRaw?: string;
    /** Anchor timestamps for task deadline / overdue checks */
    timelineAnchors?: {
        entered1020At?: string | null;
        d1MmtRequestSentAt?: string | null;
        holdPeriods?: { startedAt: string; endedAt?: string | null }[] | null;
        holdResumeAt?: string | null;
    } | null;
    /** Task completions with timestamps (from queue API) */
    taskCompletions?: Array<{
        milestoneIndex: number;
        taskName: string;
        completedAt?: string;
    }>;
};
