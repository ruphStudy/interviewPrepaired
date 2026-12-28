import { Router } from 'express';
import multer from 'multer';
import { body, param, query } from 'express-validator';
import organizationController from '../controllers/OrganizationController';
import organizationMemberController from '../controllers/OrganizationMemberController';
import organizationInvitationController from '../controllers/OrganizationInvitationController';
import organizationDashboardController from '../controllers/OrganizationDashboardController';
import instituteBranchController from '../controllers/InstituteBranchController';
import instituteCourseController from '../controllers/InstituteCourseController';
import instituteOverviewController from '../controllers/InstituteOverviewController';
import instituteBatchController from '../controllers/InstituteBatchController';
import instituteStudentController from '../controllers/InstituteStudentController';
import instituteStudentLinkInvitationController from '../controllers/InstituteStudentLinkInvitationController';
import instituteTrainerController from '../controllers/InstituteTrainerController';
import institutePeopleImportController from '../controllers/InstitutePeopleImportController';
import instituteTrainerAssignmentController from '../controllers/InstituteTrainerAssignmentController';
import instituteInterviewTemplateController from '../controllers/InstituteInterviewTemplateController';
import instituteQuestionSetController from '../controllers/InstituteQuestionSetController';
import instituteStudentInterviewAssignmentController from '../controllers/InstituteStudentInterviewAssignmentController';
import instituteTrainerDashboardController from '../controllers/InstituteTrainerDashboardController';
import instituteTrainerStudentReportController from '../controllers/InstituteTrainerStudentReportController';
import instituteTrainerBatchAnalyticsController from '../controllers/InstituteTrainerBatchAnalyticsController';
import instituteTrainerSkillGapController from '../controllers/InstituteTrainerSkillGapController';
import instituteTrainerBatchReadinessController from '../controllers/InstituteTrainerBatchReadinessController';
import instituteInterviewCreditController from '../controllers/InstituteInterviewCreditController';
import organizationBillingController from '../controllers/OrganizationBillingController';
import instituteBatchReadinessController from '../controllers/InstituteBatchReadinessController';
import employerJobController from '../controllers/EmployerJobController';
import employerJobHiringTeamController from '../controllers/EmployerJobHiringTeamController';
import employerJobDescriptionController from '../controllers/EmployerJobDescriptionController';
import employerJobDescriptionAnalysisController from '../controllers/EmployerJobDescriptionAnalysisController';
import employerJobDescriptionSkillsController from '../controllers/EmployerJobDescriptionSkillsController';
import employerJobDescriptionCompetencyController from '../controllers/EmployerJobDescriptionCompetencyController';
import employerJobIntelligenceSnapshotController from '../controllers/EmployerJobIntelligenceSnapshotController';
import employerCandidateController from '../controllers/EmployerCandidateController';
import employerRecruiterController from '../controllers/EmployerRecruiterController';
import employerPeopleImportController from '../controllers/EmployerPeopleImportController';
import employerCandidateSourceAttributionController from '../controllers/EmployerCandidateSourceAttributionController';
import employerCandidateResumeController from '../controllers/EmployerCandidateResumeController';
import employerCandidateResumeAnalysisController from '../controllers/EmployerCandidateResumeAnalysisController';
import employerJobApplicationController from '../controllers/EmployerJobApplicationController';
import employerCandidateScreeningController from '../controllers/EmployerCandidateScreeningController';
import employerCandidateScreeningScoreController from '../controllers/EmployerCandidateScreeningScoreController';
import employerCandidateScreeningGapController from '../controllers/EmployerCandidateScreeningGapController';
import employerCandidateRankingController from '../controllers/EmployerCandidateRankingController';
import employerHiringCandidateComparisonController from '../controllers/EmployerHiringCandidateComparisonController';
import employerHiringPipelineController from '../controllers/EmployerHiringPipelineController';
import employerJobApplicationTimelineController from '../controllers/EmployerJobApplicationTimelineController';
import employerHiringPipelineAnalyticsController from '../controllers/EmployerHiringPipelineAnalyticsController';
import employerJobApplicationDecisionController from '../controllers/EmployerJobApplicationDecisionController';
import employerJobApplicationNoteController from '../controllers/EmployerJobApplicationNoteController';
import employerJobApplicationCollaborationController from '../controllers/EmployerJobApplicationCollaborationController';
import employerCollaborationMentionsController from '../controllers/EmployerCollaborationMentionsController';
import employerCollaborationNotificationController from '../controllers/EmployerCollaborationNotificationController';
import employerCandidateCommunicationController from '../controllers/EmployerCandidateCommunicationController';
import employerCollaborationAnalyticsController from '../controllers/EmployerCollaborationAnalyticsController';
import employerSkillGraphController from '../controllers/EmployerSkillGraphController';
import employerSkillEvidenceIntelligenceController from '../controllers/EmployerSkillEvidenceIntelligenceController';
import employerCandidateSkillMemoryController from '../controllers/EmployerCandidateSkillMemoryController';
import employerCandidateSkillEvolutionController from '../controllers/EmployerCandidateSkillEvolutionController';
import employerTalentSkillMapController from '../controllers/EmployerTalentSkillMapController';
import employerHiringAnswerReasoningController from '../controllers/EmployerHiringAnswerReasoningController';
import employerHiringAnswerConfidenceController from '../controllers/EmployerHiringAnswerConfidenceController';
import employerHiringAssessmentConsistencyController from '../controllers/EmployerHiringAssessmentConsistencyController';
import employerHiringClaimVerificationController from '../controllers/EmployerHiringClaimVerificationController';
import employerHiringReasoningConfidenceAggregateController from '../controllers/EmployerHiringReasoningConfidenceAggregateController';
import employerInterviewGraphController from '../controllers/EmployerInterviewGraphController';
import employerInterviewFollowUpRouteController from '../controllers/EmployerInterviewFollowUpRouteController';
import employerInterviewCompetencyCoverageController from '../controllers/EmployerInterviewCompetencyCoverageController';
import employerInterviewAdaptiveRoutingController from '../controllers/EmployerInterviewAdaptiveRoutingController';
import employerInterviewGraphAnalyticsController from '../controllers/EmployerInterviewGraphAnalyticsController';
import employerInterviewScenarioController from '../controllers/EmployerInterviewScenarioController';
import employerInterviewScenarioQuestionGenerationController from '../controllers/EmployerInterviewScenarioQuestionGenerationController';
import employerInterviewScenarioResponseEvaluationController from '../controllers/EmployerInterviewScenarioResponseEvaluationController';
import employerInterviewScenarioSessionController from '../controllers/EmployerInterviewScenarioSessionController';
import employerInterviewScenarioReportController from '../controllers/EmployerInterviewScenarioReportController';
import organizationKnowledgeBaseController from '../controllers/OrganizationKnowledgeBaseController';
import organizationKnowledgeDocumentController from '../controllers/OrganizationKnowledgeDocumentController';
import organizationKnowledgeIndexController from '../controllers/OrganizationKnowledgeIndexController';
import employerInterviewKnowledgeConfigController from '../controllers/EmployerInterviewKnowledgeConfigController';
import employerCodingQuestionController from '../controllers/EmployerCodingQuestionController';
import employerCodingTestCaseController from '../controllers/EmployerCodingTestCaseController';
import employerCodingAssessmentSessionController from '../controllers/EmployerCodingAssessmentSessionController';
import employerCodingExecutionController from '../controllers/EmployerCodingExecutionController';
import employerCodingEvaluationController from '../controllers/EmployerCodingEvaluationController';
import employerCodingAssessmentReportController from '../controllers/EmployerCodingAssessmentReportController';
import employerAssessmentProctoringConfigController from '../controllers/EmployerAssessmentProctoringConfigController';
import employerAssessmentProctoringEventController from '../controllers/EmployerAssessmentProctoringEventController';
import employerAssessmentIntegrityController from '../controllers/EmployerAssessmentIntegrityController';
import employerHiringWorkflowRuleController from '../controllers/EmployerHiringWorkflowRuleController';
import employerHiringWorkflowController from '../controllers/EmployerHiringWorkflowController';
import employerIntegrationConnectionController from '../controllers/EmployerIntegrationConnectionController';
import employerInterviewCalendarEventController from '../controllers/EmployerInterviewCalendarEventController';
import employerUnifiedTalentProfileController from '../controllers/EmployerUnifiedTalentProfileController';
import employerCrossAssessmentTalentIntelligenceController from '../controllers/EmployerCrossAssessmentTalentIntelligenceController';
import employerHiringOutcomeController from '../controllers/EmployerHiringOutcomeController';
import employerOutcomeQualityAnalyticsController from '../controllers/EmployerOutcomeQualityAnalyticsController';
import employerTalentIntelligenceDashboardController from '../controllers/EmployerTalentIntelligenceDashboardController';
import employerHiringKnowledgeGroundedEvaluationController from '../controllers/EmployerHiringKnowledgeGroundedEvaluationController';
import employerInterviewKnowledgeAnalyticsController from '../controllers/EmployerInterviewKnowledgeAnalyticsController';
import {
  MAX_KNOWLEDGE_DOCUMENT_FILE_SIZE_BYTES,
  ALLOWED_KNOWLEDGE_DOCUMENT_EXTENSIONS,
  isAllowedKnowledgeDocumentFile,
} from '../constants/organizationKnowledgeDocument';
import {
  EMPLOYER_CANDIDATE_COMMUNICATION_DIRECTIONS,
  EMPLOYER_CANDIDATE_COMMUNICATION_CHANNELS,
  EMPLOYER_CANDIDATE_COMMUNICATION_TYPES,
} from '../models/EmployerCandidateCommunication.model';
import { EmployerJobApplicationCollaborationRole } from '../constants/employerJobApplicationCollaboration';
import {
  EMPLOYER_JOB_APPLICATION_DECISION_TYPES,
  EMPLOYER_JOB_APPLICATION_DECISION_REASON_CODES,
} from '../models/EmployerJobApplicationDecision.model';
import employerCandidateShortlistController from '../controllers/EmployerCandidateShortlistController';
import employerInterviewBlueprintController from '../controllers/EmployerInterviewBlueprintController';
import employerInterviewCompetencyRubricController from '../controllers/EmployerInterviewCompetencyRubricController';
import employerInterviewInvitationController from '../controllers/EmployerInterviewInvitationController';
import employerInterviewSessionController from '../controllers/EmployerInterviewSessionController';
import employerHiringAssessmentResultController from '../controllers/EmployerHiringAssessmentResultController';
import employerHiringEvidenceMatrixController from '../controllers/EmployerHiringEvidenceMatrixController';
import employerHiringFollowUpPlanController from '../controllers/EmployerHiringFollowUpPlanController';
import employerHiringAssessmentReportController from '../controllers/EmployerHiringAssessmentReportController';
import employerHiringReportReviewController from '../controllers/EmployerHiringReportReviewController';
import employerHiringAssessmentFinalizationController from '../controllers/EmployerHiringAssessmentFinalizationController';
import { InstitutePlanCode } from '../constants/institutePlan';
import { protect, requireVerifiedEmail, authorize } from '../middleware/auth';
import { requireOrganizationPermission, requireWritableOrganization } from '../middleware/organizationAccess';
import { validate } from '../middleware/validation';
import { ApiError } from '../utils/ApiError';
import {
  OrganizationType,
  OrganizationStatus,
  InstituteKind,
  CompanySize,
  OrganizationDateFormat,
  OrganizationTimeFormat,
} from '../constants/organization';
import { OrganizationMemberRole, OrganizationMemberStatus } from '../constants/organizationMember';
import { OrganizationPermission } from '../constants/organizationPermissions';
import { OrganizationInvitationStatus } from '../constants/organizationInvitation';
import { MAX_UPLOADED_QUESTIONS, MAX_QUESTION_SET_QUESTION_TEXT_LENGTH, MAX_QUESTION_SET_REFERENCE_ANSWER_LENGTH } from '../constants/interview';
import { InstituteBranchStatus } from '../constants/instituteBranch';
import { InstituteCourseStatus } from '../constants/instituteCourse';
import { EmployerJobStatus, EmployerJobWorkplaceType, EmployerJobEmploymentType } from '../constants/employerJob';
import { EmployerJobHiringTeamRole } from '../constants/employerJobHiringTeam';
import { EmployerJobDescriptionSourceType, JD_RAW_TEXT_MIN_LENGTH, JD_RAW_TEXT_MAX_LENGTH } from '../constants/employerJobDescription';
import { EmployerCandidateSource, EmployerCandidateStatus } from '../constants/employerCandidate';
import { ALLOWED_RESUME_EXTENSIONS, MAX_RESUME_FILE_SIZE_BYTES, isAllowedResumeFile } from '../constants/employerCandidateResume';
import { MAX_PEOPLE_IMPORT_FILE_SIZE_BYTES, ALLOWED_PEOPLE_IMPORT_EXTENSIONS, isAllowedPeopleImportFile } from '../constants/institutePeopleImport';
import { EmployerJobApplicationSource, EmployerJobApplicationStatus } from '../constants/employerJobApplication';
import { InstituteBatchStatus } from '../constants/instituteBatch';
import { InstituteInterviewTemplateStatus } from '../constants/instituteInterviewTemplate';
import { InstituteStudentInterviewAssignmentStatus } from '../constants/instituteStudentInterviewAssignment';
import { DifficultyLevel } from '../services/OpenAIService';
import { InstituteStudentStatus } from '../constants/instituteStudent';
import { SUPPORTED_LANGUAGE_CODES } from '../config/languages';
import { INTERVIEW_CONVERSATION_MODE_VALUES } from '../constants/interviewConversation';

// Client-assignable roles — OWNER can never be assigned via this API; it
// only ever mirrors Organization.ownerUserId (see ensureOwnerMembership).
const ASSIGNABLE_MEMBER_ROLES = [
  OrganizationMemberRole.ADMIN,
  OrganizationMemberRole.TRAINER,
  OrganizationMemberRole.RECRUITER,
  OrganizationMemberRole.MEMBER,
];

const router = Router();

const CURRENT_YEAR = new Date().getFullYear();

// ============================================================================
// Shared field validators
// ============================================================================

const nameValidation = (optional: boolean) => {
  const chain = body('name');
  return (optional ? chain.optional() : chain.notEmpty().withMessage('Name is required'))
    .isString()
    .withMessage('Name must be a string')
    .trim()
    .isLength({ min: 1, max: 120 })
    .withMessage('Name must be between 1 and 120 characters');
};

const descriptionValidation = [
  body('description').optional().isString().trim().isLength({ max: 1000 }).withMessage('Description must be at most 1000 characters'),
];

const websiteValidation = [
  body('website').optional().isString().trim().isLength({ max: 300 }).withMessage('Website must be at most 300 characters'),
];

const logoUrlValidation = [
  body('logoUrl').optional().isString().trim().isLength({ max: 500 }).withMessage('logoUrl must be at most 500 characters'),
];

const contactValidation = [
  // QA-BL-159: '' clears the contact email (the service stores '' as unset); any other value must be an email.
  body('contactEmail')
    .optional()
    .isString()
    .withMessage('contactEmail must be a string')
    .bail()
    .if((value: string) => value.trim() !== '')
    .isEmail()
    .withMessage('contactEmail must be a valid email')
    .isLength({ max: 254 }),
  body('contactPhone').optional().isString().trim().isLength({ max: 30 }).withMessage('contactPhone must be at most 30 characters'),
];

const settingsValidation = [
  body('settings').optional().isObject().withMessage('settings must be an object'),
  body('settings.timezone').optional().isString().trim().isLength({ max: 100 }).withMessage('settings.timezone must be at most 100 characters'),
];

const instituteProfileValidation = [
  body('instituteProfile').optional().isObject().withMessage('instituteProfile must be an object'),
  body('instituteProfile.instituteKind').optional().isIn(Object.values(InstituteKind)).withMessage('Invalid instituteKind'),
  body('instituteProfile.affiliation').optional().isString().trim().isLength({ max: 200 }),
  body('instituteProfile.accreditation').optional().isString().trim().isLength({ max: 200 }),
  body('instituteProfile.establishedYear')
    .optional()
    .isInt({ min: 1800, max: CURRENT_YEAR })
    .withMessage(`establishedYear must be between 1800 and ${CURRENT_YEAR}`),
  body('instituteProfile.studentCount').optional().isInt({ min: 0 }).withMessage('studentCount must be a non-negative integer'),
  // Cross-field: only meaningful on create, where `type` is in the same body.
  body('instituteProfile').custom((value, { req }) => {
    if (value !== undefined && req.body.type === OrganizationType.COMPANY) {
      throw new Error('instituteProfile is not allowed when type is "company"');
    }
    return true;
  }),
];

const companyProfileValidation = [
  body('companyProfile').optional().isObject().withMessage('companyProfile must be an object'),
  body('companyProfile.industry').optional().isString().trim().isLength({ max: 120 }),
  body('companyProfile.companySize').optional().isIn(Object.values(CompanySize)).withMessage('Invalid companySize'),
  body('companyProfile.establishedYear')
    .optional()
    .isInt({ min: 1800, max: CURRENT_YEAR })
    .withMessage(`establishedYear must be between 1800 and ${CURRENT_YEAR}`),
  body('companyProfile').custom((value, { req }) => {
    if (value !== undefined && req.body.type === OrganizationType.INSTITUTE) {
      throw new Error('companyProfile is not allowed when type is "institute"');
    }
    return true;
  }),
];

// Sensitive/immutable fields must never be silently ignored on update — an
// explicit attempt to send them is rejected, not dropped.
const rejectImmutableFieldsValidation = [
  body('ownerUserId').not().exists().withMessage('ownerUserId cannot be set'),
  body('slug').not().exists().withMessage('slug cannot be set directly'),
  body('type').not().exists().withMessage('type cannot be changed after creation'),
  body('status').not().exists().withMessage('status cannot be changed via this endpoint'),
];

const createValidation = [
  nameValidation(false),
  body('type').notEmpty().withMessage('type is required').isIn(Object.values(OrganizationType)).withMessage('Invalid organization type'),
  ...descriptionValidation,
  ...websiteValidation,
  ...logoUrlValidation,
  ...contactValidation,
  ...settingsValidation,
  ...instituteProfileValidation,
  ...companyProfileValidation,
];

const updateValidation = [
  ...rejectImmutableFieldsValidation,
  nameValidation(true),
  ...descriptionValidation,
  ...websiteValidation,
  ...logoUrlValidation,
  ...contactValidation,
  ...settingsValidation,
  // Profile/type cross-check for update is enforced service-side (against
  // the org's existing, immutable type) rather than here — `type` is never
  // present in an update body for these to compare against.
  body('instituteProfile').optional().isObject().withMessage('instituteProfile must be an object'),
  body('instituteProfile.instituteKind').optional().isIn(Object.values(InstituteKind)).withMessage('Invalid instituteKind'),
  body('instituteProfile.affiliation').optional().isString().trim().isLength({ max: 200 }),
  body('instituteProfile.accreditation').optional().isString().trim().isLength({ max: 200 }),
  body('instituteProfile.establishedYear').optional().isInt({ min: 1800, max: CURRENT_YEAR }),
  body('instituteProfile.studentCount').optional().isInt({ min: 0 }),
  body('companyProfile').optional().isObject().withMessage('companyProfile must be an object'),
  body('companyProfile.industry').optional().isString().trim().isLength({ max: 120 }),
  body('companyProfile.companySize').optional().isIn(Object.values(CompanySize)).withMessage('Invalid companySize'),
  body('companyProfile.establishedYear').optional().isInt({ min: 1800, max: CURRENT_YEAR }),
];

const idValidation = [param('id').isMongoId().withMessage('Invalid organization ID')];

// ============================================================================
// Settings validators (9B) — flat body, no nested `settings` wrapper (the
// endpoint itself is already /settings). Only known fields accepted; at
// least one must be present.
// ============================================================================

const SETTINGS_FIELD_KEYS = ['timezone', 'locale', 'dateFormat', 'timeFormat', 'defaultInterviewLanguage'];

const updateSettingsValidation = [
  body('timezone')
    .optional()
    .isString()
    .withMessage('timezone must be a string')
    .trim()
    .isLength({ min: 1, max: 100 })
    .withMessage('timezone must be between 1 and 100 characters')
    .custom((value: string) => {
      try {
        // eslint-disable-next-line no-new
        new Intl.DateTimeFormat(undefined, { timeZone: value });
        return true;
      } catch {
        throw new Error('Invalid timezone');
      }
    }),
  body('locale').optional().isString().withMessage('locale must be a string').trim().isLength({ min: 1, max: 20 }).withMessage('locale must be between 1 and 20 characters'),
  body('dateFormat')
    .optional()
    .isIn(Object.values(OrganizationDateFormat))
    .withMessage(`dateFormat must be one of: ${Object.values(OrganizationDateFormat).join(', ')}`),
  body('timeFormat')
    .optional()
    .isIn(Object.values(OrganizationTimeFormat))
    .withMessage(`timeFormat must be one of: ${Object.values(OrganizationTimeFormat).join(', ')}`),
  body('defaultInterviewLanguage')
    .optional()
    .isIn(SUPPORTED_LANGUAGE_CODES)
    .withMessage(`defaultInterviewLanguage must be one of: ${SUPPORTED_LANGUAGE_CODES.join(', ')}`),
  body().custom((value) => {
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
      throw new Error('Request body must be an object');
    }
    const keys = Object.keys(value);
    const unknownKeys = keys.filter((key) => !SETTINGS_FIELD_KEYS.includes(key));
    if (unknownKeys.length > 0) {
      throw new Error(`Unknown setting field(s): ${unknownKeys.join(', ')}`);
    }
    if (keys.length === 0) {
      throw new Error('At least one setting field is required');
    }
    return true;
  }),
];

// ============================================================================
// Institute profile validators (10A) — flat body, no nested `instituteProfile`
// wrapper (the endpoint itself is already /institute-profile). Only known
// fields accepted; at least one must be present. instituteCode is
// deliberately NOT unique — different institutions/states may reuse codes.
// ============================================================================

const INSTITUTE_PROFILE_FIELD_KEYS = [
  'instituteKind',
  'officialName',
  'instituteCode',
  'affiliation',
  'accreditation',
  'universityName',
  'establishedYear',
  'studentCount',
  'description',
  'website',
  'placementEmail',
  'placementPhone',
];

const updateInstituteProfileValidation = [
  // QA-5: null clears the optional instituteKind / establishedYear / studentCount (the service unsets them); '' and any
  // other invalid value are still refused, the same convention as the company profile and the course/batch/student forms.
  body('instituteKind').optional({ values: 'null' }).isIn(Object.values(InstituteKind)).withMessage('Invalid instituteKind'),
  body('officialName')
    .optional()
    .isString()
    .withMessage('officialName must be a string')
    .trim()
    .isLength({ max: 200 })
    .withMessage('officialName must be at most 200 characters'),
  body('instituteCode')
    .optional()
    .isString()
    .withMessage('instituteCode must be a string')
    .trim()
    .isLength({ max: 50 })
    .withMessage('instituteCode must be at most 50 characters'),
  body('affiliation').optional().isString().trim().isLength({ max: 200 }).withMessage('affiliation must be at most 200 characters'),
  body('accreditation').optional().isString().trim().isLength({ max: 200 }).withMessage('accreditation must be at most 200 characters'),
  body('universityName')
    .optional()
    .isString()
    .withMessage('universityName must be a string')
    .trim()
    .isLength({ max: 200 })
    .withMessage('universityName must be at most 200 characters'),
  body('establishedYear')
    .optional({ values: 'null' })
    .isInt({ min: 1800, max: CURRENT_YEAR })
    .withMessage(`establishedYear must be between 1800 and ${CURRENT_YEAR}`),
  body('studentCount').optional({ values: 'null' }).isInt({ min: 0 }).withMessage('studentCount must be a non-negative integer'),
  body('description').optional().isString().trim().isLength({ max: 1500 }).withMessage('description must be at most 1500 characters'),
  body('website').optional().isString().trim().isLength({ max: 300 }).withMessage('website must be at most 300 characters'),
  // QA-BL-171: an empty (or blank) string clears the placement email, the same as the other optional text fields;
  // anything else must be a valid address. null and non-strings are still rejected.
  body('placementEmail')
    .optional()
    .isString()
    .withMessage('placementEmail must be a string')
    .bail()
    .if((value: string) => value.trim() !== '')
    .isEmail()
    .withMessage('placementEmail must be a valid email')
    .isLength({ max: 254 }),
  body('placementPhone').optional().isString().trim().isLength({ max: 30 }).withMessage('placementPhone must be at most 30 characters'),
  body().custom((value) => {
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
      throw new Error('Request body must be an object');
    }
    const keys = Object.keys(value);
    const unknownKeys = keys.filter((key) => !INSTITUTE_PROFILE_FIELD_KEYS.includes(key));
    if (unknownKeys.length > 0) {
      throw new Error(`Unknown institute profile field(s): ${unknownKeys.join(', ')}`);
    }
    if (keys.length === 0) {
      throw new Error('At least one institute profile field is required');
    }
    return true;
  }),
];

// ============================================================================
// Company profile validators (16A) — flat body, no nested `companyProfile`
// wrapper (the endpoint itself is already /company-profile). Only known
// fields accepted; at least one must be present. companyCode is
// deliberately NOT unique — different companies/subsidiaries may reuse
// codes, same as instituteCode.
// ============================================================================

const COMPANY_PROFILE_FIELD_KEYS = [
  'industry',
  'companySize',
  'establishedYear',
  'officialName',
  'companyCode',
  'description',
  'website',
  'careersUrl',
  'headquarters',
  'linkedinUrl',
  'hiringEmail',
  'hiringPhone',
];

const updateCompanyProfileValidation = [
  body('industry').optional().isString().withMessage('industry must be a string').trim().isLength({ max: 120 }).withMessage('industry must be at most 120 characters'),
  // QA-5: null clears the optional companySize / establishedYear (the service unsets them); any other value is validated as before.
  body('companySize').optional({ values: 'null' }).isIn(Object.values(CompanySize)).withMessage('Invalid companySize'),
  body('establishedYear')
    .optional({ values: 'null' })
    .isInt({ min: 1800, max: CURRENT_YEAR })
    .withMessage(`establishedYear must be between 1800 and ${CURRENT_YEAR}`),
  body('officialName')
    .optional()
    .isString()
    .withMessage('officialName must be a string')
    .trim()
    .isLength({ max: 200 })
    .withMessage('officialName must be at most 200 characters'),
  body('companyCode')
    .optional()
    .isString()
    .withMessage('companyCode must be a string')
    .trim()
    .isLength({ max: 50 })
    .withMessage('companyCode must be at most 50 characters'),
  body('description').optional().isString().trim().isLength({ max: 1500 }).withMessage('description must be at most 1500 characters'),
  // QA-BL-280: '' clears these optional fields (the service stores '' as unset, like the other text fields); any other
  // value must still be a valid URL / email, and null or non-strings are still refused.
  body('website').optional().isString().withMessage('website must be a string').trim().isLength({ max: 300 }).withMessage('website must be at most 300 characters').if((value: string) => value !== '').isURL().withMessage('website must be a valid URL'),
  body('careersUrl').optional().isString().withMessage('careersUrl must be a string').trim().isLength({ max: 300 }).withMessage('careersUrl must be at most 300 characters').if((value: string) => value !== '').isURL().withMessage('careersUrl must be a valid URL'),
  body('headquarters').optional().isString().trim().isLength({ max: 200 }).withMessage('headquarters must be at most 200 characters'),
  body('linkedinUrl').optional().isString().withMessage('linkedinUrl must be a string').trim().isLength({ max: 300 }).withMessage('linkedinUrl must be at most 300 characters').if((value: string) => value !== '').isURL().withMessage('linkedinUrl must be a valid URL'),
  body('hiringEmail')
    .optional()
    .isString()
    .withMessage('hiringEmail must be a string')
    .bail()
    .if((value: string) => value.trim() !== '')
    .isEmail()
    .withMessage('hiringEmail must be a valid email')
    .isLength({ max: 254 }),
  body('hiringPhone').optional().isString().trim().isLength({ max: 30 }).withMessage('hiringPhone must be at most 30 characters'),
  body().custom((value) => {
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
      throw new Error('Request body must be an object');
    }
    const keys = Object.keys(value);
    const unknownKeys = keys.filter((key) => !COMPANY_PROFILE_FIELD_KEYS.includes(key));
    if (unknownKeys.length > 0) {
      throw new Error(`Unknown company profile field(s): ${unknownKeys.join(', ')}`);
    }
    if (keys.length === 0) {
      throw new Error('At least one company profile field is required');
    }
    return true;
  }),
];

// ============================================================================
// Institute branch validators (10B) — institute-only sub-resource. `status`
// is never a body-mutable field (rejected explicitly on create/update) —
// DELETE is the only status transition (soft deactivate); `status` remains a
// valid list-query filter.
// ============================================================================

const branchIdValidation = [param('branchId').isMongoId().withMessage('Invalid branch ID')];

const listBranchesValidation = [
  query('page').optional().isInt({ min: 1 }).withMessage('Page must be a positive integer'),
  query('limit').optional().isInt({ min: 1, max: 100 }).withMessage('Limit must be between 1 and 100'),
  query('status').optional().isIn(Object.values(InstituteBranchStatus)).withMessage('Invalid status'),
];

const BRANCH_FIELD_KEYS = [
  'name',
  'code',
  'addressLine1',
  'addressLine2',
  'city',
  'state',
  'country',
  'postalCode',
  'contactEmail',
  'contactPhone',
];

const rejectBranchImmutableFieldsValidation = [
  body('organizationId').not().exists().withMessage('organizationId cannot be set'),
  body('status').not().exists().withMessage('status cannot be changed directly — use DELETE to deactivate a branch'),
];

const branchOptionalFieldValidators = [
  body('code').optional().isString().withMessage('code must be a string').trim().isLength({ max: 50 }).withMessage('code must be at most 50 characters'),
  body('addressLine1').optional().isString().trim().isLength({ max: 200 }).withMessage('addressLine1 must be at most 200 characters'),
  body('addressLine2').optional().isString().trim().isLength({ max: 200 }).withMessage('addressLine2 must be at most 200 characters'),
  body('city').optional().isString().trim().isLength({ max: 100 }).withMessage('city must be at most 100 characters'),
  body('state').optional().isString().trim().isLength({ max: 100 }).withMessage('state must be at most 100 characters'),
  body('country').optional().isString().trim().isLength({ max: 100 }).withMessage('country must be at most 100 characters'),
  body('postalCode').optional().isString().trim().isLength({ max: 20 }).withMessage('postalCode must be at most 20 characters'),
  // QA-BL-350: the branch form sends every blank optional field as ''. Same rule as the organization contact email
  // (QA-BL-159): '' means "not provided" / clears it (InstituteBranchService stores it as unset); any other value
  // must be an email.
  body('contactEmail')
    .optional()
    .isString()
    .withMessage('contactEmail must be a string')
    .bail()
    .if((value: string) => value.trim() !== '')
    .isEmail()
    .withMessage('contactEmail must be a valid email')
    .isLength({ max: 254 }),
  body('contactPhone').optional().isString().trim().isLength({ max: 30 }).withMessage('contactPhone must be at most 30 characters'),
];

