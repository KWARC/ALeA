import {
  Alert,
  Box,
  Button,
  FormControl,
  InputLabel,
  Link,
  MenuItem,
  Select,
  Typography,
} from '@mui/material';
import { loginUsingRedirect, logout } from '@alea/spec';
import { IS_SERVER, SUPPORT_EMAIL } from '@alea/utils';
import { NextPage } from 'next';
import { useRouter } from 'next/router';
import { useIsLoggedIn } from '@alea/react-utils';
import { getLocaleObject } from '../lang/utils';
import MainLayout from '../layouts/MainLayout';
import styles from '../styles/utils.module.scss';
import { MdViewer } from '@alea/markdown';

const PresetPersonas = [
  { label: 'sabrina', info: 'FAU CS student' },
  { label: 'joy', info: 'Engineering background' },
  { label: 'anushka', info: 'Philosophy background' },
  { label: 'blank', info: 'Empty learner model' },
];

function LoginInfoBox() {
  const { login: t } = getLocaleObject(useRouter());
  return (
    <Box className={styles['descriptive-box']}>
      <MdViewer content={t.notesHeader} />
      <ul>
        <li>
          <MdViewer content={t.notesPoint1} />
        </li>
        <li>
          <MdViewer content={t.notesPoint2} />
        </li>
        <li>
          <MdViewer content={t.notesPoint3} />
        </li>
        <li>
          <MdViewer content={t.notesPoint4} />
        </li>
      </ul>
    </Box>
  );
}

export function PersonaChooser({
  persona,
  label,
  onPersonaUpdate,
}: {
  persona: string;
  label: string;
  onPersonaUpdate: (label: string) => void;
}) {
  return (
    <FormControl>
      <InputLabel>{label}</InputLabel>
      <Select
        value={persona}
        onChange={(e) => {
          const label = e.target.value;
          onPersonaUpdate(label);
        }}
        variant="standard"
        sx={{ minWidth: '130px' }}
      >
        {PresetPersonas.map((persona) => (
          <MenuItem key={persona.label} value={persona.label}>
            {persona.label}&nbsp;<i>({persona.info})</i>
          </MenuItem>
        ))}
      </Select>
    </FormControl>
  );
}
const LoginPage: NextPage = () => {
  const { loggedIn } = useIsLoggedIn();
  const router = useRouter();
  const returnBackUrl = router.query.target as string;
  const { login: t } = getLocaleObject(router);

  if (loggedIn && !IS_SERVER) router.push('/');
  return (
    <MainLayout>
      <br />
      <Box sx={{ m: 'auto', maxWidth: '700px', px: '10px' }}>
        <Box
          sx={{
            p: '1.5rem',
            borderRadius: '0.3rem',
            border: '1px solid #dee2e6',
            backgroundColor: 'background.paper',
          }}
        >
          {loggedIn ? (
            <>
              {t.alreadyLoggedIn}
              <Button fullWidth variant="contained" size="large" onClick={() => logout()}>
                {t.logout}
              </Button>
            </>
          ) : (
            <>
              <Alert
                severity="error"
                sx={{ mb: 2, border: '1px solid', borderColor: 'error.main' }}
              >
                <Typography sx={{ fontWeight: 'bold', mb: 0.5 }}>{t.fauStudentsTitle}</Typography>
                <MdViewer content={t.fauStudents} />
                <Button
                  fullWidth
                  variant="contained"
                  size="large"
                  sx={{ mt: 2 }}
                  onClick={() => loginUsingRedirect(returnBackUrl)}
                >
                  {t.logIn}
                </Button>
              </Alert>
              <Typography sx={{ mt: 2 }}>
                {t.support} <Link href={`mailto:${SUPPORT_EMAIL}`}>{SUPPORT_EMAIL}</Link>
              </Typography>
              {/* The markdown renderer sets its own paragraph size, so shrink it here instead of via variant. */}
              <Typography component="div" sx={{ mt: 2, '& p': { fontSize: '0.875rem', mb: 0 } }}>
                <MdViewer content={t.nonFauStudents} />
              </Typography>
              <Typography sx={{ color: 'text.secondary', my: 2 }}>
                {t.warning + ' : ' + t.logoutWarning}
              </Typography>
            </>
          )}
        </Box>
        <br />
        <LoginInfoBox />
      </Box>
    </MainLayout>
  );
};

export default LoginPage;
