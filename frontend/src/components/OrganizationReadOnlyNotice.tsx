import React from 'react';
import { Archive } from 'lucide-react';
import { isOrganizationReadOnly, organizationReadOnlyLabel } from '../utils/organizationReadOnly';

/**
 * QA-BL-362 (QA-5B): the read-only notice of a SUSPENDED or ARCHIVED organization (approved policy D6 / QA-BL-007),
 * the same amber block the institute profile page already shows, driven by the shared organizationReadOnly helpers.
 * Renders nothing for an active organization. `detail` completes the sentence for the page, e.g.
 * "Students remain viewable, but adding or editing students is disabled."
 */
const OrganizationReadOnlyNotice: React.FC<{ status: string | null | undefined; detail: string }> = ({ status, detail }) => {
  if (!isOrganizationReadOnly(status)) return null;
  return (
    <div
      className="flex items-start gap-2.5 bg-amber-50 dark:bg-future-warning/10 border border-amber-200 dark:border-future-warning/20 rounded-lg p-4 mb-6"
      data-testid="organization-read-only-notice"
    >
      <Archive size={18} className="text-mentor-warning mt-0.5 shrink-0" aria-hidden />
      <p className="text-sm text-amber-800 dark:text-future-warning">
        This organization is {organizationReadOnlyLabel(status)}. {detail}
      </p>
    </div>
  );
};

export default OrganizationReadOnlyNotice;
