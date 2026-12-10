import type { VendorQualificationWorkspace } from '@fieldline/contracts';
import type { z } from 'zod';
import type { enterpriseVendorQualificationDecisions as decisions } from '../../db/schema/enterpriseVendorQualification';

export function vendorQualificationStatus({
  current,
  profileId,
  effectiveOn,
  suspended,
  archived,
}: {
  current?: Pick<
    typeof decisions.$inferSelect,
    'qualificationRevisionId' | 'decision' | 'nextReviewOn'
  >;
  profileId?: string;
  effectiveOn: string;
  suspended: boolean;
  archived?: boolean;
}): z.infer<typeof VendorQualificationWorkspace>['status'] {
  if (archived) return 'archived';
  if (suspended) return 'suspended';
  if (!current || current.qualificationRevisionId !== profileId) return 'pending';
  if (current.decision === 'approved' && current.nextReviewOn && current.nextReviewOn < effectiveOn)
    return 'review_due';
  return current.decision;
}
