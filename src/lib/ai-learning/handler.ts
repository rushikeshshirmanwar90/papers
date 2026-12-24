import type { NextRequest } from 'next/server';
import { requireUser } from '@/lib/auth';
import { connectDB } from '@/lib/db';
import { HttpError } from '@/lib/http';
import { issueDemoSession, requireDemoSession, requireLocalDemo } from './demo';
import { personalProfile, syntheticProfile, syntheticStudents } from './profiles.mjs';
import { buildCompanion, examOf, subjectsFor } from './companion.mjs';
import { learningActivity, diagnosticReadiness } from './activity';
import { explain, readExplainRequest } from './explain';
import { contextFor, isLevel } from './explain-cell';
import { readNodeId, type BankNode } from '@/lib/syllabus-mapping/resolve';
import { schoolSubject } from '@/lib/syllabus-mapping/build';
import { outOfSyllabus } from '@/lib/exam-scope';
import { takeGeneration } from '@/lib/quest-ai/limits';
import { PRIORITY, aiQueueReady, contentStatus, queueTopic, topicJobKey } from '@/lib/quest-ai/queue';
import { latestTestFocus } from '@/lib/quest-ai/test-insights';
import { promoteJob } from '@/lib/infra/queues';
import { markLearnOpened } from '@/lib/engagement/learn-check';

