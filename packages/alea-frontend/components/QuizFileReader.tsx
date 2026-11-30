import { FTML } from '@flexiformal/ftml';
import { Box, Alert } from '@mui/material';
import { FTMLProblemWithSolution, FTMLProblemWithSubProblems } from '@alea/spec';
import React, { useState } from 'react';
// Sub-problems are marked in the problem's HTML with a `data-ftml-subproblem` attribute.
const SUBPROBLEM_ATTRIBUTE = 'data-ftml-subproblem';

function getProblemsWithSubProblems(quiz: FTML.Quiz): string[] {
  const found: string[] = [];
  function checkElement(element: FTML.QuizElement) {
    if (element.type === 'Problem') {
      const problem = element as FTMLProblemWithSubProblems;
      if (problem.html?.includes(SUBPROBLEM_ATTRIBUTE)) found.push(problem.uri);
    }
    if (element.type === 'Section') {
      element.elements?.forEach(checkElement);
    }
  }
  quiz.elements.forEach(checkElement);
  return found;
}

function getProblemsFromQuiz(quiz: FTML.Quiz): Record<string, FTMLProblemWithSolution> {
  const result: Record<string, FTMLProblemWithSolution> = {};
  function findSubProblem(str1: string, str2: string) {
    const shorter = str1.length < str2.length ? str1 : str2;
    const longer = str1.length < str2.length ? str2 : str1;
    return str1.length != str2.length ? longer.startsWith(shorter) : false;
  }
  function processQuizElement(element: FTML.QuizElement) {
    if (element.type === 'Problem') {
      const problem = element as FTMLProblemWithSubProblems;
      const answerClasses = quiz.answer_classes[problem.uri];
      const solution = quiz.solutions[problem.uri] || '';
      for (const item of Object.keys(quiz.solutions)) {
        if (findSubProblem(item, problem.uri)) {
          if (problem.subProblems == null) {
            problem.subProblems = [];
          }
          problem.subProblems.push({
            solution: quiz.solutions[item],
            answerClasses: quiz.answer_classes[item],
            id: item,
          });
        }
      }
      result[problem.uri] = { problem, answerClasses, solution };
    } else if (element.type === 'Section') {
      element.elements?.forEach(processQuizElement);
    }
  }

  quiz.elements.forEach(processQuizElement);
  return result;
}

export function QuizFileReader({
  setCss,
  setTitle,
  setProblems,
  allowSubproblems = true,
  setHasSubproblemError,
}: {
  setTitle: (title: string) => void;
  setProblems: (problems: Record<string, FTMLProblemWithSolution>) => void;
  setCss: (css: FTML.Css[]) => void;
  allowSubproblems?: boolean;
  setHasSubproblemError?: (hasError: boolean) => void;
}) {
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const handleFileChange = (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    if (!file) return;
    setErrorMessage(null);
    if (setHasSubproblemError) {
      setHasSubproblemError(false);
    }
    const reader = new FileReader();
    reader.onload = (e) => {
      console.log(e.target?.result);
      const contents = e.target?.result as string;
      try {
        const parsedJson = JSON.parse(contents) as FTML.Quiz;
        console.log(parsedJson);
        // Check if the parsed content is a valid JSON object before updating the state
        if (typeof parsedJson === 'object' && parsedJson !== null) {
          const problemsWithSubProblems = allowSubproblems
            ? []
            : getProblemsWithSubProblems(parsedJson);
          if (problemsWithSubProblems.length > 0) {
            const names = problemsWithSubProblems
              .map((uri) => new URLSearchParams(uri.split('?')[1] ?? '').get('d') ?? uri)
              .join(', ');
            setErrorMessage(
              `Upload rejected: quizzes do not support sub-problems. Remove sub-problems from these problems and upload again: ${names}`
            );
            if (setHasSubproblemError) {
              setHasSubproblemError(true);
            }
            return;
          }
          const extractedProblems = getProblemsFromQuiz(parsedJson);
          setProblems(extractedProblems);
          setTitle(parsedJson.title);
          setCss(parsedJson.css);
        } else {
          setErrorMessage('Invalid JSON file.');
        }
      } catch (error) {
        setErrorMessage('Error parsing JSON: ' + error);
      }
    };
    reader.readAsText(file);
  };

  return (
    <Box>
      <input type="file" accept=".json" onChange={handleFileChange} />
      {errorMessage && (
        <Alert severity="error" sx={{ marginTop: '8px', fontSize: '13px' }}>
          {errorMessage}
        </Alert>
      )}
    </Box>
  );
}
