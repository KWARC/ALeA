import { FTML } from '@flexiformal/ftml';
import axios, { AxiosError } from 'axios';
import { HomeworkInfo } from './homework';
import {
  AnswerResponse,
  CreateAnswerRequest,
  CreateGradingRequest,
  CreateReviewRequest,
  GetNextGradingItemResponse,
  GradingInfo,
  GradingItem,
  GradingWithAnswer,
  UpdateGradingRequest,
} from './nap';

export async function createAnswer(answer: CreateAnswerRequest) {
  try {
    await axios.post('/api/nap/create-answer', answer);
    return true;
  } catch (err) {
    const error = err as Error | AxiosError;
    if (axios.isAxiosError(error)) {
      if (error.response?.status === 409 || error.response?.status === 410) {
        // Answer is no longer accepted.
        return false;
      }
      alert(
        'Your responses are not being recorded. Check your internet connection and press okay to refresh.'
      );
      location.reload();
    }
    throw err;
  }
}

export async function createGrading(gradingRequest: CreateGradingRequest) {
  return await axios
    .post('/api/nap/create-grading', gradingRequest)
    .then((response) => ({ status: response.status, data: response.data as number }));
}

export async function editGrading(gradingRequest: UpdateGradingRequest) {
  return await axios.post('/api/nap/edit-grading', gradingRequest);
}

export async function createReviewRequest(request: CreateReviewRequest) {
  return axios.post('/api/nap/create-review-request', request).then((c) => ({ status: c.status }));
}

export async function getReviewRequests(courseId: string, courseInstance?: string) {
  return axios
    .get('/api/nap/get-review-requests', {
      params: { courseId, courseInstance },
    })
    .then((c) => c.data);
}

export async function getAnswerWithReviewRequestId(id: number) {
  return axios
    .get('/api/nap/get-answer-with-review-id', {
      params: { id: id },
    })
    .then((c) => c.data);
}

export async function deleteAnswer(id: number) {
  return axios.post('/api/nap/delete-answer', { id });
}
export async function deleteGraded(id: number) {
  return axios.post('/api/nap/delete-grading', { id });
}

export async function deleteReviewRequest(id: number) {
  return axios.post('/api/nap/delete-review-request', { id });
}

export interface GetAnswersWithGradingResponse {
  answers: FTML.ProblemResponse | undefined;
  subProblemIdToAnswerId: Record<string, number>;
  subProblemIdToGrades: Record<string, GradingInfo[]>; // subProblemId -> gradingInfo[]
}

export async function getAnswersWithGrading(
  homeworkId: number,
  questionId: string,
  studentId: string,
  answerId: number,
  courseId: string,
  courseInstance?: string
) {
  return axios
    .get('/api/nap/get-answers-with-grading', {
      params: {
        homeworkId,
        questionId,
        studentId,
        answerId,
        courseId,
        courseInstance,
      },
    })
    .then((c) => c.data as GetAnswersWithGradingResponse);
}
export async function getAnswerAdmin(courseId: string, answerId: number) {
  return axios
    .get('/api/nap/admin/get-answer', {
      params: {
        courseId,
        answerId,
      },
    })
    .then((c) => c.data);
}
export async function getAnswerInfo(answerId: number, courseId: string, questionId: string) {
  return axios
    .get('/api/nap/get-answers-info', {
      params: {
        answerId,
        courseId,
        questionId,
      },
    })
    .then((c) => c.data as { subProblemId: string });
}

export interface GetCourseGradingItemsResponse {
  gradingItems: GradingItem[];
  homeworks: HomeworkInfo[];
  studentDisplayNames?: Record<string, string>;
}

export async function getCourseGradingItems(courseId: string, courseInstance?: string) {
  const resp = await axios.get('/api/nap/get-course-grading-items', {
    params: { courseId, courseInstance },
  });
  return resp.data as GetCourseGradingItemsResponse;
}
export async function getNextGradingItem(
  courseId: string,
  courseInstance?: string,
  excludeAnswerIds?: number[],
  filter?: { homeworkOnly?: boolean; practiceOnly?: boolean }
) {
  const response = await axios.get('/api/nap/get-next-grading-item', {
    params: {
      courseId,
      courseInstance,
      excludeAnswerIds: excludeAnswerIds?.length ? excludeAnswerIds.join(',') : undefined,
      homeworkOnly: filter?.homeworkOnly ? 'true' : undefined,
      practiceOnly: filter?.practiceOnly ? 'true' : undefined,
    },
  });
  return response.data as GetNextGradingItemResponse;
}
export async function getMyAnswers() {
  return (await axios.get<AnswerResponse[]>('/api/nap/get-my-answers')).data;
}
export async function getMyGraded() {
  return (await axios.get<GradingWithAnswer[]>('/api/nap/get-my-graded')).data;
}
export async function getGradingItems(
  answerId: number,
  subProblemId: string
): Promise<GradingInfo[]> {
  try {
    const { data } = await axios.get<GradingInfo[]>('/api/nap/get-answer-grading', {
      params: { answerId, subProblemId: String(subProblemId ?? '') },
    });
    return Array.isArray(data) ? data : [];
  } catch (err) {
    if (axios.isAxiosError(err) && err.response?.status === 404) return [];
    throw err;
  }
}

/** Latest grading by the current user (checker) for this answer, or `null` if none. */
export async function getMyGradingForAnswer(answerId: number): Promise<GradingInfo | null> {
  try {
    const { data } = await axios.get<GradingInfo>('/api/nap/get-my-grading-for-answer', {
      params: { answerId },
    });
    return data;
  } catch (e) {
    if (axios.isAxiosError(e) && e.response?.status === 404) return null;
    throw e;
  }
}
export async function getReviewItems(courseId: string) {
  return (
    await axios.get<GradingWithAnswer[]>('/api/nap/admin/get-peer-review-items', {
      params: { courseId },
    })
  ).data;
}
export async function deleteReview(id: number, courseId: string) {
  return axios.get('/api/nap/admin/delete-peer-review', {
    params: { id, courseId },
  });
}
