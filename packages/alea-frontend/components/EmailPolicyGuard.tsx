import { logout } from '@alea/spec';
import { useCurrentUser } from '@alea/react-utils';
import { SUPPORT_EMAIL } from '@alea/utils';
import { Box, Button, Card, Link, Typography } from '@mui/material';
import { useRouter } from 'next/router';
import { getLocaleObject } from '../lang/utils';

/** Replaces the whole app for an account that the email policy blocks, or that is not migrated (yet). */
export function EmailPolicyGuard({ children }: Readonly<{ children: React.ReactNode }>) {
  const { emailPolicyError, accountBlock } = useCurrentUser();
  const { emailPolicy: t, accountBlock: a } = getLocaleObject(useRouter());
  if (accountBlock) {
    const pending = accountBlock === 'ACCOUNT_MIGRATION_PENDING';
    return (
      <Box display="flex" justifyContent="center" p={2}>
        <Card sx={{ maxWidth: 520, p: 3, mt: 8 }}>
          <Typography variant="h5" gutterBottom>
            {pending ? a.pendingTitle : a.blockedTitle}
          </Typography>
          <Typography paragraph>{pending ? a.pending : a.blocked}</Typography>
          <Box display="flex" gap={1} flexWrap="wrap" mb={2}>
            {pending && (
              <Button variant="contained" onClick={() => window.location.reload()}>
                {a.retry}
              </Button>
            )}
            <Button variant="outlined" onClick={() => logout()}>
              {t.signOut}
            </Button>
          </Box>
          <Typography variant="body2">
            {t.support} <Link href={`mailto:${SUPPORT_EMAIL}`}>{SUPPORT_EMAIL}</Link>
          </Typography>
        </Card>
      </Box>
    );
  }
  if (!emailPolicyError) return <>{children}</>;
  const { code, email, correctionUrl } = emailPolicyError;

  return (
    <Box display="flex" justifyContent="center" p={2}>
      <Card sx={{ maxWidth: 520, p: 3, mt: 8 }}>
        <Typography variant="h5" gutterBottom>
          {t.title}
        </Typography>
        <Typography paragraph>{t[code]}</Typography>
        {email && (
          <Typography paragraph>
            {t.currentEmail}: <b>{email}</b>
          </Typography>
        )}
        <Typography paragraph>{t.signInAgain}</Typography>
        <Box display="flex" gap={1} flexWrap="wrap" mb={2}>
          {correctionUrl && (
            <Button variant="contained" href={correctionUrl} target="_blank" rel="noreferrer">
              {t.correct}
            </Button>
          )}
          <Button variant="outlined" onClick={() => logout()}>
            {t.signOut}
          </Button>
        </Box>
        <Typography variant="body2">
          {t.support} <Link href={`mailto:${SUPPORT_EMAIL}`}>{SUPPORT_EMAIL}</Link>
        </Typography>
      </Card>
    </Box>
  );
}