const createBranchValidation = [
  ...rejectBranchImmutableFieldsValidation,
  body('name')
    .notEmpty()
    .withMessage('name is required')
    .isString()
    .withMessage('name must be a string')
    .trim()
    .isLength({ min: 1, max: 150 })
    .withMessage('name must be between 1 and 150 characters'),
  ...branchOptionalFieldValidators,
];

const updateBranchValidation = [
  ...rejectBranchImmutableFieldsValidation,
  body('name')
    .optional()
    .isString()
    .withMessage('name must be a string')
    .trim()
    .isLength({ min: 1, max: 150 })
    .withMessage('name must be between 1 and 150 characters'),
  ...branchOptionalFieldValidators,
  body().custom((value) => {
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
      throw new Error('Request body must be an object');
    }
    const keys = Object.keys(value);
    const unknownKeys = keys.filter((key) => !BRANCH_FIELD_KEYS.includes(key));
    if (unknownKeys.length > 0) {
      throw new Error(`Unknown branch field(s): ${unknownKeys.join(', ')}`);
    }
    if (keys.length === 0) {
      throw new Error('At least one field is required');
    }
    return true;
  }),
];

// ============================================================================
// Institute course validators (10C) — institute-only sub-resource, mirrors
// the branch validators. `status` is never body-mutable (DELETE is the only
// status transition); `branchId` accepts `null` to clear the association —
// service-side revalidates any non-null branchId against the same organization.
// ============================================================================

const courseIdValidation = [param('courseId').isMongoId().withMessage('Invalid course ID')];

const listCoursesValidation = [
  query('page').optional().isInt({ min: 1 }).withMessage('Page must be a positive integer'),
  query('limit').optional().isInt({ min: 1, max: 100 }).withMessage('Limit must be between 1 and 100'),
  query('status').optional().isIn(Object.values(InstituteCourseStatus)).withMessage('Invalid status'),
  query('branchId').optional().isMongoId().withMessage('Invalid branch ID'),
];

const COURSE_FIELD_KEYS = ['name', 'branchId', 'code', 'description', 'durationMonths'];

const rejectCourseImmutableFieldsValidation = [
  body('organizationId').not().exists().withMessage('organizationId cannot be set'),
  body('status').not().exists().withMessage('status cannot be changed directly — use DELETE to deactivate a course'),
];

// QA-BL-069: the institute course/batch/student forms send a blank optional field as null. `.optional()` only skips
// undefined, so null used to fail the type check (400). null now means "not provided" on create and "clear" on
// update (handled in the services); required fields (name, courseId, firstName) are unchanged.
const courseOptionalFieldValidators = [
  body('branchId').optional({ nullable: true }).isMongoId().withMessage('branchId must be a valid ID'),
  body('code').optional({ nullable: true }).isString().withMessage('code must be a string').trim().isLength({ max: 50 }).withMessage('code must be at most 50 characters'),
  body('description').optional({ nullable: true }).isString().trim().isLength({ max: 1000 }).withMessage('description must be at most 1000 characters'),
  body('durationMonths').optional({ nullable: true }).isInt({ min: 1 }).withMessage('durationMonths must be a positive integer'),
];

const createCourseValidation = [
  ...rejectCourseImmutableFieldsValidation,
  body('name')
    .notEmpty()
    .withMessage('name is required')
    .isString()
    .withMessage('name must be a string')
    .trim()
    .isLength({ min: 1, max: 150 })
    .withMessage('name must be between 1 and 150 characters'),
  ...courseOptionalFieldValidators,
];

const updateCourseValidation = [
  ...rejectCourseImmutableFieldsValidation,
  body('name')
    .optional()
    .isString()
    .withMessage('name must be a string')
    .trim()
    .isLength({ min: 1, max: 150 })
    .withMessage('name must be between 1 and 150 characters'),
  ...courseOptionalFieldValidators,
  body().custom((value) => {
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
      throw new Error('Request body must be an object');
    }
    const keys = Object.keys(value);
    const unknownKeys = keys.filter((key) => !COURSE_FIELD_KEYS.includes(key));
    if (unknownKeys.length > 0) {
      throw new Error(`Unknown course field(s): ${unknownKeys.join(', ')}`);
    }
    if (keys.length === 0) {
      throw new Error('At least one field is required');
    }
    return true;
  }),
];

// ============================================================================
// Institute batch validators (11A) — institute-only sub-resource, mirrors
// the course validators. `status` is never body-mutable (DELETE is the only
// status transition); `branchId` accepts `null` to clear the association.
// courseId/branchId relationship consistency (same-org, and branch must
// match a branch-scoped course) is enforced service-side, not here.
// ============================================================================

const batchIdValidation = [param('batchId').isMongoId().withMessage('Invalid batch ID')];

const listBatchesValidation = [
  query('page').optional().isInt({ min: 1 }).withMessage('Page must be a positive integer'),
  query('limit').optional().isInt({ min: 1, max: 100 }).withMessage('Limit must be between 1 and 100'),
  query('status').optional().isIn(Object.values(InstituteBatchStatus)).withMessage('Invalid status'),
  query('courseId').optional().isMongoId().withMessage('Invalid course ID'),
  query('branchId').optional().isMongoId().withMessage('Invalid branch ID'),
];

const BATCH_FIELD_KEYS = ['name', 'courseId', 'branchId', 'code', 'academicYear', 'startDate', 'endDate', 'capacity'];

const rejectBatchImmutableFieldsValidation = [
  body('organizationId').not().exists().withMessage('organizationId cannot be set'),
  body('status').not().exists().withMessage('status cannot be changed directly — use DELETE to deactivate a batch'),
];

const batchOptionalFieldValidators = [
  body('branchId').optional({ nullable: true }).isMongoId().withMessage('branchId must be a valid ID'),
  body('code').optional({ nullable: true }).isString().withMessage('code must be a string').trim().isLength({ max: 50 }).withMessage('code must be at most 50 characters'),
  body('academicYear').optional({ nullable: true }).isString().withMessage('academicYear must be a string').trim().isLength({ max: 20 }).withMessage('academicYear must be at most 20 characters'),
  body('startDate').optional({ nullable: true }).isISO8601().withMessage('startDate must be a valid date').toDate(),
  body('endDate').optional({ nullable: true }).isISO8601().withMessage('endDate must be a valid date').toDate(),
  body('capacity').optional({ nullable: true }).isInt({ min: 1 }).withMessage('capacity must be a positive integer'),
];

const createBatchValidation = [
  ...rejectBatchImmutableFieldsValidation,
  body('name')
    .notEmpty()
    .withMessage('name is required')
    .isString()
    .withMessage('name must be a string')
    .trim()
    .isLength({ min: 1, max: 150 })
    .withMessage('name must be between 1 and 150 characters'),
  body('courseId').notEmpty().withMessage('courseId is required').isMongoId().withMessage('courseId must be a valid ID'),
  ...batchOptionalFieldValidators,
];

const updateBatchValidation = [
  ...rejectBatchImmutableFieldsValidation,
  body('name')
    .optional()
    .isString()
    .withMessage('name must be a string')
    .trim()
    .isLength({ min: 1, max: 150 })
    .withMessage('name must be between 1 and 150 characters'),
  body('courseId').optional().isMongoId().withMessage('courseId must be a valid ID'),
  ...batchOptionalFieldValidators,
  body().custom((value) => {
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
      throw new Error('Request body must be an object');
    }
    const keys = Object.keys(value);
    const unknownKeys = keys.filter((key) => !BATCH_FIELD_KEYS.includes(key));
    if (unknownKeys.length > 0) {
      throw new Error(`Unknown batch field(s): ${unknownKeys.join(', ')}`);
    }
    if (keys.length === 0) {
      throw new Error('At least one field is required');
    }
    return true;
  }),
];

// ============================================================================
// Institute student validators (11B) — institute-only sub-resource, mirrors
// the batch validators. `status` is never body-mutable (DELETE is the only
// status transition); `batchId`/`courseId`/`branchId` each accept `null` to
// clear. Cross-reference consistency (same-org, and batch-derived
// course/branch matching) is enforced service-side, not here.
// ============================================================================

const studentIdValidation = [param('studentId').isMongoId().withMessage('Invalid student ID')];

const listStudentsValidation = [
  query('page').optional().isInt({ min: 1 }).withMessage('Page must be a positive integer'),
  query('limit').optional().isInt({ min: 1, max: 100 }).withMessage('Limit must be between 1 and 100'),
  query('status').optional().isIn(Object.values(InstituteStudentStatus)).withMessage('Invalid status'),
  query('batchId').optional().isMongoId().withMessage('Invalid batch ID'),
  query('courseId').optional().isMongoId().withMessage('Invalid course ID'),
  query('branchId').optional().isMongoId().withMessage('Invalid branch ID'),
  query('search').optional().isString().trim().isLength({ max: 150 }).withMessage('search must be at most 150 characters'),
];

const STUDENT_FIELD_KEYS = [
  'firstName',
  'lastName',
  'email',
  'phone',
  'enrollmentNumber',
  'graduationYear',
  'batchId',
  'courseId',
  'branchId',
];

const rejectStudentImmutableFieldsValidation = [
  body('organizationId').not().exists().withMessage('organizationId cannot be set'),
  body('status').not().exists().withMessage('status cannot be changed directly — use DELETE to deactivate a student'),
];

const studentOptionalFieldValidators = [
  body('lastName').optional({ nullable: true }).isString().trim().isLength({ max: 100 }).withMessage('lastName must be at most 100 characters'),
  body('email').optional({ nullable: true }).isEmail().withMessage('email must be a valid email').isLength({ max: 254 }),
  body('phone').optional({ nullable: true }).isString().trim().isLength({ max: 30 }).withMessage('phone must be at most 30 characters'),
  body('enrollmentNumber').optional({ nullable: true }).isString().withMessage('enrollmentNumber must be a string').trim().isLength({ max: 100 }).withMessage('enrollmentNumber must be at most 100 characters'),
  body('graduationYear')
    .optional({ nullable: true })
    .isInt({ min: 1900, max: CURRENT_YEAR + 10 })
    .withMessage(`graduationYear must be between 1900 and ${CURRENT_YEAR + 10}`),
  body('batchId').optional({ nullable: true }).isMongoId().withMessage('batchId must be a valid ID'),
  body('courseId').optional({ nullable: true }).isMongoId().withMessage('courseId must be a valid ID'),
  body('branchId').optional({ nullable: true }).isMongoId().withMessage('branchId must be a valid ID'),
];

const createStudentValidation = [
  ...rejectStudentImmutableFieldsValidation,
  body('firstName')
    .notEmpty()
    .withMessage('firstName is required')
    .isString()
    .withMessage('firstName must be a string')
    .trim()
    .isLength({ min: 1, max: 100 })
    .withMessage('firstName must be between 1 and 100 characters'),
  ...studentOptionalFieldValidators,
];

const updateStudentValidation = [
  ...rejectStudentImmutableFieldsValidation,
  body('firstName')
    .optional()
    .isString()
    .withMessage('firstName must be a string')
    .trim()
    .isLength({ min: 1, max: 100 })
    .withMessage('firstName must be between 1 and 100 characters'),
  ...studentOptionalFieldValidators,
  body().custom((value) => {
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
      throw new Error('Request body must be an object');
    }
    const keys = Object.keys(value);
    const unknownKeys = keys.filter((key) => !STUDENT_FIELD_KEYS.includes(key));
    if (unknownKeys.length > 0) {
      throw new Error(`Unknown student field(s): ${unknownKeys.join(', ')}`);
    }
    if (keys.length === 0) {
      throw new Error('At least one field is required');
    }
    return true;
  }),
];

// ============================================================================
// Bulk student import validators (11D) — a lightweight, type/format-only
// outer layer; the real relationship resolution, normalization, and
// duplicate handling all happen service-side per row (reused from the
// single-create path), so this deliberately doesn't re-derive that logic.
// ============================================================================

const BULK_STUDENTS_MAX = 200;

const bulkCreateStudentsValidation = [
  body('students')
    .isArray({ min: 1, max: BULK_STUDENTS_MAX })
    .withMessage(`students must be an array of 1 to ${BULK_STUDENTS_MAX} items`),
  body('students.*.organizationId').not().exists().withMessage('organizationId cannot be set'),
  body('students.*.status').not().exists().withMessage('status cannot be set'),
  body('students.*.userId').not().exists().withMessage('userId cannot be set via bulk import'),
  body('students.*.firstName')
    .exists({ checkFalsy: true })
    .withMessage('firstName is required')
    .isString()
    .withMessage('firstName must be a string')
    .isLength({ max: 100 })
    .withMessage('firstName must be at most 100 characters'),
  body('students.*.lastName').optional().isString().isLength({ max: 100 }).withMessage('lastName must be at most 100 characters'),
  body('students.*.email').optional().isEmail().withMessage('email must be a valid email').isLength({ max: 254 }),
  body('students.*.phone').optional().isString().isLength({ max: 30 }).withMessage('phone must be at most 30 characters'),
  body('students.*.enrollmentNumber')
    .optional()
    .isString()
    .isLength({ max: 100 })
    .withMessage('enrollmentNumber must be at most 100 characters'),
  body('students.*.graduationYear')
    .optional()
    .isInt({ min: 1900, max: CURRENT_YEAR + 10 })
    .withMessage(`graduationYear must be between 1900 and ${CURRENT_YEAR + 10}`),
  body('students.*.batchId').optional().isMongoId().withMessage('batchId must be a valid ID'),
  body('students.*.courseId').optional().isMongoId().withMessage('courseId must be a valid ID'),
  body('students.*.branchId').optional().isMongoId().withMessage('branchId must be a valid ID'),
];

// ============================================================================
// Bulk student assignment validators (11E) — one target batch/course/branch
// applied to many students. `studentIds` uniqueness is handled service-side
// (deduped, not rejected) — only array shape/format is checked here.
// ============================================================================

const BULK_ASSIGN_MAX = 200;
const ASSIGN_FIELD_KEYS = ['studentIds', 'batchId', 'courseId', 'branchId'];

const bulkAssignStudentsValidation = [
  body('studentIds')
    .isArray({ min: 1, max: BULK_ASSIGN_MAX })
    .withMessage(`studentIds must be an array of 1 to ${BULK_ASSIGN_MAX} items`),
  body('studentIds.*').isMongoId().withMessage('Each studentId must be a valid ID'),
  body('batchId').optional({ nullable: true }).isMongoId().withMessage('batchId must be a valid ID'),
  body('courseId').optional({ nullable: true }).isMongoId().withMessage('courseId must be a valid ID'),
  body('branchId').optional({ nullable: true }).isMongoId().withMessage('branchId must be a valid ID'),
  body().custom((value) => {
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
      throw new Error('Request body must be an object');
    }
    const keys = Object.keys(value);
    const unknownKeys = keys.filter((key) => !ASSIGN_FIELD_KEYS.includes(key));
    if (unknownKeys.length > 0) {
      throw new Error(`Unknown field(s): ${unknownKeys.join(', ')}`);
    }
    if (value.batchId === undefined && value.courseId === undefined && value.branchId === undefined) {
      throw new Error('At least one of batchId, courseId, or branchId is required');
    }
    return true;
  }),
];

// ============================================================================
// Institute trainer validators (12A) — trainer identity is the EXISTING
// OrganizationMember (role TRAINER); only the optional profile metadata is
// mutable here. Membership role/status are never accepted on this profile
// endpoint — that stays the members API's job (8B/8D), not duplicated here.
// ============================================================================

const trainerMembershipIdValidation = [param('membershipId').isMongoId().withMessage('Invalid membership ID')];

const listTrainersValidation = [
  query('page').optional().isInt({ min: 1 }).withMessage('Page must be a positive integer'),
  query('limit').optional().isInt({ min: 1, max: 100 }).withMessage('Limit must be between 1 and 100'),
  query('status').optional().isIn(Object.values(OrganizationMemberStatus)).withMessage('Invalid status'),
  query('search').optional().isString().trim().isLength({ max: 150 }).withMessage('search must be at most 150 characters'),
];

const TRAINER_PROFILE_FIELD_KEYS = ['employeeCode', 'designation', 'department', 'specialization', 'bio'];

const updateTrainerProfileValidation = [
  body('employeeCode')
    .optional()
    .isString()
    .withMessage('employeeCode must be a string')
    .trim()
    .isLength({ max: 50 })
    .withMessage('employeeCode must be at most 50 characters'),
  body('designation').optional().isString().trim().isLength({ max: 150 }).withMessage('designation must be at most 150 characters'),
  body('department').optional().isString().trim().isLength({ max: 150 }).withMessage('department must be at most 150 characters'),
  body('specialization').optional().isArray({ max: 30 }).withMessage('specialization must be an array of at most 30 items'),
  body('specialization.*')
    .isString()
    .withMessage('Each specialization must be a string')
    .trim()
    .isLength({ min: 1, max: 100 })
    .withMessage('Each specialization must be between 1 and 100 characters'),
  body('bio').optional().isString().trim().isLength({ max: 1000 }).withMessage('bio must be at most 1000 characters'),
  body().custom((value) => {
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
      throw new Error('Request body must be an object');
    }
    const keys = Object.keys(value);
    const unknownKeys = keys.filter((key) => !TRAINER_PROFILE_FIELD_KEYS.includes(key));
    if (unknownKeys.length > 0) {
      throw new Error(`Unknown field(s): ${unknownKeys.join(', ')}`);
    }
    if (keys.length === 0) {
      throw new Error('At least one field is required');
    }
    return true;
  }),
];

const inviteTrainerValidation = [
  body('email').notEmpty().withMessage('email is required').isEmail().withMessage('email must be valid').isLength({ max: 254 }),
  body('name').optional().isString().trim().isLength({ max: 50 }).withMessage('name must be at most 50 characters'),
];

const listTrainerInvitationsValidation = [
  query('page').optional().isInt({ min: 1 }).withMessage('Page must be a positive integer'),
  query('limit').optional().isInt({ min: 1, max: 100 }).withMessage('Limit must be between 1 and 100'),
  query('status').optional().isIn(Object.values(OrganizationInvitationStatus)).withMessage('Invalid status'),
];

// ============================================================================
// Trainer assignment validators (12B) — links a trainer to exactly one
// target (courseId XOR batchId). Same-org ownership of the target and the
// trainer's ACTIVE status are enforced service-side, not here.
// ============================================================================

const trainerAssignmentIdValidation = [param('assignmentId').isMongoId().withMessage('Invalid assignment ID')];

const listTrainerAssignmentsValidation = [
  query('page').optional().isInt({ min: 1 }).withMessage('Page must be a positive integer'),
  query('limit').optional().isInt({ min: 1, max: 100 }).withMessage('Limit must be between 1 and 100'),
];

const createTrainerAssignmentValidation = [
  body('courseId').optional().isMongoId().withMessage('courseId must be a valid ID'),
  body('batchId').optional().isMongoId().withMessage('batchId must be a valid ID'),
  body().custom((value) => {
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
      throw new Error('Request body must be an object');
    }
    const hasCourse = value.courseId !== undefined && value.courseId !== null;
    const hasBatch = value.batchId !== undefined && value.batchId !== null;
    if (hasCourse === hasBatch) {
      throw new Error('Provide exactly one of courseId or batchId');
    }
    return true;
  }),
];

// ============================================================================
// Institute interview template validators (12C) — references an EXISTING
// QuestionSet by id only; question content is never accepted here.
// courseId/batchId relationship consistency (same-org, batch's own courseId
// authoritative) is enforced service-side, not here. `status` is never
// body-mutable (DELETE is the only status transition).
// ============================================================================

// ============================================================================
// Organization-scoped Question Set validators (UI-05 unblock) — separate
// surface from the personal /question-sets routes; mirrors that route's own
// validation exactly (name/description/questions) so both surfaces agree on
// one content contract.
// ============================================================================

const questionSetIdValidation = [param('questionSetId').isMongoId().withMessage('Invalid question set ID')];

const listOrgQuestionSetsValidation = [
  query('page').optional().isInt({ min: 1 }).withMessage('Page must be a positive integer'),
  query('limit').optional().isInt({ min: 1, max: 100 }).withMessage('Limit must be between 1 and 100'),
];

const orgQuestionSetNameValidation = (optional: boolean) => {
  const chain = body('name');
  return (optional ? chain.optional() : chain.notEmpty().withMessage('Name is required'))
    .isString()
    .withMessage('Name must be a string')
    .trim()
    .isLength({ min: 1, max: 100 })
    .withMessage('Name must be between 1 and 100 characters');
};

const orgQuestionSetDescriptionValidation = [
  body('description')
    .optional()
    .isString()
    .withMessage('Description must be a string')
    .trim()
    .isLength({ max: 500 })
    .withMessage('Description must be at most 500 characters'),
];

const orgQuestionSetItemsValidation = [
  body('questions.*.questionText')
    .isString()
    .withMessage('Each question requires questionText as a string')
    .notEmpty()
    .withMessage('Each question requires non-empty questionText')
    .isLength({ max: MAX_QUESTION_SET_QUESTION_TEXT_LENGTH })
    .withMessage(`questionText cannot exceed ${MAX_QUESTION_SET_QUESTION_TEXT_LENGTH} characters`),
  body('questions.*.referenceAnswer')
    .optional()
    .isString()
    .withMessage('referenceAnswer must be a string')
    .isLength({ max: MAX_QUESTION_SET_REFERENCE_ANSWER_LENGTH })
    .withMessage(`referenceAnswer cannot exceed ${MAX_QUESTION_SET_REFERENCE_ANSWER_LENGTH} characters`),
];

const createOrgQuestionSetValidation = [
  orgQuestionSetNameValidation(false),
  ...orgQuestionSetDescriptionValidation,
  body('questions')
    .isArray({ min: 1, max: MAX_UPLOADED_QUESTIONS })
    .withMessage(`questions must be an array of 1 to ${MAX_UPLOADED_QUESTIONS} items`),
  ...orgQuestionSetItemsValidation,
];

const updateOrgQuestionSetValidation = [
  orgQuestionSetNameValidation(true),
  ...orgQuestionSetDescriptionValidation,
  body('questions')
    .optional()
    .isArray({ min: 1, max: MAX_UPLOADED_QUESTIONS })
    .withMessage(`questions must be an array of 1 to ${MAX_UPLOADED_QUESTIONS} items`),
  ...orgQuestionSetItemsValidation,
];

const templateIdValidation = [param('templateId').isMongoId().withMessage('Invalid template ID')];

const listTemplatesValidation = [
  query('page').optional().isInt({ min: 1 }).withMessage('Page must be a positive integer'),
  query('limit').optional().isInt({ min: 1, max: 100 }).withMessage('Limit must be between 1 and 100'),
  query('status').optional().isIn(Object.values(InstituteInterviewTemplateStatus)).withMessage('Invalid status'),
  query('courseId').optional().isMongoId().withMessage('Invalid course ID'),
  query('batchId').optional().isMongoId().withMessage('Invalid batch ID'),
];

const TEMPLATE_FIELD_KEYS = ['name', 'description', 'questionSetId', 'courseId', 'batchId', 'interviewConfig', 'conversationPolicy'];

const rejectTemplateImmutableFieldsValidation = [
  body('organizationId').not().exists().withMessage('organizationId cannot be set'),
  body('status').not().exists().withMessage('status cannot be changed directly — use DELETE to deactivate a template'),
];

const templateOptionalFieldValidators = [
  // QA-BL-290: the template form sends a blank description as null (like courseId/batchId/interviewConfig); null now
  // means "not provided" on create and "clear" on update. Non-strings other than null are still refused.
  body('description').optional({ values: 'null' }).isString().withMessage('description must be a string').trim().isLength({ max: 1000 }).withMessage('description must be at most 1000 characters'),
  body('courseId').optional({ nullable: true }).isMongoId().withMessage('courseId must be a valid ID'),
  body('batchId').optional({ nullable: true }).isMongoId().withMessage('batchId must be a valid ID'),
  body('interviewConfig').optional({ nullable: true }).isObject().withMessage('interviewConfig must be an object'),
  body('interviewConfig.difficulty').optional().isIn(Object.values(DifficultyLevel)).withMessage('Invalid difficulty'),
  body('interviewConfig.style').optional().isString().trim().isLength({ max: 100 }).withMessage('style must be at most 100 characters'),
  body('interviewConfig.language').optional().isIn(SUPPORTED_LANGUAGE_CODES).withMessage('Invalid language'),
  body('interviewConfig.questionLimit')
    .optional()
    .isInt({ min: 1, max: 50 })
    .withMessage('questionLimit must be between 1 and 50'),
  // Interview Experience 2.0 — optional conversation policy (API only, no UI). null clears it.
  body('conversationPolicy')
    .optional({ nullable: true })
    .isObject()
    .withMessage('conversationPolicy must be an object')
    .bail()
    .custom((value) => {
      const unknownKeys = Object.keys(value).filter((key) => !['defaultMode', 'allowModeSwitch', 'allowAutoSubmit'].includes(key));
      if (unknownKeys.length > 0) throw new Error(`Unknown conversationPolicy field(s): ${unknownKeys.join(', ')}`);
      return true;
    }),
  body('conversationPolicy.defaultMode')
    .optional()
    .isIn(INTERVIEW_CONVERSATION_MODE_VALUES)
    .withMessage(`conversationPolicy.defaultMode must be one of: ${INTERVIEW_CONVERSATION_MODE_VALUES.join(', ')}`),
  body('conversationPolicy.allowModeSwitch').optional().isBoolean({ strict: true }).withMessage('conversationPolicy.allowModeSwitch must be a boolean'),
  body('conversationPolicy.allowAutoSubmit').optional().isBoolean({ strict: true }).withMessage('conversationPolicy.allowAutoSubmit must be a boolean'),
];

const createTemplateValidation = [
  ...rejectTemplateImmutableFieldsValidation,
  body('name')
    .notEmpty()
    .withMessage('name is required')
    .isString()
    .withMessage('name must be a string')
    .trim()
    .isLength({ min: 1, max: 150 })
    .withMessage('name must be between 1 and 150 characters'),
  body('questionSetId')
    .notEmpty()
    .withMessage('questionSetId is required')
    .isMongoId()
    .withMessage('questionSetId must be a valid ID'),
  ...templateOptionalFieldValidators,
];

const updateTemplateValidation = [
  ...rejectTemplateImmutableFieldsValidation,
  body('name')
    .optional()
    .isString()
    .withMessage('name must be a string')
    .trim()
    .isLength({ min: 1, max: 150 })
    .withMessage('name must be between 1 and 150 characters'),
  body('questionSetId').optional().isMongoId().withMessage('questionSetId must be a valid ID'),
  ...templateOptionalFieldValidators,
  body().custom((value) => {
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
      throw new Error('Request body must be an object');
    }
    const keys = Object.keys(value);
    const unknownKeys = keys.filter((key) => !TEMPLATE_FIELD_KEYS.includes(key));
    if (unknownKeys.length > 0) {
      throw new Error(`Unknown field(s): ${unknownKeys.join(', ')}`);
    }
    if (keys.length === 0) {
      throw new Error('At least one field is required');
    }
    return true;
  }),
];

// ============================================================================
// Student interview assignment validators (12D) — assigns an EXISTING
// active template to EXISTING active students. `assignedByMembershipId` is
// never accepted here — it's always the trusted caller's own membership id
// (organizationContext.member._id), set service-side. Template/student
// scope-compatibility is enforced service-side, not here.
// ============================================================================

const ASSIGN_INTERVIEW_MAX_STUDENTS = 200;

const assignInterviewValidation = [
  body('organizationId').not().exists().withMessage('organizationId cannot be set'),
  body('assignedByMembershipId').not().exists().withMessage('assignedByMembershipId cannot be set'),
  body('status').not().exists().withMessage('status cannot be set'),
  body('templateId').notEmpty().withMessage('templateId is required').isMongoId().withMessage('templateId must be a valid ID'),
  body('studentIds')
    .isArray({ min: 1, max: ASSIGN_INTERVIEW_MAX_STUDENTS })
    .withMessage(`studentIds must be an array of 1 to ${ASSIGN_INTERVIEW_MAX_STUDENTS} items`),
  body('studentIds.*').isMongoId().withMessage('Each studentId must be a valid ID'),
  body('dueAt').optional({ nullable: true }).isISO8601().withMessage('dueAt must be a valid date').toDate(),
  body('instructions').optional().isString().trim().isLength({ max: 1000 }).withMessage('instructions must be at most 1000 characters'),
];

const listInterviewAssignmentsValidation = [
  query('page').optional().isInt({ min: 1 }).withMessage('Page must be a positive integer'),
  query('limit').optional().isInt({ min: 1, max: 100 }).withMessage('Limit must be between 1 and 100'),
  query('studentId').optional().isMongoId().withMessage('Invalid student ID'),
  query('templateId').optional().isMongoId().withMessage('Invalid template ID'),
  query('status').optional().isIn(Object.values(InstituteStudentInterviewAssignmentStatus)).withMessage('Invalid status'),
];

const assignmentIdValidation = [param('assignmentId').isMongoId().withMessage('Invalid assignment ID')];

const listValidation = [
  query('page').optional().isInt({ min: 1 }).withMessage('Page must be a positive integer'),
  query('limit').optional().isInt({ min: 1, max: 100 }).withMessage('Limit must be between 1 and 100'),
  query('type').optional().isIn(Object.values(OrganizationType)).withMessage('Invalid organization type'),
  query('status').optional().isIn(Object.values(OrganizationStatus)).withMessage('Invalid organization status'),
];

// ============================================================================
// Member validators (8B) — owner-only management, no invitations/RBAC yet
// ============================================================================

const organizationIdValidation = [param('organizationId').isMongoId().withMessage('Invalid organization ID')];
const memberIdValidation = [param('memberId').isMongoId().withMessage('Invalid member ID')];

const listMembersValidation = [
  query('page').optional().isInt({ min: 1 }).withMessage('Page must be a positive integer'),
  query('limit').optional().isInt({ min: 1, max: 100 }).withMessage('Limit must be between 1 and 100'),
  // Full role enum (including owner) is fine for filtering a list.
  query('role').optional().isIn(Object.values(OrganizationMemberRole)).withMessage('Invalid role'),
  query('status').optional().isIn(Object.values(OrganizationMemberStatus)).withMessage('Invalid status'),
];

const addMemberValidation = [
  body('userId').notEmpty().withMessage('userId is required').isMongoId().withMessage('userId must be a valid ID'),
  body('role')
    .notEmpty()
    .withMessage('role is required')
    .isIn(ASSIGNABLE_MEMBER_ROLES)
    .withMessage(`role must be one of: ${ASSIGNABLE_MEMBER_ROLES.join(', ')}`),
];

