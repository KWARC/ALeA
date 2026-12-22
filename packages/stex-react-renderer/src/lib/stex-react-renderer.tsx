import { FTML } from '@flexiformal/ftml';
import { Tooltip } from '@mui/material';
import { styled } from '@mui/material/styles';
import { tooltipClasses, TooltipProps } from '@mui/material/Tooltip';
import { createContext } from 'react';
import CompetencyTable from './CompetencyTable';
import { ContentDashboard, NOT_COVERED_SECTIONS } from './ContentDashboard';
import { DocProblemBrowser } from './DocProblemBrowser';
import { ExpandableContextMenu } from './ExpandableContextMenu';
import { GradingCreator } from './GradingCreator';
import { FixedPositionMenu, LayoutWithFixedMenu } from './LayoutWithFixedMenu';
import { handleViewSource, PerSectionQuiz, UriProblemViewer } from './PerSectionQuiz';
import { PracticeQuestions } from './PracticeQuestions';
import { AnswerContext, ProblemDisplay } from './ProblemDisplay';
import { ListStepper, QuizDisplay } from './QuizDisplay';
import SectionReview from './SectionReview';
import {
  ConfigureLevelSlider,
  DimIcon,
  LevelIcon,
  SelfAssessment2,
  SelfAssessmentDialog,
} from './SelfAssessmentDialog';
import { GradingContext, GradingDisplay, ShowGradingFor } from './SubProblemAnswer';
import { TourAPIEntry, TourDisplay } from './TourDisplay';
import TrafficLightIndicator from './TrafficLightIndicator';
import { DimAndURIListDisplay, URIListDisplay } from './UriListDisplay';
import { ExamSelect } from './ExamSelect';

import { computePointsFromFeedbackJson, FTMLProblemWithSolution } from '@alea/spec';

export const ServerLinksContext = createContext({ gptUrl: '' });
export const FTMLReadyContext = createContext<boolean>(false);

export function getPoints(problem: FTMLProblemWithSolution, response?: FTML.ProblemResponse) {
  if (!response) return 0;
  if (!problem?.solution) return NaN;
  const s = FTML.Solutions.from_jstring(problem.solution);
  const feedbackJson = s?.check_response(response);
  return computePointsFromFeedbackJson(problem.problem, feedbackJson);
}

const NoMaxWidthTooltip = styled(({ className, ...props }: TooltipProps) => (
  <Tooltip {...props} classes={{ popper: className }} />
))({
  [`& .${tooltipClasses.tooltip}`]: {
    maxWidth: 'none',
    margin: '0',
    padding: '0',
    backgroundColor: 'white',
  },
});

export {
  AnswerContext,
  CompetencyTable,
  ConfigureLevelSlider,
  ContentDashboard,
  DimAndURIListDisplay,
  DimIcon,
  DocProblemBrowser,
  ExamSelect,
  ExpandableContextMenu,
  FixedPositionMenu,
  GradingContext,
  GradingCreator,
  GradingDisplay,
  handleViewSource,
  LayoutWithFixedMenu,
  LevelIcon,
  ListStepper,
  NoMaxWidthTooltip,
  NOT_COVERED_SECTIONS,
  PerSectionQuiz,
  PracticeQuestions,
  ProblemDisplay,
  QuizDisplay,
  SectionReview,
  SelfAssessment2,
  SelfAssessmentDialog,
  ShowGradingFor,
  TourDisplay,
  TrafficLightIndicator,
  URIListDisplay,
  UriProblemViewer,
};
export type { TourAPIEntry };
