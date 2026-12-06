import type { NextRequest } from 'next/server';
import { requireUser } from '@/lib/auth';
import { connectDB } from '@/lib/db';
import { HttpError } from '@/lib/http';
import { issueDemoSession, requireDemoSession, requireLocalDemo } from './demo';
import { personalProfile, syntheticProfile, syntheticStudents } from './profiles.mjs';
import { buildCompanion, examOf, subjectsFor } from './companion.mjs';
import { learningActivity, diagnosticReadiness } from './activity';
import { explain, readExplainRequest } from './explain';
import { combineContexts, passageContext, retrieveTextbookContext, type TextbookContext } from './textbook-context';
import { explanationEvidence, explanationSections, readNodeId, type BankNode } from '@/lib/syllabus-mapping/resolve';
import { schoolSubject } from '@/lib/syllabus-mapping/build';
import { outOfSyllabus } from '@/lib/exam-scope';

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
      profile = await personalProfile(connection, account);
    }
    if (!profile) throw new HttpError(404, 'Learning profile not found. Run the additive fixture migration for local demos.');
    if (selectedView === 'companion') return response(buildCompanion(profile));
    if (selectedView === 'explain' || asking) {
      if (!asking || selectedView !== 'explain') return response({ error: 'Method not allowed.' }, 405);
      const { cell, mode } = readExplainRequest(await req.json().catch(() => null));
      const plan = buildCompanion(profile), parsed = readNodeId(cell);
      // What the exams no longer ask is not part of anyone's syllabus (exam-scope.ts).
      if (parsed.status === 'ok' && outOfSyllabus(`${parsed.node.standard}th`, parsed.node.chapter, parsed.node.topic)) throw new HttpError(404, 'Choose a topic from your syllabus.');
      // A topic of the student's own syllabus can be explained before they have
      // practised it (the Syllabus learning page); it has no level yet.
      const area = plan.areas.find((a: { key: string }) => a.key === cell) ?? (parsed.status === 'ok' ? syllabusArea(cell, parsed.node, profile.student) : null);
      if (!area) throw new HttpError(404, 'Choose a topic from your syllabus.');
      const identity = [...profile.subtopics, ...(profile.foundationAreas || [])].find((a: { key: string }) => a.key === cell);
      // Topic evidence first: the NCERT passages that teach the topic, taken straight from the PDFs and
      // found by search whatever heading they sit under (a topic spread over several sections gets them all).
      const found = parsed.status === 'ok' && database ? await explanationEvidence(database, parsed.node) : null;
      const evidence = found ? passageContext(found.passages, found.facts) : null;
      if (evidence) return response(await explain(`${root}:${profile.student.studentId}`, { ...area, exam: plan.exam }, mode, evidence, fetch, database));
      // Otherwise bank labels are not NCERT names ("1 Motion in a Plane: Vectors"). A
      // verified syllabus mapping names the NCERT section(s) by number instead:
      // the crosswalk gives a primary section and, when it also matches, a second one.
      const mapped = parsed.status === 'ok' && database ? await explanationSections(database, parsed.node) : [];
      // NCERT books are per school subject: Botany and Zoology topics read the Biology book, exactly as
      // their mapping identities are built (schoolSubject in build.ts).
      const book = { exam: plan.exam || '', standard: area.standard, subject: schoolSubject(area.subject) };
      // No reliable textbook section (422): a general explanation, labelled as one,
      // rather than none. An unconfirmed section is never used as its source.
      const unreliable = (error: unknown) => { if (error instanceof HttpError && error.status === 422) return null; throw error; };
      // Each mapped section is retrieved and validated on its own; one that fails is left out.
      const context = mapped.length
        ? combineContexts((await Promise.all(mapped.map(m => retrieveTextbookContext({ ...book, chapter: { number: m.chapterNumber }, topic: { number: m.sectionNumber } }, database).catch(unreliable))))
          .filter((c): c is TextbookContext => !!c))
        : await retrieveTextbookContext({ ...book, chapter: area.chapter, topic: area.topic, subtopic: identity?.subtopic || undefined }, database).catch(unreliable);
      return response(await explain(`${root}:${profile.student.studentId}`, { ...area, exam: plan.exam }, mode, context, fetch, database));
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