const updateMemberValidation = [
  // Identity fields are never accepted on update — reject, don't silently ignore.
  body('userId').not().exists().withMessage('userId cannot be changed'),
  body('organizationId').not().exists().withMessage('organizationId cannot be changed'),
  body('joinedAt').not().exists().withMessage('joinedAt cannot be set directly'),
  body('role')
    .optional()
    .isIn(ASSIGNABLE_MEMBER_ROLES)
    .withMessage(`role must be one of: ${ASSIGNABLE_MEMBER_ROLES.join(', ')}`),
  body('status')
    .optional()
    .isIn(Object.values(OrganizationMemberStatus))
    .withMessage(`status must be one of: ${Object.values(OrganizationMemberStatus).join(', ')}`),
  body().custom((value) => {
    if (value?.role === undefined && value?.status === undefined) {
      throw new Error('At least one of role or status is required');
    }
    return true;
  }),
];

// ============================================================================
// Invitation validators (8E) — MEMBERS_MANAGE-gated, same as member mutation.
// ============================================================================

const invitationIdValidation = [param('invitationId').isMongoId().withMessage('Invalid invitation ID')];

const createInvitationValidation = [
  body('email').notEmpty().withMessage('email is required').isEmail().withMessage('email must be valid').isLength({ max: 254 }),
  body('role')
    .notEmpty()
    .withMessage('role is required')
    .isIn(ASSIGNABLE_MEMBER_ROLES)
    .withMessage(`role must be one of: ${ASSIGNABLE_MEMBER_ROLES.join(', ')}`),
];

const listInvitationsValidation = [
  query('page').optional().isInt({ min: 1 }).withMessage('Page must be a positive integer'),
  query('limit').optional().isInt({ min: 1, max: 100 }).withMessage('Limit must be between 1 and 100'),
  query('status').optional().isIn(Object.values(OrganizationInvitationStatus)).withMessage('Invalid status'),
  // Owner is deliberately excluded — invitations can never target the owner role.
  query('role').optional().isIn(ASSIGNABLE_MEMBER_ROLES).withMessage(`role must be one of: ${ASSIGNABLE_MEMBER_ROLES.join(', ')}`),
];

// ============================================================================
// Routes — POST/GET (list) stay owner-created-only (unchanged from 7D/8B).
// GET/PUT :id and all member routes are RBAC-protected (8D): trusted
// organization context is resolved from the route param only, never
// body/query/header. DELETE :id stays owner-only on purpose (archival is an
// owner lifecycle action, not covered by ORGANIZATION_UPDATE).
// ============================================================================

router.post('/', protect, requireVerifiedEmail, ...createValidation, validate, organizationController.createOrganization);

router.get('/', protect, ...listValidation, validate, organizationController.getOrganizations);

router.get(
  '/:id',
  protect,
  ...idValidation,
  validate,
  requireOrganizationPermission(OrganizationPermission.ORGANIZATION_VIEW, { paramName: 'id' }),
  organizationController.getOrganization
);

router.put(
  '/:id',
  protect,
  ...idValidation,
  ...updateValidation,
  validate,
  requireOrganizationPermission(OrganizationPermission.ORGANIZATION_UPDATE, { paramName: 'id' }),
  organizationController.updateOrganization
);

router.delete('/:id', protect, ...idValidation, validate, organizationController.deleteOrganization);

// ---- Dashboard (9A) — read-only, persisted-data snapshot. Any active member with ORGANIZATION_VIEW. ----

router.get(
  '/:organizationId/dashboard',
  protect,
  ...organizationIdValidation,
  validate,
  requireOrganizationPermission(OrganizationPermission.ORGANIZATION_VIEW),
  organizationDashboardController.getDashboard
);

// ---- Settings (9B) — generic, foundational only. GET = view, PUT = update. ----

router.get(
  '/:organizationId/settings',
  protect,
  ...organizationIdValidation,
  validate,
  requireOrganizationPermission(OrganizationPermission.ORGANIZATION_VIEW),
  organizationController.getOrganizationSettings
);

router.put(
  '/:organizationId/settings',
  protect,
  ...organizationIdValidation,
  ...updateSettingsValidation,
  validate,
  requireOrganizationPermission(OrganizationPermission.ORGANIZATION_UPDATE),
  organizationController.updateOrganizationSettings
);

// ---- Institute Profile (10A) — institute-only (400 for a company org). GET = view, PUT = update (PATCH-like merge). ----

router.get(
  '/:organizationId/institute-profile',
  protect,
  ...organizationIdValidation,
  validate,
  requireOrganizationPermission(OrganizationPermission.ORGANIZATION_VIEW),
  organizationController.getInstituteProfile
);

router.put(
  '/:organizationId/institute-profile',
  protect,
  ...organizationIdValidation,
  ...updateInstituteProfileValidation,
  validate,
  requireOrganizationPermission(OrganizationPermission.ORGANIZATION_UPDATE),
  organizationController.updateInstituteProfile
);

// ---- Company Profile (16A) — company-only (400 for an institute org). GET = view, PUT = update (PATCH-like merge). ----

router.get(
  '/:organizationId/company-profile',
  protect,
  ...organizationIdValidation,
  validate,
  requireOrganizationPermission(OrganizationPermission.ORGANIZATION_VIEW),
  organizationController.getCompanyProfile
);

router.put(
  '/:organizationId/company-profile',
  protect,
  ...organizationIdValidation,
  ...updateCompanyProfileValidation,
  validate,
  requireOrganizationPermission(OrganizationPermission.ORGANIZATION_UPDATE),
  organizationController.updateCompanyProfile
);

// ============================================================================
// Employer Jobs (16B) — company-only (400 for an institute org). Reads use
// ORGANIZATION_VIEW; mutations (including the dedicated status endpoint) use
// INTERVIEWS_MANAGE — the existing hiring/interview-management permission,
// not the generic profile-update permission. `status`/`organizationId`/
// `createdByMembershipId`/timestamps are rejected on create/update; status
// only ever changes through POST .../status.
// ============================================================================

const jobIdValidation = [param('jobId').isMongoId().withMessage('Invalid job ID')];

const listJobsValidation = [
  query('page').optional().isInt({ min: 1 }).withMessage('Page must be a positive integer'),
  query('limit').optional().isInt({ min: 1, max: 100 }).withMessage('Limit must be between 1 and 100'),
  query('status').optional().isIn(Object.values(EmployerJobStatus)).withMessage('Invalid status'),
  query('department').optional().isString().trim().isLength({ max: 150 }),
  query('workplaceType').optional().isIn(Object.values(EmployerJobWorkplaceType)).withMessage('Invalid workplaceType'),
  query('employmentType').optional().isIn(Object.values(EmployerJobEmploymentType)).withMessage('Invalid employmentType'),
  query('search').optional().isString().trim().isLength({ max: 200 }),
];

const JOB_FIELD_KEYS = [
  'title',
  'jobCode',
  'department',
  'location',
  'workplaceType',
  'employmentType',
  'experienceMinYears',
  'experienceMaxYears',
  'openings',
  'description',
  'responsibilities',
  'requiredSkills',
  'preferredSkills',
  'salaryMin',
  'salaryMax',
  'salaryCurrency',
  'applicationDeadline',
];

const rejectJobImmutableFieldsValidation = [
  body('organizationId').not().exists().withMessage('organizationId cannot be set'),
  body('createdByMembershipId').not().exists().withMessage('createdByMembershipId cannot be set'),
  body('status').not().exists().withMessage('status cannot be changed directly — use POST .../status'),
  body('createdAt').not().exists().withMessage('createdAt cannot be set'),
  body('updatedAt').not().exists().withMessage('updatedAt cannot be set'),
];

/**
 * QA-5 (optional number/selection clear): on UPDATE only, `null` is the explicit "clear" value for the optional
 * enum and numeric job fields (the service unsets the stored value). Create keeps `optional()`, which still refuses
 * null. Any other invalid value is refused exactly as before.
 */
const buildJobOptionalFieldValidators = (allowNullClear: boolean) => {
  const clearable = allowNullClear ? { values: 'null' as const } : undefined;
  return [
  body('jobCode').optional().isString().withMessage('jobCode must be a string').trim().isLength({ max: 50 }).withMessage('jobCode must be at most 50 characters'),
  body('department').optional().isString().trim().isLength({ max: 150 }).withMessage('department must be at most 150 characters'),
  body('location').optional().isString().trim().isLength({ max: 200 }).withMessage('location must be at most 200 characters'),
  body('workplaceType').optional(clearable).isIn(Object.values(EmployerJobWorkplaceType)).withMessage('Invalid workplaceType'),
  body('employmentType').optional(clearable).isIn(Object.values(EmployerJobEmploymentType)).withMessage('Invalid employmentType'),
  body('experienceMinYears').optional(clearable).isInt({ min: 0 }).withMessage('experienceMinYears must be a non-negative integer'),
  body('experienceMaxYears').optional(clearable).isInt({ min: 0 }).withMessage('experienceMaxYears must be a non-negative integer'),
  body('openings').optional(clearable).isInt({ min: 1 }).withMessage('openings must be a positive integer'),
  body('description').optional().isString().trim().isLength({ max: 5000 }).withMessage('description must be at most 5000 characters'),
  body('responsibilities').optional().isArray({ max: 50 }).withMessage('responsibilities must be an array of at most 50 items'),
  body('requiredSkills').optional().isArray({ max: 50 }).withMessage('requiredSkills must be an array of at most 50 items'),
  body('preferredSkills').optional().isArray({ max: 50 }).withMessage('preferredSkills must be an array of at most 50 items'),
  body('salaryMin').optional(clearable).isFloat({ min: 0 }).withMessage('salaryMin must be a non-negative number'),
  body('salaryMax').optional(clearable).isFloat({ min: 0 }).withMessage('salaryMax must be a non-negative number'),
  body('salaryCurrency').optional().isString().trim().isLength({ max: 10 }).withMessage('salaryCurrency must be at most 10 characters'),
  // QA-BL-159: '' clears the deadline (the service stores a falsy value as unset); any other value must be a date.
  body('applicationDeadline')
    .optional()
    .isString()
    .withMessage('applicationDeadline must be a string')
    .bail()
    .if((value: string) => value.trim() !== '')
    .isISO8601()
    .withMessage('applicationDeadline must be a valid date'),
  ];
};

const createJobValidation = [
  ...rejectJobImmutableFieldsValidation,
  body('title')
    .notEmpty()
    .withMessage('title is required')
    .isString()
    .withMessage('title must be a string')
    .trim()
    .isLength({ min: 1, max: 200 })
    .withMessage('title must be between 1 and 200 characters'),
  ...buildJobOptionalFieldValidators(false),
];

const updateJobValidation = [
  ...rejectJobImmutableFieldsValidation,
  body('title')
    .optional()
    .isString()
    .withMessage('title must be a string')
    .trim()
    .isLength({ min: 1, max: 200 })
    .withMessage('title must be between 1 and 200 characters'),
  ...buildJobOptionalFieldValidators(true),
  body().custom((value) => {
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
      throw new Error('Request body must be an object');
    }
    const keys = Object.keys(value);
    const unknownKeys = keys.filter((key) => !JOB_FIELD_KEYS.includes(key));
    if (unknownKeys.length > 0) {
      throw new Error(`Unknown job field(s): ${unknownKeys.join(', ')}`);
    }
    if (keys.length === 0) {
      throw new Error('At least one job field is required');
    }
    return true;
  }),
];

const updateJobStatusValidation = [
  body('status').notEmpty().withMessage('status is required').isIn(Object.values(EmployerJobStatus)).withMessage('Invalid status'),
];

router.get(
  '/:organizationId/jobs',
  protect,
  ...organizationIdValidation,
  ...listJobsValidation,
  validate,
  requireOrganizationPermission(OrganizationPermission.ORGANIZATION_VIEW),
  employerJobController.getJobs
);

router.post(
  '/:organizationId/jobs',
  protect,
  ...organizationIdValidation,
  ...createJobValidation,
  validate,
  requireOrganizationPermission(OrganizationPermission.INTERVIEWS_MANAGE),
  employerJobController.createJob
);

router.get(
  '/:organizationId/jobs/:jobId',
  protect,
  ...organizationIdValidation,
  ...jobIdValidation,
  validate,
  requireOrganizationPermission(OrganizationPermission.ORGANIZATION_VIEW),
  employerJobController.getJob
);

router.put(
  '/:organizationId/jobs/:jobId',
  protect,
  ...organizationIdValidation,
  ...jobIdValidation,
  ...updateJobValidation,
  validate,
  requireOrganizationPermission(OrganizationPermission.INTERVIEWS_MANAGE),
  employerJobController.updateJob
);

router.post(
  '/:organizationId/jobs/:jobId/status',
  protect,
  ...organizationIdValidation,
  ...jobIdValidation,
  ...updateJobStatusValidation,
  validate,
  requireOrganizationPermission(OrganizationPermission.INTERVIEWS_MANAGE),
  employerJobController.updateJobStatus
);

const listJobStatusHistoryValidation = [
  query('page').optional().isInt({ min: 1 }).withMessage('Page must be a positive integer'),
  query('limit').optional().isInt({ min: 1, max: 100 }).withMessage('Limit must be between 1 and 100'),
];

router.get(
  '/:organizationId/jobs/:jobId/status-history',
  protect,
  ...organizationIdValidation,
  ...jobIdValidation,
  ...listJobStatusHistoryValidation,
  validate,
  requireOrganizationPermission(OrganizationPermission.ORGANIZATION_VIEW),
  employerJobController.getJobStatusHistory
);

// ============================================================================
// Job Hiring Team (16D) — job-LOCAL role assignments over EXISTING, ACTIVE,
// same-organization OrganizationMember rows. Never creates a member, never
// changes OrganizationMember.role/status. Reads use ORGANIZATION_VIEW;
// mutations (add/update/remove) and the available-members lookup use
// INTERVIEWS_MANAGE. Archived organization: reads allowed, mutations
// blocked (409, enforced service-side); an archived JOB additionally blocks
// mutations regardless of organization status.
// ============================================================================

const teamMemberIdValidation = [param('teamMemberId').isMongoId().withMessage('Invalid team member ID')];

const HIRING_TEAM_ADD_FIELD_KEYS = ['membershipId', 'role'];
const HIRING_TEAM_UPDATE_FIELD_KEYS = ['role'];

const addHiringTeamMemberValidation = [
  body('membershipId').notEmpty().withMessage('membershipId is required').isMongoId().withMessage('Invalid membershipId'),
  body('role')
    .notEmpty()
    .withMessage('role is required')
    .isIn(Object.values(EmployerJobHiringTeamRole))
    .withMessage('Invalid role'),
  body().custom((value) => {
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
      throw new Error('Request body must be an object');
    }
    const unknownKeys = Object.keys(value).filter((key) => !HIRING_TEAM_ADD_FIELD_KEYS.includes(key));
    if (unknownKeys.length > 0) {
      throw new Error(`Unknown field(s): ${unknownKeys.join(', ')}`);
    }
    return true;
  }),
];

const updateHiringTeamMemberValidation = [
  body('role')
    .notEmpty()
    .withMessage('role is required')
    .isIn(Object.values(EmployerJobHiringTeamRole))
    .withMessage('Invalid role'),
  body().custom((value) => {
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
      throw new Error('Request body must be an object');
    }
    const unknownKeys = Object.keys(value).filter((key) => !HIRING_TEAM_UPDATE_FIELD_KEYS.includes(key));
    if (unknownKeys.length > 0) {
      throw new Error(`Unknown field(s): ${unknownKeys.join(', ')}`);
    }
    return true;
  }),
];

router.get(
  '/:organizationId/jobs/:jobId/hiring-team',
  protect,
  ...organizationIdValidation,
  ...jobIdValidation,
  validate,
  requireOrganizationPermission(OrganizationPermission.ORGANIZATION_VIEW),
  employerJobHiringTeamController.getHiringTeam
);

router.get(
  '/:organizationId/jobs/:jobId/hiring-team/available-members',
  protect,
  ...organizationIdValidation,
  ...jobIdValidation,
  validate,
  requireOrganizationPermission(OrganizationPermission.INTERVIEWS_MANAGE),
  employerJobHiringTeamController.getAvailableMembers
);

router.post(
  '/:organizationId/jobs/:jobId/hiring-team',
  protect,
  ...organizationIdValidation,
  ...jobIdValidation,
  ...addHiringTeamMemberValidation,
  validate,
  requireOrganizationPermission(OrganizationPermission.INTERVIEWS_MANAGE),
  employerJobHiringTeamController.addHiringTeamMember
);

router.put(
  '/:organizationId/jobs/:jobId/hiring-team/:teamMemberId',
  protect,
  ...organizationIdValidation,
  ...jobIdValidation,
  ...teamMemberIdValidation,
  ...updateHiringTeamMemberValidation,
  validate,
  requireOrganizationPermission(OrganizationPermission.INTERVIEWS_MANAGE),
  employerJobHiringTeamController.updateHiringTeamMember
);

router.delete(
  '/:organizationId/jobs/:jobId/hiring-team/:teamMemberId',
  protect,
  ...organizationIdValidation,
  ...jobIdValidation,
  ...teamMemberIdValidation,
  validate,
  requireOrganizationPermission(OrganizationPermission.INTERVIEWS_MANAGE),
  employerJobHiringTeamController.removeHiringTeamMember
);

// ============================================================================
// Job Description Intake (17A) — raw JD text + versioning ONLY. No AI
// parsing/skill extraction/competency generation (later sprints). Reads use
// ORGANIZATION_VIEW; creating a new version uses INTERVIEWS_MANAGE.
// Archived organization or archived job: reads allowed, mutation blocked
// (enforced service-side). Every create is a NEW version — never an
// overwrite; organizationId/jobId/createdByMembershipId/version/isCurrent
// can never be set from the request body.
// ============================================================================

const jdSourceIdValidation = [param('jdSourceId').isMongoId().withMessage('Invalid job description version ID')];

const JD_FIELD_KEYS = ['rawText', 'sourceType'];

const createJobDescriptionValidation = [
  body('organizationId').not().exists().withMessage('organizationId cannot be set'),
  body('jobId').not().exists().withMessage('jobId cannot be set'),
  body('createdByMembershipId').not().exists().withMessage('createdByMembershipId cannot be set'),
  body('version').not().exists().withMessage('version cannot be set'),
  body('isCurrent').not().exists().withMessage('isCurrent cannot be set'),
  body('rawText')
    .notEmpty()
    .withMessage('rawText is required')
    .isString()
    .withMessage('rawText must be a string')
    .trim()
    .isLength({ min: JD_RAW_TEXT_MIN_LENGTH, max: JD_RAW_TEXT_MAX_LENGTH })
    .withMessage(`rawText must be between ${JD_RAW_TEXT_MIN_LENGTH} and ${JD_RAW_TEXT_MAX_LENGTH} characters`),
  body('sourceType')
    .notEmpty()
    .withMessage('sourceType is required')
    .isIn(Object.values(EmployerJobDescriptionSourceType))
    .withMessage('Invalid sourceType'),
  body().custom((value) => {
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
      throw new Error('Request body must be an object');
    }
    const unknownKeys = Object.keys(value).filter((key) => !JD_FIELD_KEYS.includes(key));
    if (unknownKeys.length > 0) {
      throw new Error(`Unknown field(s): ${unknownKeys.join(', ')}`);
    }
    return true;
  }),
];

router.get(
  '/:organizationId/jobs/:jobId/jd',
  protect,
  ...organizationIdValidation,
  ...jobIdValidation,
  validate,
  requireOrganizationPermission(OrganizationPermission.ORGANIZATION_VIEW),
  employerJobDescriptionController.getJobDescription
);

router.post(
  '/:organizationId/jobs/:jobId/jd',
  protect,
  ...organizationIdValidation,
  ...jobIdValidation,
  ...createJobDescriptionValidation,
  validate,
  requireOrganizationPermission(OrganizationPermission.INTERVIEWS_MANAGE),
  employerJobDescriptionController.createJobDescriptionSource
);

// ============================================================================
// Job Description Analysis (17B) — AI-parsed structured understanding of the
// CURRENT JD source only, via the EXISTING AI Gateway (no provider SDK
// touched here). Reads use ORGANIZATION_VIEW; triggering a parse uses
// INTERVIEWS_MANAGE. Archived organization or archived job: reads allowed,
// parsing blocked (enforced service-side). NOTE: `GET .../jd/analysis` is
// registered BEFORE `GET .../jd/:jdSourceId` (above it in this file only
// because it was added later) so the literal "analysis" segment is matched
// before it could ever fall through to the `:jdSourceId` wildcard route.
// ============================================================================

router.get(
  '/:organizationId/jobs/:jobId/jd/analysis',
  protect,
  ...organizationIdValidation,
  ...jobIdValidation,
  validate,
  requireOrganizationPermission(OrganizationPermission.ORGANIZATION_VIEW),
  employerJobDescriptionAnalysisController.getCurrentAnalysis
);

router.post(
  '/:organizationId/jobs/:jobId/jd/analyze',
  protect,
  ...organizationIdValidation,
  ...jobIdValidation,
  validate,
  requireOrganizationPermission(OrganizationPermission.INTERVIEWS_MANAGE),
  employerJobDescriptionAnalysisController.analyzeCurrentJobDescription
);

// ============================================================================
// Job Description Skill Extraction (17C) — normalized, JD-version-local
// skill set derived from the CURRENT JD's already-COMPLETED 17B analysis
// (never re-parses raw JD text), via the EXISTING AI Gateway. Reads use
// ORGANIZATION_VIEW; extracting uses INTERVIEWS_MANAGE. Archived
// organization or archived job: reads allowed, extraction blocked
// (enforced service-side). NOTE: `GET .../jd/skills` is registered BEFORE
// `GET .../jd/:jdSourceId` (below) so the literal "skills" segment is
// matched before it could ever fall through to the `:jdSourceId` wildcard
// route — same ordering requirement as `GET .../jd/analysis` above.
// ============================================================================

router.get(
  '/:organizationId/jobs/:jobId/jd/skills',
  protect,
  ...organizationIdValidation,
  ...jobIdValidation,
  validate,
  requireOrganizationPermission(OrganizationPermission.ORGANIZATION_VIEW),
  employerJobDescriptionSkillsController.getCurrentSkills
);

router.post(
  '/:organizationId/jobs/:jobId/jd/skills/extract',
  protect,
  ...organizationIdValidation,
  ...jobIdValidation,
  validate,
  requireOrganizationPermission(OrganizationPermission.INTERVIEWS_MANAGE),
  employerJobDescriptionSkillsController.extractCurrentSkills
);

// ============================================================================
// Job Description Competency Generation (17D) — job/JD-version competency
// blueprint derived from the CURRENT JD's already-COMPLETED 17B analysis
// and 17C skills (never re-parses raw JD text, never re-extracts skills),
// via the EXISTING AI Gateway. Reads use ORGANIZATION_VIEW; generating uses
// INTERVIEWS_MANAGE. Archived organization or archived job: reads allowed,
// generation blocked (enforced service-side). NOTE: `GET .../jd/competencies`
// is registered BEFORE `GET .../jd/:jdSourceId` (below) so the literal
// "competencies" segment is matched before it could ever fall through to
// the `:jdSourceId` wildcard route — same ordering requirement as
// `GET .../jd/analysis` and `GET .../jd/skills` above.
// ============================================================================

router.get(
  '/:organizationId/jobs/:jobId/jd/competencies',
  protect,
  ...organizationIdValidation,
  ...jobIdValidation,
  validate,
  requireOrganizationPermission(OrganizationPermission.ORGANIZATION_VIEW),
  employerJobDescriptionCompetencyController.getCurrentCompetencies
);

router.post(
  '/:organizationId/jobs/:jobId/jd/competencies/generate',
  protect,
  ...organizationIdValidation,
  ...jobIdValidation,
  validate,
  requireOrganizationPermission(OrganizationPermission.INTERVIEWS_MANAGE),
  employerJobDescriptionCompetencyController.generateCurrentCompetencies
);

// ============================================================================
// Job Intelligence Finalization (17E) — deterministic, NO-AI persistence of
// an immutable snapshot integrating the CURRENT JD's already-completed 17B
// analysis, 17C skills, and 17D competencies. Reads use ORGANIZATION_VIEW;
// finalizing uses INTERVIEWS_MANAGE. Archived organization or archived job:
// reads allowed, finalization blocked (enforced service-side). There is no
// PUT/update/delete route for a snapshot — it is permanent once created.
// NOTE: `GET .../jd/intelligence` is registered BEFORE `GET .../jd/:jdSourceId`
// (below) so the literal "intelligence" segment is matched before it could
// ever fall through to the `:jdSourceId` wildcard route — same ordering
// requirement as `GET .../jd/analysis`, `GET .../jd/skills`, and
// `GET .../jd/competencies` above.
// ============================================================================

router.get(
  '/:organizationId/jobs/:jobId/jd/intelligence',
  protect,
  ...organizationIdValidation,
  ...jobIdValidation,
  validate,
  requireOrganizationPermission(OrganizationPermission.ORGANIZATION_VIEW),
  employerJobIntelligenceSnapshotController.getCurrentIntelligence
);

router.post(
  '/:organizationId/jobs/:jobId/jd/intelligence/finalize',
  protect,
  ...organizationIdValidation,
  ...jobIdValidation,
  validate,
  requireOrganizationPermission(OrganizationPermission.INTERVIEWS_MANAGE),
  employerJobIntelligenceSnapshotController.finalizeCurrentIntelligence
);

router.get(
  '/:organizationId/jobs/:jobId/jd/:jdSourceId',
  protect,
  ...organizationIdValidation,
  ...jobIdValidation,
  ...jdSourceIdValidation,
  validate,
  requireOrganizationPermission(OrganizationPermission.ORGANIZATION_VIEW),
  employerJobDescriptionController.getJobDescriptionSource
);

router.get(
  '/:organizationId/jobs/:jobId/jd/:jdSourceId/analysis',
  protect,
  ...organizationIdValidation,
  ...jobIdValidation,
  ...jdSourceIdValidation,
  validate,
  requireOrganizationPermission(OrganizationPermission.ORGANIZATION_VIEW),
  employerJobDescriptionAnalysisController.getAnalysisForSource
);

router.get(
  '/:organizationId/jobs/:jobId/jd/:jdSourceId/skills',
  protect,
  ...organizationIdValidation,
  ...jobIdValidation,
  ...jdSourceIdValidation,
  validate,
  requireOrganizationPermission(OrganizationPermission.ORGANIZATION_VIEW),
  employerJobDescriptionSkillsController.getSkillsForSource
);

router.get(
  '/:organizationId/jobs/:jobId/jd/:jdSourceId/competencies',
  protect,
  ...organizationIdValidation,
  ...jobIdValidation,
  ...jdSourceIdValidation,
  validate,
  requireOrganizationPermission(OrganizationPermission.ORGANIZATION_VIEW),
  employerJobDescriptionCompetencyController.getCompetenciesForSource
);

router.get(
  '/:organizationId/jobs/:jobId/jd/:jdSourceId/intelligence',
  protect,
  ...organizationIdValidation,
  ...jobIdValidation,
  ...jdSourceIdValidation,
  validate,
  requireOrganizationPermission(OrganizationPermission.ORGANIZATION_VIEW),
  employerJobIntelligenceSnapshotController.getIntelligenceForSource
);

// ============================================================================
// Employer Candidates (18A) — company-only (400 for an institute org). No
// resume upload/parsing (18B/18C), no job/application linkage (18D), no
// screening/ranking, no AI — manually-entered candidate metadata only.
// Reads use ORGANIZATION_VIEW; mutations (including the dedicated status
// endpoint) use INTERVIEWS_MANAGE. `status`/`organizationId`/
// `createdByMembershipId`/timestamps are rejected on create/update; status
// only ever changes through POST .../status. Email is the primary candidate
// identity within one organization (unique per org, never global).
// ============================================================================

const candidateIdValidation = [param('candidateId').isMongoId().withMessage('Invalid candidate ID')];

const listCandidatesValidation = [
  query('page').optional().isInt({ min: 1 }).withMessage('Page must be a positive integer'),
  query('limit').optional().isInt({ min: 1, max: 100 }).withMessage('Limit must be between 1 and 100'),
  query('status').optional().isIn(Object.values(EmployerCandidateStatus)).withMessage('Invalid status'),
  query('source').optional().isIn(Object.values(EmployerCandidateSource)).withMessage('Invalid source'),
  query('search').optional().isString().trim().isLength({ max: 200 }),
];

const CANDIDATE_FIELD_KEYS = [
  'firstName',
  'lastName',
  'email',
  'phone',
  'headline',
  'currentCompany',
  'currentTitle',
  'location',
  'totalExperienceYears',
  'linkedinUrl',
  'portfolioUrl',
  'githubUrl',
  'noticePeriodDays',
  'currentSalary',
  'expectedSalary',
  'salaryCurrency',
  'source',
  'notes',
  'tags',
];

const rejectCandidateImmutableFieldsValidation = [
  body('organizationId').not().exists().withMessage('organizationId cannot be set'),
  body('createdByMembershipId').not().exists().withMessage('createdByMembershipId cannot be set'),
  body('status').not().exists().withMessage('status cannot be changed directly — use POST .../status'),
  body('createdAt').not().exists().withMessage('createdAt cannot be set'),
  body('updatedAt').not().exists().withMessage('updatedAt cannot be set'),
];

/**
 * QA-5 (optional number clear): on UPDATE only, `null` is the explicit "clear" value for the optional numeric
 * candidate fields (the service unsets them). `source` stays mandatory (required with a default in the model), so
 * null is still refused for it; create keeps `optional()`, which refuses null everywhere.
 */
const buildCandidateOptionalFieldValidators = (allowNullClear: boolean) => {
  const clearable = allowNullClear ? { values: 'null' as const } : undefined;
  return [
  body('phone').optional().isString().withMessage('phone must be a string').trim().isLength({ max: 30 }).withMessage('phone must be at most 30 characters'),
  body('headline').optional().isString().trim().isLength({ max: 200 }).withMessage('headline must be at most 200 characters'),
  body('currentCompany').optional().isString().trim().isLength({ max: 150 }).withMessage('currentCompany must be at most 150 characters'),
  body('currentTitle').optional().isString().trim().isLength({ max: 150 }).withMessage('currentTitle must be at most 150 characters'),
  body('location').optional().isString().trim().isLength({ max: 200 }).withMessage('location must be at most 200 characters'),
  body('totalExperienceYears').optional(clearable).isFloat({ min: 0 }).withMessage('totalExperienceYears must be a non-negative number'),
  body('linkedinUrl').optional().isString().trim().isLength({ max: 300 }).withMessage('linkedinUrl must be at most 300 characters').if((value: string) => value !== '').isURL().withMessage('linkedinUrl must be a valid URL'),
  body('portfolioUrl').optional().isString().trim().isLength({ max: 300 }).withMessage('portfolioUrl must be at most 300 characters').if((value: string) => value !== '').isURL().withMessage('portfolioUrl must be a valid URL'),
  body('githubUrl').optional().isString().trim().isLength({ max: 300 }).withMessage('githubUrl must be at most 300 characters').if((value: string) => value !== '').isURL().withMessage('githubUrl must be a valid URL'),
  body('noticePeriodDays').optional(clearable).isInt({ min: 0 }).withMessage('noticePeriodDays must be a non-negative integer'),
  body('currentSalary').optional(clearable).isFloat({ min: 0 }).withMessage('currentSalary must be a non-negative number'),
  body('expectedSalary').optional(clearable).isFloat({ min: 0 }).withMessage('expectedSalary must be a non-negative number'),
  body('salaryCurrency').optional().isString().trim().isLength({ max: 10 }).withMessage('salaryCurrency must be at most 10 characters'),
  body('source').optional().isIn(Object.values(EmployerCandidateSource)).withMessage('Invalid source'),
  body('notes').optional().isString().trim().isLength({ max: 2000 }).withMessage('notes must be at most 2000 characters'),
  body('tags').optional().isArray({ max: 20 }).withMessage('tags must be an array of at most 20 items'),
  ];
};