const views: Record<string, string | null> = {
  profile: null, subjects: 'subjects', topics: 'topics', mastery: 'subtopics', subtopics: 'subtopics',
  areas: null, history: 'history', recommendations: 'recommendations',
  'revision-recommendations': 'revisionRecommendations', mistakes: 'mistakes', companion: null, activity: null, diagnostic: null, explain: null,
};
function response(data: unknown, status = 200) {
  return Response.json(data, { status, headers: { 'Cache-Control': 'private, no-store' } });
}
export async function learningRequest(req: NextRequest, parts: string[]) {
  try {
    if (parts.join('/') === 'demo/session' && req.method === 'POST') return response(issueDemoSession(req));
    const asking = req.method === 'POST' && parts.at(-1) === 'explain';
    if (req.method !== 'GET' && !asking) return response({ error: 'Method not allowed.' }, 405);
    const [root, id, view = 'profile'] = parts;
    if (!['students', 'me'].includes(root) || parts.length > 3) throw new HttpError(404, 'Not found.');
    const selectedView = root === 'me' ? id || 'profile' : view;
    if ((root === 'me' && parts.length > 2) || !Object.hasOwn(views, selectedView)) throw new HttpError(404, 'Not found.');
    let profile, database;
    /** The signed-in student (not a lab profile): their explanations start a Learn & check. */
    let learner: { _id: string; tuitionId: string } | null = null;
    if (root === 'students') {
      requireDemoSession(req); // Gate before touching a database.
      const { connection } = await connectDB();
      database = connection.db;
      if (!id) return response(await syntheticStudents(connection.db));
      if (!/^synthetic-(0[1-9]|10)$/.test(id)) throw new HttpError(404, 'Synthetic student not found.');
      profile = await syntheticProfile(connection.db, id);
    } else {
      if (!req.headers.get('authorization')?.startsWith('Bearer ')) throw new HttpError(401, 'Log in to continue.');
      const { connection } = await connectDB();
      database = connection.db;
      const account = await requireUser(req, 'student');
      learner = { _id: account.userId, tuitionId: String(account.tuitionId) };
      profile = await personalProfile(connection, account);
      // Quest AI: weak topics of the latest test go first in the study plan (companion.mjs).
      if (profile && connection.db) profile = { ...(profile as object), testFocus: await latestTestFocus(connection.db, account.userId) } as typeof profile;
    }
    if (!profile) throw new HttpError(404, 'Learning profile not found. Run the additive fixture migration for local demos.');
    if (selectedView === 'companion') return response(buildCompanion(profile));
    if (selectedView === 'explain' || asking) {
      if (!asking || selectedView !== 'explain') return response({ error: 'Method not allowed.' }, 405);
      const body = await req.json().catch(() => null);
      const { cell, mode } = readExplainRequest(body);
      // From a test's review (Quest AI): the level for this topic in that test, used only while the
      // student's overall level isn't known yet. A level name only; nothing else of theirs.
      const hint = isLevel(body?.level) ? body.level : null;
      const wantsAsync = /respond-async/i.test(req.headers.get('prefer') ?? '');
      const plan = buildCompanion(profile), parsed = readNodeId(cell);
      // What the exams no longer ask is not part of anyone's syllabus (exam-scope.ts).
      if (parsed.status === 'ok' && outOfSyllabus(`${parsed.node.standard}th`, parsed.node.chapter, parsed.node.topic)) throw new HttpError(404, 'Choose a topic from your syllabus.');
      // A topic of the student's own syllabus can be explained before they have
      // practised it (the Syllabus learning page); it has no level yet.
      const found = plan.areas.find((a: { key: string }) => a.key === cell) ?? (parsed.status === 'ok' ? syllabusArea(cell, parsed.node, profile.student) : null);
      if (!found) throw new HttpError(404, 'Choose a topic from your syllabus.');
      // Learn & check: answering this topic's check questions today now earns the bonus (no XP for reading itself).
      if (learner) await markLearnOpened(learner, cell);
      const area = { ...found, exam: plan.exam, understanding: found.understanding ?? (hint ? { name: hint } : null) };
      const identity = [...profile.subtopics, ...(profile.foundationAreas || [])].find((a: { key: string }) => a.key === cell);
      // The NCERT passages that teach the topic, or a verified section, or none (a general explanation): explain-cell.ts.
      const context = database ? await contextFor(database, parsed.status === 'ok' ? parsed.node : null, area, identity?.subtopic) : null;
      const studentKey = `${root}:${profile.student.studentId}`;
      if (!wantsAsync || !database) return response(await explain(studentKey, area, mode, context, fetch, database));
      // Newer apps (Prefer: respond-async) never wait on the model: a stored explanation comes at once,
      // otherwise the job is queued and the app polls GET /api/ai-learning/jobs/<id> (Quest AI plan D5).
      const stored = await explain(studentKey, area, mode, context, fetch, database, 'live', { storeOnly: true });
      if (stored) return response(stored);
      if (!(await aiQueueReady())) return response(await explain(studentKey, area, mode, context, fetch, database));
      const level = area.understanding?.name ?? null;
      const key = topicJobKey(cell, level, mode);
      let status = await contentStatus(database, key);
      if (status.status === 'ready') return response(status.explanation);
      if (status.status === 'failed') throw new HttpError(503, "We couldn't write this explanation just now. Try again later, or use your class notes.");
      if (status.status === 'preparing') await promoteJob('ai', key, PRIORITY.live); // a student is waiting now
      else {
        await takeGeneration(studentKey); // a new generation counts against the student's limits
        const added = await queueTopic({ cell, level, mode }, PRIORITY.live);
        if (!added.queued) return response(await explain(studentKey, area, mode, context, fetch, database));
        status = await contentStatus(database, key);
      }
      return response({ status: 'preparing', jobId: key, position: status.status === 'preparing' ? status.position : null }, 202);
    }
    if (selectedView === 'diagnostic') return response(await diagnosticReadiness(profile));
    if (selectedView === 'activity') return response(await learningActivity(database, profile, req.nextUrl.searchParams.get('cell')));
    if (selectedView === 'mistakes') return response([...profile.mistakes, ...(profile.foundationMistakes || [])]);
    const value = selectedView === 'areas'
      ? { weak: profile.weakAreas, strong: profile.strongAreas, notStudied: profile.notStudiedAreas, needsDiagnosis: profile.needsDiagnosisAreas }
      : views[selectedView] ? profile[views[selectedView]!] : profile;
    return response(value);
  } catch (error) {
    if (error instanceof HttpError) return response({ error: error.message }, error.status);
    // No URI, raw Mongo error, token, or student record enters the logs.
    console.error('[ai-learning]', error instanceof Error ? error.name : 'UnknownError');
    return response({ error: 'Learning evidence is temporarily unavailable. Try again.' }, 503);
  }
}

/** A study area for a syllabus node outside the plan: only the student's own exam version and subjects. */
export function syllabusArea(key: string, node: BankNode, student: { examVersion: string }) {
  if (node.version !== student.examVersion || !subjectsFor(examOf(student)).includes(schoolSubject(node.subject))) return null;
  return { key, title: node.topic || node.chapter, subject: node.subject, chapter: node.chapter, topic: node.topic, standard: node.standard, understanding: null };
}

// Browser development uses Metro and Next on different loopback ports. Only
// explicitly enabled local demos receive CORS headers, never a wildcard origin.
export function withDemoCors(req: NextRequest, res: Response) {
  const origin = req.headers.get('origin');
  if (!origin) return res;
  try {
    requireLocalDemo(req);
    res.headers.set('Access-Control-Allow-Origin', origin);
    res.headers.set('Vary', 'Origin');
    res.headers.set('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
    res.headers.set('Access-Control-Allow-Headers', 'Authorization, Content-Type, X-AI-Learning-Local');
  } catch { /* Nonlocal and production requests do not get CORS permission. */ }
  return res;
}
