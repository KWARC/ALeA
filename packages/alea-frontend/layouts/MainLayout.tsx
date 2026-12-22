import { useMatomo } from '@jonkoops/matomo-tracker-react';
import { Box, Toolbar } from '@mui/material';
import { ReportProblemPopover } from '@alea/report-a-problem';
import Head from 'next/head';
import Link from 'next/link';
import { useRouter } from 'next/router';
import { useEffect, useState } from 'react';
import { Header } from '../components/Header';
import { CourseHeader } from '../components/CourseHeader';
import { useAllCourses } from '../hooks/useAllCourses';
import { getLocaleObject } from '../lang/utils';

export default function MainLayout({
  title,
  children,
  bgColor,
  hideCourseHeader = false,
  courseTitleClickable = false,
}: {
  title?: string;
  children: any;
  bgColor?: string;
  hideCourseHeader?: boolean;
  courseTitleClickable?: boolean;
}) {
  const { trackPageView } = useMatomo();
  const router = useRouter();
  const { institutionId, courseId, instance } = router.query as {
    institutionId?: string;
    courseId?: string;
    instance?: string;
  };
  const { data: courses } = useAllCourses(institutionId);
  const courseInfo = courses?.[courseId || ''];

  const { header: t } = getLocaleObject(router);
  const [prevLoc, setPrevLoc] = useState('');

  useEffect(() => {
    const loc = router.asPath;
    if (!router.isReady || prevLoc === loc) return;
    trackPageView();
    setPrevLoc(loc);
  }, [router.isReady, router.asPath]);


  return (
    <Box minHeight="100vh" display="flex" flexDirection="column" bgcolor={bgColor}>
      <Head>
        <title>{title || 'ALeA'}</title>
        <meta name="description" content="VoLL-KI" />
        <link
          rel="icon"
          href="https://www.voll-ki.fau.de/wp-content/themes/FAU-Einrichtungen/img/socialmedia/favicon.ico"
        />
      </Head>

      <main style={{ flexGrow: 1 }}>
        <Header />
        <ReportProblemPopover />
        {!hideCourseHeader && courseInfo && (
          <CourseHeader
            courseName={courseInfo.courseName}
            imageLink={courseInfo.imageLink}
            courseId={courseId!}
            institutionId={institutionId}
            instanceId={instance}
            isTitleClickable={courseTitleClickable}
          />
        )}
        {/*<Typography
          sx={{ color: 'red', fontWeight: 'bold', textAlign: 'center' }}
        >
          Unfortunately, the login facility of website is not working. We are
          working to get it resolved and apologize for the inconvenience.
        </Typography>*/}
        <Box>{children}</Box>
      </main>
      <footer id="footer">
        <Toolbar
          variant="dense"
          sx={{
            mt: '10px',
            bgcolor: 'primary.500',
            color: 'secondary.main',
            display: 'flex',
            flexDirection: 'row-reverse',
            fontFamily: '"Roboto"',
            zIndex: 1,
          }}
        >
          <Link href="/privacy">{t.privacyPolicy}</Link>
          <a
            target="_blank"
            rel="noreferrer"
            href="https://www.voll-ki.fau.de/impressum"
            style={{ marginRight: '20px' }}
          >
            {t.legalNotice}
          </a>
        </Toolbar>
      </footer>
    </Box>
  );
}