const createCandidateValidation = [
  ...rejectCandidateImmutableFieldsValidation,
  body('firstName')
    .notEmpty()
    .withMessage('firstName is required')
    .isString()
    .withMessage('firstName must be a string')
    .trim()
    .isLength({ min: 1, max: 100 })
    .withMessage('firstName must be between 1 and 100 characters'),
  body('lastName')
    .notEmpty()
    .withMessage('lastName is required')
    .isString()
    .withMessage('lastName must be a string')
    .trim()
    .isLength({ min: 1, max: 100 })
    .withMessage('lastName must be between 1 and 100 characters'),
  body('email').notEmpty().withMessage('email is required').isEmail().withMessage('A valid email is required').isLength({ max: 254 }),
  ...buildCandidateOptionalFieldValidators(false),
  // Optional (18E) — if supplied, one source-attribution record is appended
  // for the same source the candidate is created with. Best-effort only:
  // a failure here never blocks or rolls back candidate creation.
  body('sourceDetails').optional().isObject().withMessage('sourceDetails must be an object'),
  body('sourceDetails.sourceName').optional().isString().trim().isLength({ max: 200 }),
  body('sourceDetails.externalReferenceId').optional().isString().trim().isLength({ max: 150 }),
  body('sourceDetails.referrerName').optional().isString().trim().isLength({ max: 200 }),
  body('sourceDetails.referrerEmail').optional().isEmail().withMessage('sourceDetails.referrerEmail must be a valid email'),
  body('sourceDetails.agencyName').optional().isString().trim().isLength({ max: 200 }),
  body('sourceDetails.jobPortalName').optional().isString().trim().isLength({ max: 200 }),
  body('sourceDetails.campaignName').optional().isString().trim().isLength({ max: 200 }),
  body('sourceDetails.sourceUrl')
    .optional()
    .isString()
    .trim()
    .isLength({ max: 300 })
    .isURL()
    .withMessage('sourceDetails.sourceUrl must be a valid URL'),
];

const updateCandidateValidation = [
  ...rejectCandidateImmutableFieldsValidation,
  body('firstName')
    .optional()
    .isString()
    .withMessage('firstName must be a string')
    .trim()
    .isLength({ min: 1, max: 100 })
    .withMessage('firstName must be between 1 and 100 characters'),
  body('lastName')
    .optional()
    .isString()
    .withMessage('lastName must be a string')
    .trim()
    .isLength({ min: 1, max: 100 })
    .withMessage('lastName must be between 1 and 100 characters'),
  body('email').optional().isEmail().withMessage('A valid email is required').isLength({ max: 254 }),
  ...buildCandidateOptionalFieldValidators(true),
  body().custom((value) => {
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
      throw new Error('Request body must be an object');
    }
    const keys = Object.keys(value);
    const unknownKeys = keys.filter((key) => !CANDIDATE_FIELD_KEYS.includes(key));
    if (unknownKeys.length > 0) {
      throw new Error(`Unknown field(s): ${unknownKeys.join(', ')}`);
    }
    if (keys.length === 0) {
      throw new Error('At least one field is required');
    }
    return true;
  }),
];

const updateCandidateStatusValidation = [
  body('status').notEmpty().withMessage('status is required').isIn(Object.values(EmployerCandidateStatus)).withMessage('Invalid status'),
];

router.get(
  '/:organizationId/candidates',
  protect,
  ...organizationIdValidation,
  ...listCandidatesValidation,
  validate,
  requireOrganizationPermission(OrganizationPermission.CANDIDATES_VIEW),
  employerCandidateController.getCandidates
);

router.post(
  '/:organizationId/candidates',
  protect,
  ...organizationIdValidation,
  ...createCandidateValidation,
  validate,
  requireOrganizationPermission(OrganizationPermission.INTERVIEWS_MANAGE),
  employerCandidateController.createCandidate
);

router.get(
  '/:organizationId/candidates/:candidateId',
  protect,
  ...organizationIdValidation,
  ...candidateIdValidation,
  validate,
  requireOrganizationPermission(OrganizationPermission.CANDIDATES_VIEW),
  employerCandidateController.getCandidate
);

router.put(
  '/:organizationId/candidates/:candidateId',
  protect,
  ...organizationIdValidation,
  ...candidateIdValidation,
  ...updateCandidateValidation,
  validate,
  requireOrganizationPermission(OrganizationPermission.INTERVIEWS_MANAGE),
  employerCandidateController.updateCandidate
);

router.post(
  '/:organizationId/candidates/:candidateId/status',
  protect,
  ...organizationIdValidation,
  ...candidateIdValidation,
  ...updateCandidateStatusValidation,
  validate,
  requireOrganizationPermission(OrganizationPermission.INTERVIEWS_MANAGE),
  employerCandidateController.updateCandidateStatus
);

// DELETE .../candidates/:candidateId/privacy (PR-PRIVACY-3) — candidate
// privacy deletion: deletes the resume file(s) and anonymizes identifying
// fields; hiring/interview records referencing the candidate are retained
// for audit purposes. Reuses INTERVIEWS_MANAGE (no dedicated privacy
// permission exists in the current permission matrix).
router.delete(
  '/:organizationId/candidates/:candidateId/privacy',
  protect,
  ...organizationIdValidation,
  ...candidateIdValidation,
  validate,
  requireOrganizationPermission(OrganizationPermission.INTERVIEWS_MANAGE),
  employerCandidateController.deleteCandidatePrivacy
);

// ============================================================================
// Employer Recruiters (PR-PEOPLE-2) — recruiter identity is the EXISTING
// OrganizationMember with role RECRUITER; disable/reactivate for an
// existing recruiter already works via the generic
// `/:organizationId/members/:memberId` routes, not duplicated here.
// Company-only (400 for an institute org). Mirrors the Institute Trainer
// invite routes exactly.
// ============================================================================

const listRecruitersValidation = [
  query('page').optional().isInt({ min: 1 }).withMessage('Page must be a positive integer'),
  query('limit').optional().isInt({ min: 1, max: 100 }).withMessage('Limit must be between 1 and 100'),
  query('status').optional().isIn(Object.values(OrganizationMemberStatus)).withMessage('Invalid status'),
  query('search').optional().isString().trim().isLength({ max: 150 }).withMessage('search must be at most 150 characters'),
];

const inviteRecruiterValidation = [
  body('email').notEmpty().withMessage('email is required').isEmail().withMessage('email must be valid').isLength({ max: 254 }),
  body('name').optional().isString().trim().isLength({ max: 50 }).withMessage('name must be at most 50 characters'),
];

const listRecruiterInvitationsValidation = [
  query('page').optional().isInt({ min: 1 }).withMessage('Page must be a positive integer'),
  query('limit').optional().isInt({ min: 1, max: 100 }).withMessage('Limit must be between 1 and 100'),
  query('status').optional().isIn(Object.values(OrganizationInvitationStatus)).withMessage('Invalid status'),
];

router.get(
  '/:organizationId/recruiters',
  protect,
  ...organizationIdValidation,
  ...listRecruitersValidation,
  validate,
  requireOrganizationPermission(OrganizationPermission.MEMBERS_VIEW),
  employerRecruiterController.getRecruiters
);

router.post(
  '/:organizationId/recruiters/invite',
  protect,
  ...organizationIdValidation,
  ...inviteRecruiterValidation,
  validate,
  requireOrganizationPermission(OrganizationPermission.MEMBERS_MANAGE),
  employerRecruiterController.inviteRecruiter
);

router.get(
  '/:organizationId/recruiters/invitations',
  protect,
  ...organizationIdValidation,
  ...listRecruiterInvitationsValidation,
  validate,
  // QA-BL-038: invitation lists hold the email addresses of people who are not members yet — administrative
  // (members:manage), matching OrganizationInvitationService.getInvitations and the generic /invitations route.
  requireOrganizationPermission(OrganizationPermission.MEMBERS_MANAGE),
  employerRecruiterController.getRecruiterInvitations
);

// ============================================================================
// Employer People bulk import (PR-PEOPLE-2) — CSV/XLSX file, Recruiter +
// Candidate rows in one file (userType column). Stateless: preview and
// commit each independently re-parse the uploaded file. Company-only
// (enforced inside the service). Reuses the exact same file-parsing
// service, size limit, and extension allow-list as Institute's import —
// only a separate multer() instance to avoid depending on Institute's
// module-scoped constant being declared earlier in this same file.
// ============================================================================

const employerPeopleImportUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_PEOPLE_IMPORT_FILE_SIZE_BYTES },
  fileFilter: (_req, file, cb) => {
    const check = isAllowedPeopleImportFile(file.originalname);
    if (!check.allowed) {
      cb(new ApiError(400, `Unsupported file type. Supported types: ${ALLOWED_PEOPLE_IMPORT_EXTENSIONS.join(', ')}`, undefined, 'UNSUPPORTED_FILE_TYPE'));
      return;
    }
    cb(null, true);
  },
});

router.post(
  '/:organizationId/employer-people/import/preview',
  protect,
  ...organizationIdValidation,
  validate,
  requireOrganizationPermission(OrganizationPermission.MEMBERS_MANAGE),
  employerPeopleImportUpload.single('file'),
  employerPeopleImportController.preview
);

router.post(
  '/:organizationId/employer-people/import/commit',
  protect,
  ...organizationIdValidation,
  validate,
  requireOrganizationPermission(OrganizationPermission.MEMBERS_MANAGE),
  employerPeopleImportUpload.single('file'),
  employerPeopleImportController.commit
);

router.get(
  '/:organizationId/employer-people/import/template',
  protect,
  ...organizationIdValidation,
  validate,
  requireOrganizationPermission(OrganizationPermission.MEMBERS_VIEW),
  employerPeopleImportController.downloadTemplate
);

// ============================================================================
// Employer Candidate Source Attribution (18E) — historical provenance
// evidence only (e.g. "referred by X", "sourced via agency Y"), NEVER a
// replacement for `EmployerCandidate.source` (the candidate's own PRIMARY
// source, unchanged by this section) and never a rewrite of application
// source (EmployerJobApplication.source describes a single job
// application, not the talent-pool-wide provenance tracked here).
// Append-only — no update/delete endpoint exists. Reads use
// ORGANIZATION_VIEW (readable even on an archived organization/candidate);
// the create mutation uses INTERVIEWS_MANAGE and is blocked on an archived
// organization or candidate.
// ============================================================================

const candidateSourceAttributionIdValidation = [param('attributionId').isMongoId().withMessage('Invalid source attribution ID')];

const createSourceAttributionValidation = [
  body('organizationId').not().exists().withMessage('organizationId cannot be set'),
  body('candidateId').not().exists().withMessage('candidateId cannot be set'),
  body('recordedByMembershipId').not().exists().withMessage('recordedByMembershipId cannot be set'),
  body('createdAt').not().exists().withMessage('createdAt cannot be set'),
  body('source').notEmpty().withMessage('source is required').isIn(Object.values(EmployerCandidateSource)).withMessage('Invalid source'),
  body('sourceName').optional().isString().trim().isLength({ max: 200 }),
  body('externalReferenceId').optional().isString().trim().isLength({ max: 150 }),
  body('referrerName').optional().isString().trim().isLength({ max: 200 }),
  body('referrerEmail').optional().isEmail().withMessage('referrerEmail must be a valid email'),
  body('agencyName').optional().isString().trim().isLength({ max: 200 }),
  body('jobPortalName').optional().isString().trim().isLength({ max: 200 }),
  body('campaignName').optional().isString().trim().isLength({ max: 200 }),
  body('sourceUrl').optional().isString().trim().isLength({ max: 300 }).isURL().withMessage('sourceUrl must be a valid URL'),
  body('notes').optional().isString().trim().isLength({ max: 1000 }),
];

router.get(
  '/:organizationId/candidates/:candidateId/source-attributions',
  protect,
  ...organizationIdValidation,
  ...candidateIdValidation,
  validate,
  requireOrganizationPermission(OrganizationPermission.CANDIDATES_VIEW),
  employerCandidateSourceAttributionController.getAttributions
);

router.post(
  '/:organizationId/candidates/:candidateId/source-attributions',
  protect,
  ...organizationIdValidation,
  ...candidateIdValidation,
  ...createSourceAttributionValidation,
  validate,
  requireOrganizationPermission(OrganizationPermission.INTERVIEWS_MANAGE),
  employerCandidateSourceAttributionController.createAttribution
);

router.get(
  '/:organizationId/candidates/:candidateId/source-attributions/:attributionId',
  protect,
  ...organizationIdValidation,
  ...candidateIdValidation,
  ...candidateSourceAttributionIdValidation,
  validate,
  requireOrganizationPermission(OrganizationPermission.CANDIDATES_VIEW),
  employerCandidateSourceAttributionController.getAttribution
);

// ============================================================================
// Employer Candidate Resumes (18B) — company-only, candidate-scoped resume
// FILE storage and versioning. NO AI parsing/text extraction (18C), no
// application/job linkage (18D), no screening/ranking. Reads use
// ORGANIZATION_VIEW (readable even on an archived organization/candidate);
// the upload mutation uses INTERVIEWS_MANAGE and is blocked on an archived
// organization or candidate. Every resume version is immutable and never
// deleted; uploads only ever add a new version.
// ============================================================================

const candidateResumeIdValidation = [param('resumeSourceId').isMongoId().withMessage('Invalid resume ID')];

// Memory storage only — the buffer is handed to EmployerCandidateResumeService,
// which writes it to the local resume storage directory itself (see
// candidateResumeStorage.ts) under a server-generated filename. Mirrors the
// size limit already used for question-file uploads (interview.routes.ts).
const candidateResumeUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_RESUME_FILE_SIZE_BYTES },
  fileFilter: (_req, file, cb) => {
    const check = isAllowedResumeFile(file.originalname, file.mimetype);
    if (!check.allowed) {
      cb(new ApiError(400, `Unsupported file type. Supported types: ${ALLOWED_RESUME_EXTENSIONS.join(', ')}`, undefined, 'UNSUPPORTED_FILE_TYPE'));
      return;
    }
    cb(null, true);
  },
});

router.get(
  '/:organizationId/candidates/:candidateId/resumes',
  protect,
  ...organizationIdValidation,
  ...candidateIdValidation,
  validate,
  requireOrganizationPermission(OrganizationPermission.CANDIDATES_VIEW),
  employerCandidateResumeController.getResumes
);

router.post(
  '/:organizationId/candidates/:candidateId/resumes',
  protect,
  ...organizationIdValidation,
  ...candidateIdValidation,
  validate,
  requireOrganizationPermission(OrganizationPermission.INTERVIEWS_MANAGE),
  candidateResumeUpload.single('resume'),
  employerCandidateResumeController.uploadResume
);

// ============================================================================
// Employer Candidate Resume Analysis (18C) — AI-parsed structured profile
// extracted from the CURRENT resume version only. NO evaluation/scoring/
// ranking, no application/job linkage, no automatic EmployerCandidate
// writes. Reads use ORGANIZATION_VIEW (readable even on an archived
// organization/candidate); the analyze mutation uses INTERVIEWS_MANAGE and
// is blocked on an archived organization or candidate.
//
// NOTE: `GET .../resumes/analysis` is registered BEFORE
// `GET .../resumes/:resumeSourceId` (below) so the literal "analysis"
// segment is matched first — otherwise the wildcard route would swallow it.
// ============================================================================

router.post(
  '/:organizationId/candidates/:candidateId/resumes/analyze',
  protect,
  ...organizationIdValidation,
  ...candidateIdValidation,
  validate,
  requireOrganizationPermission(OrganizationPermission.INTERVIEWS_MANAGE),
  employerCandidateResumeAnalysisController.analyzeCurrentResume
);

router.get(
  '/:organizationId/candidates/:candidateId/resumes/analysis',
  protect,
  ...organizationIdValidation,
  ...candidateIdValidation,
  validate,
  requireOrganizationPermission(OrganizationPermission.CANDIDATES_VIEW),
  employerCandidateResumeAnalysisController.getCurrentAnalysis
);

router.get(
  '/:organizationId/candidates/:candidateId/resumes/:resumeSourceId',
  protect,
  ...organizationIdValidation,
  ...candidateIdValidation,
  ...candidateResumeIdValidation,
  validate,
  requireOrganizationPermission(OrganizationPermission.CANDIDATES_VIEW),
  employerCandidateResumeController.getResume
);

router.get(
  '/:organizationId/candidates/:candidateId/resumes/:resumeSourceId/file',
  protect,
  ...organizationIdValidation,
  ...candidateIdValidation,
  ...candidateResumeIdValidation,
  validate,
  requireOrganizationPermission(OrganizationPermission.CANDIDATES_VIEW),
  employerCandidateResumeController.getResumeFile
);

router.get(
  '/:organizationId/candidates/:candidateId/resumes/:resumeSourceId/analysis',
  protect,
  ...organizationIdValidation,
  ...candidateIdValidation,
  ...candidateResumeIdValidation,
  validate,
  requireOrganizationPermission(OrganizationPermission.CANDIDATES_VIEW),
  employerCandidateResumeAnalysisController.getAnalysisForSource
);

// ============================================================================
// Employer Job Applications (18D) — company-only, links an existing
// candidate to an existing job within ONE organization. No screening/
// ranking (19), no interview blueprint/invitations (20), no AI. Reads use
// ORGANIZATION_VIEW; mutations (create, generic update, and the dedicated
// status endpoint) use INTERVIEWS_MANAGE. `jobId`/`candidateId`/`status`/
// `organizationId`/`createdByMembershipId`/timestamps are rejected on the
// generic update; status only ever changes through
// POST .../applications/:applicationId/status. One application per
// candidate per job — duplicate create is rejected with 409.
// ============================================================================

const applicationIdValidation = [param('applicationId').isMongoId().withMessage('Invalid application ID')];

const listApplicationsValidation = [
  query('page').optional().isInt({ min: 1 }).withMessage('Page must be a positive integer'),
  query('limit').optional().isInt({ min: 1, max: 100 }).withMessage('Limit must be between 1 and 100'),
  query('jobId').optional().isMongoId().withMessage('Invalid jobId'),
  query('candidateId').optional().isMongoId().withMessage('Invalid candidateId'),
  query('status').optional().isIn(Object.values(EmployerJobApplicationStatus)).withMessage('Invalid status'),
  query('source').optional().isIn(Object.values(EmployerJobApplicationSource)).withMessage('Invalid source'),
  query('search').optional().isString().trim().isLength({ max: 200 }),
];

const APPLICATION_UPDATE_FIELD_KEYS = ['notes', 'source'];

// Shared by both create and update — fields that are never client-settable
// at all. jobId/candidateId are handled separately below: required on
// create, but immutable (rejected) on update — see rejectApplicationImmutableFieldsValidation.
const rejectApplicationServerOwnedFieldsValidation = [
  body('organizationId').not().exists().withMessage('organizationId cannot be set'),
  body('createdByMembershipId').not().exists().withMessage('createdByMembershipId cannot be set'),
  body('status').not().exists().withMessage('status cannot be changed directly — use POST .../status'),
  body('createdAt').not().exists().withMessage('createdAt cannot be set'),
  body('updatedAt').not().exists().withMessage('updatedAt cannot be set'),
];

// Update-only: jobId/candidateId are required at creation time (see
// createApplicationValidation) but immutable afterwards.
const rejectApplicationImmutableFieldsValidation = [
  body('jobId').not().exists().withMessage('jobId cannot be changed'),
  body('candidateId').not().exists().withMessage('candidateId cannot be changed'),
  ...rejectApplicationServerOwnedFieldsValidation,
];

const createApplicationValidation = [
  ...rejectApplicationServerOwnedFieldsValidation,
  body('jobId').isMongoId().withMessage('A valid jobId is required'),
  body('candidateId').isMongoId().withMessage('A valid candidateId is required'),
  body('source').optional().isIn(Object.values(EmployerJobApplicationSource)).withMessage('Invalid source'),
  body('notes').optional().isString().trim().isLength({ max: 2000 }).withMessage('notes must be at most 2000 characters'),
];

const updateApplicationValidation = [
  ...rejectApplicationImmutableFieldsValidation,
  body('source').optional().isIn(Object.values(EmployerJobApplicationSource)).withMessage('Invalid source'),
  body('notes').optional().isString().trim().isLength({ max: 2000 }).withMessage('notes must be at most 2000 characters'),
  body().custom((value) => {
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
      throw new Error('Request body must be an object');
    }
    const keys = Object.keys(value);
    const unknownKeys = keys.filter((key) => !APPLICATION_UPDATE_FIELD_KEYS.includes(key));
    if (unknownKeys.length > 0) {
      throw new Error(`Unknown field(s): ${unknownKeys.join(', ')}`);
    }
    if (keys.length === 0) {
      throw new Error('At least one field is required');
    }
    return true;
  }),
];

const updateApplicationStatusValidation = [
  body('status')
    .notEmpty()
    .withMessage('status is required')
    .isIn(Object.values(EmployerJobApplicationStatus))
    .withMessage('Invalid status'),
];

router.get(
  '/:organizationId/applications',
  protect,
  ...organizationIdValidation,
  ...listApplicationsValidation,
  validate,
  requireOrganizationPermission(OrganizationPermission.CANDIDATES_VIEW),
  employerJobApplicationController.getApplications
);

router.post(
  '/:organizationId/applications',
  protect,
  ...organizationIdValidation,
  ...createApplicationValidation,
  validate,
  requireOrganizationPermission(OrganizationPermission.INTERVIEWS_MANAGE),
  employerJobApplicationController.createApplication
);

router.get(
  '/:organizationId/applications/:applicationId',
  protect,
  ...organizationIdValidation,
  ...applicationIdValidation,
  validate,
  requireOrganizationPermission(OrganizationPermission.CANDIDATES_VIEW),
  employerJobApplicationController.getApplication
);

router.put(
  '/:organizationId/applications/:applicationId',
  protect,
  ...organizationIdValidation,
  ...applicationIdValidation,
  ...updateApplicationValidation,
  validate,
  requireOrganizationPermission(OrganizationPermission.INTERVIEWS_MANAGE),
  employerJobApplicationController.updateApplication
);

router.post(
  '/:organizationId/applications/:applicationId/status',
  protect,
  ...organizationIdValidation,
  ...applicationIdValidation,
  ...updateApplicationStatusValidation,
  validate,
  requireOrganizationPermission(OrganizationPermission.INTERVIEWS_MANAGE),
  employerJobApplicationController.updateApplicationStatus
);

// PATCH .../applications/:applicationId/pipeline-stage (23B) — same
// lifecycle authority as POST .../status above (pure pass-through to
// EmployerJobApplicationService.updateApplicationStatus); a distinct route
// for the Hiring Pipeline board's "move stage" action only.
router.patch(
  '/:organizationId/applications/:applicationId/pipeline-stage',
  protect,
  ...organizationIdValidation,
  ...applicationIdValidation,
  ...updateApplicationStatusValidation,
  validate,
  requireOrganizationPermission(OrganizationPermission.INTERVIEWS_MANAGE),
  employerHiringPipelineController.moveApplicationStage
);

// GET .../applications/:applicationId/timeline (23C) — append-only audit
// history: stored activities + a deterministic fallback creation milestone
// + a live-derived assessment_finalized milestone. Read-only; archived
// applications remain readable.
router.get(
  '/:organizationId/applications/:applicationId/timeline',
  protect,
  ...organizationIdValidation,
  ...applicationIdValidation,
  validate,
  requireOrganizationPermission(OrganizationPermission.CANDIDATES_VIEW),
  employerJobApplicationTimelineController.getTimeline
);

// POST/GET .../applications/:applicationId/decisions (23E) — append-only,
// HUMAN-entered decision/reason audit log. Audit labels only — never
// writes application.status, never auto-created by a status move.
const createDecisionValidation = [
  body('decisionType').isIn(EMPLOYER_JOB_APPLICATION_DECISION_TYPES).withMessage('Invalid decisionType'),
  body('reasonCode').isIn(EMPLOYER_JOB_APPLICATION_DECISION_REASON_CODES).withMessage('Invalid reasonCode'),
  body('notes').optional().isString().trim().isLength({ max: 2000 }).withMessage('notes must be at most 2000 characters'),
];

router.post(
  '/:organizationId/applications/:applicationId/decisions',
  protect,
  ...organizationIdValidation,
  ...applicationIdValidation,
  ...createDecisionValidation,
  validate,
  requireOrganizationPermission(OrganizationPermission.INTERVIEWS_MANAGE),
  employerJobApplicationDecisionController.createDecision
);

router.get(
  '/:organizationId/applications/:applicationId/decisions',
  protect,
  ...organizationIdValidation,
  ...applicationIdValidation,
  validate,
  requireOrganizationPermission(OrganizationPermission.CANDIDATES_VIEW),
  employerJobApplicationDecisionController.getDecisions
);

// POST/GET .../applications/:applicationId/notes (24A) — internal employer
// collaboration notes, immutable after creation. Discussion/context only —
// never affects scores, recommendations, or pipeline status.
const createNoteValidation = [
  body('body').isString().trim().isLength({ min: 1, max: 3000 }).withMessage('body is required (max 3000 characters)'),
  body('mentionMembershipIds').optional().isArray({ max: 10 }).withMessage('mentionMembershipIds must be an array of at most 10 ids'),
  body('mentionMembershipIds.*').optional().isMongoId().withMessage('Invalid mentionMembershipIds entry'),
];

router.post(
  '/:organizationId/applications/:applicationId/notes',
  protect,
  ...organizationIdValidation,
  ...applicationIdValidation,
  ...createNoteValidation,
  validate,
  requireOrganizationPermission(OrganizationPermission.INTERVIEWS_MANAGE),
  employerJobApplicationNoteController.createNote
);

router.get(
  '/:organizationId/applications/:applicationId/notes',
  protect,
  ...organizationIdValidation,
  ...applicationIdValidation,
  validate,
  requireOrganizationPermission(OrganizationPermission.CANDIDATES_VIEW),
  employerJobApplicationNoteController.getNotes
);

// GET/POST/PUT/DELETE .../applications/:applicationId/collaborators (24B) —
// application-local collaboration metadata ONLY. `collaborationRole` is
// never an RBAC permission; organization RBAC remains authoritative.
const assignCollaboratorValidation = [
  body('membershipId').isMongoId().withMessage('Invalid membershipId'),
  body('collaborationRole').isIn(Object.values(EmployerJobApplicationCollaborationRole)).withMessage('Invalid collaborationRole'),
];
const membershipIdParamValidation = [param('membershipId').isMongoId().withMessage('Invalid membershipId')];

router.get(
  '/:organizationId/applications/:applicationId/collaborators',
  protect,
  ...organizationIdValidation,
  ...applicationIdValidation,
  validate,
  requireOrganizationPermission(OrganizationPermission.CANDIDATES_VIEW),
  employerJobApplicationCollaborationController.getCollaborators
);

router.post(
  '/:organizationId/applications/:applicationId/collaborators',
  protect,
  ...organizationIdValidation,
  ...applicationIdValidation,
  ...assignCollaboratorValidation,
  validate,
  requireOrganizationPermission(OrganizationPermission.INTERVIEWS_MANAGE),
  employerJobApplicationCollaborationController.assignCollaborator
);

router.put(
  '/:organizationId/applications/:applicationId/collaborators',
  protect,
  ...organizationIdValidation,
  ...applicationIdValidation,
  ...assignCollaboratorValidation,
  validate,
  requireOrganizationPermission(OrganizationPermission.INTERVIEWS_MANAGE),
  employerJobApplicationCollaborationController.assignCollaborator
);

router.delete(
  '/:organizationId/applications/:applicationId/collaborators/:membershipId',
  protect,
  ...organizationIdValidation,
  ...applicationIdValidation,
  ...membershipIdParamValidation,
  validate,
  requireOrganizationPermission(OrganizationPermission.INTERVIEWS_MANAGE),
  employerJobApplicationCollaborationController.removeCollaborator
);

// GET .../collaboration/mentions (24B) — notes mentioning the ACTING
// membership, newest-first. In-app discoverability only, no delivery.
// QA-BL-082: page/limit feed skip()/limit() directly — a negative page used to reach MongoDB (500) and a negative
// limit was echoed back as pagination. Same bounds as every other list endpoint in this file.
const collaborationInboxPaginationValidation = [
  query('page').optional().isInt({ min: 1 }).withMessage('Page must be a positive integer'),
  query('limit').optional().isInt({ min: 1, max: 100 }).withMessage('Limit must be between 1 and 100'),
];

router.get(
  '/:organizationId/collaboration/mentions',
  protect,
  ...organizationIdValidation,
  ...collaborationInboxPaginationValidation,
  validate,
  requireOrganizationPermission(OrganizationPermission.ORGANIZATION_VIEW),
  employerCollaborationMentionsController.getMentions
);

// GET/PATCH/POST .../collaboration/notifications (24C) — in-app-only
// employer notification center. No email/SMS/push/delivery. Recipient is
// always the ACTING organization membership, never another member.
const notificationIdParamValidation = [param('notificationId').isMongoId().withMessage('Invalid notificationId')];

router.get(
  '/:organizationId/collaboration/notifications',
  protect,
  ...organizationIdValidation,
  ...collaborationInboxPaginationValidation,
  validate,
  requireOrganizationPermission(OrganizationPermission.ORGANIZATION_VIEW),
  employerCollaborationNotificationController.listNotifications
);

router.patch(
  '/:organizationId/collaboration/notifications/:notificationId/read',
  protect,
  ...organizationIdValidation,
  ...notificationIdParamValidation,
  validate,
  requireOrganizationPermission(OrganizationPermission.ORGANIZATION_VIEW),
  // QA-BL-015: marking the caller's own notifications read is open to every member (organization:view), but it is
  // still a write, so a suspended or archived organization refuses it like every other mutation (D6).
  requireWritableOrganization,
  employerCollaborationNotificationController.markRead
);

