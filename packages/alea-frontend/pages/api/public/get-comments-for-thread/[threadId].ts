import { Comment } from '@alea/spec';
import { executeDontEndSet500OnError, getUserId } from '../../comment-utils';
import { processResults, redactCommentIdentityForViewer } from '../get-comments';

export default async function handler(req, res) {
  const { threadId } = req.query;
  const threadIdNum = +threadId;
  if (!threadIdNum) {
    return res.status(400).json({
      error: `Invalid input: [${threadId}]`,
    });
  }
  const query = `SELECT * FROM comments WHERE (isPrivate != 1 AND isDeleted != 1) AND threadId = ?`;

  const results = await executeDontEndSet500OnError(query, [threadIdNum], res);
  if (!results) return;
  const addedPoints = await processResults(res, results as Comment[]);
  if (!addedPoints) return;
  const viewerUserId = (await getUserId(req)) || '';
  redactCommentIdentityForViewer(results as Comment[], viewerUserId);
  res.status(200).json(results);
}
