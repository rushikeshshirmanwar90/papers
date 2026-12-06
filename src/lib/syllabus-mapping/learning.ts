import type { Db } from "mongodb";
import { realStudent } from "@/lib/ai-learning/evidence.mjs";
import { outOfSyllabus } from "@/lib/exam-scope";
import { practiceBankOf } from "@/lib/pyq";
import { programOf, programSubjects, type Program as SchoolProgram, type Track } from "@/lib/school";
import { readNodeId, resolveBankNode, type IdentityStatus } from "./resolve";

type Student = { program?: SchoolProgram | null; track?: Track | null };

/**
 * The learning page's answer for one node ID, for this student only. The ID
 * must carry the student's own syllabus version ("unversioned:<program>", as
 * AI Learning builds it); it is never re-read as an official version, and
 * another exam's or subject's ID gets a status, not data.
 */
export async function learningUnit(db: Db, user: Student, rawId: unknown) {
  const parsed = readNodeId(rawId);
  if (parsed.status !== "ok") return { identity: { status: parsed.status as IdentityStatus } };
  const { node } = parsed;
  const version = realStudent({ userId: "", user }).examVersion as string;
  if (node.version !== version) return { identity: { status: "other-version" as IdentityStatus, version } };
  if (!programSubjects(programOf(user)).includes(node.subject as never)) return { identity: { status: "other-subject" as IdentityStatus, version } };
  // A chapter or topic the JEE/NEET syllabus dropped (exam-scope.ts) is no one's syllabus unit.
  if (outOfSyllabus(`${node.standard}th`, node.chapter, node.topic)) return { identity: { status: "out-of-syllabus" as IdentityStatus, version } };
  const result = await resolveBankNode(db, node, practiceBankOf(user));
  return {
    identity: { status: "ok" as IdentityStatus, version },
    // Bank nodes have no official syllabus version yet; this is said, not guessed.
    official: { status: "unversioned" as const },
    ...result,
  };
}