router.post(
  '/:organizationId/collaboration/notifications/read-all',
  protect,
  ...organizationIdValidation,
  validate,
  requireOrganizationPermission(OrganizationPermission.ORGANIZATION_VIEW),
  // QA-BL-015: marking the caller's own notifications read is open to every member (organization:view), but it is
  // still a write, so a suspended or archived organization refuses it like every other mutation (D6).
  requireWritableOrganization,
  employerCollaborationNotificationController.markAllRead
);

// POST/GET .../applications/:applicationId/communications (24D) — an
// auditable LOG of candidate communication that happened outside/around
// the platform. Creating a row NEVER sends an actual message.
const createCommunicationValidation = [
  body('direction').isIn(EMPLOYER_CANDIDATE_COMMUNICATION_DIRECTIONS).withMessage('Invalid direction'),
  body('channel').isIn(EMPLOYER_CANDIDATE_COMMUNICATION_CHANNELS).withMessage('Invalid channel'),
  body('communicationType').isIn(EMPLOYER_CANDIDATE_COMMUNICATION_TYPES).withMessage('Invalid communicationType'),
  body('subject').optional().isString().trim().isLength({ max: 300 }).withMessage('subject must be at most 300 characters'),
  body('summary').isString().trim().isLength({ min: 1, max: 3000 }).withMessage('summary is required (max 3000 characters)'),
  body('occurredAt').optional().isISO8601().withMessage('occurredAt must be a valid timestamp'),
];
const listCommunicationsValidation = [
  query('direction').optional().isIn(EMPLOYER_CANDIDATE_COMMUNICATION_DIRECTIONS).withMessage('Invalid direction'),
  query('channel').optional().isIn(EMPLOYER_CANDIDATE_COMMUNICATION_CHANNELS).withMessage('Invalid channel'),
  query('communicationType').optional().isIn(EMPLOYER_CANDIDATE_COMMUNICATION_TYPES).withMessage('Invalid communicationType'),
];

router.post(
  '/:organizationId/applications/:applicationId/communications',
  protect,
  ...organizationIdValidation,
  ...applicationIdValidation,
  ...createCommunicationValidation,
  validate,
  requireOrganizationPermission(OrganizationPermission.INTERVIEWS_MANAGE),
  employerCandidateCommunicationController.createCommunication
);

router.get(
  '/:organizationId/applications/:applicationId/communications',
  protect,
  ...organizationIdValidation,
  ...applicationIdValidation,
  ...listCommunicationsValidation,
  validate,
  requireOrganizationPermission(OrganizationPermission.CANDIDATES_VIEW),
  employerCandidateCommunicationController.getCommunications
);

// ============================================================================
// Employer Candidate Screening (19A) — compares one application's candidate
// resume analysis against the job's FINALIZED JD Intelligence Snapshot
// (17E) using the existing AI Gateway. No ranking across candidates (19D),
// no shortlist automation (19E), no interview generation. Reads use
// ORGANIZATION_VIEW (readable even on an archived organization/
// application); the screen mutation uses INTERVIEWS_MANAGE and is blocked
// on an archived organization or archived application. Never modifies the
// application, candidate, job, JD snapshot, or resume analysis.
// ============================================================================

router.post(
  '/:organizationId/applications/:applicationId/screening',
  protect,
  ...organizationIdValidation,
  ...applicationIdValidation,
  validate,
  requireOrganizationPermission(OrganizationPermission.INTERVIEWS_MANAGE),
  employerCandidateScreeningController.screenApplication
);

router.get(
  '/:organizationId/applications/:applicationId/screening',
  protect,
  ...organizationIdValidation,
  ...applicationIdValidation,
  validate,
  requireOrganizationPermission(OrganizationPermission.CANDIDATES_VIEW),
  employerCandidateScreeningController.getCurrentScreening
);

router.get(
  '/:organizationId/applications/:applicationId/screenings',
  protect,
  ...organizationIdValidation,
  ...applicationIdValidation,
  validate,
  requireOrganizationPermission(OrganizationPermission.CANDIDATES_VIEW),
  employerCandidateScreeningController.getScreeningHistory
);

// ============================================================================
// Explainable Candidate Score (19B) — a deterministic, fixed-formula
// breakdown of an already-COMPLETED 19A screening against the exact JD
// snapshot it was screened against. No AI call, no recalculation of
// skill/competency/experience/education matching, no ranking (19D), no gap
// engine (19C), no shortlist automation (19E). This calculated score is a
// SEPARATE, distinct number from the AI's own `screening.result
// .overallScore` — it never overwrites it. Reads use ORGANIZATION_VIEW and
// never calculate; generation uses INTERVIEWS_MANAGE and is blocked on an
// archived organization or archived application. Deterministic, so
// generation is idempotent: an existing score for the current screening is
// returned as-is, never recalculated.
// ============================================================================

const screeningIdValidation = [param('screeningId').isMongoId().withMessage('Invalid screening ID')];

router.post(
  '/:organizationId/applications/:applicationId/screening/score',
  protect,
  ...organizationIdValidation,
  ...applicationIdValidation,
  validate,
  requireOrganizationPermission(OrganizationPermission.INTERVIEWS_MANAGE),
  employerCandidateScreeningScoreController.generateScore
);

router.get(
  '/:organizationId/applications/:applicationId/screening/score',
  protect,
  ...organizationIdValidation,
  ...applicationIdValidation,
  validate,
  requireOrganizationPermission(OrganizationPermission.CANDIDATES_VIEW),
  employerCandidateScreeningScoreController.getScore
);

router.get(
  '/:organizationId/applications/:applicationId/screenings/:screeningId/score',
  protect,
  ...organizationIdValidation,
  ...applicationIdValidation,
  ...screeningIdValidation,
  validate,
  requireOrganizationPermission(OrganizationPermission.CANDIDATES_VIEW),
  employerCandidateScreeningScoreController.getScoreForScreening
);

// ============================================================================
// Candidate Skill & Requirement Gap Analysis (19C) — a deterministic
// breakdown derived from an already-COMPLETED 19A screening's own
// persisted result, its 19B explainable score (required to already exist),
// and the exact finalized JD snapshot the screening was run against. No AI
// call, no ranking (19D), no shortlist automation (19E), no remediation/
// training plan generation. Reads use ORGANIZATION_VIEW and never
// calculate; generation uses INTERVIEWS_MANAGE and is blocked on an
// archived organization or archived application. Deterministic, so
// generation is idempotent: an existing gap analysis for the current
// screening is returned as-is, never recalculated.
// ============================================================================

router.post(
  '/:organizationId/applications/:applicationId/screening/gaps',
  protect,
  ...organizationIdValidation,
  ...applicationIdValidation,
  validate,
  requireOrganizationPermission(OrganizationPermission.INTERVIEWS_MANAGE),
  employerCandidateScreeningGapController.generateGaps
);

router.get(
  '/:organizationId/applications/:applicationId/screening/gaps',
  protect,
  ...organizationIdValidation,
  ...applicationIdValidation,
  validate,
  requireOrganizationPermission(OrganizationPermission.CANDIDATES_VIEW),
  employerCandidateScreeningGapController.getGaps
);

router.get(
  '/:organizationId/applications/:applicationId/screenings/:screeningId/gaps',
  protect,
  ...organizationIdValidation,
  ...applicationIdValidation,
  ...screeningIdValidation,
  validate,
  requireOrganizationPermission(OrganizationPermission.CANDIDATES_VIEW),
  employerCandidateScreeningGapController.getGapsForScreening
);

// ============================================================================
// Candidate Ranking (19D) — a live, deterministic, job-level read computed
// from persisted applications + the CURRENT applicable 19B explainable
// score. No AI call, no persisted ranking document, no mutation. Ranks
// ONLY by the deterministic 19B score — never the 19A AI overallScore,
// recommendation, or gap severity. Read-only, so an archived organization/
// job remains readable.
// ============================================================================

const rankingQueryValidation = [
  query('status').optional().isIn(Object.values(EmployerJobApplicationStatus)).withMessage('Invalid application status'),
  query('minScore').optional().isFloat({ min: 0, max: 100 }).withMessage('minScore must be between 0 and 100'),
  query('search').optional().isString().trim().isLength({ max: 200 }).withMessage('search must be at most 200 characters'),
];

router.get(
  '/:organizationId/jobs/:jobId/ranking',
  protect,
  ...organizationIdValidation,
  ...jobIdValidation,
  ...rankingQueryValidation,
  validate,
  requireOrganizationPermission(OrganizationPermission.CANDIDATES_VIEW),
  employerCandidateRankingController.getJobRanking
);

// ============================================================================
// Job Candidate Comparison (23A) — a live, deterministic, job-level read
// across candidates with a COMPLETED 22E finalization. Distinct from 19D's
// pre-interview screening ranking above: this orders ONLY by finalized
// post-assessment evidence metrics (comparisonPosition), never resume/
// screening scores. No AI, no persisted comparison document, no
// recommendation. Read-only, so an archived organization/job remains
// readable.
// ============================================================================

const candidateComparisonQueryValidation = [
  query('status').optional().isIn(Object.values(EmployerJobApplicationStatus)).withMessage('Invalid application status'),
  query('minOverallScore').optional().isFloat({ min: 0, max: 100 }).withMessage('minOverallScore must be between 0 and 100'),
  query('search').optional().isString().trim().isLength({ max: 200 }).withMessage('search must be at most 200 characters'),
  query('finalizedOnly').optional().isBoolean().withMessage('finalizedOnly must be a boolean'),
];

router.get(
  '/:organizationId/jobs/:jobId/candidate-comparison',
  protect,
  ...organizationIdValidation,
  ...jobIdValidation,
  ...candidateComparisonQueryValidation,
  validate,
  requireOrganizationPermission(OrganizationPermission.CANDIDATES_VIEW),
  employerHiringCandidateComparisonController.getComparison
);

// ============================================================================
// Hiring Pipeline Board (23B) — a live, deterministic read grouping the
// EXISTING EmployerJobApplication.status values into columns; no new status
// model, finalized 22E assessment metadata shown for context only. Never
// auto-advances a stage based on score/finalization/comparison position.
// ============================================================================

router.get(
  '/:organizationId/jobs/:jobId/pipeline',
  protect,
  ...organizationIdValidation,
  ...jobIdValidation,
  validate,
  requireOrganizationPermission(OrganizationPermission.CANDIDATES_VIEW),
  employerHiringPipelineController.getJobPipeline
);

// GET .../jobs/:jobId/pipeline-analytics (23D) — deterministic (no AI),
// live funnel/conversion analytics. Current-state counts are authoritative;
// observed funnel/transition timing use ONLY stored 23C activity, never
// current status inference. Never persisted.
router.get(
  '/:organizationId/jobs/:jobId/pipeline-analytics',
  protect,
  ...organizationIdValidation,
  ...jobIdValidation,
  validate,
  requireOrganizationPermission(OrganizationPermission.ORGANIZATION_VIEW),
  employerHiringPipelineAnalyticsController.getJobPipelineAnalytics
);

// GET .../jobs/:jobId/collaboration-analytics (24E) — deterministic (no
// AI) aggregate of 24A-24D employer collaboration/communication activity.
// Activity-frequency only — never recruiter ranking/scoring. Never persisted.
router.get(
  '/:organizationId/jobs/:jobId/collaboration-analytics',
  protect,
  ...organizationIdValidation,
  ...jobIdValidation,
  validate,
  requireOrganizationPermission(OrganizationPermission.ANALYTICS_VIEW),
  employerCollaborationAnalyticsController.getJobAnalytics
);

// GET/POST .../applications/:applicationId/skill-graph[/build] (25A) —
// deterministic (no AI) unification of structured skill/competency names
// already present across existing hiring artifacts. GET never auto-builds.
router.get(
  '/:organizationId/applications/:applicationId/skill-graph',
  protect,
  ...organizationIdValidation,
  ...applicationIdValidation,
  validate,
  requireOrganizationPermission(OrganizationPermission.CANDIDATES_VIEW),
  employerSkillGraphController.getSkillGraph
);

router.post(
  '/:organizationId/applications/:applicationId/skill-graph/build',
  protect,
  ...organizationIdValidation,
  ...applicationIdValidation,
  validate,
  requireOrganizationPermission(OrganizationPermission.INTERVIEWS_MANAGE),
  employerSkillGraphController.buildSkillGraph
);

// GET/POST .../applications/:applicationId/skill-intelligence[/build] (25B)
// — deterministic (no AI) evidence-strength/gap intelligence over the
// exact 25A graph. Requires an existing built graph; never auto-builds it.
router.get(
  '/:organizationId/applications/:applicationId/skill-intelligence',
  protect,
  ...organizationIdValidation,
  ...applicationIdValidation,
  validate,
  requireOrganizationPermission(OrganizationPermission.CANDIDATES_VIEW),
  employerSkillEvidenceIntelligenceController.getSkillIntelligence
);

router.post(
  '/:organizationId/applications/:applicationId/skill-intelligence/build',
  protect,
  ...organizationIdValidation,
  ...applicationIdValidation,
  validate,
  requireOrganizationPermission(OrganizationPermission.INTERVIEWS_MANAGE),
  employerSkillEvidenceIntelligenceController.buildSkillIntelligence
);

// GET/POST .../candidates/:candidateId/skill-memory[/refresh] (25C) —
// organization-scoped historical skill evidence memory across a
// candidate's applications, rebuilt ONLY from existing 25B intelligence.
router.get(
  '/:organizationId/candidates/:candidateId/skill-memory',
  protect,
  ...organizationIdValidation,
  ...candidateIdValidation,
  validate,
  requireOrganizationPermission(OrganizationPermission.CANDIDATES_VIEW),
  employerCandidateSkillMemoryController.getSkillMemory
);

router.post(
  '/:organizationId/candidates/:candidateId/skill-memory/refresh',
  protect,
  ...organizationIdValidation,
  ...candidateIdValidation,
  validate,
  requireOrganizationPermission(OrganizationPermission.INTERVIEWS_MANAGE),
  employerCandidateSkillMemoryController.refreshSkillMemory
);

// GET/POST .../candidates/:candidateId/skill-evolution[/refresh] (25D) —
// deterministic (no AI) evidence-evolution/recency built ONLY from an
// existing 25C skill memory row per skill. Never claims the candidate's
// actual skill improved/declined — only that collected EVIDENCE did.
router.get(
  '/:organizationId/candidates/:candidateId/skill-evolution',
  protect,
  ...organizationIdValidation,
  ...candidateIdValidation,
  validate,
  requireOrganizationPermission(OrganizationPermission.CANDIDATES_VIEW),
  employerCandidateSkillEvolutionController.getSkillEvolution
);

router.post(
  '/:organizationId/candidates/:candidateId/skill-evolution/refresh',
  protect,
  ...organizationIdValidation,
  ...candidateIdValidation,
  validate,
  requireOrganizationPermission(OrganizationPermission.INTERVIEWS_MANAGE),
  employerCandidateSkillEvolutionController.refreshSkillEvolution
);

// GET .../talent/skill-map (25E) — aggregate-only organization talent skill
// summary over existing 25C memory (+25D enrichment where present). Never
// returns candidate identities.
router.get(
  '/:organizationId/talent/skill-map',
  protect,
  ...organizationIdValidation,
  validate,
  requireOrganizationPermission(OrganizationPermission.ANALYTICS_VIEW),
  employerTalentSkillMapController.getSkillMap
);

// GET .../talent/skill-search (25E) — deterministic (no AI, no fuzzy/
// semantic matching) discovery of candidates by existing structured skill
// evidence. NOT candidate ranking/hiring recommendation.
const talentSkillSearchValidation = [
  query('search').optional().isString().trim().isLength({ max: 200 }).withMessage('search must be at most 200 characters'),
  query('skillNodeIds')
    .optional()
    .isString()
    .custom((value: string) => {
      const ids = value
        .split(',')
        .map((id) => id.trim())
        .filter((id) => id.length > 0);
      if (ids.length === 0 || !ids.every((id) => /^[0-9a-fA-F]{24}$/.test(id))) {
        throw new Error('skillNodeIds must be a comma-separated list of valid IDs');
      }
      return true;
    }),
  query('classification')
    .optional()
    .isIn(['strong_evidence', 'supported', 'limited_evidence', 'additional_candidate_skill'])
    .withMessage('Invalid classification'),
  query('recencyBucket').optional().isIn(['recent', 'aging', 'stale']).withMessage('Invalid recencyBucket'),
  query('minEvidenceStrength').optional().isInt({ min: 0, max: 100 }).withMessage('minEvidenceStrength must be between 0 and 100'),
  query('page').optional().isInt({ min: 1 }).withMessage('Page must be a positive integer'),
  query('limit').optional().isInt({ min: 1, max: 100 }).withMessage('Limit must be between 1 and 100'),
];

router.get(
  '/:organizationId/talent/skill-search',
  protect,
  ...organizationIdValidation,
  ...talentSkillSearchValidation,
  validate,
  requireOrganizationPermission(OrganizationPermission.CANDIDATES_VIEW),
  employerTalentSkillMapController.searchTalent
);

// ============================================================================
// Employer Shortlist Workflow (19E) — an explicit recruiter action only;
// NEVER automatic. Reuses the EXISTING 18D application lifecycle
// (screening -> shortlisted, via EmployerJobApplicationService itself) and
// the EXISTING 19A/19B services to resolve the CURRENT applicable
// screening/score — no new scoring formula. Reads use ORGANIZATION_VIEW
// (readable even on an archived organization/application); the shortlist
// mutation uses INTERVIEWS_MANAGE and is blocked on an archived
// organization, job, candidate, or application.
// ============================================================================

router.post(
  '/:organizationId/applications/:applicationId/shortlist',
  protect,
  ...organizationIdValidation,
  ...applicationIdValidation,
  validate,
  requireOrganizationPermission(OrganizationPermission.INTERVIEWS_MANAGE),
  employerCandidateShortlistController.shortlistApplication
);

router.get(
  '/:organizationId/applications/:applicationId/shortlist',
  protect,
  ...organizationIdValidation,
  ...applicationIdValidation,
  validate,
  requireOrganizationPermission(OrganizationPermission.CANDIDATES_VIEW),
  employerCandidateShortlistController.getApplicationShortlist
);

router.get(
  '/:organizationId/jobs/:jobId/shortlist',
  protect,
  ...organizationIdValidation,
  ...jobIdValidation,
  validate,
  requireOrganizationPermission(OrganizationPermission.CANDIDATES_VIEW),
  employerCandidateShortlistController.getJobShortlist
);

// ============================================================================
// Employer Interview Blueprint (20A) — a structured interview PLAN
// (question intents / planning slots only, never final candidate-facing
// questions) for a shortlisted application. Job truth is ONLY the
// finalized JD Intelligence Snapshot (17E); candidate context is ONLY the
// structured 19A screening + 19B explainable score + (optional) 19C gap
// analysis — never raw JD/resume text, never demographic/contact
// information. No interview session/invitation is created here (20B/20C/
// 20D). Reads use ORGANIZATION_VIEW (readable even on an archived
// organization/application); the generate mutation uses INTERVIEWS_MANAGE
// and requires the application to be shortlisted with all current
// prerequisites present.
// ============================================================================

router.post(
  '/:organizationId/applications/:applicationId/interview-blueprint',
  protect,
  ...organizationIdValidation,
  ...applicationIdValidation,
  validate,
  requireOrganizationPermission(OrganizationPermission.INTERVIEWS_MANAGE),
  employerInterviewBlueprintController.generateBlueprint
);

router.get(
  '/:organizationId/applications/:applicationId/interview-blueprint',
  protect,
  ...organizationIdValidation,
  ...applicationIdValidation,
  validate,
  requireOrganizationPermission(OrganizationPermission.CANDIDATES_VIEW),
  employerInterviewBlueprintController.getCurrentBlueprint
);

router.get(
  '/:organizationId/applications/:applicationId/interview-blueprints',
  protect,
  ...organizationIdValidation,
  ...applicationIdValidation,
  validate,
  requireOrganizationPermission(OrganizationPermission.CANDIDATES_VIEW),
  employerInterviewBlueprintController.getBlueprintHistory
);

// ============================================================================
// Interview Competency Coverage / Evaluation Rubric (20B) — a
// DETERMINISTIC (no AI) transformation of a COMPLETED 20A blueprint + the
// exact finalized JD competencies it was generated from into an immutable
// interviewer evaluation rubric. Guides interviewer evaluation only —
// never a candidate score, never final candidate-facing questions, no
// interview session/invitation. Reads use ORGANIZATION_VIEW (readable
// even on an archived organization/application); the generate mutation
// uses INTERVIEWS_MANAGE and requires a completed current 20A blueprint.
// ============================================================================

const blueprintIdValidation = [param('blueprintId').isMongoId().withMessage('Invalid blueprint ID')];

router.post(
  '/:organizationId/applications/:applicationId/interview-blueprint/rubric',
  protect,
  ...organizationIdValidation,
  ...applicationIdValidation,
  validate,
  requireOrganizationPermission(OrganizationPermission.INTERVIEWS_MANAGE),
  employerInterviewCompetencyRubricController.generateRubric
);

router.get(
  '/:organizationId/applications/:applicationId/interview-blueprint/rubric',
  protect,
  ...organizationIdValidation,
  ...applicationIdValidation,
  validate,
  requireOrganizationPermission(OrganizationPermission.CANDIDATES_VIEW),
  employerInterviewCompetencyRubricController.getCurrentRubric
);

router.get(
  '/:organizationId/applications/:applicationId/interview-blueprints/:blueprintId/rubric',
  protect,
  ...organizationIdValidation,
  ...applicationIdValidation,
  ...blueprintIdValidation,
  validate,
  requireOrganizationPermission(OrganizationPermission.CANDIDATES_VIEW),
  employerInterviewCompetencyRubricController.getRubricForBlueprint
);

// ============================================================================
// Employer Interview Invitation (20C) — a secure, hashed-token invitation
// for a shortlisted application with a completed 20A blueprint + 20B
// rubric. No email is sent, no public token-consumption endpoint yet
// (20D), no interview session/answer capture. Reads use ORGANIZATION_VIEW
// (readable even on an archived organization/application); mutations use
// INTERVIEWS_MANAGE and are blocked on an archived organization, job, or
// candidate. `invitedEmail`/`invitedName`/candidate/job/blueprint/rubric
// ids are NEVER accepted from the client — always derived server-side.
// ============================================================================

const createInterviewInvitationValidation = [
  body('organizationId').not().exists().withMessage('organizationId cannot be set'),
  body('applicationId').not().exists().withMessage('applicationId cannot be set'),
  body('jobId').not().exists().withMessage('jobId cannot be set'),
  body('candidateId').not().exists().withMessage('candidateId cannot be set'),
  body('blueprintId').not().exists().withMessage('blueprintId cannot be set'),
  body('rubricId').not().exists().withMessage('rubricId cannot be set'),
  body('status').not().exists().withMessage('status cannot be set'),
  body('tokenHash').not().exists().withMessage('tokenHash cannot be set'),
  body('invitedEmail').not().exists().withMessage('invitedEmail cannot be set — it is derived from the candidate record'),
  body('invitedName').not().exists().withMessage('invitedName cannot be set — it is derived from the candidate record'),
  body('expiresAt').not().exists().withMessage('expiresAt cannot be set directly — use expiresInDays'),
  body('createdByMembershipId').not().exists().withMessage('createdByMembershipId cannot be set'),
  body('createdAt').not().exists().withMessage('createdAt cannot be set'),
  body('updatedAt').not().exists().withMessage('updatedAt cannot be set'),
  body('expiresInDays').optional().isInt({ min: 1, max: 30 }).withMessage('expiresInDays must be between 1 and 30'),
  body('message').optional().isString().trim().isLength({ max: 1000 }).withMessage('message must be at most 1000 characters'),
];

router.post(
  '/:organizationId/applications/:applicationId/interview-invitation',
  protect,
  ...organizationIdValidation,
  ...applicationIdValidation,
  ...createInterviewInvitationValidation,
  validate,
  requireOrganizationPermission(OrganizationPermission.INTERVIEWS_MANAGE),
  employerInterviewInvitationController.createInvitation
);

// PR-PEOPLE-2 §16 — bulk interview-invitation creation across multiple
// applications in one call (organization-scoped, not nested under a
// single applicationId — see EmployerInterviewInvitationService.
// bulkCreateInvitations, which loops the exact same createInvitation
// above). Registered BEFORE the ':applicationId' routes below so the
// literal path segment 'interview-invitations' can never be captured by
// the ':applicationId' param matcher.
const bulkCreateInterviewInvitationsValidation = [
  body('applicationIds').isArray({ min: 1, max: 200 }).withMessage('applicationIds must be a non-empty array of at most 200 items'),
  body('applicationIds.*').isMongoId().withMessage('Each applicationId must be a valid ID'),
  body('expiresInDays').optional().isInt({ min: 1, max: 30 }).withMessage('expiresInDays must be between 1 and 30'),
  body('message').optional().isString().trim().isLength({ max: 1000 }).withMessage('message must be at most 1000 characters'),
];

router.post(
  '/:organizationId/applications/interview-invitations/bulk',
  protect,
  ...organizationIdValidation,
  ...bulkCreateInterviewInvitationsValidation,
  validate,
  requireOrganizationPermission(OrganizationPermission.INTERVIEWS_MANAGE),
  employerInterviewInvitationController.bulkCreateInvitations
);

router.get(
  '/:organizationId/applications/:applicationId/interview-invitation',
  protect,
  ...organizationIdValidation,
  ...applicationIdValidation,
  validate,
  requireOrganizationPermission(OrganizationPermission.CANDIDATES_VIEW),
  employerInterviewInvitationController.getCurrentInvitation
);

router.post(
  '/:organizationId/applications/:applicationId/interview-invitation/regenerate',
  protect,
  ...organizationIdValidation,
  ...applicationIdValidation,
  validate,
  requireOrganizationPermission(OrganizationPermission.INTERVIEWS_MANAGE),
  employerInterviewInvitationController.regenerateInvitation
);

router.post(
  '/:organizationId/applications/:applicationId/interview-invitation/revoke',
  protect,
  ...organizationIdValidation,
  ...applicationIdValidation,
  validate,
  requireOrganizationPermission(OrganizationPermission.INTERVIEWS_MANAGE),
  employerInterviewInvitationController.revokeInvitation
);

// PR-COMM-5 — re-attempts sending the SAME active invitation's most recent
// delivery immediately; never rotates the token, never duplicates the invitation.
router.post(
  '/:organizationId/applications/:applicationId/interview-invitation/retry-email',
  protect,
  ...organizationIdValidation,
  ...applicationIdValidation,
  validate,
  requireOrganizationPermission(OrganizationPermission.INTERVIEWS_MANAGE),
  employerInterviewInvitationController.retryInvitationEmail
);

// ============================================================================
// Employer Interview Session — authenticated recruiter READ only (20E).
// The session itself is created exclusively through the PUBLIC candidate
// handoff (see publicEmployerInterviewInvitation.routes.ts); no mutation
// exists on this authenticated side.
// ============================================================================

router.get(
  '/:organizationId/applications/:applicationId/interview-session',
  protect,
  ...organizationIdValidation,
  ...applicationIdValidation,
  validate,
  requireOrganizationPermission(OrganizationPermission.CANDIDATES_VIEW),
  employerInterviewSessionController.getCurrentSession
);

// GET .../interview-session/questions (21A) — recruiter-facing read of the
// materialized questions, including evaluation metadata never shown to the
// candidate. No mutation; materialization itself only happens through the
// public candidate handoff.
router.get(
  '/:organizationId/applications/:applicationId/interview-session/questions',
  protect,
  ...organizationIdValidation,
  ...applicationIdValidation,
  validate,
  requireOrganizationPermission(OrganizationPermission.CANDIDATES_VIEW),
  employerInterviewSessionController.getCurrentSessionQuestions
);

// GET .../interview-session/answers (21B) — recruiter-facing read of saved
// candidate answers. No evaluation field exists yet.
router.get(
  '/:organizationId/applications/:applicationId/interview-session/answers',
  protect,
  ...organizationIdValidation,
  ...applicationIdValidation,
  validate,
  requireOrganizationPermission(OrganizationPermission.CANDIDATES_VIEW),
  employerInterviewSessionController.getCurrentSessionAnswers
);

// POST .../interview-session/evaluate (21D) — question-level evaluation only,
// no final report. Mutation, so INTERVIEWS_MANAGE (not ORGANIZATION_VIEW).
router.post(
  '/:organizationId/applications/:applicationId/interview-session/evaluate',
  protect,
  ...organizationIdValidation,
  ...applicationIdValidation,
  validate,
  requireOrganizationPermission(OrganizationPermission.INTERVIEWS_MANAGE),
  employerInterviewSessionController.evaluateCurrentSession
);

// POST/GET .../interview-session/result (21E) — deterministic (no AI)
// aggregate of 21D question evaluations into one immutable result.
router.post(
  '/:organizationId/applications/:applicationId/interview-session/result',
  protect,
  ...organizationIdValidation,
  ...applicationIdValidation,
  validate,
  requireOrganizationPermission(OrganizationPermission.INTERVIEWS_MANAGE),
  employerHiringAssessmentResultController.createResult
);

router.get(
  '/:organizationId/applications/:applicationId/interview-session/result',
  protect,
  ...organizationIdValidation,
  ...applicationIdValidation,
  validate,
  requireOrganizationPermission(OrganizationPermission.CANDIDATES_VIEW),
  employerHiringAssessmentResultController.getResult
);

// POST/GET .../interview-session/evidence (22A) — deterministic (no AI)
// evidence matrix built from 21D evaluations + 21E assessment result.
router.post(
  '/:organizationId/applications/:applicationId/interview-session/evidence',
  protect,
  ...organizationIdValidation,
  ...applicationIdValidation,
  validate,
  requireOrganizationPermission(OrganizationPermission.INTERVIEWS_MANAGE),
  employerHiringEvidenceMatrixController.createMatrix
);

router.get(
  '/:organizationId/applications/:applicationId/interview-session/evidence',
  protect,
  ...organizationIdValidation,
  ...applicationIdValidation,
  validate,
  requireOrganizationPermission(OrganizationPermission.CANDIDATES_VIEW),
  employerHiringEvidenceMatrixController.getMatrix
);

// POST/GET .../interview-session/follow-up-plan (22B) — employer-only
// follow-up question SUGGESTIONS for competencies the 22A evidence matrix
// marked requiresFollowUp. Never appended to Interview.questions.
router.post(
  '/:organizationId/applications/:applicationId/interview-session/follow-up-plan',
  protect,
  ...organizationIdValidation,
  ...applicationIdValidation,
  validate,
  requireOrganizationPermission(OrganizationPermission.INTERVIEWS_MANAGE),
  employerHiringFollowUpPlanController.createPlan
);

router.get(
  '/:organizationId/applications/:applicationId/interview-session/follow-up-plan',
  protect,
  ...organizationIdValidation,
  ...applicationIdValidation,
  validate,
  requireOrganizationPermission(OrganizationPermission.CANDIDATES_VIEW),
  employerHiringFollowUpPlanController.getPlan
);

