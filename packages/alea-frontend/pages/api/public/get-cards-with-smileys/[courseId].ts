import { contentToc } from '@flexiformal/ftml-backend';
import { FTML } from '@flexiformal/ftml';
import {
  CardsWithSmileys,
  getDefiniedaInSectionAgg,
  getUriSmileyInternal,
  SmileyCognitiveValues,
} from '@alea/spec';
import { getAllCoursesFromDb } from '../get-all-courses';
import { getTokenToForward } from '../../comment-utils';
import { lmpRedirect } from '../lmp-redirect';

export const EXCLUDED_CHAPTERS = ['Preface', 'Administrativa', 'Resources'];
const CARDS_CACHE_VALID_FOR_MS = 60 * 60 * 1000; // 1 hour
const CARDS_CACHE: { [courseId: string]: { cards: CourseCards; cacheCreatedMs: number } } = {};

interface CourseCards {
  [sectionTitle: string]: {
    chapterTitle: string;
    sectionUri: string;
    cardUris: { conceptUri: string; definitionUri: string }[];
  };
}
interface TopLevelSection {
  uri: string;
  chapterTitle: string;
  sectionTitle: string;
}

function getChapterAndSections(toc: FTML.TocElem, chapterTitle = ''): TopLevelSection[] {
  if (toc.type === 'Paragraph' || toc.type === 'Slide') {
    return [];
  }
  if (toc.type === 'Section' && chapterTitle) {
    return [
      {
        uri: toc.uri,
        chapterTitle: chapterTitle,
        sectionTitle: toc.title,
      },
    ];
  } else {
    if (!chapterTitle && toc.type === 'Section') chapterTitle = toc.title;
    const sections: TopLevelSection[] = [];
    for (const child of toc.children) {
      sections.push(...getChapterAndSections(child, chapterTitle));
    }
    return sections;
  }
}

export async function getCardsBySection(notesUri: string) {
  const tocContent = (await contentToc({ uri: notesUri }))?.[2] ?? [];
  const topLevelSections = tocContent.map((toc) => getChapterAndSections(toc)).flat();
  const courseCards: CourseCards = {};
  const cardsBySection = await Promise.all(
    topLevelSections.map(({ uri }) => getDefiniedaInSectionAgg(uri))
  );
  topLevelSections.forEach((section, index) => {
    const { chapterTitle, uri, sectionTitle } = section;
    courseCards[sectionTitle] = { chapterTitle, sectionUri: uri, cardUris: cardsBySection[index] };
  });
  return courseCards;
}
async function getUriSmileysBackend(concepts: string[], token: string) {
  const data = await lmpRedirect(
    'lmp',
    'lmp/output/multiple',
    'POST',
    null,
    {
      concepts,
      'special-output': '5StepLikertSmileys',
      'include-confidence': false,
    },
    token
  );

  return getUriSmileyInternal(data, concepts);
}

export default async function handler(req, res) {
  const { courseId } = req.query;
  const token = await getTokenToForward(req);
  const courses = await getAllCoursesFromDb();
  const courseInfo = courses[courseId];
  if (!courseInfo) {
    res.status(404).json({ error: `Course not found: [${courseId}]` });
    return;
  }

  const cachedCards = CARDS_CACHE[courseId];
  if (!cachedCards || Date.now() - cachedCards.cacheCreatedMs > CARDS_CACHE_VALID_FOR_MS) {
    CARDS_CACHE[courseId] = {
      cards: await getCardsBySection(courseInfo.notes),
      cacheCreatedMs: Date.now(),
    };
  }
  const cards = CARDS_CACHE[courseId].cards;

  const conceptUris: string[] = [];
  for (const chapter of Object.keys(cards)) {
    conceptUris.push(...(cards[chapter]?.cardUris.map((c) => c.conceptUri) || []));
  }
  // Smileys are optional: without them the cards still work.
  let smileyValues = new Map<string, SmileyCognitiveValues>();
  try {
    if (token) smileyValues = await getUriSmileysBackend(conceptUris, token);
  } catch (err) {
    console.error('Error fetching smiley values from LMP:', (err as Error)?.message);
  }
  const output: CardsWithSmileys[] = [];
  for (const sectionTitle of Object.keys(cards)) {
    const { chapterTitle, cardUris } = cards[sectionTitle];
    for (const { conceptUri, definitionUri } of cardUris) {
      const smileys = smileyValues.get(conceptUri) || {};
      output.push({ conceptUri, definitionUri, chapterTitle, sectionTitle, smileys });
    }
  }

  res.status(200).json(output);
}
