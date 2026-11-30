import {
  Button,
  Dialog,
  DialogActions,
  DialogContent,
  DialogContentText,
  DialogTitle,
} from '@mui/material';
import { ReactElement, useCallback, useRef, useState } from 'react';

export function EnrollmentConsentDialog({
  open,
  onAgree,
  onCancel,
}: {
  open: boolean;
  onAgree: () => void;
  onCancel: () => void;
}) {
  return (
    <Dialog open={open} onClose={onCancel} maxWidth="sm" fullWidth>
      <DialogTitle>Information shared with instructors</DialogTitle>
      <DialogContent>
        <DialogContentText component="div" sx={{ color: 'text.primary' }}>
          By enrolling, the following information will be shared with the instructors of this course
          and their staff:
          <ul>
            <li>Your FAU identifier and name</li>
            <li>The fact that you are enrolled in this course</li>
            <li>
              Your activity in the course, such as quiz and homework submissions, grades, and
              cheatsheet uploads
            </li>
          </ul>
        </DialogContentText>
      </DialogContent>
      <DialogActions>
        <Button onClick={onCancel}>Cancel</Button>
        <Button onClick={onAgree} variant="contained" autoFocus>
          Agree and enroll
        </Button>
      </DialogActions>
    </Dialog>
  );
}

/**
 * Usage: `const { confirmEnroll, consentDialog } = useEnrollmentConsent();`
 * Render `{consentDialog}` and call `if (!(await confirmEnroll())) return;` before enrolling.
 */
export function useEnrollmentConsent(): {
  confirmEnroll: () => Promise<boolean>;
  consentDialog: ReactElement;
} {
  const [open, setOpen] = useState(false);
  const resolver = useRef<((agreed: boolean) => void) | null>(null);

  const confirmEnroll = useCallback(
    () =>
      new Promise<boolean>((resolve) => {
        resolver.current = resolve;
        setOpen(true);
      }),
    []
  );

  const close = (agreed: boolean) => {
    setOpen(false);
    resolver.current?.(agreed);
    resolver.current = null;
  };

  const consentDialog = (
    <EnrollmentConsentDialog
      open={open}
      onAgree={() => close(true)}
      onCancel={() => close(false)}
    />
  );
  return { confirmEnroll, consentDialog };
}