// POST/GET .../interview-session/report (22C) — one immutable, employer-only
// narrative report built from 21E result + 22A matrix + 22B follow-up plan.
// No hire/reject recommendation, never candidate-facing.
router.post(
  '/:organizationId/applications/:applicationId/interview-session/report',
  protect,
  ...organizationIdValidation,
  ...applicationIdValidation,
  validate,
  requireOrganizationPermission(OrganizationPermission.INTERVIEWS_MANAGE),
  employerHiringAssessmentReportController.createReport
);

router.get(
  '/:organizationId/applications/:applicationId/interview-session/report',
  protect,
  ...organizationIdValidation,
  ...applicationIdValidation,
  validate,
  requireOrganizationPermission(OrganizationPermission.CANDIDATES_VIEW),
  employerHiringAssessmentReportController.getReport
);

// GET .../interview-session/report/export (22D) — authenticated, exact-tenant
// PDF download of the existing immutable 22C report. No public/token access.
router.get(
  '/:organizationId/applications/:applicationId/interview-session/report/export',
  protect,
  ...organizationIdValidation,
  ...applicationIdValidation,
  validate,
  requireOrganizationPermission(OrganizationPermission.CANDIDATES_VIEW),
  employerHiringAssessmentReportController.exportReport
);

// GET/POST .../interview-session/report/reviews (22D) — informational
// recruiter review workflow, never a hire/reject verdict, never mutates
// the report or EmployerJobApplication.status.
router.get(
  '/:organizationId/applications/:applicationId/interview-session/report/reviews',
  protect,
  ...organizationIdValidation,
  ...applicationIdValidation,
  validate,
  requireOrganizationPermission(OrganizationPermission.CANDIDATES_VIEW),
  employerHiringReportReviewController.getReviews
);

router.post(
  '/:organizationId/applications/:applicationId/interview-session/report/reviews',
  protect,
  ...organizationIdValidation,
  ...applicationIdValidation,
  body('reviewNotes').optional().isString().trim().isLength({ max: 2000 }).withMessage('reviewNotes must be at most 2000 characters'),
  validate,
  requireOrganizationPermission(OrganizationPermission.INTERVIEWS_MANAGE),
  employerHiringReportReviewController.upsertReview
);

// POST/GET .../interview-session/finalization (22E) — one immutable record
// pinning the completed Sprint 21/22 assessment evidence package for
// downstream Sprint 23 work. NOT a hire/reject decision.
router.post(
  '/:organizationId/applications/:applicationId/interview-session/finalization',
  protect,
  ...organizationIdValidation,
  ...applicationIdValidation,
  validate,
  requireOrganizationPermission(OrganizationPermission.INTERVIEWS_MANAGE),
  employerHiringAssessmentFinalizationController.createFinalization
);

router.get(
  '/:organizationId/applications/:applicationId/interview-session/finalization',
  protect,
  ...organizationIdValidation,
  ...applicationIdValidation,
  validate,
  requireOrganizationPermission(OrganizationPermission.CANDIDATES_VIEW),
  employerHiringAssessmentFinalizationController.getFinalization
);

// GET/POST .../interviews/:interviewId/questions/:questionId/reasoning-signals[/generate]
// (26A) — observable-reasoning-evidence intelligence for ONE hiring-
// assessment answer. `questionId` is the SAME question-index identifier
// `Interview.evaluateQuestion` already uses (questions have no persisted
// `_id`). Never chain-of-thought, never a hiring recommendation.
const interviewIdValidation = [param('interviewId').isMongoId().withMessage('Invalid interview ID')];
const questionIdValidation = [param('questionId').isInt({ min: 0 }).withMessage('Invalid question index')];

router.get(
  '/:organizationId/interviews/:interviewId/questions/:questionId/reasoning-signals',
  protect,
  ...organizationIdValidation,
  ...interviewIdValidation,
  ...questionIdValidation,
  validate,
  requireOrganizationPermission(OrganizationPermission.CANDIDATES_VIEW),
  employerHiringAnswerReasoningController.getReasoningSignals
);

router.post(
  '/:organizationId/interviews/:interviewId/questions/:questionId/reasoning-signals/generate',
  protect,
  ...organizationIdValidation,
  ...interviewIdValidation,
  ...questionIdValidation,
  validate,
  requireOrganizationPermission(OrganizationPermission.INTERVIEWS_MANAGE),
  employerHiringAnswerReasoningController.generateReasoningSignals
);

// GET/POST .../interviews/:interviewId/questions/:questionId/confidence-signals[/generate]
// (26B) — observable confidence/uncertainty-handling intelligence for ONE
// hiring-assessment answer. NOT lie detection, NOT a truth/personality
// score. 26A is optional enrichment only; never auto-generated here.
router.get(
  '/:organizationId/interviews/:interviewId/questions/:questionId/confidence-signals',
  protect,
  ...organizationIdValidation,
  ...interviewIdValidation,
  ...questionIdValidation,
  validate,
  requireOrganizationPermission(OrganizationPermission.CANDIDATES_VIEW),
  employerHiringAnswerConfidenceController.getConfidenceSignals
);

router.post(
  '/:organizationId/interviews/:interviewId/questions/:questionId/confidence-signals/generate',
  protect,
  ...organizationIdValidation,
  ...interviewIdValidation,
  ...questionIdValidation,
  validate,
  requireOrganizationPermission(OrganizationPermission.INTERVIEWS_MANAGE),
  employerHiringAnswerConfidenceController.generateConfidenceSignals
);

// GET/POST .../interviews/:interviewId/consistency[/generate] (26C) —
// observable answer-to-answer consistency across ALL questions of one
// hiring assessment. NOT deception/lie detection.
router.get(
  '/:organizationId/interviews/:interviewId/consistency',
  protect,
  ...organizationIdValidation,
  ...interviewIdValidation,
  validate,
  requireOrganizationPermission(OrganizationPermission.CANDIDATES_VIEW),
  employerHiringAssessmentConsistencyController.getConsistency
);

router.post(
  '/:organizationId/interviews/:interviewId/consistency/generate',
  protect,
  ...organizationIdValidation,
  ...interviewIdValidation,
  validate,
  requireOrganizationPermission(OrganizationPermission.INTERVIEWS_MANAGE),
  employerHiringAssessmentConsistencyController.generateConsistency
);

// GET/POST .../interviews/:interviewId/claim-verification[/generate] (26D)
// — internal claim/evidence-alignment against structured evidence ALREADY
// available in this hiring chain. NOT external fact-checking, NOT lie/
// deception detection.
router.get(
  '/:organizationId/interviews/:interviewId/claim-verification',
  protect,
  ...organizationIdValidation,
  ...interviewIdValidation,
  validate,
  requireOrganizationPermission(OrganizationPermission.CANDIDATES_VIEW),
  employerHiringClaimVerificationController.getClaimVerification
);

router.post(
  '/:organizationId/interviews/:interviewId/claim-verification/generate',
  protect,
  ...organizationIdValidation,
  ...interviewIdValidation,
  validate,
  requireOrganizationPermission(OrganizationPermission.INTERVIEWS_MANAGE),
  employerHiringClaimVerificationController.generateClaimVerification
);

// GET/POST .../interviews/:interviewId/reasoning-confidence-aggregate[/build]
// (26E) — deterministic (NO AI) assessment-level aggregate over
// already-completed 26A-26D artifacts. Never auto-generates 26A-26D.
router.get(
  '/:organizationId/interviews/:interviewId/reasoning-confidence-aggregate',
  protect,
  ...organizationIdValidation,
  ...interviewIdValidation,
  validate,
  requireOrganizationPermission(OrganizationPermission.CANDIDATES_VIEW),
  employerHiringReasoningConfidenceAggregateController.getAggregate
);

router.post(
  '/:organizationId/interviews/:interviewId/reasoning-confidence-aggregate/build',
  protect,
  ...organizationIdValidation,
  ...interviewIdValidation,
  validate,
  requireOrganizationPermission(OrganizationPermission.INTERVIEWS_MANAGE),
  employerHiringReasoningConfidenceAggregateController.buildAggregate
);

// GET/POST .../interviews/:interviewId/graph[/build] (27A) — deterministic
// (NO AI) structural graph over the existing 20A blueprint/20B rubric/21A
// materialized questions. Stored structure only; never adapts the running
// interview. Dynamic follow-up routing/adaptive difficulty are 27B+.
router.get(
  '/:organizationId/interviews/:interviewId/graph',
  protect,
  ...organizationIdValidation,
  ...interviewIdValidation,
  validate,
  requireOrganizationPermission(OrganizationPermission.CANDIDATES_VIEW),
  employerInterviewGraphController.getGraph
);

router.post(
  '/:organizationId/interviews/:interviewId/graph/build',
  protect,
  ...organizationIdValidation,
  ...interviewIdValidation,
  validate,
  requireOrganizationPermission(OrganizationPermission.INTERVIEWS_MANAGE),
  employerInterviewGraphController.buildGraph
);

// GET/PUT .../interviews/:interviewId/knowledge-config (29D) — opt-in RAG
// grounding configuration. Disabled by default; never auto-injects
// organization knowledge without this being explicitly enabled.
const knowledgeConfigValidation = [
  body('enabled').optional().isBoolean().withMessage('enabled must be a boolean'),
  body('knowledgeBaseIds').optional().isArray().withMessage('knowledgeBaseIds must be an array'),
  body('knowledgeBaseIds.*').optional().isMongoId().withMessage('Invalid knowledge base ID'),
  body('maxRetrievedChunks').optional().isInt({ min: 1, max: 10 }).withMessage('maxRetrievedChunks must be between 1 and 10'),
];

router.get(
  '/:organizationId/interviews/:interviewId/knowledge-config',
  protect,
  ...organizationIdValidation,
  ...interviewIdValidation,
  validate,
  requireOrganizationPermission(OrganizationPermission.ORGANIZATION_VIEW),
  employerInterviewKnowledgeConfigController.getConfig
);

router.put(
  '/:organizationId/interviews/:interviewId/knowledge-config',
  protect,
  ...organizationIdValidation,
  ...interviewIdValidation,
  ...knowledgeConfigValidation,
  validate,
  requireOrganizationPermission(OrganizationPermission.INTERVIEWS_MANAGE),
  employerInterviewKnowledgeConfigController.updateConfig
);

// GET/POST .../interviews/:interviewId/questions/:questionIndex/follow-up-route
// (27B) — targeted dynamic follow-up ROUTING, not coaching. At most one
// generated follow-up per source question; a dynamic follow-up is never
// itself routed for another follow-up.
const questionIndexValidation = [param('questionIndex').isInt({ min: 0 }).withMessage('Invalid question index')];

router.get(
  '/:organizationId/interviews/:interviewId/questions/:questionIndex/follow-up-route',
  protect,
  ...organizationIdValidation,
  ...interviewIdValidation,
  ...questionIndexValidation,
  validate,
  requireOrganizationPermission(OrganizationPermission.CANDIDATES_VIEW),
  employerInterviewFollowUpRouteController.getFollowUpRoute
);

router.post(
  '/:organizationId/interviews/:interviewId/questions/:questionIndex/follow-up-route',
  protect,
  ...organizationIdValidation,
  ...interviewIdValidation,
  ...questionIndexValidation,
  validate,
  requireOrganizationPermission(OrganizationPermission.INTERVIEWS_MANAGE),
  employerInterviewFollowUpRouteController.generateFollowUpRoute
);

// GET/POST .../interviews/:interviewId/questions/:questionIndex/knowledge-evaluation
// (29E) — OPTIONAL, employer-internal knowledge-grounding layer over an
// already-answered question. Never replaces 21D's competency/rubric
// evaluation; never a truth/deception detector or hiring recommendation.
router.get(
  '/:organizationId/interviews/:interviewId/questions/:questionIndex/knowledge-evaluation',
  protect,
  ...organizationIdValidation,
  ...interviewIdValidation,
  ...questionIndexValidation,
  validate,
  requireOrganizationPermission(OrganizationPermission.CANDIDATES_VIEW),
  employerHiringKnowledgeGroundedEvaluationController.getEvaluation
);

router.post(
  '/:organizationId/interviews/:interviewId/questions/:questionIndex/knowledge-evaluation',
  protect,
  ...organizationIdValidation,
  ...interviewIdValidation,
  ...questionIndexValidation,
  validate,
  requireOrganizationPermission(OrganizationPermission.INTERVIEWS_MANAGE),
  employerHiringKnowledgeGroundedEvaluationController.generateEvaluation
);

// GET/POST .../interviews/:interviewId/knowledge-analytics[/build] (29E) —
// deterministic (NO AI) analytics over completed 29E evaluations only.
// Never auto-creates missing evaluations.
router.get(
  '/:organizationId/interviews/:interviewId/knowledge-analytics',
  protect,
  ...organizationIdValidation,
  ...interviewIdValidation,
  validate,
  requireOrganizationPermission(OrganizationPermission.ANALYTICS_VIEW),
  // QA-BL-421: per-interview (candidate session) intelligence also requires candidate-data permission.
  requireOrganizationPermission(OrganizationPermission.CANDIDATES_VIEW),
  employerInterviewKnowledgeAnalyticsController.getAnalytics
);

router.post(
  '/:organizationId/interviews/:interviewId/knowledge-analytics/build',
  protect,
  ...organizationIdValidation,
  ...interviewIdValidation,
  validate,
  // QA-BL-015: building persists an analytics snapshot, so it needs a manage permission (and therefore respects a
  // suspended/archived organization), like every other `.../build` route. Every role holding analytics:view
  // (owner, admin, trainer, recruiter) also holds interviews:manage, so no role loses access.
  requireOrganizationPermission(OrganizationPermission.INTERVIEWS_MANAGE),
  employerInterviewKnowledgeAnalyticsController.buildAnalytics
);

// GET/POST .../interviews/:interviewId/competency-coverage[/build] (27C) —
// deterministic (NO AI) LIVE competency coverage overlay over the 27A
// graph. Never rebuilds 27A automatically; never generates questions.
router.get(
  '/:organizationId/interviews/:interviewId/competency-coverage',
  protect,
  ...organizationIdValidation,
  ...interviewIdValidation,
  validate,
  requireOrganizationPermission(OrganizationPermission.CANDIDATES_VIEW),
  employerInterviewCompetencyCoverageController.getCoverage
);

router.post(
  '/:organizationId/interviews/:interviewId/competency-coverage/build',
  protect,
  ...organizationIdValidation,
  ...interviewIdValidation,
  validate,
  requireOrganizationPermission(OrganizationPermission.INTERVIEWS_MANAGE),
  employerInterviewCompetencyCoverageController.buildCoverage
);

// POST .../interviews/:interviewId/adaptive-route (27D) — deterministic
// (NO AI) next-EXISTING-question selection. Body may ONLY carry an
// optional `sourceQuestionIndex`. Append-only routing history.
const adaptiveRouteBodyValidation = [
  body('sourceQuestionIndex').optional().isInt({ min: 0 }).withMessage('Invalid sourceQuestionIndex'),
];

router.post(
  '/:organizationId/interviews/:interviewId/adaptive-route',
  protect,
  ...organizationIdValidation,
  ...interviewIdValidation,
  ...adaptiveRouteBodyValidation,
  validate,
  requireOrganizationPermission(OrganizationPermission.INTERVIEWS_MANAGE),
  employerInterviewAdaptiveRoutingController.selectNextQuestion
);

// GET .../interviews/:interviewId/adaptive-routes (27D) — chronological
// routing history, read-only.
router.get(
  '/:organizationId/interviews/:interviewId/adaptive-routes',
  protect,
  ...organizationIdValidation,
  ...interviewIdValidation,
  validate,
  requireOrganizationPermission(OrganizationPermission.CANDIDATES_VIEW),
  employerInterviewAdaptiveRoutingController.getRouteHistory
);

// GET/POST .../interviews/:interviewId/graph-analytics[/build] (27E) —
// deterministic (NO AI) analytics over 27A-27D. Routing/traversal behavior
// only — never a candidate performance score or hiring recommendation.
router.get(
  '/:organizationId/interviews/:interviewId/graph-analytics',
  protect,
  ...organizationIdValidation,
  ...interviewIdValidation,
  validate,
  requireOrganizationPermission(OrganizationPermission.ANALYTICS_VIEW),
  // QA-BL-421: per-interview (candidate session) intelligence also requires candidate-data permission.
  requireOrganizationPermission(OrganizationPermission.CANDIDATES_VIEW),
  employerInterviewGraphAnalyticsController.getAnalytics
);

router.post(
  '/:organizationId/interviews/:interviewId/graph-analytics/build',
  protect,
  ...organizationIdValidation,
  ...interviewIdValidation,
  validate,
  requireOrganizationPermission(OrganizationPermission.INTERVIEWS_MANAGE),
  employerInterviewGraphAnalyticsController.buildAnalytics
);

// POST/GET .../interviews/:interviewId/scenarios[/:scenarioId][/archive]
// (28A) — structured, JOB-RELEVANT scenario DEFINITIONS only. Manual
// employer input, no AI. Definitions only — no execution/evaluation yet.
const scenarioIdValidation = [param('scenarioId').isMongoId().withMessage('Invalid scenario ID')];

router.post(
  '/:organizationId/interviews/:interviewId/scenarios',
  protect,
  ...organizationIdValidation,
  ...interviewIdValidation,
  validate,
  requireOrganizationPermission(OrganizationPermission.INTERVIEWS_MANAGE),
  employerInterviewScenarioController.createScenario
);

router.get(
  '/:organizationId/interviews/:interviewId/scenarios',
  protect,
  ...organizationIdValidation,
  ...interviewIdValidation,
  validate,
  requireOrganizationPermission(OrganizationPermission.ORGANIZATION_VIEW),
  employerInterviewScenarioController.listScenarios
);

router.get(
  '/:organizationId/interviews/:interviewId/scenarios/:scenarioId',
  protect,
  ...organizationIdValidation,
  ...interviewIdValidation,
  ...scenarioIdValidation,
  validate,
  requireOrganizationPermission(OrganizationPermission.ORGANIZATION_VIEW),
  employerInterviewScenarioController.getScenario
);

router.patch(
  '/:organizationId/interviews/:interviewId/scenarios/:scenarioId',
  protect,
  ...organizationIdValidation,
  ...interviewIdValidation,
  ...scenarioIdValidation,
  validate,
  requireOrganizationPermission(OrganizationPermission.INTERVIEWS_MANAGE),
  employerInterviewScenarioController.updateScenario
);

router.post(
  '/:organizationId/interviews/:interviewId/scenarios/:scenarioId/archive',
  protect,
  ...organizationIdValidation,
  ...interviewIdValidation,
  ...scenarioIdValidation,
  validate,
  requireOrganizationPermission(OrganizationPermission.INTERVIEWS_MANAGE),
  employerInterviewScenarioController.archiveScenario
);

// GET/POST .../scenarios/:scenarioId/questions[/generate] (28B) — AI-
// generated multi-step scenario QUESTION PLAN only. No candidate
// execution, no response evaluation.
router.get(
  '/:organizationId/interviews/:interviewId/scenarios/:scenarioId/questions',
  protect,
  ...organizationIdValidation,
  ...interviewIdValidation,
  ...scenarioIdValidation,
  validate,
  requireOrganizationPermission(OrganizationPermission.ORGANIZATION_VIEW),
  employerInterviewScenarioQuestionGenerationController.getScenarioQuestions
);

router.post(
  '/:organizationId/interviews/:interviewId/scenarios/:scenarioId/questions/generate',
  protect,
  ...organizationIdValidation,
  ...interviewIdValidation,
  ...scenarioIdValidation,
  validate,
  requireOrganizationPermission(OrganizationPermission.INTERVIEWS_MANAGE),
  employerInterviewScenarioQuestionGenerationController.generateScenarioQuestions
);

// GET/POST .../scenarios/:scenarioId/responses/:questionSequence/evaluate
// (28C) — evidence-based response evaluation. Never exposed to candidate.
const questionSequenceValidation = [param('questionSequence').isInt({ min: 1 }).withMessage('Invalid question sequence')];

router.get(
  '/:organizationId/interviews/:interviewId/scenarios/:scenarioId/responses/:questionSequence/evaluate',
  protect,
  ...organizationIdValidation,
  ...interviewIdValidation,
  ...scenarioIdValidation,
  ...questionSequenceValidation,
  validate,
  requireOrganizationPermission(OrganizationPermission.CANDIDATES_VIEW),
  employerInterviewScenarioResponseEvaluationController.getEvaluation
);

router.post(
  '/:organizationId/interviews/:interviewId/scenarios/:scenarioId/responses/:questionSequence/evaluate',
  protect,
  ...organizationIdValidation,
  ...interviewIdValidation,
  ...scenarioIdValidation,
  ...questionSequenceValidation,
  validate,
  requireOrganizationPermission(OrganizationPermission.INTERVIEWS_MANAGE),
  employerInterviewScenarioResponseEvaluationController.generateEvaluation
);

// GET .../scenarios/:scenarioId/session (28D) — employer-internal,
// read-only scenario session progress + candidate responses.
router.get(
  '/:organizationId/interviews/:interviewId/scenarios/:scenarioId/session',
  protect,
  ...organizationIdValidation,
  ...interviewIdValidation,
  ...scenarioIdValidation,
  validate,
  requireOrganizationPermission(OrganizationPermission.CANDIDATES_VIEW),
  employerInterviewScenarioSessionController.getSessionDetail
);

// GET/POST .../scenarios/:scenarioId/report[/build] (28E) — deterministic
// (NO AI) aggregate over completed 28C evaluations for a completed 28D
// session. Never a hiring recommendation, ranking, or candidate score.
router.get(
  '/:organizationId/interviews/:interviewId/scenarios/:scenarioId/report',
  protect,
  ...organizationIdValidation,
  ...interviewIdValidation,
  ...scenarioIdValidation,
  validate,
  requireOrganizationPermission(OrganizationPermission.CANDIDATES_VIEW),
  employerInterviewScenarioReportController.getScenarioReport
);

router.post(
  '/:organizationId/interviews/:interviewId/scenarios/:scenarioId/report/build',
  protect,
  ...organizationIdValidation,
  ...interviewIdValidation,
  ...scenarioIdValidation,
  validate,
  requireOrganizationPermission(OrganizationPermission.INTERVIEWS_MANAGE),
  employerInterviewScenarioReportController.buildScenarioReport
);

// ============================================================================
// Organization Knowledge Base (29A) + document upload/parsing (29B) —
// company-only, organization-scoped internal knowledge. NO embeddings, NO
// vector search, NO RAG injection, NO AI (that is 29C+). `rawText` is
// confidential internal knowledge — never exposed publicly.
// ============================================================================

const knowledgeBaseIdValidation = [param('knowledgeBaseId').isMongoId().withMessage('Invalid knowledge base ID')];
const knowledgeDocumentIdValidation = [param('documentId').isMongoId().withMessage('Invalid document ID')];

const createTextDocumentValidation = [
  body('title').isString().trim().isLength({ min: 1, max: 200 }).withMessage('title is required (max 200 characters)'),
  body('description').optional().isString().trim().isLength({ max: 1000 }).withMessage('description must be at most 1000 characters'),
  body('text').isString().trim().isLength({ min: 1, max: 100_000 }).withMessage('text is required (max 100000 characters)'),
];

// Memory storage only — the buffer is handed to OrganizationKnowledgeDocumentService,
// which writes it to local knowledge-document storage itself. Mirrors the
// existing resume upload size/validation convention.
const knowledgeDocumentUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_KNOWLEDGE_DOCUMENT_FILE_SIZE_BYTES },
  fileFilter: (_req, file, cb) => {
    const check = isAllowedKnowledgeDocumentFile(file.originalname, file.mimetype);
    if (!check.allowed) {
      cb(new ApiError(400, `Unsupported file type. Supported types: ${ALLOWED_KNOWLEDGE_DOCUMENT_EXTENSIONS.join(', ')}`, undefined, 'UNSUPPORTED_FILE_TYPE'));
      return;
    }
    cb(null, true);
  },
});

router.post(
  '/:organizationId/knowledge-bases',
  protect,
  ...organizationIdValidation,
  validate,
  requireOrganizationPermission(OrganizationPermission.QUESTION_SETS_MANAGE),
  organizationKnowledgeBaseController.createKnowledgeBase
);

router.get(
  '/:organizationId/knowledge-bases',
  protect,
  ...organizationIdValidation,
  validate,
  requireOrganizationPermission(OrganizationPermission.QUESTION_SETS_VIEW),
  organizationKnowledgeBaseController.listKnowledgeBases
);

router.get(
  '/:organizationId/knowledge-bases/:knowledgeBaseId',
  protect,
  ...organizationIdValidation,
  ...knowledgeBaseIdValidation,
  validate,
  requireOrganizationPermission(OrganizationPermission.QUESTION_SETS_VIEW),
  organizationKnowledgeBaseController.getKnowledgeBase
);

router.patch(
  '/:organizationId/knowledge-bases/:knowledgeBaseId',
  protect,
  ...organizationIdValidation,
  ...knowledgeBaseIdValidation,
  validate,
  requireOrganizationPermission(OrganizationPermission.QUESTION_SETS_MANAGE),
  organizationKnowledgeBaseController.updateKnowledgeBase
);

router.post(
  '/:organizationId/knowledge-bases/:knowledgeBaseId/archive',
  protect,
  ...organizationIdValidation,
  ...knowledgeBaseIdValidation,
  validate,
  requireOrganizationPermission(OrganizationPermission.QUESTION_SETS_MANAGE),
  organizationKnowledgeBaseController.archiveKnowledgeBase
);

router.get(
  '/:organizationId/knowledge-bases/:knowledgeBaseId/documents',
  protect,
  ...organizationIdValidation,
  ...knowledgeBaseIdValidation,
  validate,
  requireOrganizationPermission(OrganizationPermission.QUESTION_SETS_VIEW),
  organizationKnowledgeDocumentController.listDocuments
);

router.get(
  '/:organizationId/knowledge-bases/:knowledgeBaseId/documents/:documentId',
  protect,
  ...organizationIdValidation,
  ...knowledgeBaseIdValidation,
  ...knowledgeDocumentIdValidation,
  validate,
  requireOrganizationPermission(OrganizationPermission.QUESTION_SETS_VIEW),
  organizationKnowledgeDocumentController.getDocument
);

router.get(
  '/:organizationId/knowledge-bases/:knowledgeBaseId/documents/:documentId/content',
  protect,
  ...organizationIdValidation,
  ...knowledgeBaseIdValidation,
  ...knowledgeDocumentIdValidation,
  validate,
  requireOrganizationPermission(OrganizationPermission.QUESTION_SETS_VIEW),
  organizationKnowledgeDocumentController.getDocumentContent
);

router.post(
  '/:organizationId/knowledge-bases/:knowledgeBaseId/documents/upload',
  protect,
  ...organizationIdValidation,
  ...knowledgeBaseIdValidation,
  validate,
  requireOrganizationPermission(OrganizationPermission.QUESTION_SETS_MANAGE),
  knowledgeDocumentUpload.single('file'),
  organizationKnowledgeDocumentController.uploadDocument
);

router.post(
  '/:organizationId/knowledge-bases/:knowledgeBaseId/documents/text',
  protect,
  ...organizationIdValidation,
  ...knowledgeBaseIdValidation,
  ...createTextDocumentValidation,
  validate,
  requireOrganizationPermission(OrganizationPermission.QUESTION_SETS_MANAGE),
  organizationKnowledgeDocumentController.createTextDocument
);

router.post(
  '/:organizationId/knowledge-bases/:knowledgeBaseId/documents/:documentId/reprocess',
  protect,
  ...organizationIdValidation,
  ...knowledgeBaseIdValidation,
  ...knowledgeDocumentIdValidation,
  validate,
  requireOrganizationPermission(OrganizationPermission.QUESTION_SETS_MANAGE),
  organizationKnowledgeDocumentController.reprocessDocument
);

router.post(
  '/:organizationId/knowledge-bases/:knowledgeBaseId/documents/:documentId/archive',
  protect,
  ...organizationIdValidation,
  ...knowledgeBaseIdValidation,
  ...knowledgeDocumentIdValidation,
  validate,
  requireOrganizationPermission(OrganizationPermission.QUESTION_SETS_MANAGE),
  organizationKnowledgeDocumentController.archiveDocument
);

const knowledgeRetrievalSearchValidation = [
  body('query').isString().trim().isLength({ min: 1, max: 500 }).withMessage('query is required (max 500 characters)'),
  body('knowledgeBaseIds').optional().isArray().withMessage('knowledgeBaseIds must be an array'),
  body('knowledgeBaseIds.*').optional().isMongoId().withMessage('Invalid knowledge base ID'),
  body('limit').optional().isInt({ min: 1, max: 10 }).withMessage('limit must be between 1 and 10'),
];

router.post(
  '/:organizationId/knowledge-bases/:knowledgeBaseId/documents/:documentId/index',
  protect,
  ...organizationIdValidation,
  ...knowledgeBaseIdValidation,
  ...knowledgeDocumentIdValidation,
  validate,
  requireOrganizationPermission(OrganizationPermission.QUESTION_SETS_MANAGE),
  organizationKnowledgeIndexController.indexDocument
);

router.post(
  '/:organizationId/knowledge-bases/:knowledgeBaseId/index',
  protect,
  ...organizationIdValidation,
  ...knowledgeBaseIdValidation,
  validate,
  requireOrganizationPermission(OrganizationPermission.QUESTION_SETS_MANAGE),
  organizationKnowledgeIndexController.indexKnowledgeBase
);

router.post(
  '/:organizationId/knowledge-retrieval/search',
  protect,
  ...organizationIdValidation,
  ...knowledgeRetrievalSearchValidation,
  validate,
  requireOrganizationPermission(OrganizationPermission.QUESTION_SETS_VIEW),
  organizationKnowledgeIndexController.search
);

// ---- Coding Question Foundation (30A) — job-level/interview-linked coding
// problem definitions. NO execution, NO AI. Hidden test cases are
// employer-internal only, never candidate/public-reachable. ----
const codingQuestionIdValidation = [param('codingQuestionId').isMongoId().withMessage('Invalid coding question ID')];
const codingTestCaseIdValidation = [param('testCaseId').isMongoId().withMessage('Invalid test case ID')];

const codingQuestionCreateValidation = [
  body('jobId').isMongoId().withMessage('Invalid job ID'),
  body('applicationId').optional().isMongoId().withMessage('Invalid application ID'),
  body('interviewId').optional().isMongoId().withMessage('Invalid interview ID'),
  body('title').isString().trim().isLength({ min: 1, max: 200 }).withMessage('title is required (max 200 characters)'),
  body('description').isString().trim().isLength({ min: 1, max: 8000 }).withMessage('description is required (max 8000 characters)'),
  body('difficulty').isIn(['easy', 'medium', 'hard']).withMessage('Invalid difficulty'),
  body('supportedLanguages').isArray({ min: 1 }).withMessage('At least one supported language is required'),
  body('timeLimitMs').isInt({ min: 500, max: 10_000 }).withMessage('timeLimitMs must be between 500 and 10000'),
  body('memoryLimitMb').isInt({ min: 16, max: 1024 }).withMessage('memoryLimitMb must be between 16 and 1024'),
];

