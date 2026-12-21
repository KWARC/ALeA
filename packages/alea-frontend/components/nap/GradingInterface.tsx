import {
  AnswerClass,
  CreateAnswerClassRequest,
  createGrading,
  editGrading,
  FTMLProblemWithSolution,
  getAnswerAdmin,
  getCourseAcls,
  getCourseGradingItems,
  getMyGradingForAnswer,
  getNextGradingItem,
  GradingInfo,
  GradingItem,
  HomeworkInfo,
  isUserMember,
  ResponseWithSubProblemId,
  Tristate,
} from '@alea/spec';
import { AnswerContext, GradingCreator, ProblemDisplay } from '@alea/stex-react-renderer';
import {
  answerClassesFromLooseGradingNotesPayload,
  getProblemPointsFromDocument,
  gradingNotesRequestUriFromSubProblemId,
  mergeAnswerClassesByClassName,
  normalizeProblemId,
  parseContentFragmentTuple,
} from '@alea/quiz-utils';
import { CURRENT_TERM, getParamFromUri } from '@alea/utils';
import { contentFragment, gradingNotes } from '@flexiformal/ftml-backend';
import { SettingsBackupRestore } from '@mui/icons-material';
import ArrowDownwardIcon from '@mui/icons-material/ArrowDownward';
import ArrowUpwardIcon from '@mui/icons-material/ArrowUpward';
import CheckBoxOutlineBlankIcon from '@mui/icons-material/CheckBoxOutlineBlank';
import ShieldIcon from '@mui/icons-material/Shield';
import {
  Button,
  FormControlLabel,
  IconButton,
  List,
  ListItemButton,
  ListItemIcon,
  ListItemText,
  Switch,
  CircularProgress,
  Tooltip,
  Typography,
} from '@mui/material';
import Box from '@mui/material/Box';
import {
  createContext,
  Dispatch,
  SetStateAction,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import Link from 'next/link';
import { MultiItemSelector } from './MultiItemsSelector';

const TIMED_SKIP_DURATION_MS = 24 * 60 * 60 * 1000;

const peerShortcutButtonSx = {
  borderRadius: 999,
  px: 2.5,
  textTransform: 'none',
  fontWeight: 700,
  backgroundColor: 'primary.main',
  color: 'common.white',
  boxShadow: '0 8px 18px rgba(37, 99, 235, 0.24)',
  '&:hover': {
    backgroundColor: 'primary.dark',
  },
};

/** Keep switch + label on one unit; avoid flex-grow splitting them across the row. */
const gradingFilterLabelSx = {
  m: 0,
  flex: '0 0 auto',
  alignItems: 'center',
  gap: 0.75,
  '& .MuiSwitch-root': { mr: 0 },
};

interface TimedSkipEntry {
  answerId: number;
  expiresAt: number;
}

function getTimedSkipKey(courseId: string) {
  return `peer-grading-skip:${courseId}`;
}

function getAlwaysSkipKey(courseId: string) {
  return `peer-grading-always-skip:${courseId}`;
}

function readTimedSkips(courseId: string): number[] {
  try {
    const raw = localStorage.getItem(getTimedSkipKey(courseId));
    if (!raw) return [];
    const entries: TimedSkipEntry[] = JSON.parse(raw);
    const now = Date.now();
    const valid = entries.filter((e) => e.expiresAt > now);
    localStorage.setItem(getTimedSkipKey(courseId), JSON.stringify(valid));
    return valid.map((e) => e.answerId);
  } catch {
    return [];
  }
}

function addTimedSkip(courseId: string, answerId: number) {
  try {
    const raw = localStorage.getItem(getTimedSkipKey(courseId));
    const entries: TimedSkipEntry[] = raw ? JSON.parse(raw) : [];
    const now = Date.now();
    const cleaned = entries.filter((e) => e.expiresAt > now && e.answerId !== answerId);
    cleaned.push({ answerId, expiresAt: now + TIMED_SKIP_DURATION_MS });
    localStorage.setItem(getTimedSkipKey(courseId), JSON.stringify(cleaned));
  } catch {
    // ignore
  }
}

function readAlwaysSkips(courseId: string): number[] {
  try {
    const raw = localStorage.getItem(getAlwaysSkipKey(courseId));
    if (!raw) return [];
    return JSON.parse(raw) as number[];
  } catch {
    return [];
  }
}

function addAlwaysSkip(courseId: string, answerId: number) {
  try {
    const existing = readAlwaysSkips(courseId);
    const updated = Array.from(new Set([...existing, answerId]));
    localStorage.setItem(getAlwaysSkipKey(courseId), JSON.stringify(updated));
  } catch {
    // ignore
  }
}

const MULTI_SELECT_FIELDS = ['homeworkId', 'questionId', 'studentId'] as const;
const ALL_SORT_FIELDS = ['homeworkDate', 'questionTitle', 'updatedAt', 'studentId'] as const;
const DEFAULT_SORT_ORDER: Record<SortField, 'ASC' | 'DESC'> = {
  homeworkDate: 'DESC',
  questionTitle: 'ASC',
  studentId: 'ASC',
  updatedAt: 'ASC',
};

type AnswerResponseWithId = { answerId?: number; subProblemId: string; answer: string };
type SelectedGradingItem = {
  homeworkId: number;
  questionId: string;
  studentId: string;
  answerId: number;
};
type MultSelectField = (typeof MULTI_SELECT_FIELDS)[number];
type SortField = (typeof ALL_SORT_FIELDS)[number];
type ProblemKindFilter = {
  showHomeworkOnly: boolean;
  showPracticeOnly: boolean;
};

function getMappedProblem(
  questionMap: Record<string, FTMLProblemWithSolution>,
  questionId: string
) {
  return questionMap[questionId] ?? questionMap[getParamFromUri(questionId, 'a') ?? questionId];
}

function getQuestionTitle(
  questionMap: Record<string, FTMLProblemWithSolution>,
  questionId: string
) {
  return (
    getMappedProblem(questionMap, questionId)?.problem?.title_html ??
    getParamFromUri(questionId, 'd')?.replace(/[-_+]/g, ' ') ??
    questionId
  );
}

function stripHtmlForLabel(html: string) {
  return html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
}

function lookupHomework(
  homeworkById: Record<string, HomeworkInfo>,
  homeworkId: number
): HomeworkInfo | undefined {
  return homeworkById[homeworkId] ?? homeworkById[String(homeworkId)];
}

function getHomeworkDisplayName(
  homeworkId: number,
  homeworkById: Record<string, HomeworkInfo>
): string {
  const hw = lookupHomework(homeworkById, homeworkId);
  if (!hw?.title) return `Homework ${homeworkId}`;
  const plain = stripHtmlForLabel(hw.title);
  return plain || `Homework ${homeworkId}`;
}

/** Official course homework (`Answer.homeworkId`); FLAMS sheet numbers are practice. */
function isOfficialHomeworkItem(item: Pick<GradingItem, 'homeworkId'>) {
  return (item.homeworkId ?? 0) > 0;
}

function sheetKeyForProblemMap(item: Pick<GradingItem, 'homeworkId' | 'flamsHomeworkNumber'>) {
  const hwId = item.homeworkId ?? 0;
  if (hwId > 0) return String(hwId);
  const flams = item.flamsHomeworkNumber ?? 0;
  return flams > 0 ? `flams:${flams}` : '0';
}

function buildProblemNumberMap(homeworks: HomeworkInfo[], gradingItems: GradingItem[]) {
  const map = new Map<string, number>();
  for (const hw of homeworks) {
    Object.keys(hw.problems ?? {}).forEach((questionId, index) => {
      const num = index + 1;
      map.set(`${hw.id}|${questionId}`, num);
      const normalized = normalizeProblemId(questionId);
      if (normalized !== questionId) map.set(`${hw.id}|${normalized}`, num);
    });
  }
  const orderBySheet = new Map<string, string[]>();
  for (const item of gradingItems) {
    if (
      !isOfficialHomeworkItem(item) &&
      (item.flamsHomeworkNumber ?? 0) <= 0
    ) {
      continue;
    }
    const sheet = sheetKeyForProblemMap(item);
    if (!orderBySheet.has(sheet)) orderBySheet.set(sheet, []);
    const order = orderBySheet.get(sheet)!;
    const norm = normalizeProblemId(item.questionId);
    if (!order.some((q) => normalizeProblemId(q) === norm)) order.push(item.questionId);
  }
  for (const [sheet, questionIds] of orderBySheet) {
    questionIds.forEach((questionId, index) => {
      const num = index + 1;
      const key = `${sheet}|${questionId}`;
      if (!map.has(key) && !map.has(`${sheet}|${normalizeProblemId(questionId)}`)) {
        map.set(key, num);
        const normalized = normalizeProblemId(questionId);
        if (normalized !== questionId) map.set(`${sheet}|${normalized}`, num);
      }
    });
  }
  return map;
}

function formatGradingItemLabel(
  item: GradingItem,
  problemNumberMap: Map<string, number>,
  questionMap: Record<string, FTMLProblemWithSolution>,
  homeworkById: Record<string, HomeworkInfo> = {}
) {
  const titlePlain = stripHtmlForLabel(getQuestionTitle(questionMap, item.questionId));
  if (!isOfficialHomeworkItem(item)) {
    const flams = item.flamsHomeworkNumber ?? 0;
    const short = titlePlain || item.questionId;
    const trimmed = short.length > 48 ? `${short.slice(0, 45)}…` : short;
    if (flams > 0) return `Practice · Sheet ${flams} · ${trimmed}`;
    return `Practice · ${trimmed}`;
  }
  const hwNum = item.homeworkId ?? 0;
  const hwLabel = getHomeworkDisplayName(hwNum, homeworkById);
  const problemNum = problemNumberMap.get(`${item.homeworkId}|${item.questionId}`);
  if (problemNum != null) return `${hwLabel} · Problem ${problemNum}`;
  return `${hwLabel} · ${titlePlain || 'Problem'}`;
}

function countProblemsByStudent(gradingItems: GradingItem[]) {
  const counts = new Map<string, number>();
  for (const item of gradingItems) {
    counts.set(item.studentId, (counts.get(item.studentId) ?? 0) + 1);
  }
  return counts;
}

function filterGradingItemsByProblemKind(items: GradingItem[], kind: ProblemKindFilter) {
  return items.filter((item) => {
    if (kind.showHomeworkOnly && !isOfficialHomeworkItem(item)) return false;
    if (kind.showPracticeOnly && isOfficialHomeworkItem(item)) return false;
    return true;
  });
}

function studentDisplayName(studentId: string, studentDisplayNames: Record<string, string>) {
  return studentDisplayNames[studentId]?.trim() || studentId;
}

function formatInstructorStudentLabel(
  studentId: string,
  studentDisplayNames: Record<string, string>,
  problemsSolved: number
) {
  return `${studentDisplayName(studentId, studentDisplayNames)} (${problemsSolved})`;
}

function buildStudentFilterOptions(
  gradingItems: GradingItem[],
  kind: ProblemKindFilter,
  studentDisplayNames: Record<string, string>
) {
  const itemsForKind = filterGradingItemsByProblemKind(gradingItems, kind);
  const problemsByStudent = countProblemsByStudent(itemsForKind);
  return [...new Set(itemsForKind.map((item) => item.studentId))].map((id) => ({
    value: id,
    title: formatInstructorStudentLabel(
      id,
      studentDisplayNames,
      problemsByStudent.get(id) ?? 0
    ),
  }));
}

function isSameGradingItem(
  item: Pick<GradingItem, 'homeworkId' | 'questionId' | 'studentId' | 'answerId'>,
  selected?: SelectedGradingItem
) {
  return (
    !!selected &&
    (Number(item.answerId) === selected.answerId ||
      ((item.homeworkId ?? 0) === selected.homeworkId &&
        item.questionId === selected.questionId &&
        item.studentId === selected.studentId))
  );
}

function getSelectedGradingItems(
  items: GradingItem[],
  params: SortAndFilterParams,
  homeworkById: Record<string, HomeworkInfo>,
  questionMap: Record<string, FTMLProblemWithSolution>
) {
  function getValue(item: GradingItem, field: SortField) {
    if (field === 'homeworkDate') {
      return lookupHomework(homeworkById, item.homeworkId ?? 0)?.givenTs;
    }
    if (field === 'questionTitle') return getQuestionTitle(questionMap, item.questionId);
    if (field === 'studentId') return item.studentId;
    if (field === 'updatedAt') return item.updatedAt;
  }
  return filterGradingItemsByProblemKind(items, params)
    .filter((item) => {
      for (const field of MULTI_SELECT_FIELDS) {
        const selected = params.multiSelectField[field];
        if (selected.length === 0) continue;
        if (field === 'homeworkId') {
          const hwNum = item.homeworkId ?? 0;
          if (!selected.some((v) => Number(v) === hwNum)) return false;
        } else if (!selected.includes(item[field])) {
          return false;
        }
      }
      if (params.isGraded !== Tristate.UNKNOWN) {
        const isGraded = item.numSubProblemsGraded === item.numSubProblemsAnswered;
        const wantGraded = params.isGraded === Tristate.TRUE;
        if (isGraded !== wantGraded) return false;
      }
      if (params.isInstructorGraded !== Tristate.UNKNOWN) {
        const isGraded = item.numSubProblemsInstructorGraded === item.numSubProblemsAnswered;
        const wantGraded = params.isInstructorGraded === Tristate.TRUE;
        if (isGraded !== wantGraded) return false;
      }
      return true;
    })
    .sort((a, b) => {
      for (const f of params.sortingFields) {
        const order = params.sortOrders[f] === 'ASC' ? 1 : -1;
        const aVal = getValue(a, f);
        const bVal = getValue(b, f);
        if (aVal < bVal || (!aVal && bVal)) return -1 * order;
        if (aVal > bVal || (aVal && !bVal)) return 1 * order;
      }
      return 0;
    });
}

function GradingListSortFields({
  sortAndFilterParams,
  setSortAndFilterParams,
  isPeerGrading,
}: {
  sortAndFilterParams: SortAndFilterParams;
  isPeerGrading: boolean;
  setSortAndFilterParams: Dispatch<SetStateAction<SortAndFilterParams>>;
}) {
  const { sortingFields, sortOrders } = sortAndFilterParams;
  return (
    <Box display="flex" rowGap={1} columnGap={2} alignItems="center" flexWrap="wrap">
      Sort:
      {sortingFields
        .filter((i) => (isPeerGrading ? i !== 'studentId' : i))
        .map((item) => (
          <Button
            key={item}
            variant="outlined"
            onClick={(e) => {
              e.stopPropagation();
              setSortAndFilterParams((prev) => ({
                ...prev,
                sortingFields: [item, ...prev.sortingFields.filter((f) => f !== item)],
              }));
            }}
            sx={{ py: 0 }}
          >
            {item}&nbsp;
            <IconButton
              onClick={(e) => {
                e.stopPropagation();
                setSortAndFilterParams((prev) => ({
                  ...prev,
                  sortOrders: {
                    ...prev.sortOrders,
                    [item]: sortOrders[item] === 'ASC' ? 'DESC' : 'ASC',
                  },
                }));
              }}
            >
              {sortOrders[item] === 'ASC' ? <ArrowUpwardIcon /> : <ArrowDownwardIcon />}
            </IconButton>
          </Button>
        ))}
      <IconButton
        onClick={() => {
          setSortAndFilterParams((prev) => ({
            ...prev,
            sortingFields: [...ALL_SORT_FIELDS],
            sortOrders: DEFAULT_SORT_ORDER,
          }));
        }}
      >
        <SettingsBackupRestore />
      </IconButton>
    </Box>
  );
}

function GradingItemOrganizer({
  gradingItems,
  questionMap,
  problemNumberMap,
  homeworkById,
  studentDisplayNames,
  sortAndFilterParams,
  isPeerGrading,
  setSortAndFilterParams,
}: {
  gradingItems: GradingItem[];
  questionMap: Record<string, FTMLProblemWithSolution>;
  problemNumberMap: Map<string, number>;
  homeworkById: Record<string, HomeworkInfo>;
  studentDisplayNames: Record<string, string>;
  sortAndFilterParams: SortAndFilterParams;
  isPeerGrading: boolean;
  setSortAndFilterParams: Dispatch<SetStateAction<SortAndFilterParams>>;
}) {
  const allHomeworks = useMemo(() => {
    const nums = new Set<number>();
    for (const item of gradingItems) {
      const n = item.homeworkId ?? 0;
      if (n > 0) nums.add(n);
    }
    return [...nums]
      .sort((a, b) => a - b)
      .map((n) => ({ value: n, title: getHomeworkDisplayName(n, homeworkById) }));
  }, [gradingItems, homeworkById]);
  const allQuestions = useMemo(() => {
    const itemsForKind = filterGradingItemsByProblemKind(gradingItems, sortAndFilterParams);
    const seen = new Map<string, GradingItem>();
    for (const item of itemsForKind) {
      if (!seen.has(item.questionId)) seen.set(item.questionId, item);
    }
    return [...seen.entries()].map(([questionId, item]) => ({
      value: questionId,
      title: formatGradingItemLabel(item, problemNumberMap, questionMap, homeworkById),
    }));
  }, [
    gradingItems,
    questionMap,
    problemNumberMap,
    homeworkById,
    sortAndFilterParams.showHomeworkOnly,
    sortAndFilterParams.showPracticeOnly,
  ]);
  const allStudentIds = useMemo(
    () =>
      buildStudentFilterOptions(gradingItems, sortAndFilterParams, studentDisplayNames),
    [
      gradingItems,
      studentDisplayNames,
      sortAndFilterParams.showHomeworkOnly,
      sortAndFilterParams.showPracticeOnly,
    ]
  );
  return (
    <Box>
      <Box display="flex" flexWrap="wrap" gap={2}>
        <MultiItemSelector
          label="Homeworks"
          selectedValues={sortAndFilterParams.multiSelectField.homeworkId}
          allValues={allHomeworks}
          onUpdate={(homeworkId) =>
            setSortAndFilterParams((prev) => ({
              ...prev,
              multiSelectField: { ...prev.multiSelectField, homeworkId },
            }))
          }
        />
        <MultiItemSelector
          label="Questions"
          selectedValues={sortAndFilterParams.multiSelectField.questionId}
          allValues={allQuestions}
          onUpdate={(questionId) =>
            setSortAndFilterParams((prev) => ({
              ...prev,
              multiSelectField: { ...prev.multiSelectField, questionId },
            }))
          }
        />
        {!isPeerGrading && (
          <MultiItemSelector
            label="Students"
            selectedValues={sortAndFilterParams.multiSelectField.studentId}
            allValues={allStudentIds}
            onUpdate={(studentId) =>
              setSortAndFilterParams((prev) => ({
                ...prev,
                multiSelectField: { ...prev.multiSelectField, studentId },
              }))
            }
          />
        )}
      </Box>
      <Box my={1}>
        <Button
          variant="contained"
          onClick={() =>
            setSortAndFilterParams({
              ...sortAndFilterParams,
              isInstructorGraded:
                sortAndFilterParams.isInstructorGraded === Tristate.FALSE
                  ? Tristate.UNKNOWN
                  : Tristate.FALSE,
            })
          }
        >
          {sortAndFilterParams.isInstructorGraded === Tristate.FALSE
            ? 'Show all problems'
            : 'Show ungraded problems only'}
        </Button>
      </Box>
      <GradingListSortFields
        isPeerGrading={isPeerGrading}
        sortAndFilterParams={sortAndFilterParams}
        setSortAndFilterParams={setSortAndFilterParams}
      />
    </Box>
  );
}

function GradingItemsList({
  gradingItems,
  onSelectItem,
  questionMap,
  problemNumberMap,
  homeworkById,
  studentDisplayNames,
  isPeerGrading,
  selectedItem,
}: {
  gradingItems: GradingItem[];
  onSelectItem: (
    homeworkId: number,
    problemId: string,
    studentId: string,
    answerId: number
  ) => void;
  questionMap: Record<string, FTMLProblemWithSolution>;
  problemNumberMap: Map<string, number>;
  homeworkById: Record<string, HomeworkInfo>;
  studentDisplayNames: Record<string, string>;
  isPeerGrading: boolean;
  selectedItem?: SelectedGradingItem;
}) {
  return (
    <Box maxHeight="50vh" overflow="scroll">
      <List disablePadding>
        {gradingItems.map(
          (
            {
              homeworkId,
              flamsHomeworkNumber,
              questionId,
              studentId,
              answerId,
              numSubProblemsAnswered,
              numSubProblemsInstructorGraded,
            },
            idx
          ) => {
            const isSelected = isSameGradingItem(
              { homeworkId, questionId, studentId, answerId },
              selectedItem
            );
            return (
              <ListItemButton
                key={`${homeworkId}-${questionId}-${studentId}-${answerId}`}
                onClick={(e) => onSelectItem(homeworkId, questionId, studentId, answerId)}
                sx={{
                  py: 0,
                  backgroundColor: isSelected
                    ? '#dff3e4'
                    : idx % 2 === 0
                    ? '#f0f0f0'
                    : 'background.paper',
                  borderLeft: isSelected ? '5px solid #1b5e20' : '5px solid transparent',
                  '&:hover': { backgroundColor: isSelected ? '#d0ebd7' : undefined },
                }}
              >
                <ListItemIcon>
                  {numSubProblemsInstructorGraded === numSubProblemsAnswered ? (
                    <ShieldIcon htmlColor="green" />
                  ) : (
                    <CheckBoxOutlineBlankIcon />
                  )}
                </ListItemIcon>
                <ListItemText
                  primary={formatGradingItemLabel(
                    {
                      homeworkId,
                      flamsHomeworkNumber,
                      questionId,
                      studentId,
                      answerId,
                      updatedAt: '',
                      numSubProblemsAnswered,
                      numSubProblemsGraded: 0,
                      numSubProblemsInstructorGraded,
                    },
                    problemNumberMap,
                    questionMap,
                    homeworkById
                  )}
                  secondary={
                    isPeerGrading
                      ? undefined
                      : studentDisplayName(studentId, studentDisplayNames)
                  }
                />
              </ListItemButton>
            );
          }
        )}
      </List>
    </Box>
  );
}

interface EmbeddedGradingFormState {
  answerId: number;
  rootAnswerClasses: AnswerClass[] | undefined;
  classesBySubProblemId: Record<string, AnswerClass[]>;
  subProblemIds: Set<string>;
  registerSubProblem: (id: string) => void;
  hasAnswerForSubProblem: (id: string) => boolean;
  myGrading: GradingInfo | null | undefined;
  myGradingByProblemId: Record<string, GradingInfo | null>;
  fallbackMaxPoints?: number;
  problemPointsById: Record<string, number>;
  loadProblemPoints: (id: string) => void;
  onSubmit: (
    problemId: string,
    isSubProblem: boolean,
    acs: CreateAnswerClassRequest[],
    feedback: string
  ) => Promise<void>;
  onDraftChange: (
    problemId: string,
    isSubProblem: boolean,
    acs: CreateAnswerClassRequest[],
    feedback: string,
    hasSelectedAnswerClass: boolean
  ) => void;
  getDraft: (problemId: string) => GradingDraft | undefined;
}

interface GradingDraft {
  acs: CreateAnswerClassRequest[];
  feedback: string;
  hasSelectedAnswerClass: boolean;
}

const EmbeddedGradingFormContext = createContext<EmbeddedGradingFormState | null>(null);

function draftToGradingInfo(draft: GradingDraft): GradingInfo {
  return {
    id: -1,
    customFeedback: draft.feedback,
    answerClasses: draft.acs.map((c, idx) => ({
      ...c,
      id: idx,
      gradingId: -1,
    })),
  } as GradingInfo;
}

function sameJsonValue(a: unknown, b: unknown) {
  return JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
}

function EmbeddedGradingForm({
  problemId,
  isSubProblem,
}: {
  problemId: string;
  isSubProblem: boolean;
}) {
  const ctx = useContext(EmbeddedGradingFormContext);
  const register = ctx?.registerSubProblem;
  const loadProblemPoints = ctx?.loadProblemPoints;
  useEffect(() => {
    if (isSubProblem && register) register(problemId);
  }, [isSubProblem, problemId, register]);
  useEffect(() => {
    loadProblemPoints?.(problemId);
  }, [loadProblemPoints, problemId]);

  const handleSubmit = useCallback(
    async (acs: CreateAnswerClassRequest[], feedback: string) => {
      if (!ctx) return;
      await ctx.onSubmit(problemId, isSubProblem, acs, feedback);
    },
    [ctx, problemId, isSubProblem]
  );
  const handleDraftChange = useCallback(
    (acs: CreateAnswerClassRequest[], feedback: string, hasSelectedAnswerClass: boolean) => {
      if (!ctx) return;
      ctx.onDraftChange(problemId, isSubProblem, acs, feedback, hasSelectedAnswerClass);
    },
    [ctx, problemId, isSubProblem]
  );

  if (!ctx) return null;

  if (!isSubProblem && ctx.subProblemIds.size > 0) return null;
  if (isSubProblem && !ctx.hasAnswerForSubProblem(problemId)) {
    return (
      <Box sx={{ my: 1, p: 1, bgcolor: '#fff8c5', border: '1px solid #e0c94f', borderRadius: 1 }}>
        No need to give feedback as user have not solved this problem.
      </Box>
    );
  }

  const subProblemSlot = Array.from(ctx.subProblemIds).findIndex(
    (id) => id === problemId || normalizeProblemId(id) === normalizeProblemId(problemId)
  );
  const subProblemClasses = isSubProblem
    ? ctx.classesBySubProblemId[problemId] ??
      ctx.classesBySubProblemId[normalizeProblemId(problemId)] ??
      (subProblemSlot >= 0 ? ctx.classesBySubProblemId[`slot:${subProblemSlot + 1}`] : undefined)
    : undefined;
  // For subproblems, never fall back to combined root classes (would mix all
  // subproblems' classes). Use [] until the per-subproblem entry resolves.
  const classes = isSubProblem
    ? subProblemClasses ?? (Object.keys(ctx.classesBySubProblemId).length === 0 ? undefined : [])
    : ctx.rootAnswerClasses;

  const draft = isSubProblem ? ctx.getDraft(problemId) : undefined;
  const initialGrading = isSubProblem
    ? draft?.hasSelectedAnswerClass
      ? draftToGradingInfo(draft)
      : ctx.myGradingByProblemId[problemId] ??
        ctx.myGradingByProblemId[normalizeProblemId(problemId)] ??
        null
    : ctx.myGrading ?? null;
  return (
    <GradingProblem
      answerId={ctx.answerId}
      answerClasses={classes ?? []}
      initialGrading={initialGrading}
      gradesReady={classes !== undefined}
      onNewGrading={handleSubmit}
      onGradingChange={handleDraftChange}
      showSubmit={!isSubProblem}
      maxPoints={
        ctx.problemPointsById[problemId] ??
        ctx.problemPointsById[normalizeProblemId(problemId)] ??
        ctx.fallbackMaxPoints
      }
    />
  );
}

function GradingProblem({
  onNewGrading,
  answerClasses,
  answerId,
  initialGrading,
  gradesReady,
  onGradingChange,
  showSubmit = true,
  maxPoints,
}: {
  onNewGrading: (acs: CreateAnswerClassRequest[], feedback: string) => Promise<void>;
  onGradingChange?: (
    acs: CreateAnswerClassRequest[],
    feedback: string,
    hasSelectedAnswerClass: boolean
  ) => void;
  answerClasses: AnswerClass[];
  answerId: number;
  initialGrading: GradingInfo | null;
  gradesReady: boolean;
  showSubmit?: boolean;
  maxPoints?: number;
}) {
  if (!gradesReady) {
    return <CircularProgress size={32} sx={{ display: 'block', my: 2, mx: 'auto' }} />;
  }
  return (
    <Box>
      <GradingCreator
        key={`${answerId}-${initialGrading?.id ?? 'n'}`}
        rawAnswerClasses={answerClasses}
        initialGrading={initialGrading}
        onNewGrading={onNewGrading}
        onGradingChange={onGradingChange}
        showSubmit={showSubmit}
        maxPoints={maxPoints}
      />
    </Box>
  );
}

function GradingItemDisplay({
  questionId,
  answerId,
  questionMap,
  courseId,
  isPeerGrading,
  onAfterGrading,
  peerResponses,
  showMasterSolution,
}: {
  questionId: string;
  answerId: number;
  courseId: string;
  isPeerGrading?: boolean;
  showMasterSolution: boolean;
  questionMap: Record<string, FTMLProblemWithSolution>;
  onAfterGrading?: () => void | Promise<void>;
  peerResponses?: AnswerResponseWithId[];
}) {
  const [studentResponse, setStudentResponse] =
    useState<Record<string, ResponseWithSubProblemId>>();
  const [problem, setProblem] = useState<FTMLProblemWithSolution | undefined>(
    getMappedProblem(questionMap, questionId)
  );
  const [answerClasses, setAnswerClasses] = useState<AnswerClass[]>();
  const [answerClassesBySubProblemId, setAnswerClassesBySubProblemId] = useState<
    Record<string, AnswerClass[]>
  >({});
  const [subProblemIds, setSubProblemIds] = useState<Set<string>>(() => new Set());
  const [gradedSubProblemIds, setGradedSubProblemIds] = useState<Set<string>>(() => new Set());
  const gradingDraftsByProblemId = useRef<Record<string, GradingDraft>>({});
  const [myGrading, setMyGrading] = useState<GradingInfo | null | undefined>(undefined);
  const [myGradingByProblemId, setMyGradingByProblemId] = useState<
    Record<string, GradingInfo | null>
  >({});
  const [problemPointsById, setProblemPointsById] = useState<Record<string, number>>({});
  const gradingInfoRequestRef = useRef(0);
  const pointRequestKeyRef = useRef(`${questionId}:${answerId}`);

  // Reset detected/graded subproblem ids when switching to a different grading item.
  useEffect(() => {
    pointRequestKeyRef.current = `${questionId}:${answerId}`;
    setStudentResponse(undefined);
    setAnswerClasses(undefined);
    setAnswerClassesBySubProblemId({});
    setSubProblemIds(new Set());
    setGradedSubProblemIds(new Set());
    setProblemPointsById({});
    gradingDraftsByProblemId.current = {};
    setMyGrading(null);
    setMyGradingByProblemId({});
  }, [questionId, answerId]);

  const setProblemPoint = useCallback((id: string, points: number) => {
    const normalizedId = normalizeProblemId(id);
    setProblemPointsById((prev) => {
      if (prev[id] === points && prev[normalizedId] === points) return prev;
      return { ...prev, [id]: points, [normalizedId]: points };
    });
  }, []);

  const loadProblemPoints = useCallback(
    (id: string) => {
      const requestKey = pointRequestKeyRef.current;
      getProblemPointsFromDocument(id)
        .then((points) => {
          if (pointRequestKeyRef.current !== requestKey || points == null) return;
          setProblemPoint(id, points);
        })
        .catch(() => undefined);
    },
    [setProblemPoint]
  );

  const updateGradingDraft = useCallback(
    (
      problemId: string,
      isSubProblem: boolean,
      acs: CreateAnswerClassRequest[],
      feedback: string,
      hasSelectedAnswerClass: boolean
    ) => {
      if (!isSubProblem) return;
      const draft = { acs, feedback, hasSelectedAnswerClass };
      const normalizedId = normalizeProblemId(problemId);
      gradingDraftsByProblemId.current[problemId] = draft;
      gradingDraftsByProblemId.current[normalizedId] = draft;
    },
    []
  );

  const getGradingDraft = useCallback((problemId: string) => {
    return (
      gradingDraftsByProblemId.current[problemId] ??
      gradingDraftsByProblemId.current[normalizeProblemId(problemId)]
    );
  }, []);

  const registerSubProblem = useCallback((id: string) => {
    setSubProblemIds((prev) => {
      if (prev.has(id)) return prev;
      const next = new Set(prev);
      next.add(id);
      return next;
    });
  }, []);
  const hasAnswerForSubProblem = useCallback(
    (id: string) => {
      if (!Array.isArray(peerResponses)) return true;
      const submittedId = String(id ?? '').trim();
      const submittedNorm = normalizeProblemId(submittedId);
      if (
        peerResponses.some((pr) => {
          const dbId = String(pr.subProblemId ?? '').trim();
          return dbId === submittedId || normalizeProblemId(dbId) === submittedNorm;
        })
      ) {
        return true;
      }
      const renderedIds = Array.from(subProblemIds);
      return (
        peerResponses.length === renderedIds.length &&
        renderedIds.some((rid) => rid === submittedId || normalizeProblemId(rid) === submittedNorm)
      );
    },
    [peerResponses, subProblemIds]
  );

  const getResponseRows = useCallback(
    () =>
      Array.isArray(peerResponses)
        ? peerResponses
        : ((studentResponse?.[questionId]?.responses ?? []) as AnswerResponseWithId[]),
    [peerResponses, questionId, studentResponse]
  );

  const loadMyGrading = useCallback(() => {
    getMyGradingForAnswer(answerId)
      .then((next) => setMyGrading((prev) => (sameJsonValue(prev, next) ? prev : next)))
      .catch(() => setMyGrading((prev) => (prev === null ? prev : null)));

    const responseRows = getResponseRows();

    // Load gradings for each subproblem's own answer row.
    if (responseRows.length > 0) {
      void (async () => {
        const next: Record<string, GradingInfo | null> = {};
        const renderedIds = Array.from(subProblemIds);
        for (const [idx, pr] of responseRows.entries()) {
          const spId = String(pr.subProblemId ?? '').trim();
          const renderedId =
            responseRows.length === renderedIds.length ? String(renderedIds[idx] ?? '').trim() : '';
          const targetAnswerId =
            pr.answerId && Number.isFinite(Number(pr.answerId)) ? Number(pr.answerId) : undefined;
          if (!spId || !targetAnswerId) continue;
          try {
            const g = await getMyGradingForAnswer(targetAnswerId);
            next[spId] = g ?? null;
            next[normalizeProblemId(spId)] = g ?? null;
            if (renderedId) {
              next[renderedId] = g ?? null;
              next[normalizeProblemId(renderedId)] = g ?? null;
            }
          } catch {
            next[spId] = null;
            next[normalizeProblemId(spId)] = null;
            if (renderedId) {
              next[renderedId] = null;
              next[normalizeProblemId(renderedId)] = null;
            }
          }
        }
        setMyGradingByProblemId((prev) => (sameJsonValue(prev, next) ? prev : next));
      })();
    } else {
      setMyGradingByProblemId((prev) => (Object.keys(prev).length === 0 ? prev : {}));
    }
  }, [answerId, getResponseRows, subProblemIds]);

  useEffect(() => {
    loadMyGrading();
  }, [loadMyGrading]);

  const refreshGradingInfo = useCallback(() => {
    const requestId = ++gradingInfoRequestRef.current;
    const isCurrentRequest = () => gradingInfoRequestRef.current === requestId;
    const lookupKey = getParamFromUri(questionId, 'a') ?? questionId;
    const setStudentResponseIfChanged = (
      next: Record<string, ResponseWithSubProblemId> | undefined
    ) => {
      if (!isCurrentRequest()) return;
      setStudentResponse((prev) => (sameJsonValue(prev, next) ? prev : next));
    };
    const syncStudentResponses = async (): Promise<string[]> => {
      if (isPeerGrading) {
        const responses = Array.isArray(peerResponses) ? peerResponses : [];
        const mapped: Record<string, ResponseWithSubProblemId> = {};
        mapped[questionId] = { problemId: questionId, responses };
        if (lookupKey !== questionId) {
          mapped[lookupKey] = { problemId: lookupKey, responses };
        }
        setStudentResponseIfChanged(mapped);
        return [
          ...new Set(responses.map((pr) => String(pr.subProblemId ?? '').trim()).filter(Boolean)),
        ];
      }
      try {
        const c = await getAnswerAdmin(courseId, answerId);
        if (!isCurrentRequest()) return [];
        const responses: AnswerResponseWithId[] = Array.isArray(c?.responses)
          ? (c.responses as { answerId?: number; subProblemId?: string; answer?: string }[]).map(
              (r) => ({
                answerId: r.answerId,
                subProblemId: String(r.subProblemId ?? ''),
                answer: String(r.answer ?? ''),
              })
            )
          : [{ subProblemId: String(c?.subProblemId ?? ''), answer: String(c?.answer ?? '') }];
        const mapped: Record<string, ResponseWithSubProblemId> = {};
        mapped[questionId] = { problemId: questionId, responses };
        if (lookupKey !== questionId) {
          mapped[lookupKey] = { problemId: lookupKey, responses };
        }
        setStudentResponseIfChanged(mapped);
        return [
          ...new Set(responses.map((pr) => String(pr.subProblemId ?? '').trim()).filter(Boolean)),
        ];
      } catch {
        setStudentResponseIfChanged(undefined);
        return [];
      }
    };

    void (async () => {
      try {
        await syncStudentResponses();
        if (!isCurrentRequest()) return;
        if (!problem) {
          setAnswerClasses([]);
          return;
        }
        const gradingNotesBaseUri = problem.problem?.uri || questionId;

        const subProblems = problem.problem?.subProblems ?? [];
        const renderedSubProblemIds = Array.from(subProblemIds)
          .map((id) => String(id ?? '').trim())
          .filter(Boolean);
        const byProblemId: Record<string, AnswerClass[]> = {};
        let gnotesCombined: AnswerClass[] = [];

        /** Real subproblem id -> `e=`; `null`/`undefined` -> mono (base `questionUri` only). */
        const fetchNotesFor = async (
          subProblemIdForUri: string | null | undefined,
          parseHintId?: string
        ): Promise<AnswerClass[]> => {
          const parseKey = String(parseHintId ?? subProblemIdForUri ?? questionId);
          const gnotesUri = gradingNotesRequestUriFromSubProblemId(
            gradingNotesBaseUri,
            subProblemIdForUri ?? undefined
          );
          let payload = await gradingNotes({ uri: gnotesUri });
          let notes = answerClassesFromLooseGradingNotesPayload(payload, parseKey);
          if (!notes.length && questionId !== gradingNotesBaseUri) {
            const fallbackUri = gradingNotesRequestUriFromSubProblemId(
              questionId,
              subProblemIdForUri ?? undefined
            );
            payload = await gradingNotes({ uri: fallbackUri });
            notes = answerClassesFromLooseGradingNotesPayload(payload, parseKey);
          }
          return notes;
        };

        for (let i = 0; i < subProblems.length; i++) {
          const spId = subProblems[i].id;
          const base = subProblems[i].answerClasses ?? [];
          try {
            const notes = await fetchNotesFor(spId);
            const mergedPerPart = mergeAnswerClassesByClassName(notes, base);
            byProblemId[spId] = mergedPerPart;
            byProblemId[normalizeProblemId(spId)] = mergedPerPart;
            byProblemId[`slot:${i + 1}`] = mergedPerPart;
            gnotesCombined = mergeAnswerClassesByClassName(gnotesCombined, notes);
          } catch {
            byProblemId[spId] = base;
            byProblemId[normalizeProblemId(spId)] = base;
            byProblemId[`slot:${i + 1}`] = base;
          }
        }

        if (subProblems.length === 0) {
          const rootId = problem.problem.uri;
          const rootBase = problem.answerClasses ?? [];
          try {
            const rootNotes = await fetchNotesFor(undefined, rootId);
            const mergedRoot = mergeAnswerClassesByClassName(rootNotes, rootBase);
            byProblemId[rootId] = mergedRoot;
            byProblemId[normalizeProblemId(rootId)] = mergedRoot;
            gnotesCombined = mergeAnswerClassesByClassName(gnotesCombined, rootNotes);
          } catch {
            byProblemId[rootId] = rootBase;
            byProblemId[normalizeProblemId(rootId)] = rootBase;
          }
        }

        for (let i = 0; i < renderedSubProblemIds.length; i++) {
          const spId = renderedSubProblemIds[i];
          if (!spId) continue;
          if (subProblems.some((s) => s.id === spId)) continue;
          try {
            const notes = await fetchNotesFor(spId);
            byProblemId[spId] = notes;
            byProblemId[normalizeProblemId(spId)] = notes;
            byProblemId[`slot:${i + 1}`] = notes;
            gnotesCombined = mergeAnswerClassesByClassName(gnotesCombined, notes);
          } catch {
            // ignore missing note blocks
          }
        }

        // Hard fallback: if nothing was extracted from per-part fetches,
        // read root grading-notes payload directly and take answer_classes.
        if (gnotesCombined.length === 0) {
          try {
            const rootFallbackUri = gradingNotesRequestUriFromSubProblemId(
              gradingNotesBaseUri,
              undefined
            );
            const rootPayload = await gradingNotes({ uri: rootFallbackUri });
            const parsed = answerClassesFromLooseGradingNotesPayload(rootPayload, questionId);
            gnotesCombined = mergeAnswerClassesByClassName(gnotesCombined, parsed);
          } catch {
            // keep base-only fallback
          }
        }

        let baseCombined: AnswerClass[] = mergeAnswerClassesByClassName(
          [],
          problem.answerClasses ?? []
        );
        for (const sub of subProblems) {
          baseCombined = mergeAnswerClassesByClassName(baseCombined, sub.answerClasses ?? []);
        }

        if (isCurrentRequest()) {
          setAnswerClasses(mergeAnswerClassesByClassName(gnotesCombined, baseCombined));
          setAnswerClassesBySubProblemId(byProblemId);
        }
      } catch {
        if (!isCurrentRequest()) return;
        setAnswerClasses([]);
        setAnswerClassesBySubProblemId({});
      }
    })();
  }, [answerId, courseId, isPeerGrading, peerResponses, problem, questionId, subProblemIds]);

  useEffect(() => {
    refreshGradingInfo();
  }, [refreshGradingInfo]);

  useEffect(() => {
    let cancelled = false;
    const mappedProblem = getMappedProblem(questionMap, questionId);
    if (mappedProblem) {
      setProblem(mappedProblem);
      if (mappedProblem.problem.total_points == null) {
        getProblemPointsFromDocument(questionId).then((points) => {
          if (cancelled || points == null) return;
          setProblem({
            ...mappedProblem,
            problem: { ...mappedProblem.problem, total_points: points },
          });
        });
      }
      return () => {
        cancelled = true;
      };
    }
    setProblem(undefined);
    const fetchProblem = async () => {
      try {
        const [raw, points] = await Promise.all([
          contentFragment({ uri: questionId }),
          getProblemPointsFromDocument(questionId),
        ]);
        if (cancelled) return;
        const { titleHtml, html } = parseContentFragmentTuple(raw);
        setProblem({
          problem: { uri: questionId, html, title_html: titleHtml, total_points: points },
          answerClasses: [],
        });
      } catch {
        if (cancelled) return;
        setProblem(undefined);
      }
    };
    fetchProblem();
    return () => {
      cancelled = true;
    };
  }, [questionId, questionMap]);

  const onSubmitGrading = useCallback(
    async (
      submittedProblemId: string,
      isSubProblem: boolean,
      acs: CreateAnswerClassRequest[],
      feedback: string,
      advanceWhenComplete = true
    ) => {
      // Resolve the actual answerId for this subproblem so peer-grading saves
      // each subproblem's grading against its own Answer row (not the question's MIN id).
      let targetAnswerId = answerId;
      const responseRows = getResponseRows();
      if (isSubProblem) {
        if (responseRows.length === 0) {
          alert('Could not find the submitted answer rows for this problem.');
          return;
        }
        const submittedId = String(submittedProblemId ?? '').trim();
        const submittedNorm = normalizeProblemId(submittedId);
        let match = responseRows.find((pr) => {
          const dbId = String(pr.subProblemId ?? '').trim();
          return dbId === submittedId || normalizeProblemId(dbId) === submittedNorm;
        });
        const renderedIds = Array.from(subProblemIds);
        if (!match && responseRows.length === renderedIds.length) {
          const slot = renderedIds.findIndex(
            (id) => id === submittedId || normalizeProblemId(id) === submittedNorm
          );
          match = slot >= 0 ? responseRows[slot] : undefined;
        }
        if (!match?.answerId || !Number.isFinite(Number(match.answerId))) {
          alert('Could not find the submitted answer row for this subproblem.');
          return;
        }
        targetAnswerId = Number(match.answerId);
      }
      const existingGradingId = await getMyGradingForAnswer(targetAnswerId)
        .then((g) => g?.id)
        .catch(() => undefined);
      if (existingGradingId && existingGradingId > 0) {
        await editGrading({ id: existingGradingId, answerClasses: acs, customFeedback: feedback });
      } else {
        await createGrading({
          answerId: targetAnswerId,
          answerClasses: acs,
          customFeedback: feedback,
        });
      }
      loadMyGrading();
      refreshGradingInfo();

      if (!isSubProblem) {
        await onAfterGrading?.();
        return;
      }

      const newGraded = new Set(gradedSubProblemIds);
      newGraded.add(submittedProblemId);
      setGradedSubProblemIds(newGraded);

      const allKnownSubs = subProblemIds;
      const allGraded =
        allKnownSubs.size > 0 && Array.from(allKnownSubs).every((id) => newGraded.has(id));
      if (advanceWhenComplete && allGraded) {
        await onAfterGrading?.();
      }
    },
    [
      answerId,
      getResponseRows,
      loadMyGrading,
      refreshGradingInfo,
      onAfterGrading,
      gradedSubProblemIds,
      subProblemIds,
    ]
  );

  const answeredSubProblemIds = useMemo(
    () => Array.from(subProblemIds).filter((id) => hasAnswerForSubProblem(id)),
    [hasAnswerForSubProblem, subProblemIds]
  );

  const submitAllSubProblemGradings = useCallback(async () => {
    const draftFor = (id: string) =>
      gradingDraftsByProblemId.current[id] ??
      gradingDraftsByProblemId.current[normalizeProblemId(id)];
    const ungradedIds = answeredSubProblemIds.filter((id) => {
      const draft = draftFor(id);
      return !draft?.hasSelectedAnswerClass || draft.acs.length === 0;
    });

    if (
      ungradedIds.length > 0 &&
      !window.confirm(
        `${ungradedIds.length} subproblem(s) are not graded. Do you want to submit anyway?`
      )
    ) {
      return;
    }

    for (const id of answeredSubProblemIds) {
      const draft = draftFor(id);
      if (!draft?.hasSelectedAnswerClass || draft.acs.length === 0) continue;
      await onSubmitGrading(id, true, draft.acs, draft.feedback, false);
    }
    await onAfterGrading?.();
  }, [answeredSubProblemIds, onAfterGrading, onSubmitGrading]);

  const embeddedFormState = useMemo<EmbeddedGradingFormState>(
    () => ({
      answerId,
      rootAnswerClasses: answerClasses,
      classesBySubProblemId: answerClassesBySubProblemId,
      subProblemIds,
      registerSubProblem,
      hasAnswerForSubProblem,
      myGrading,
      myGradingByProblemId,
      fallbackMaxPoints: problem?.problem.total_points,
      problemPointsById,
      loadProblemPoints,
      onSubmit: onSubmitGrading,
      onDraftChange: updateGradingDraft,
      getDraft: getGradingDraft,
    }),
    [
      answerId,
      answerClasses,
      answerClassesBySubProblemId,
      subProblemIds,
      registerSubProblem,
      hasAnswerForSubProblem,
      myGrading,
      myGradingByProblemId,
      problem?.problem.total_points,
      problemPointsById,
      loadProblemPoints,
      onSubmitGrading,
      updateGradingDraft,
      getGradingDraft,
    ]
  );
  const hasSubProblemGrading = subProblemIds.size > 0;

  return (
    <Box maxWidth={900}>
      <AnswerContext.Provider value={studentResponse}>
        <EmbeddedGradingFormContext.Provider value={embeddedFormState}>
          <ProblemDisplay
            isFrozen={true}
            problem={problem}
            showSolution={showMasterSolution}
            renderBelowAnswerAccepter={(problemId, isSubProblem) => (
              <EmbeddedGradingForm problemId={problemId} isSubProblem={isSubProblem} />
            )}
          />
          {hasSubProblemGrading && answeredSubProblemIds.length > 0 ? (
            <Box sx={{ mt: 2, display: 'flex', justifyContent: 'flex-end' }}>
              <Button variant="contained" onClick={submitAllSubProblemGradings}>
                Submit
              </Button>
            </Box>
          ) : null}
        </EmbeddedGradingFormContext.Provider>
      </AnswerContext.Provider>
    </Box>
  );
}

interface SortAndFilterParams {
  multiSelectField: Record<MultSelectField, (string | number)[]>;
  isGraded: Tristate;
  isInstructorGraded: Tristate; //only switches between false and unknown
  sortingFields: SortField[];
  sortOrders: Record<SortField, 'ASC' | 'DESC'>;
  showHomeworkOnly: boolean;
  showPracticeOnly: boolean;
}

function nextProblemKindFilter(prev: ProblemKindFilter, kind: 'homework' | 'practice'): ProblemKindFilter {
  if (kind === 'homework') {
    return { showHomeworkOnly: !prev.showHomeworkOnly, showPracticeOnly: false };
  }
  return { showPracticeOnly: !prev.showPracticeOnly, showHomeworkOnly: false };
}

function getNextGradingItemProblemFilter(filter: ProblemKindFilter) {
  return {
    homeworkOnly: filter.showHomeworkOnly && !filter.showPracticeOnly,
    practiceOnly: filter.showPracticeOnly && !filter.showHomeworkOnly,
  };
}

export function GradingInterface({
  isPeerGrading,
  courseId,
}: {
  isPeerGrading: boolean;
  courseId: string;
}) {
  const [isInstructorUser, setIsInstructorUser] = useState(false);
  const [roleResolved, setRoleResolved] = useState(false);
  const [isLoadingNextItem, setIsLoadingNextItem] = useState(false);
  const [studentCurrentItem, setStudentCurrentItem] = useState<GradingItem | null>(null);
  const [studentCurrentResponses, setStudentCurrentResponses] = useState<
    { answerId?: number; subProblemId: string; answer: string }[]
  >([]);
  const [showMasterSolution, setShowMasterSolution] = useState(true);

  const skippedAnswerIdsRef = useRef<number[]>([]);

  useEffect(() => {
    if (!courseId) return;
    const timed = readTimedSkips(courseId);
    const always = readAlwaysSkips(courseId);
    const merged = Array.from(new Set([...timed, ...always]));
    skippedAnswerIdsRef.current = merged;
  }, [courseId]);

  const [sortAndFilterParams, setSortAndFilterParams] = useState<SortAndFilterParams>({
    multiSelectField: {
      homeworkId: [],
      questionId: [],
      studentId: [],
    },
    isGraded: Tristate.UNKNOWN,
    isInstructorGraded: Tristate.UNKNOWN,
    sortingFields: [...ALL_SORT_FIELDS],
    sortOrders: DEFAULT_SORT_ORDER,
    showHomeworkOnly: true,
    showPracticeOnly: false,
  });
  const studentProblemKindFilterRef = useRef<ProblemKindFilter>({
    showHomeworkOnly: true,
    showPracticeOnly: false,
  });
  const [gradingItems, setGradingItems] = useState<GradingItem[]>([]);
  const [homeworkById, setHomeworkById] = useState<Record<string, HomeworkInfo>>({});
  const [studentDisplayNames, setStudentDisplayNames] = useState<Record<string, string>>({});
  const questionMap = useRef<Record<string, FTMLProblemWithSolution>>({});

  const [selected, setSelected] = useState<SelectedGradingItem | undefined>(undefined);

  const problemNumberMap = useMemo(() => {
    return buildProblemNumberMap(Object.values(homeworkById), gradingItems);
  }, [gradingItems, homeworkById]);

  const selectedGradedItems = useMemo(
    () =>
      getSelectedGradingItems(
        gradingItems,
        sortAndFilterParams,
        homeworkById,
        questionMap.current
      ),
    [gradingItems, sortAndFilterParams, homeworkById]
  );

  useEffect(() => {
    if (!isInstructorUser) return;
    setSortAndFilterParams((prev) => {
      const itemsForKind = filterGradingItemsByProblemKind(gradingItems, prev);
      const validStudentIds = new Set(itemsForKind.map((item) => item.studentId));
      const validQuestionIds = new Set(itemsForKind.map((item) => item.questionId));
      const validHomeworkIds = new Set(
        itemsForKind
          .filter(isOfficialHomeworkItem)
          .map((item) => item.homeworkId ?? 0)
          .filter((id) => id > 0)
      );

      const studentId = prev.multiSelectField.studentId.filter((id) =>
        validStudentIds.has(String(id))
      );
      const questionId = prev.multiSelectField.questionId.filter((id) =>
        validQuestionIds.has(String(id))
      );
      const homeworkId = prev.multiSelectField.homeworkId.filter((id) =>
        validHomeworkIds.has(Number(id))
      );

      if (
        studentId.length === prev.multiSelectField.studentId.length &&
        questionId.length === prev.multiSelectField.questionId.length &&
        homeworkId.length === prev.multiSelectField.homeworkId.length
      ) {
        return prev;
      }
      return {
        ...prev,
        multiSelectField: { ...prev.multiSelectField, studentId, questionId, homeworkId },
      };
    });
  }, [
    isInstructorUser,
    gradingItems,
    sortAndFilterParams.showHomeworkOnly,
    sortAndFilterParams.showPracticeOnly,
  ]);

  const selectGradingItem = useCallback((item?: GradingItem) => {
    const nextAnswerId = Number(item?.answerId);
    if (!item || !Number.isFinite(nextAnswerId)) {
      setSelected(undefined);
      return;
    }

    setSelected({
      homeworkId: item.homeworkId ?? 0,
      questionId: item.questionId,
      studentId: item.studentId,
      answerId: nextAnswerId,
    });
  }, []);

  const isSelectedGradingItem = useCallback(
    (item: GradingItem) => isSameGradingItem(item, selected),
    [selected]
  );

  const loadInstructorItems = useCallback(async () => {
    const res = await getCourseGradingItems(courseId);
    const nextHomeworkMap = res.homeworks.reduce((acc, c) => {
      acc[c.id] = c;
      return acc;
    }, {} as Record<string, HomeworkInfo>);
    const nextQuestionMap = res.homeworks.reduce((acc, c) => {
      for (const [id, problem] of Object.entries(c.problems || {})) {
        acc[id] = problem;
      }
      return acc;
    }, {} as Record<string, FTMLProblemWithSolution>);

    questionMap.current = nextQuestionMap;
    setHomeworkById(nextHomeworkMap);
    setGradingItems(res.gradingItems);
    setStudentDisplayNames(res.studentDisplayNames ?? {});
    return {
      gradingItems: res.gradingItems,
      homeworkById: nextHomeworkMap,
      questionMap: nextQuestionMap,
    };
  }, [courseId]);

  const advanceInstructorSelection = useCallback(async () => {
    const currentIndex = selected
      ? selectedGradedItems.findIndex((item) => isSelectedGradingItem(item))
      : -1;
    try {
      const refreshed = await loadInstructorItems();
      const refreshedSelectedItems = getSelectedGradingItems(
        refreshed.gradingItems,
        sortAndFilterParams,
        refreshed.homeworkById,
        refreshed.questionMap
      );
      const refreshedCurrentIndex = selected
        ? refreshedSelectedItems.findIndex((item) => isSelectedGradingItem(item))
        : -1;

      selectGradingItem(
        refreshedSelectedItems[
          refreshedCurrentIndex >= 0
            ? refreshedCurrentIndex + 1
            : currentIndex >= 0
            ? currentIndex
            : 0
        ]
      );
    } catch {
      selectGradingItem(selectedGradedItems[currentIndex >= 0 ? currentIndex + 1 : 0]);
    }
  }, [
    isSelectedGradingItem,
    loadInstructorItems,
    selectGradingItem,
    selected,
    selectedGradedItems,
    sortAndFilterParams,
  ]);

  const loadNextStudentItem = useCallback(
    async (
      skipAnswerId?: number | string,
      problemFilter?: ProblemKindFilter
    ) => {
      if (!courseId) return;
      let nextSkippedAnswerIds = skippedAnswerIdsRef.current;
      const parsedSkipAnswerId =
        skipAnswerId !== undefined && skipAnswerId !== null ? Number(skipAnswerId) : undefined;
      if (parsedSkipAnswerId !== undefined && Number.isFinite(parsedSkipAnswerId)) {
        nextSkippedAnswerIds = Array.from(
          new Set([...skippedAnswerIdsRef.current, parsedSkipAnswerId])
        );
        skippedAnswerIdsRef.current = nextSkippedAnswerIds;
      }

      const showHomeworkOnly =
        problemFilter?.showHomeworkOnly ?? studentProblemKindFilterRef.current.showHomeworkOnly;
      const showPracticeOnly =
        problemFilter?.showPracticeOnly ?? studentProblemKindFilterRef.current.showPracticeOnly;

      setIsLoadingNextItem(true);
      try {
        const res = await getNextGradingItem(
          courseId,
          undefined,
          nextSkippedAnswerIds,
          getNextGradingItemProblemFilter({ showHomeworkOnly, showPracticeOnly })
        );
        const nextItem = res.gradingItem;
        setStudentCurrentItem(nextItem);
        setStudentCurrentResponses(res.responses || []);
        if (!nextItem) {
          setSelected(undefined);
          return;
        }
        const nextAnswerId = Number(nextItem.answerId);
        if (!Number.isFinite(nextAnswerId)) {
          setSelected(undefined);
          setStudentCurrentItem(null);
          return;
        }
        setSelected({
          homeworkId: nextItem.homeworkId ?? 0,
          questionId: nextItem.questionId,
          studentId: nextItem.studentId,
          answerId: nextAnswerId,
        });
      } catch {
        setSelected(undefined);
        setStudentCurrentItem(null);
        setStudentCurrentResponses([]);
      } finally {
        setIsLoadingNextItem(false);
      }
    },
    [courseId]
  );

  const handleSkip = useCallback(() => {
    const answerId = selected?.answerId;
    if (answerId !== undefined) {
      addTimedSkip(courseId, answerId);
    }
    loadNextStudentItem(answerId);
  }, [courseId, loadNextStudentItem, selected?.answerId]);

  const handleAlwaysSkip = useCallback(() => {
    const answerId = selected?.answerId;
    if (answerId !== undefined) {
      addAlwaysSkip(courseId, answerId);
    }
    loadNextStudentItem(answerId);
  }, [courseId, loadNextStudentItem, selected?.answerId]);

  useEffect(() => {
    if (!courseId) return;
    let cancelled = false;
    setRoleResolved(false);
    async function resolveRoleFromInstructorAcl() {
      try {
        const aclIds = await getCourseAcls(courseId, CURRENT_TERM);
        const gradingViewAclIds = (aclIds || []).filter(
          (id) => id.endsWith('-instructors') || id.endsWith('-tas')
        );
        if (!gradingViewAclIds.length) {
          if (!cancelled) setIsInstructorUser(false);
          return;
        }
        const membershipChecks = await Promise.all(
          gradingViewAclIds.map((aclId) => isUserMember(aclId))
        );
        if (!cancelled) setIsInstructorUser(membershipChecks.some(Boolean));
      } catch {
        if (!cancelled) setIsInstructorUser(false);
      } finally {
        if (!cancelled) setRoleResolved(true);
      }
    }
    resolveRoleFromInstructorAcl();
    return () => {
      cancelled = true;
    };
  }, [courseId]);

  const effectiveIsPeerGrading = isPeerGrading && !isInstructorUser;

  const handleProblemKindFilter = useCallback(
    (kind: 'homework' | 'practice') => {
      const next = nextProblemKindFilter(studentProblemKindFilterRef.current, kind);
      studentProblemKindFilterRef.current = next;
      setSortAndFilterParams((prev) => ({ ...prev, ...next }));
      if (effectiveIsPeerGrading) {
        void loadNextStudentItem(undefined, next);
      }
    },
    [effectiveIsPeerGrading, loadNextStudentItem]
  );

  useEffect(() => {
    if (!courseId || !roleResolved) return;
    if (!isInstructorUser) {
      setGradingItems([]);
      setHomeworkById({});
      questionMap.current = {};
      skippedAnswerIdsRef.current = [...readTimedSkips(courseId), ...readAlwaysSkips(courseId)];
      loadNextStudentItem();
      return;
    }
    loadInstructorItems().catch(() => {
      setGradingItems([]);
      setHomeworkById({});
      questionMap.current = {};
    });
  }, [courseId, isInstructorUser, loadInstructorItems, loadNextStudentItem, roleResolved]);

  const displayedGradingItems = isInstructorUser
    ? selectedGradedItems
    : studentCurrentItem
    ? [studentCurrentItem]
    : [];

  if (!roleResolved) {
    return <CircularProgress size={32} sx={{ display: 'block', my: 2, mx: 'auto' }} />;
  }

  return (
    <Box>
      {!isInstructorUser && effectiveIsPeerGrading && (
        <Box
          sx={{
            mt: 3,
            mb: 2,
            px: 2,
            py: 1.5,
            mx: 'auto',
            maxWidth: 940,
            borderRadius: 2.5,
            border: '1px solid rgba(148, 163, 184, 0.28)',
            boxShadow: '0 8px 24px rgba(15, 23, 42, 0.06)',
            backgroundColor: 'background.paper',
          }}
        >
          <Typography
            sx={{
              fontWeight: 500,
              color: 'text.primary',
              fontSize: { xs: '0.98rem', md: '1.05rem' },
              lineHeight: 1.6,
              textAlign: 'center',
            }}
          >
            Peer grading helps you strengthen your understanding by reviewing and evaluating other
            students&apos; solutions.
          </Typography>
          <Box sx={{ display: 'flex', justifyContent: 'center', gap: 1, mt: 1.5 }}>
            <Button
              component={Link}
              href="/my-answers"
              target="_blank"
              rel="noopener noreferrer"
              variant="contained"
              size="small"
              sx={peerShortcutButtonSx}
            >
              My Answers
            </Button>
            <Button
              component={Link}
              href="/my-grading"
              target="_blank"
              rel="noopener noreferrer"
              variant="contained"
              size="small"
              sx={peerShortcutButtonSx}
            >
              My Grading
            </Button>
          </Box>
        </Box>
      )}
      <Box
        sx={{
          display: 'flex',
          gap: { xs: 1.5, sm: 2.5 },
          mb: 2,
          flexWrap: 'wrap',
          alignItems: 'center',
          ...(!isInstructorUser && {
            maxWidth: 940,
            width: '100%',
            mx: 'auto',
            boxSizing: 'border-box',
          }),
        }}
      >
        {(isInstructorUser || effectiveIsPeerGrading) && (
          <>
            <FormControlLabel
              sx={gradingFilterLabelSx}
              control={
                <Switch
                  checked={sortAndFilterParams.showHomeworkOnly}
                  onChange={() => handleProblemKindFilter('homework')}
                  color="primary"
                />
              }
              label={isInstructorUser ? 'Homework Problems Only' : 'Homework problem'}
            />
            <FormControlLabel
              sx={gradingFilterLabelSx}
              control={
                <Switch
                  checked={sortAndFilterParams.showPracticeOnly}
                  onChange={() => handleProblemKindFilter('practice')}
                  color="primary"
                />
              }
              label={isInstructorUser ? 'Practice Problems Only' : 'Practice problem'}
            />
          </>
        )}
        <FormControlLabel
          sx={gradingFilterLabelSx}
          control={
            <Switch
              checked={showMasterSolution}
              onChange={() => setShowMasterSolution((show) => !show)}
              color="primary"
            />
          }
          label="Show Master Solution"
        />
      </Box>
      {isInstructorUser && (
        <>
          <GradingItemOrganizer
            questionMap={questionMap.current}
            problemNumberMap={problemNumberMap}
            homeworkById={homeworkById}
            studentDisplayNames={studentDisplayNames}
            gradingItems={gradingItems}
            isPeerGrading={effectiveIsPeerGrading}
            sortAndFilterParams={sortAndFilterParams}
            setSortAndFilterParams={setSortAndFilterParams}
          />
          <Typography sx={{ fontStyle: 'italic' }}>
            <b style={{ color: 'red' }}>{selectedGradedItems.length}</b> Grading Items Selected.
          </Typography>
        </>
      )}
      <Box display="flex" mt={1} flexWrap="wrap" rowGap={0.5}>
        {isInstructorUser && (
          <Box sx={{ border: '1px solid', borderColor: 'divider' }} flex="1 1 200px" maxWidth={300}>
            <GradingItemsList
              gradingItems={displayedGradingItems}
              questionMap={questionMap.current}
              problemNumberMap={problemNumberMap}
              homeworkById={homeworkById}
              studentDisplayNames={studentDisplayNames}
              isPeerGrading={effectiveIsPeerGrading}
              selectedItem={selected}
              onSelectItem={(homeworkId, questionId, studentId, answerId) =>
                setSelected({ homeworkId, questionId, studentId, answerId })
              }
            />
          </Box>
        )}
        <Box
          border="1px solid #ccc"
          flex={isInstructorUser ? '1 1 400px' : '1 1 100%'}
          p={2}
          maxWidth={isInstructorUser ? 'fill-available' : 940}
          mx={isInstructorUser ? undefined : 'auto'}
        >
          {!isInstructorUser && (
            <Box mb={1} display="flex" gap={1}>
              <Tooltip title="Hide this problem for 24 hours, then it may reappear.">
                <span>
                  <Button
                    variant="outlined"
                    size="small"
                    onClick={handleSkip}
                    disabled={isLoadingNextItem || !selected}
                  >
                    Skip
                  </Button>
                </span>
              </Tooltip>
              <Tooltip title="Never show this problem to you again.">
                <span>
                  <Button
                    variant="outlined"
                    size="small"
                    color="warning"
                    onClick={handleAlwaysSkip}
                    disabled={isLoadingNextItem || !selected}
                  >
                    Pass on this
                  </Button>
                </span>
              </Tooltip>
            </Box>
          )}
          {selected ? (
            <GradingItemDisplay
              {...selected}
              courseId={courseId}
              isPeerGrading={effectiveIsPeerGrading}
              showMasterSolution={showMasterSolution}
              questionMap={questionMap.current}
              peerResponses={!isInstructorUser ? studentCurrentResponses : undefined}
              onAfterGrading={
                isInstructorUser ? advanceInstructorSelection : () => loadNextStudentItem()
              }
            />
          ) : (
            <i>
              {isInstructorUser
                ? 'Please click on a grading item on the left.'
                : 'No grading items available.'}
            </i>
          )}
        </Box>
      </Box>
    </Box>
  );
}
