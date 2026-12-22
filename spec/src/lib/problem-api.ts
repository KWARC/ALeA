import axios from 'axios';

export interface ExamRef {
  examUri: string;
  examLabel: string;
}

export interface QuizRef {
  quizUri: string;
  quizLabel: string;
}

export interface ProblemData {
  problemId: string;
  category: string;
  labels: string[];
  examRefs?: ExamRef[];
  quizRefs?: QuizRef[];
  showForeignLanguageNotice?: boolean;
  matchedLanguage?: string;
  outOfSyllabusConcepts?: string[];
}

export interface CourseProblemCounts {
  [sectionUri: string]: number;
}

export async function getProblemsPerSection(
  sectionUri: string,
  courseId: string,
  languages?: string
) {
  const resp = await axios.get(`/api-public/get-problems-per-section`, {
    params: {
      sectionUri,
      ...(courseId ? { courseId } : {}),
      ...(languages ? { languages } : {}),
    },
  });
  return resp.data as ProblemData[];
}

export async function getCourseProblemCounts(courseId: string) {
  const resp = await axios.get(`/api-public/get-course-problem-counts`, {
    params: { courseId },
  });
  return resp.data as CourseProblemCounts;
}