const codingQuestionUpdateValidation = [
  body('title').optional().isString().trim().isLength({ min: 1, max: 200 }).withMessage('title must be 1-200 characters'),
  body('description').optional().isString().trim().isLength({ min: 1, max: 8000 }).withMessage('description must be 1-8000 characters'),
  body('difficulty').optional().isIn(['easy', 'medium', 'hard']).withMessage('Invalid difficulty'),
  body('supportedLanguages').optional().isArray({ min: 1 }).withMessage('At least one supported language is required'),
  body('timeLimitMs').optional().isInt({ min: 500, max: 10_000 }).withMessage('timeLimitMs must be between 500 and 10000'),
  body('memoryLimitMb').optional().isInt({ min: 16, max: 1024 }).withMessage('memoryLimitMb must be between 16 and 1024'),
];

const codingTestCaseValidation = [
  body('type').isIn(['sample', 'hidden']).withMessage('type must be "sample" or "hidden"'),
  body('input').isString().isLength({ min: 1, max: 4000 }).withMessage('input is required (max 4000 characters)'),
  body('expectedOutput').isString().isLength({ min: 1, max: 4000 }).withMessage('expectedOutput is required (max 4000 characters)'),
  body('weight').optional().isFloat({ min: 0, max: 100 }).withMessage('weight must be between 0 and 100'),
];

router.post(
  '/:organizationId/coding-questions',
  protect,
  ...organizationIdValidation,
  ...codingQuestionCreateValidation,
  validate,
  requireOrganizationPermission(OrganizationPermission.INTERVIEWS_MANAGE),
  employerCodingQuestionController.createQuestion
);

router.get(
  '/:organizationId/coding-questions',
  protect,
  ...organizationIdValidation,
  validate,
  requireOrganizationPermission(OrganizationPermission.ORGANIZATION_VIEW),
  employerCodingQuestionController.listQuestions
);

router.get(
  '/:organizationId/coding-questions/:codingQuestionId',
  protect,
  ...organizationIdValidation,
  ...codingQuestionIdValidation,
  validate,
  requireOrganizationPermission(OrganizationPermission.ORGANIZATION_VIEW),
  employerCodingQuestionController.getQuestion
);

router.patch(
  '/:organizationId/coding-questions/:codingQuestionId',
  protect,
  ...organizationIdValidation,
  ...codingQuestionIdValidation,
  ...codingQuestionUpdateValidation,
  validate,
  requireOrganizationPermission(OrganizationPermission.INTERVIEWS_MANAGE),
  employerCodingQuestionController.updateQuestion
);

router.post(
  '/:organizationId/coding-questions/:codingQuestionId/ready',
  protect,
  ...organizationIdValidation,
  ...codingQuestionIdValidation,
  validate,
  requireOrganizationPermission(OrganizationPermission.INTERVIEWS_MANAGE),
  employerCodingQuestionController.markReady
);

router.post(
  '/:organizationId/coding-questions/:codingQuestionId/archive',
  protect,
  ...organizationIdValidation,
  ...codingQuestionIdValidation,
  validate,
  requireOrganizationPermission(OrganizationPermission.INTERVIEWS_MANAGE),
  employerCodingQuestionController.archiveQuestion
);

router.get(
  '/:organizationId/coding-questions/:codingQuestionId/test-cases',
  protect,
  ...organizationIdValidation,
  ...codingQuestionIdValidation,
  validate,
  requireOrganizationPermission(OrganizationPermission.ORGANIZATION_VIEW),
  employerCodingTestCaseController.listTestCases
);

router.post(
  '/:organizationId/coding-questions/:codingQuestionId/test-cases',
  protect,
  ...organizationIdValidation,
  ...codingQuestionIdValidation,
  ...codingTestCaseValidation,
  validate,
  requireOrganizationPermission(OrganizationPermission.INTERVIEWS_MANAGE),
  employerCodingTestCaseController.addTestCase
);

router.patch(
  '/:organizationId/coding-questions/:codingQuestionId/test-cases/:testCaseId',
  protect,
  ...organizationIdValidation,
  ...codingQuestionIdValidation,
  ...codingTestCaseIdValidation,
  validate,
  requireOrganizationPermission(OrganizationPermission.INTERVIEWS_MANAGE),
  employerCodingTestCaseController.updateTestCase
);

router.delete(
  '/:organizationId/coding-questions/:codingQuestionId/test-cases/:testCaseId',
  protect,
  ...organizationIdValidation,
  ...codingQuestionIdValidation,
  ...codingTestCaseIdValidation,
  validate,
  requireOrganizationPermission(OrganizationPermission.INTERVIEWS_MANAGE),
  employerCodingTestCaseController.archiveTestCase
);

// ---- Coding Assessment Session (30B, internal/employer side) — attaches
// READY coding questions to one exact hiring interview. NO execution. ----
const codingSessionCreateValidation = [
  body('codingQuestionIds').isArray({ min: 1, max: 5 }).withMessage('codingQuestionIds must contain 1-5 entries'),
  body('codingQuestionIds.*').isMongoId().withMessage('Invalid coding question ID'),
];

router.post(
  '/:organizationId/interviews/:interviewId/coding-session',
  protect,
  ...organizationIdValidation,
  ...interviewIdValidation,
  ...codingSessionCreateValidation,
  validate,
  requireOrganizationPermission(OrganizationPermission.INTERVIEWS_MANAGE),
  employerCodingAssessmentSessionController.createOrUpdateSession
);

router.get(
  '/:organizationId/interviews/:interviewId/coding-session',
  protect,
  ...organizationIdValidation,
  ...interviewIdValidation,
  validate,
  requireOrganizationPermission(OrganizationPermission.CANDIDATES_VIEW),
  employerCodingAssessmentSessionController.getSession
);

// ---- Code Execution (30C, employer-internal read) — full detail including
// hidden test results. Read-only; the candidate token flow is the only
// place a run is ever triggered. ----
const submissionIdValidation = [param('submissionId').isMongoId().withMessage('Invalid submission ID')];

router.get(
  '/:organizationId/interviews/:interviewId/coding-submissions/:submissionId/execution',
  protect,
  ...organizationIdValidation,
  ...interviewIdValidation,
  ...submissionIdValidation,
  validate,
  requireOrganizationPermission(OrganizationPermission.CANDIDATES_VIEW),
  employerCodingExecutionController.getExecution
);

// ---- Coding Evaluation Intelligence (30D) — employer-internal AI
// evaluation of a submitted attempt using its 30C execution results. Never
// candidate/public-reachable. ----
router.post(
  '/:organizationId/interviews/:interviewId/coding-submissions/:submissionId/evaluate',
  protect,
  ...organizationIdValidation,
  ...interviewIdValidation,
  ...submissionIdValidation,
  validate,
  requireOrganizationPermission(OrganizationPermission.INTERVIEWS_MANAGE),
  employerCodingEvaluationController.generateEvaluation
);

router.get(
  '/:organizationId/interviews/:interviewId/coding-submissions/:submissionId/evaluate',
  protect,
  ...organizationIdValidation,
  ...interviewIdValidation,
  ...submissionIdValidation,
  validate,
  requireOrganizationPermission(OrganizationPermission.CANDIDATES_VIEW),
  employerCodingEvaluationController.getEvaluation
);

// ---- Coding Assessment Report (30E) — deterministic (NO AI) aggregate
// over 30A-30D. Never candidate/public-reachable. ----
router.post(
  '/:organizationId/interviews/:interviewId/coding-report/build',
  protect,
  ...organizationIdValidation,
  ...interviewIdValidation,
  validate,
  requireOrganizationPermission(OrganizationPermission.INTERVIEWS_MANAGE),
  employerCodingAssessmentReportController.buildReport
);

router.get(
  '/:organizationId/interviews/:interviewId/coding-report',
  protect,
  ...organizationIdValidation,
  ...interviewIdValidation,
  validate,
  requireOrganizationPermission(OrganizationPermission.CANDIDATES_VIEW),
  employerCodingAssessmentReportController.getReport
);

// ---- Assessment Proctoring Foundation (31A) — observable browser/session
// EVENT TYPES only. No camera/mic/screen/biometric capture. ----
const proctoringConfigValidation = [
  body('enabled').optional().isBoolean().withMessage('enabled must be a boolean'),
  body('capture').optional().isObject().withMessage('capture must be an object'),
  body('enforcement').optional().isIn(['informational', 'warn_candidate']).withMessage('Invalid enforcement mode'),
];

router.get(
  '/:organizationId/interviews/:interviewId/proctoring-config',
  protect,
  ...organizationIdValidation,
  ...interviewIdValidation,
  validate,
  requireOrganizationPermission(OrganizationPermission.ORGANIZATION_VIEW),
  employerAssessmentProctoringConfigController.getConfig
);

router.put(
  '/:organizationId/interviews/:interviewId/proctoring-config',
  protect,
  ...organizationIdValidation,
  ...interviewIdValidation,
  ...proctoringConfigValidation,
  validate,
  requireOrganizationPermission(OrganizationPermission.INTERVIEWS_MANAGE),
  employerAssessmentProctoringConfigController.updateConfig
);

router.get(
  '/:organizationId/interviews/:interviewId/proctoring-events',
  protect,
  ...organizationIdValidation,
  ...interviewIdValidation,
  validate,
  requireOrganizationPermission(OrganizationPermission.CANDIDATES_VIEW),
  employerAssessmentProctoringEventController.listEvents
);

// ---- Integrity Event Detection (31B) — deterministic (NO AI) signal
// aggregation over 31A events. Never a cheating score/probability. ----
router.post(
  '/:organizationId/interviews/:interviewId/integrity/build',
  protect,
  ...organizationIdValidation,
  ...interviewIdValidation,
  validate,
  requireOrganizationPermission(OrganizationPermission.INTERVIEWS_MANAGE),
  employerAssessmentIntegrityController.buildSummary
);

router.get(
  '/:organizationId/interviews/:interviewId/integrity',
  protect,
  ...organizationIdValidation,
  ...interviewIdValidation,
  validate,
  requireOrganizationPermission(OrganizationPermission.ANALYTICS_VIEW),
  // QA-BL-421: candidate-related intelligence also requires candidate-data permission.
  requireOrganizationPermission(OrganizationPermission.CANDIDATES_VIEW),
  employerAssessmentIntegrityController.getSummary
);

// ---- Hiring Workflow Automation (31C) — deterministic (NO AI) rules over
// fixed, trusted trigger/condition/action vocabularies only. Never
// automatic hire/reject; never a terminal pipeline transition. ----
const workflowRuleIdValidation = [param('ruleId').isMongoId().withMessage('Invalid workflow rule ID')];
const workflowRuleValidation = [
  body('name').isString().trim().isLength({ min: 1, max: 200 }).withMessage('name is required (max 200 characters)'),
  body('description').optional().isString().trim().isLength({ max: 1000 }).withMessage('description must be at most 1000 characters'),
  body('enabled').optional().isBoolean().withMessage('enabled must be a boolean'),
  body('trigger')
    .isIn(['assessment_completed', 'interview_finalized', 'scenario_completed', 'coding_completed', 'report_ready'])
    .withMessage('Invalid trigger'),
  body('conditions').optional().isArray().withMessage('conditions must be an array'),
  body('actions').isArray({ min: 1 }).withMessage('At least one action is required'),
];
const workflowRuleUpdateValidation = [
  body('name').optional().isString().trim().isLength({ min: 1, max: 200 }).withMessage('name must be 1-200 characters'),
  body('description').optional().isString().trim().isLength({ max: 1000 }).withMessage('description must be at most 1000 characters'),
  body('enabled').optional().isBoolean().withMessage('enabled must be a boolean'),
  body('trigger')
    .optional()
    .isIn(['assessment_completed', 'interview_finalized', 'scenario_completed', 'coding_completed', 'report_ready'])
    .withMessage('Invalid trigger'),
  body('conditions').optional().isArray().withMessage('conditions must be an array'),
  body('actions').optional().isArray().withMessage('actions must be an array'),
];

router.post(
  '/:organizationId/jobs/:jobId/workflow-rules',
  protect,
  ...organizationIdValidation,
  ...jobIdValidation,
  ...workflowRuleValidation,
  validate,
  requireOrganizationPermission(OrganizationPermission.INTERVIEWS_MANAGE),
  employerHiringWorkflowRuleController.createRule
);

router.get(
  '/:organizationId/jobs/:jobId/workflow-rules',
  protect,
  ...organizationIdValidation,
  ...jobIdValidation,
  validate,
  requireOrganizationPermission(OrganizationPermission.ORGANIZATION_VIEW),
  employerHiringWorkflowRuleController.listRules
);

router.patch(
  '/:organizationId/jobs/:jobId/workflow-rules/:ruleId',
  protect,
  ...organizationIdValidation,
  ...jobIdValidation,
  ...workflowRuleIdValidation,
  ...workflowRuleUpdateValidation,
  validate,
  requireOrganizationPermission(OrganizationPermission.INTERVIEWS_MANAGE),
  employerHiringWorkflowRuleController.updateRule
);

router.post(
  '/:organizationId/jobs/:jobId/workflow-rules/:ruleId/archive',
  protect,
  ...organizationIdValidation,
  ...jobIdValidation,
  ...workflowRuleIdValidation,
  validate,
  requireOrganizationPermission(OrganizationPermission.INTERVIEWS_MANAGE),
  employerHiringWorkflowRuleController.archiveRule
);

const workflowEvaluateValidation = [
  body('trigger')
    .isIn(['assessment_completed', 'interview_finalized', 'scenario_completed', 'coding_completed', 'report_ready'])
    .withMessage('Invalid trigger'),
  body('interviewId').optional().isMongoId().withMessage('Invalid interview ID'),
];

router.post(
  '/:organizationId/applications/:applicationId/workflows/evaluate',
  protect,
  ...organizationIdValidation,
  ...applicationIdValidation,
  ...workflowEvaluateValidation,
  validate,
  requireOrganizationPermission(OrganizationPermission.INTERVIEWS_MANAGE),
  employerHiringWorkflowController.evaluateTrigger
);

router.get(
  '/:organizationId/applications/:applicationId/workflows/executions',
  protect,
  ...organizationIdValidation,
  ...applicationIdValidation,
  validate,
  requireOrganizationPermission(OrganizationPermission.CANDIDATES_VIEW),
  employerHiringWorkflowController.listExecutions
);

// ---- External Integration Foundation (31D) + Webhooks/ATS/Calendar (31E)
// — provider-neutral. NO hardcoded vendor credentials, NO fake connectivity.
// Only `webhook`/`generic` (and `ats`/`custom`) genuinely deliver today. ----
const connectionIdValidation = [param('connectionId').isMongoId().withMessage('Invalid connection ID')];
const deliveryIdValidation = [param('deliveryId').isMongoId().withMessage('Invalid delivery ID')];
const integrationConnectionValidation = [
  body('type').isIn(['webhook', 'ats', 'calendar']).withMessage('Invalid integration type'),
  body('provider')
    .isIn(['generic', 'greenhouse', 'lever', 'workday', 'google_calendar', 'microsoft_calendar', 'custom'])
    .withMessage('Invalid integration provider'),
  body('name').isString().trim().isLength({ min: 1, max: 200 }).withMessage('name is required (max 200 characters)'),
  body('config').optional().isObject().withMessage('config must be an object'),
];
const integrationConnectionUpdateValidation = [
  body('name').optional().isString().trim().isLength({ min: 1, max: 200 }).withMessage('name must be 1-200 characters'),
  body('config').optional().isObject().withMessage('config must be an object'),
  body('regenerateSecret').optional().isBoolean().withMessage('regenerateSecret must be a boolean'),
];

router.post(
  '/:organizationId/integrations',
  protect,
  ...organizationIdValidation,
  ...integrationConnectionValidation,
  validate,
  requireOrganizationPermission(OrganizationPermission.ORGANIZATION_UPDATE),
  employerIntegrationConnectionController.createConnection
);

router.get(
  '/:organizationId/integrations',
  protect,
  ...organizationIdValidation,
  validate,
  requireOrganizationPermission(OrganizationPermission.ORGANIZATION_VIEW),
  employerIntegrationConnectionController.listConnections
);

router.get(
  '/:organizationId/integrations/:connectionId',
  protect,
  ...organizationIdValidation,
  ...connectionIdValidation,
  validate,
  requireOrganizationPermission(OrganizationPermission.ORGANIZATION_VIEW),
  employerIntegrationConnectionController.getConnection
);

router.patch(
  '/:organizationId/integrations/:connectionId',
  protect,
  ...organizationIdValidation,
  ...connectionIdValidation,
  ...integrationConnectionUpdateValidation,
  validate,
  requireOrganizationPermission(OrganizationPermission.ORGANIZATION_UPDATE),
  employerIntegrationConnectionController.updateConnection
);

router.post(
  '/:organizationId/integrations/:connectionId/disable',
  protect,
  ...organizationIdValidation,
  ...connectionIdValidation,
  validate,
  requireOrganizationPermission(OrganizationPermission.ORGANIZATION_UPDATE),
  employerIntegrationConnectionController.disableConnection
);

// QA-BL-099 follow-up — the only way a disabled connection becomes active again: validated, conditional, audited.
router.post(
  '/:organizationId/integrations/:connectionId/enable',
  protect,
  ...organizationIdValidation,
  ...connectionIdValidation,
  validate,
  requireOrganizationPermission(OrganizationPermission.ORGANIZATION_UPDATE),
  employerIntegrationConnectionController.enableConnection
);

// QA-BL-442 (QA-6C2) — audited disconnect (removes the stored secret and provider configuration) and validated,
// audited reconnect with fresh configuration. Same permission as enable/disable.
router.post(
  '/:organizationId/integrations/:connectionId/disconnect',
  protect,
  ...organizationIdValidation,
  ...connectionIdValidation,
  validate,
  requireOrganizationPermission(OrganizationPermission.ORGANIZATION_UPDATE),
  employerIntegrationConnectionController.disconnectConnection
);

router.post(
  '/:organizationId/integrations/:connectionId/reconnect',
  protect,
  ...organizationIdValidation,
  ...connectionIdValidation,
  body('name').optional().isString().trim().isLength({ min: 1, max: 200 }).withMessage('name must be 1-200 characters'),
  body('config').optional().isObject().withMessage('config must be an object'),
  validate,
  requireOrganizationPermission(OrganizationPermission.ORGANIZATION_UPDATE),
  employerIntegrationConnectionController.reconnectConnection
);

router.post(
  '/:organizationId/integrations/:connectionId/validate',
  protect,
  ...organizationIdValidation,
  ...connectionIdValidation,
  validate,
  requireOrganizationPermission(OrganizationPermission.ORGANIZATION_UPDATE),
  employerIntegrationConnectionController.validateConnection
);

router.post(
  '/:organizationId/integrations/:connectionId/test',
  protect,
  ...organizationIdValidation,
  ...connectionIdValidation,
  validate,
  requireOrganizationPermission(OrganizationPermission.ORGANIZATION_UPDATE),
  employerIntegrationConnectionController.testConnection
);

router.get(
  '/:organizationId/integrations/:connectionId/deliveries',
  protect,
  ...organizationIdValidation,
  ...connectionIdValidation,
  validate,
  requireOrganizationPermission(OrganizationPermission.ORGANIZATION_VIEW),
  employerIntegrationConnectionController.listDeliveries
);

router.post(
  '/:organizationId/integrations/:connectionId/deliveries/:deliveryId/retry',
  protect,
  ...organizationIdValidation,
  ...connectionIdValidation,
  ...deliveryIdValidation,
  validate,
  requireOrganizationPermission(OrganizationPermission.ORGANIZATION_UPDATE),
  employerIntegrationConnectionController.retryDelivery
);

router.post(
  '/:organizationId/integrations/process-deliveries',
  protect,
  ...organizationIdValidation,
  validate,
  requireOrganizationPermission(OrganizationPermission.ORGANIZATION_UPDATE),
  employerIntegrationConnectionController.processPendingDeliveries
);

// ---- Interview Calendar Scheduling (31E) — local record always useful;
// never claims a provider sync unless it genuinely happened. ----
const calendarEventValidation = [
  body('startsAt').isISO8601().withMessage('startsAt must be a valid date'),
  body('endsAt').isISO8601().withMessage('endsAt must be a valid date'),
  body('timezone').isString().trim().isLength({ min: 1, max: 100 }).withMessage('timezone is required'),
];

router.post(
  '/:organizationId/interviews/:interviewId/calendar-event',
  protect,
  ...organizationIdValidation,
  ...interviewIdValidation,
  ...calendarEventValidation,
  validate,
  requireOrganizationPermission(OrganizationPermission.INTERVIEWS_MANAGE),
  employerInterviewCalendarEventController.scheduleEvent
);

router.get(
  '/:organizationId/interviews/:interviewId/calendar-event',
  protect,
  ...organizationIdValidation,
  ...interviewIdValidation,
  validate,
  requireOrganizationPermission(OrganizationPermission.ORGANIZATION_VIEW),
  // QA-BL-421: the event exposes application id / job title / schedule — candidate-data permission required.
  requireOrganizationPermission(OrganizationPermission.CANDIDATES_VIEW),
  employerInterviewCalendarEventController.getEvent
);

router.post(
  '/:organizationId/interviews/:interviewId/calendar-event/cancel',
  protect,
  ...organizationIdValidation,
  ...interviewIdValidation,
  validate,
  requireOrganizationPermission(OrganizationPermission.INTERVIEWS_MANAGE),
  employerInterviewCalendarEventController.cancelEvent
);

router.get(
  '/:organizationId/interviews/:interviewId/calendar-event/ics',
  protect,
  ...organizationIdValidation,
  ...interviewIdValidation,
  validate,
  requireOrganizationPermission(OrganizationPermission.ORGANIZATION_VIEW),
  // QA-BL-421: the ICS exposes application id / job title / schedule — candidate-data permission required.
  requireOrganizationPermission(OrganizationPermission.CANDIDATES_VIEW),
  employerInterviewCalendarEventController.getIcs
);

// ---- Unified Talent Profile (32A) + Cross-Assessment Talent Intelligence
// (32B) — deterministic (NO AI), employer-internal only. Never a ranking,
// never a hiring recommendation, never a candidate comparison. ----
router.post(
  '/:organizationId/candidates/:candidateId/talent-profile/build',
  protect,
  ...organizationIdValidation,
  ...candidateIdValidation,
  validate,
  requireOrganizationPermission(OrganizationPermission.INTERVIEWS_MANAGE),
  employerUnifiedTalentProfileController.buildProfile
);

router.get(
  '/:organizationId/candidates/:candidateId/talent-profile',
  protect,
  ...organizationIdValidation,
  ...candidateIdValidation,
  validate,
  requireOrganizationPermission(OrganizationPermission.CANDIDATES_VIEW),
  employerUnifiedTalentProfileController.getProfile
);

router.post(
  '/:organizationId/candidates/:candidateId/cross-assessment-intelligence/build',
  protect,
  ...organizationIdValidation,
  ...candidateIdValidation,
  validate,
  requireOrganizationPermission(OrganizationPermission.INTERVIEWS_MANAGE),
  employerCrossAssessmentTalentIntelligenceController.buildIntelligence
);

router.get(
  '/:organizationId/candidates/:candidateId/cross-assessment-intelligence',
  protect,
  ...organizationIdValidation,
  ...candidateIdValidation,
  validate,
  requireOrganizationPermission(OrganizationPermission.ANALYTICS_VIEW),
  // QA-BL-421: candidate-related intelligence also requires candidate-data permission.
  requireOrganizationPermission(OrganizationPermission.CANDIDATES_VIEW),
  employerCrossAssessmentTalentIntelligenceController.getIntelligence
);

// ---- Hiring Outcome Tracking (32C) — POST-HOC observation only. Never
// auto-decides/scores/predicts. ----
const hiringOutcomeValidation = [
  body('employmentOutcome').optional().isObject().withMessage('employmentOutcome must be an object'),
  body('notes').optional().isString().trim().isLength({ max: 2000 }).withMessage('notes cannot exceed 2000 characters'),
];

router.put(
  '/:organizationId/applications/:applicationId/hiring-outcome',
  protect,
  ...organizationIdValidation,
  ...applicationIdValidation,
  ...hiringOutcomeValidation,
  validate,
  requireOrganizationPermission(OrganizationPermission.INTERVIEWS_MANAGE),
  employerHiringOutcomeController.updateOutcome
);

router.get(
  '/:organizationId/applications/:applicationId/hiring-outcome',
  protect,
  ...organizationIdValidation,
  ...applicationIdValidation,
  validate,
  requireOrganizationPermission(OrganizationPermission.CANDIDATES_VIEW),
  employerHiringOutcomeController.getOutcome
);

// ---- Outcome / Quality Analytics (32D) — deterministic (NO AI), organization-level,
// POST-HOC analytics. Never a candidate ranking, never a hiring prediction. ----
router.post(
  '/:organizationId/outcome-quality-analytics/build',
  protect,
  ...organizationIdValidation,
  validate,
  requireOrganizationPermission(OrganizationPermission.INTERVIEWS_MANAGE),
  employerOutcomeQualityAnalyticsController.buildAnalytics
);

router.get(
  '/:organizationId/outcome-quality-analytics',
  protect,
  ...organizationIdValidation,
  query('jobId').optional().isMongoId().withMessage('jobId must be a valid id'),
  validate,
  requireOrganizationPermission(OrganizationPermission.ANALYTICS_VIEW),
  employerOutcomeQualityAnalyticsController.getAnalytics
);

// ---- Unified Talent Intelligence Dashboard (32E) — read-only, organization-level
// aggregation over 32A/32B/32C/32D persisted artifacts. Never rebuilds everything
// on every GET. No new ranking engine, no automated hiring decisions. ----
router.get(
  '/:organizationId/talent-intelligence/dashboard',
  protect,
  ...organizationIdValidation,
  validate,
  requireOrganizationPermission(OrganizationPermission.ANALYTICS_VIEW),
  employerTalentIntelligenceDashboardController.getDashboard
);

// ---- Institute Branches (10B) — institute-only (400 for a company org). DELETE is soft/idempotent. ----

router.get(
  '/:organizationId/branches',
  protect,
  ...organizationIdValidation,
  ...listBranchesValidation,
  validate,
  requireOrganizationPermission(OrganizationPermission.ORGANIZATION_VIEW),
  instituteBranchController.getBranches
);

router.post(
  '/:organizationId/branches',
  protect,
  ...organizationIdValidation,
  ...createBranchValidation,
  validate,
  requireOrganizationPermission(OrganizationPermission.ORGANIZATION_UPDATE),
  instituteBranchController.createBranch
);

router.get(
  '/:organizationId/branches/:branchId',
  protect,
  ...organizationIdValidation,
  ...branchIdValidation,
  validate,
  requireOrganizationPermission(OrganizationPermission.ORGANIZATION_VIEW),
  instituteBranchController.getBranch
);

router.put(
  '/:organizationId/branches/:branchId',
  protect,
  ...organizationIdValidation,
  ...branchIdValidation,
  ...updateBranchValidation,
  validate,
  requireOrganizationPermission(OrganizationPermission.ORGANIZATION_UPDATE),
  instituteBranchController.updateBranch
);

router.delete(
  '/:organizationId/branches/:branchId',
  protect,
  ...organizationIdValidation,
  ...branchIdValidation,
  validate,
  requireOrganizationPermission(OrganizationPermission.ORGANIZATION_UPDATE),
  instituteBranchController.removeBranch
);

// ---- Institute Courses (10C) — institute-only (400 for a company org). DELETE is soft/idempotent. ----

router.get(
  '/:organizationId/courses',
  protect,
  ...organizationIdValidation,
  ...listCoursesValidation,
  validate,
  requireOrganizationPermission(OrganizationPermission.ORGANIZATION_VIEW),
  instituteCourseController.getCourses
);

router.post(
  '/:organizationId/courses',
  protect,
  ...organizationIdValidation,
  ...createCourseValidation,
  validate,
  requireOrganizationPermission(OrganizationPermission.ORGANIZATION_UPDATE),
  instituteCourseController.createCourse
);

router.get(
  '/:organizationId/courses/:courseId',
  protect,
  ...organizationIdValidation,
  ...courseIdValidation,
  validate,
  requireOrganizationPermission(OrganizationPermission.ORGANIZATION_VIEW),
  instituteCourseController.getCourse
);

router.put(
  '/:organizationId/courses/:courseId',
  protect,
  ...organizationIdValidation,
  ...courseIdValidation,
  ...updateCourseValidation,
  validate,
  requireOrganizationPermission(OrganizationPermission.ORGANIZATION_UPDATE),
  instituteCourseController.updateCourse
);

router.delete(
  '/:organizationId/courses/:courseId',
  protect,
  ...organizationIdValidation,
  ...courseIdValidation,
  validate,
  requireOrganizationPermission(OrganizationPermission.ORGANIZATION_UPDATE),
  instituteCourseController.removeCourse
);

// ---- Institute Batches (11A) — institute-only (400 for a company org). DELETE is soft/idempotent. ----

router.get(
  '/:organizationId/batches',
  protect,
  ...organizationIdValidation,
  ...listBatchesValidation,
  validate,
  requireOrganizationPermission(OrganizationPermission.ORGANIZATION_VIEW),
  instituteBatchController.getBatches
);

router.post(
  '/:organizationId/batches',
  protect,
  ...organizationIdValidation,
  ...createBatchValidation,
  validate,
  requireOrganizationPermission(OrganizationPermission.ORGANIZATION_UPDATE),
  instituteBatchController.createBatch
);

router.get(
  '/:organizationId/batches/:batchId',
  protect,
  ...organizationIdValidation,
  ...batchIdValidation,
  validate,
  requireOrganizationPermission(OrganizationPermission.ORGANIZATION_VIEW),
  instituteBatchController.getBatch
);

router.put(
  '/:organizationId/batches/:batchId',
  protect,
  ...organizationIdValidation,
  ...batchIdValidation,
  ...updateBatchValidation,
  validate,
  requireOrganizationPermission(OrganizationPermission.ORGANIZATION_UPDATE),
  instituteBatchController.updateBatch
);

router.delete(
  '/:organizationId/batches/:batchId',
  protect,
  ...organizationIdValidation,
  ...batchIdValidation,
  validate,
  requireOrganizationPermission(OrganizationPermission.ORGANIZATION_UPDATE),
  instituteBatchController.removeBatch
);

// ---- Institute Batch Readiness (UI-08) — read-only, institute-MANAGEMENT view (no trainer-assignment scope gate, unlike the 15C trainer-batches/:batchId/readiness endpoint). Institute-only; archived org readable. ----

router.get(
  '/:organizationId/batches/:batchId/readiness',
  protect,
  ...organizationIdValidation,
  ...batchIdValidation,
  validate,
  requireOrganizationPermission(OrganizationPermission.ANALYTICS_VIEW),
  instituteBatchReadinessController.getBatchReadiness
);

// ---- Institute Students (11B) — institute-only (400 for a company org). Roster/profile data only. DELETE is soft/idempotent. ----

router.get(
  '/:organizationId/students',
  protect,
  ...organizationIdValidation,
  ...listStudentsValidation,
  validate,
  requireOrganizationPermission(OrganizationPermission.ORGANIZATION_VIEW),
  // QA-BL-434: student records are restricted to owner, admin and trainers (plain MEMBER refused).
  requireOrganizationPermission(OrganizationPermission.CANDIDATES_VIEW),
  instituteStudentController.getStudents
);

router.post(
  '/:organizationId/students',
  protect,
  ...organizationIdValidation,
  ...createStudentValidation,
  validate,
  requireOrganizationPermission(OrganizationPermission.ORGANIZATION_UPDATE),
  instituteStudentController.createStudent
);

router.post(
  '/:organizationId/students/bulk',
  protect,
  ...organizationIdValidation,
  ...bulkCreateStudentsValidation,
  validate,
  requireOrganizationPermission(OrganizationPermission.ORGANIZATION_UPDATE),
  instituteStudentController.bulkCreateStudents
);

router.post(
  '/:organizationId/students/assign',
  protect,
  ...organizationIdValidation,
  ...bulkAssignStudentsValidation,
  validate,
  requireOrganizationPermission(OrganizationPermission.ORGANIZATION_UPDATE),
  instituteStudentController.bulkAssignStudents
);

router.get(
  '/:organizationId/students/:studentId',
  protect,
  ...organizationIdValidation,
  ...studentIdValidation,
  validate,
  requireOrganizationPermission(OrganizationPermission.ORGANIZATION_VIEW),
  // QA-BL-434: student records are restricted to owner, admin and trainers (plain MEMBER refused).
  requireOrganizationPermission(OrganizationPermission.CANDIDATES_VIEW),
  instituteStudentController.getStudent
);

router.put(
  '/:organizationId/students/:studentId',
  protect,
  ...organizationIdValidation,
  ...studentIdValidation,
  ...updateStudentValidation,
  validate,
  requireOrganizationPermission(OrganizationPermission.ORGANIZATION_UPDATE),
  instituteStudentController.updateStudent
);

router.delete(
  '/:organizationId/students/:studentId',
  protect,
  ...organizationIdValidation,
  ...studentIdValidation,
  validate,
  requireOrganizationPermission(OrganizationPermission.ORGANIZATION_UPDATE),
  instituteStudentController.removeStudent
);

// ---- Student <-> User linkage (11C) — links to an EXISTING active User only; never creates one. ----

const linkStudentUserValidation = [body('userId').optional().isMongoId().withMessage('userId must be a valid ID')];

router.post(
  '/:organizationId/students/:studentId/reactivate',
  protect,
  ...organizationIdValidation,
  ...studentIdValidation,
  validate,
  requireOrganizationPermission(OrganizationPermission.ORGANIZATION_UPDATE),
  instituteStudentController.reactivateStudent
);

router.post(
  '/:organizationId/students/:studentId/link-user',
  protect,
  ...organizationIdValidation,
  ...studentIdValidation,
  ...linkStudentUserValidation,
  validate,
  requireOrganizationPermission(OrganizationPermission.ORGANIZATION_UPDATE),
  instituteStudentController.linkUser
);

router.delete(
  '/:organizationId/students/:studentId/link-user',
  protect,
  ...organizationIdValidation,
  ...studentIdValidation,
  validate,
  requireOrganizationPermission(OrganizationPermission.ORGANIZATION_UPDATE),
  instituteStudentController.unlinkUser
);

// ---- Student link invitations (QA-6B consent flow) — ask the owner of an existing account to link it to an UNLINKED
// student record; the link is written only when they accept (/api/v1/student-link-invitations/:token/accept). ----

router.get(
  '/:organizationId/students/:studentId/link-invitation',
  protect,
  ...organizationIdValidation,
  ...studentIdValidation,
  validate,
  requireOrganizationPermission(OrganizationPermission.ORGANIZATION_VIEW),
  // QA-BL-434: student records are restricted to owner, admin and trainers (plain MEMBER refused).
  requireOrganizationPermission(OrganizationPermission.CANDIDATES_VIEW),
  instituteStudentLinkInvitationController.getLatest
);

router.post(
  '/:organizationId/students/:studentId/link-invitation',
  protect,
  ...organizationIdValidation,
  ...studentIdValidation,
  validate,
  requireOrganizationPermission(OrganizationPermission.ORGANIZATION_UPDATE),
  instituteStudentLinkInvitationController.send
);

router.post(
  '/:organizationId/students/:studentId/link-invitation/resend',
  protect,
  ...organizationIdValidation,
  ...studentIdValidation,
  validate,
  requireOrganizationPermission(OrganizationPermission.ORGANIZATION_UPDATE),
  instituteStudentLinkInvitationController.resend
);

router.post(
  '/:organizationId/students/:studentId/link-invitation/revoke',
  protect,
  ...organizationIdValidation,
  ...studentIdValidation,
  validate,
  requireOrganizationPermission(OrganizationPermission.ORGANIZATION_UPDATE),
  instituteStudentLinkInvitationController.revoke
);

// ---- Institute Trainers (12A) — trainer identity is the EXISTING OrganizationMember (role TRAINER); only optional profile metadata is managed here. Institute-only (400 for a company org). ----

router.get(
  '/:organizationId/trainers',
  protect,
  ...organizationIdValidation,
  ...listTrainersValidation,
  validate,
  requireOrganizationPermission(OrganizationPermission.MEMBERS_VIEW),
  instituteTrainerController.getTrainers
);

// QA-BL-045: the literal /trainers/invite and /trainers/invitations routes MUST be declared before
// /trainers/:membershipId — Express runs the first match, and that route would otherwise take "invitations" as a
// membershipId and answer 400. test/defects/routeShadowing.defect.test.ts checks the whole app for this.
// PR-PEOPLE-1 §2 — onboards a Trainer whose email may not have a User yet
// (see InstituteTrainerService.inviteTrainer / OrganizationInvitationService.
// createInvitation's auto-create-if-missing). An EXISTING user + EXISTING
// account can still be added directly via the generic
// `POST /:organizationId/members` (role: trainer) — unchanged, untouched.
router.post(
  '/:organizationId/trainers/invite',
  protect,
  ...organizationIdValidation,
  ...inviteTrainerValidation,
  validate,
  requireOrganizationPermission(OrganizationPermission.MEMBERS_MANAGE),
  instituteTrainerController.inviteTrainer
);

router.get(
  '/:organizationId/trainers/invitations',
  protect,
  ...organizationIdValidation,
  ...listTrainerInvitationsValidation,
  validate,
  // QA-BL-038: invitation lists hold the email addresses of people who are not members yet — administrative
  // (members:manage), matching OrganizationInvitationService.getInvitations and the generic /invitations route.
  requireOrganizationPermission(OrganizationPermission.MEMBERS_MANAGE),
  instituteTrainerController.getTrainerInvitations
);

router.get(
  '/:organizationId/trainers/:membershipId',
  protect,
  ...organizationIdValidation,
  ...trainerMembershipIdValidation,
  validate,
  requireOrganizationPermission(OrganizationPermission.MEMBERS_VIEW),
  instituteTrainerController.getTrainer
);

router.put(
  '/:organizationId/trainers/:membershipId/profile',
  protect,
  ...organizationIdValidation,
  ...trainerMembershipIdValidation,
  ...updateTrainerProfileValidation,
  validate,
  requireOrganizationPermission(OrganizationPermission.MEMBERS_MANAGE),
  instituteTrainerController.updateTrainerProfile
);

// ---- Institute People bulk import (PR-PEOPLE-1) — CSV/XLSX file, Trainer
// + Student rows in one file (userType column). Stateless: preview and
// commit each independently re-parse the uploaded file; nothing about a
// preview is persisted server-side. Institute-only (enforced inside the
// service, same as every other Institute-scoped service here). ----

const peopleImportUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_PEOPLE_IMPORT_FILE_SIZE_BYTES },
  fileFilter: (_req, file, cb) => {
    const check = isAllowedPeopleImportFile(file.originalname);
    if (!check.allowed) {
      cb(new ApiError(400, `Unsupported file type. Supported types: ${ALLOWED_PEOPLE_IMPORT_EXTENSIONS.join(', ')}`, undefined, 'UNSUPPORTED_FILE_TYPE'));
      return;
    }
    cb(null, true);
  },
});

router.post(
  '/:organizationId/people/import/preview',
  protect,
  ...organizationIdValidation,
  validate,
  requireOrganizationPermission(OrganizationPermission.MEMBERS_MANAGE),
  peopleImportUpload.single('file'),
  institutePeopleImportController.preview
);

router.post(
  '/:organizationId/people/import/commit',
  protect,
  ...organizationIdValidation,
  validate,
  requireOrganizationPermission(OrganizationPermission.MEMBERS_MANAGE),
  peopleImportUpload.single('file'),
  institutePeopleImportController.commit
);

router.get(
  '/:organizationId/people/import/template',
  protect,
  ...organizationIdValidation,
  validate,
  requireOrganizationPermission(OrganizationPermission.MEMBERS_VIEW),
  institutePeopleImportController.downloadTemplate
);

// ---- Trainer Assignments (12B) — links a trainer to exactly one course XOR batch. Institute-only. GET allowed on archived org; mutations => 409. ----

router.get(
  '/:organizationId/trainers/:membershipId/assignments',
  protect,
  ...organizationIdValidation,
  ...trainerMembershipIdValidation,
  ...listTrainerAssignmentsValidation,
  validate,
  requireOrganizationPermission(OrganizationPermission.MEMBERS_VIEW),
  instituteTrainerAssignmentController.getAssignments
);

router.post(
  '/:organizationId/trainers/:membershipId/assignments',
  protect,
  ...organizationIdValidation,
  ...trainerMembershipIdValidation,
  ...createTrainerAssignmentValidation,
  validate,
  requireOrganizationPermission(OrganizationPermission.MEMBERS_MANAGE),
  instituteTrainerAssignmentController.createAssignment
);

router.delete(
  '/:organizationId/trainers/:membershipId/assignments/:assignmentId',
  protect,
  ...organizationIdValidation,
  ...trainerMembershipIdValidation,
  ...trainerAssignmentIdValidation,
  validate,
  requireOrganizationPermission(OrganizationPermission.MEMBERS_MANAGE),
  instituteTrainerAssignmentController.deleteAssignment
);

// ---- Organization-scoped Question Sets (UI-05 unblock) — SEPARATE from personal /question-sets; never falls back to a personal set. Available to any organization type (not institute-only). Archived org: reads allowed, mutations => 409. ----

router.post(
  '/:organizationId/question-sets',
  protect,
  ...organizationIdValidation,
  ...createOrgQuestionSetValidation,
  validate,
  requireOrganizationPermission(OrganizationPermission.QUESTION_SETS_MANAGE),
  instituteQuestionSetController.createQuestionSet
);

router.get(
  '/:organizationId/question-sets',
  protect,
  ...organizationIdValidation,
  ...listOrgQuestionSetsValidation,
  validate,
  requireOrganizationPermission(OrganizationPermission.QUESTION_SETS_VIEW),
  instituteQuestionSetController.getQuestionSets
);

router.get(
  '/:organizationId/question-sets/:questionSetId',
  protect,
  ...organizationIdValidation,
  ...questionSetIdValidation,
  validate,
  requireOrganizationPermission(OrganizationPermission.QUESTION_SETS_VIEW),
  instituteQuestionSetController.getQuestionSet
);

router.put(
  '/:organizationId/question-sets/:questionSetId',
  protect,
  ...organizationIdValidation,
  ...questionSetIdValidation,
  ...updateOrgQuestionSetValidation,
  validate,
  requireOrganizationPermission(OrganizationPermission.QUESTION_SETS_MANAGE),
  instituteQuestionSetController.updateQuestionSet
);

router.delete(
  '/:organizationId/question-sets/:questionSetId',
  protect,
  ...organizationIdValidation,
  ...questionSetIdValidation,
  validate,
  requireOrganizationPermission(OrganizationPermission.QUESTION_SETS_MANAGE),
  instituteQuestionSetController.deleteQuestionSet
);

// ---- Institute Interview Templates (12C) — references an EXISTING QuestionSet by id only. Institute-only (400 for a company org). ----

router.get(
  '/:organizationId/interview-templates',
  protect,
  ...organizationIdValidation,
  ...listTemplatesValidation,
  validate,
  requireOrganizationPermission(OrganizationPermission.QUESTION_SETS_VIEW),
  instituteInterviewTemplateController.getTemplates
);

router.post(
  '/:organizationId/interview-templates',
  protect,
  ...organizationIdValidation,
  ...createTemplateValidation,
  validate,
  requireOrganizationPermission(OrganizationPermission.QUESTION_SETS_MANAGE),
  instituteInterviewTemplateController.createTemplate
);

router.get(
  '/:organizationId/interview-templates/:templateId',
  protect,
  ...organizationIdValidation,
  ...templateIdValidation,
  validate,
  requireOrganizationPermission(OrganizationPermission.QUESTION_SETS_VIEW),
  instituteInterviewTemplateController.getTemplate
);

router.put(
  '/:organizationId/interview-templates/:templateId',
  protect,
  ...organizationIdValidation,
  ...templateIdValidation,
  ...updateTemplateValidation,
  validate,
  requireOrganizationPermission(OrganizationPermission.QUESTION_SETS_MANAGE),
  instituteInterviewTemplateController.updateTemplate
);

router.delete(
  '/:organizationId/interview-templates/:templateId',
  protect,
  ...organizationIdValidation,
  ...templateIdValidation,
  validate,
  requireOrganizationPermission(OrganizationPermission.QUESTION_SETS_MANAGE),
  instituteInterviewTemplateController.removeTemplate
);

// ---- Institute Student Interview Assignments (12D) — assigns an EXISTING active template to EXISTING active students. Does NOT create/start an Interview (12E). Institute-only. GET allowed on archived org; POST => 409. ----

router.post(
  '/:organizationId/interview-assignments',
  protect,
  ...organizationIdValidation,
  ...assignInterviewValidation,
  validate,
  requireOrganizationPermission(OrganizationPermission.INTERVIEWS_MANAGE),
  instituteStudentInterviewAssignmentController.assignInterview
);

router.get(
  '/:organizationId/interview-assignments',
  protect,
  ...organizationIdValidation,
  ...listInterviewAssignmentsValidation,
  validate,
  requireOrganizationPermission(OrganizationPermission.INTERVIEWS_VIEW),
  // QA-BL-434: student assignment records are restricted to owner, admin and trainers (plain MEMBER refused).
  requireOrganizationPermission(OrganizationPermission.CANDIDATES_VIEW),
  instituteStudentInterviewAssignmentController.getAssignments
);

// ---- Institute Interview Assignment Lifecycle (12E) — start creates a real Interview (no B2C credit involvement); cancel only before completion. Institute-only. Mutations => 409 on archived org; GET allowed. ----

router.get(
  '/:organizationId/interview-assignments/:assignmentId',
  protect,
  ...organizationIdValidation,
  ...assignmentIdValidation,
  validate,
  requireOrganizationPermission(OrganizationPermission.INTERVIEWS_VIEW),
  // QA-BL-434: student assignment records are restricted to owner, admin and trainers (plain MEMBER refused).
  requireOrganizationPermission(OrganizationPermission.CANDIDATES_VIEW),
  instituteStudentInterviewAssignmentController.getAssignment
);

router.post(
  '/:organizationId/interview-assignments/:assignmentId/start',
  protect,
  ...organizationIdValidation,
  ...assignmentIdValidation,
  validate,
  requireOrganizationPermission(OrganizationPermission.INTERVIEWS_MANAGE),
  instituteStudentInterviewAssignmentController.startAssignment
);

router.post(
  '/:organizationId/interview-assignments/:assignmentId/cancel',
  protect,
  ...organizationIdValidation,
  ...assignmentIdValidation,
  validate,
  requireOrganizationPermission(OrganizationPermission.INTERVIEWS_MANAGE),
  instituteStudentInterviewAssignmentController.cancelAssignment
);

// ---- Institute Overview (10D) — read-only, combines profile + branch/course counts. Institute-only (400 for a company org); archived org readable. ----

router.get(
  '/:organizationId/institute-overview',
  protect,
  ...organizationIdValidation,
  validate,
  requireOrganizationPermission(OrganizationPermission.ORGANIZATION_VIEW),
  instituteOverviewController.getOverview
);

// ---- Institute Trainer Dashboard (14A) — read-only, scoped to the calling TRAINER's own course/batch assignments. Institute-only; OWNER/ADMIN cannot impersonate a trainer here (checked service-side). Archived org: read allowed. ----

router.get(
  '/:organizationId/trainer-dashboard',
  protect,
  ...organizationIdValidation,
  validate,
  requireOrganizationPermission(OrganizationPermission.INTERVIEWS_VIEW),
  instituteTrainerDashboardController.getDashboard
);

// ---- Institute Trainer Student Reports (14B) — read-only, scoped to a student inside the calling TRAINER's own course/batch assignments. Institute-only; OWNER/ADMIN cannot impersonate a trainer here (checked service-side). Archived org: read allowed. ----

const trainerStudentReportsListValidation = [
  query('page').optional().isInt({ min: 1 }).withMessage('Page must be a positive integer'),
  query('limit').optional().isInt({ min: 1, max: 100 }).withMessage('Limit must be between 1 and 100'),
];

router.get(
  '/:organizationId/trainer-students/:studentId/reports',
  protect,
  ...organizationIdValidation,
  ...studentIdValidation,
  ...trainerStudentReportsListValidation,
  validate,
  requireOrganizationPermission(OrganizationPermission.REPORTS_VIEW),
  // QA-BL-434: student reports are restricted to owner, admin and trainers (plain MEMBER refused).
  requireOrganizationPermission(OrganizationPermission.CANDIDATES_VIEW),
  instituteTrainerStudentReportController.getReports
);

router.get(
  '/:organizationId/trainer-students/:studentId/reports/:assignmentId',
  protect,
  ...organizationIdValidation,
  ...studentIdValidation,
  ...assignmentIdValidation,
  validate,
  requireOrganizationPermission(OrganizationPermission.REPORTS_VIEW),
  // QA-BL-434: student reports are restricted to owner, admin and trainers (plain MEMBER refused).
  requireOrganizationPermission(OrganizationPermission.CANDIDATES_VIEW),
  instituteTrainerStudentReportController.getReportDetail
);

// ---- Institute Trainer Batch Analytics (14C) — read-only, scoped to a batch inside the calling TRAINER's own course/batch assignments. Institute-only; OWNER/ADMIN cannot impersonate a trainer here (checked service-side). Archived org: read allowed. ----

router.get(
  '/:organizationId/trainer-batches/:batchId/analytics',
  protect,
  ...organizationIdValidation,
  ...batchIdValidation,
  validate,
  requireOrganizationPermission(OrganizationPermission.ANALYTICS_VIEW),
  instituteTrainerBatchAnalyticsController.getBatchAnalytics
);

// ---- Institute Trainer Skill-Gap Analytics (14D) — read-only, derived entirely from already-persisted evaluation data (no AI calls). Same batch scope as 14C. Archived org: read allowed. ----

router.get(
  '/:organizationId/trainer-batches/:batchId/skill-gaps',
  protect,
  ...organizationIdValidation,
  ...batchIdValidation,
  validate,
  requireOrganizationPermission(OrganizationPermission.ANALYTICS_VIEW),
  instituteTrainerSkillGapController.getSkillGaps
);

// ---- Institute Trainer Batch Readiness Analytics (15C) — read-only, aggregates PlacementReadinessService (15A) output per batch. Same batch scope as 14C/14D. Archived org: read allowed. ----

router.get(
  '/:organizationId/trainer-batches/:batchId/readiness',
  protect,
  ...organizationIdValidation,
  ...batchIdValidation,
  validate,
  requireOrganizationPermission(OrganizationPermission.ANALYTICS_VIEW),
  instituteTrainerBatchReadinessController.getBatchReadiness
);

// ---- Institute Interview Credits (15E) — foundation only, no payment gateway/subscription billing. Institute-only. Reads allowed on an archived org; grant (mutation) => 409. ----

const listInterviewCreditLedgerValidation = [
  query('page').optional().isInt({ min: 1 }).withMessage('Page must be a positive integer'),
  query('limit').optional().isInt({ min: 1, max: 100 }).withMessage('Limit must be between 1 and 100'),
];

const grantInterviewCreditsValidation = [
  body('planCode').optional().isIn(Object.values(InstitutePlanCode)).withMessage('Invalid plan code'),
  body('amount').optional().isInt({ min: 1 }).withMessage('amount must be a positive integer'),
  body('idempotencyKey').notEmpty().withMessage('idempotencyKey is required').isString(),
  // QA-BL-435 (QA-6C approved policy): every credit grant carries a 5-300 character reason (same rule as admin adjust).
  body('reason').isString().withMessage('reason is required').trim().isLength({ min: 5, max: 300 }).withMessage('reason must be 5-300 characters'),
];

router.get(
  '/:organizationId/interview-credits',
  protect,
  ...organizationIdValidation,
  validate,
  requireOrganizationPermission(OrganizationPermission.ORGANIZATION_VIEW),
  instituteInterviewCreditController.getCreditSummary
);

router.get(
  '/:organizationId/interview-credits/ledger',
  protect,
  ...organizationIdValidation,
  ...listInterviewCreditLedgerValidation,
  validate,
  requireOrganizationPermission(OrganizationPermission.ORGANIZATION_VIEW),
  instituteInterviewCreditController.getLedger
);

// SECURITY FIX (institute/employer journey audit): this is a raw
// ledger-writing primitive with no payment reference — org-scoped
// `ORGANIZATION_UPDATE` (granted to every institute's own OWNER/ADMIN, see
// constants/organizationPermissions.ts) let ANY institute self-grant
// unlimited free interview credits, completely bypassing the real
// self-service Razorpay checkout added by PR-B2B-BILL
// (OrganizationBillingCheckoutService). `authorize('admin')` restricts this
// to genuine EnterSkill platform staff (User.role==='admin'), matching the
// existing convention for real administrative billing mutations
// (admin.routes.ts's `protect, authorize('admin')` + BillingAdminService).
// A platform admin must also hold organization:update on the target org
// (i.e. be an actual member) for this to succeed — there is currently no
// membership-free admin path for this specific action, same as every other
// org-scoped route in this file; that is a separate, smaller gap than the
// unauthenticated-institute self-grant this closes.
router.post(
  '/:organizationId/interview-credits/grant',
  protect,
  authorize('admin'),
  ...organizationIdValidation,
  ...grantInterviewCreditsValidation,
  validate,
  requireOrganizationPermission(OrganizationPermission.ORGANIZATION_UPDATE),
  instituteInterviewCreditController.grantCredits
);

// ---- Organization (B2B) Billing (PR-B2B-BILL) — institute prepaid-credit checkout, company subscription checkout,
// billing profile, subscription status, order history/receipts. organizationId is ALWAYS taken from the trusted route
// param, never the body. Reads => ORGANIZATION_VIEW (readable even for an archived org — history must stay visible);
// mutations (checkout/profile update/subscription changes) => ORGANIZATION_UPDATE, and checkout additionally rejects
// an archived/suspended organization inside the service layer. Amount/currency/credit-quantity are NEVER accepted from
// the client body — only planCode + idempotencyKey. Settlement itself is verified via the EXISTING
// POST /billing/payments/verify + POST /billing/webhooks/razorpay endpoints (billing.routes.ts) — no second
// verification/settlement path is introduced here. ----

const billingIdempotencyKeyValidation = body('idempotencyKey')
  .isString()
  .trim()
  .isLength({ min: 8, max: 200 })
  .withMessage('idempotencyKey is required (8-200 characters)');

const billingPlanCodeValidation = body('planCode').isString().trim().notEmpty().withMessage('planCode is required');

const billingOrderIdValidation = [param('orderId').isMongoId().withMessage('Invalid order ID')];

const billingProfileUpdateValidation = [
  // QA-BL-109: a non-empty billingEmail must be an email address ('' / null still clear it, as before).
  body('billingEmail')
    .optional({ nullable: true })
    .isString()
    .withMessage('billingEmail must be a string')
    .trim()
    .isLength({ max: 254 })
    .withMessage('billingEmail must be at most 254 characters')
    .bail()
    .if((value: string) => value.trim() !== '')
    .isEmail()
    .withMessage('billingEmail must be a valid email address'),
  body('legalName').optional({ nullable: true }).isString().trim().isLength({ max: 200 }),
  body('billingAddress').optional({ nullable: true }).isString().trim().isLength({ max: 500 }),
  body('taxId').optional({ nullable: true }).isString().trim().isLength({ max: 50 }),
  body('gstin').optional({ nullable: true }).isString().trim().isLength({ max: 15 }),
];

router.get(
  '/:organizationId/billing/plans',
  protect,
  ...organizationIdValidation,
  validate,
  requireOrganizationPermission(OrganizationPermission.ORGANIZATION_VIEW),
  organizationBillingController.getPlans
);

router.get(
  '/:organizationId/billing/profile',
  protect,
  ...organizationIdValidation,
  validate,
  requireOrganizationPermission(OrganizationPermission.ORGANIZATION_VIEW),
  organizationBillingController.getBillingProfile
);

router.patch(
  '/:organizationId/billing/profile',
  protect,
  ...organizationIdValidation,
  ...billingProfileUpdateValidation,
  validate,
  requireOrganizationPermission(OrganizationPermission.ORGANIZATION_UPDATE),
  organizationBillingController.updateBillingProfile
);

router.post(
  '/:organizationId/billing/checkout/credits',
  protect,
  ...organizationIdValidation,
  [billingPlanCodeValidation, billingIdempotencyKeyValidation],
  validate,
  requireOrganizationPermission(OrganizationPermission.ORGANIZATION_UPDATE),
  organizationBillingController.checkoutCredits
);

router.post(
  '/:organizationId/billing/checkout/subscription',
  protect,
  ...organizationIdValidation,
  [billingPlanCodeValidation, billingIdempotencyKeyValidation],
  validate,
  requireOrganizationPermission(OrganizationPermission.ORGANIZATION_UPDATE),
  organizationBillingController.checkoutSubscription
);

router.get(
  '/:organizationId/billing/subscription',
  protect,
  ...organizationIdValidation,
  validate,
  requireOrganizationPermission(OrganizationPermission.ORGANIZATION_VIEW),
  organizationBillingController.getSubscriptionStatus
);

router.post(
  '/:organizationId/billing/subscription/downgrade',
  protect,
  ...organizationIdValidation,
  [billingPlanCodeValidation],
  validate,
  requireOrganizationPermission(OrganizationPermission.ORGANIZATION_UPDATE),
  organizationBillingController.scheduleDowngrade
);

router.post(
  '/:organizationId/billing/subscription/downgrade/cancel',
  protect,
  ...organizationIdValidation,
  validate,
  requireOrganizationPermission(OrganizationPermission.ORGANIZATION_UPDATE),
  organizationBillingController.cancelScheduledDowngrade
);

router.post(
  '/:organizationId/billing/subscription/cancel',
  protect,
  ...organizationIdValidation,
  [body('cancelAtPeriodEnd').optional().isBoolean()],
  validate,
  requireOrganizationPermission(OrganizationPermission.ORGANIZATION_UPDATE),
  organizationBillingController.cancelSubscription
);

router.get(
  '/:organizationId/billing/contract',
  protect,
  ...organizationIdValidation,
  validate,
  requireOrganizationPermission(OrganizationPermission.ORGANIZATION_VIEW),
  organizationBillingController.getActiveContract
);

router.get(
  '/:organizationId/billing/orders',
  protect,
  ...organizationIdValidation,
  ...listInterviewCreditLedgerValidation,
  validate,
  requireOrganizationPermission(OrganizationPermission.ORGANIZATION_VIEW),
  organizationBillingController.listOrders
);

router.get(
  '/:organizationId/billing/orders/:orderId',
  protect,
  ...organizationIdValidation,
  ...billingOrderIdValidation,
  validate,
  requireOrganizationPermission(OrganizationPermission.ORGANIZATION_VIEW),
  organizationBillingController.getOrder
);

router.get(
  '/:organizationId/billing/orders/:orderId/receipt',
  protect,
  ...organizationIdValidation,
  ...billingOrderIdValidation,
  validate,
  requireOrganizationPermission(OrganizationPermission.ORGANIZATION_VIEW),
  organizationBillingController.getReceipt
);

// ---- Members (8B API, 8D RBAC) ----

router.get(
  '/:organizationId/members',
  protect,
  ...organizationIdValidation,
  ...listMembersValidation,
  validate,
  requireOrganizationPermission(OrganizationPermission.MEMBERS_VIEW),
  organizationMemberController.getMembers
);

router.post(
  '/:organizationId/members',
  protect,
  ...organizationIdValidation,
  ...addMemberValidation,
  validate,
  requireOrganizationPermission(OrganizationPermission.MEMBERS_MANAGE),
  organizationMemberController.addMember
);

router.put(
  '/:organizationId/members/:memberId',
  protect,
  ...organizationIdValidation,
  ...memberIdValidation,
  ...updateMemberValidation,
  validate,
  requireOrganizationPermission(OrganizationPermission.MEMBERS_MANAGE),
  organizationMemberController.updateMember
);

router.delete(
  '/:organizationId/members/:memberId',
  protect,
  ...organizationIdValidation,
  ...memberIdValidation,
  validate,
  requireOrganizationPermission(OrganizationPermission.MEMBERS_MANAGE),
  organizationMemberController.removeMember
);

// ---- Invitations (8E) — administrative, so MEMBERS_MANAGE for reads too (not MEMBERS_VIEW). ----

router.post(
  '/:organizationId/invitations',
  protect,
  ...organizationIdValidation,
  ...createInvitationValidation,
  validate,
  requireOrganizationPermission(OrganizationPermission.MEMBERS_MANAGE),
  organizationInvitationController.createInvitation
);

router.get(
  '/:organizationId/invitations',
  protect,
  ...organizationIdValidation,
  ...listInvitationsValidation,
  validate,
  requireOrganizationPermission(OrganizationPermission.MEMBERS_MANAGE),
  organizationInvitationController.getInvitations
);

router.delete(
  '/:organizationId/invitations/:invitationId',
  protect,
  ...organizationIdValidation,
  ...invitationIdValidation,
  validate,
  requireOrganizationPermission(OrganizationPermission.MEMBERS_MANAGE),
  organizationInvitationController.revokeInvitation
);

export default router;
