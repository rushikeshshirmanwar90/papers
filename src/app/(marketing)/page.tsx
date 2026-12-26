import type { Metadata } from "next";
import Link from "next/link";
import { QUEST_SUPPORT_EMAIL } from "@/lib/quest-public";
import SampleQuestion from "./sample-question";

const TITLE = "Quest – JEE and NEET tests and practice for coaching institutes";
const DESCRIPTION =
  "Teachers set JEE and NEET tests from a ready question bank. Students take them on their phones, then practise the topics they got wrong.";

export const metadata: Metadata = {
  title: TITLE,
  description: DESCRIPTION,
  openGraph: { title: TITLE, description: DESCRIPTION, images: ["/quest/app-icon.png"] },
  icons: { icon: "/quest/app-icon.png", apple: "/quest/app-icon.png" },
};

const CONTACT = `mailto:${QUEST_SUPPORT_EMAIL}?subject=${encodeURIComponent("Quest for my institute")}`;

const TEACHER_STEPS = [
  {
    title: "Pick the chapter you just taught",
    body: "Over 2.2 lakh questions for Class 11 and 12, sorted by subject, chapter, topic and difficulty.",
  },
  {
    title: "Give it to a batch, or print it",
    body: "Students take the test on their own phones. Need it on paper? Get a PDF with your institute’s logo on top.",
  },
  {
    title: "See what to teach again",
    body: "Every student’s score and time, and the topics the whole batch found hard. Nothing to add up by hand.",
  },
];

const STUDENT_POINTS = [
  { title: "Past exam questions, topic by topic", body: "Choose a chapter and start. Every answer is checked straight away." },
  { title: "Know your weak topics", body: "After a test, topics are sorted into weak, getting there and strong, with help on what to study next." },
  { title: "A reason to come back tomorrow", body: "Daily goals, streaks and levels, plus a weekly league that ranks practice. It never shows marks." },
];

const JOIN_STEPS = [
  { title: "We set up your institute", body: "Email us and we’ll create your institute’s login." },
  { title: "Share your joining code", body: "Teachers and students enter the code in the Quest app and send a request." },
  { title: "Approve them and begin", body: "Accept each request, and that batch is ready for its first test." },
];

const container = "mx-auto w-full max-w-6xl px-5 sm:px-8";
const heading = "text-balance font-fredoka text-[clamp(30px,4.5vw,44px)] font-semibold leading-[1.12]";
const primaryButton =
  "inline-flex min-h-[52px] items-center rounded-full bg-owl-navy px-7 font-extrabold text-white transition-colors hover:bg-[#26365F] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-owl-navy";

export default function HomePage() {
  return (
    <>
      <section className="overflow-hidden rounded-b-[40px] bg-owl-sky">
        <div className={`${container} grid items-center gap-10 pt-8 md:grid-cols-[1.15fr_1fr] md:pt-12`}>
          <div className="md:pb-16">
            <h1 className="text-balance font-fredoka text-[clamp(40px,6.6vw,68px)] font-semibold leading-[1.04] tracking-[-0.01em]">
              Teach it today. Test it tonight.
            </h1>
            <p className="mt-5 max-w-[34rem] text-lg text-owl-muted sm:text-xl">
              Quest is the JEE and NEET app for coaching institutes. Teachers set a test in minutes from a ready
              question bank, and students practise exactly what they got wrong.
            </p>
            <div className="mt-8 flex flex-wrap items-center gap-x-7 gap-y-4">
              <a href={CONTACT} className={primaryButton}>Get Quest for your institute</a>
              <a
                href="#students"
                className="rounded font-extrabold underline decoration-owl-gold decoration-[3px] underline-offset-[6px] hover:decoration-owl-navy focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-owl-navy"
              >
                Try a question
              </a>
            </div>
          </div>
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            src="/quest/owl/hero.png"
            alt="The Quest owl on a branch in front of a full moon, with a lantern"
            width={400}
            height={415}
            className="mx-auto h-auto w-full max-w-[300px] self-end mix-blend-multiply md:max-w-[400px]"
          />
        </div>
      </section>

      <section id="teachers" className="scroll-mt-6 py-20 md:py-28">
        <div className={`${container} grid items-center gap-14 lg:grid-cols-[1.1fr_1fr] lg:gap-20`}>
          <div>
            <h2 className={heading}>From the chapter to the test, without typing a question</h2>
            <ol className="mt-9 space-y-7">
              {TEACHER_STEPS.map((step, i) => (
                <li key={step.title} className="flex gap-4">
                  <StepNumber n={i + 1} />
                  <div>
                    <h3 className="font-fredoka text-[21px] font-semibold leading-snug">{step.title}</h3>
                    <p className="mt-1 max-w-[32rem] text-pretty text-owl-muted">{step.body}</p>
                  </div>
                </li>
              ))}
            </ol>
          </div>
          <SamplePaper />
        </div>
      </section>

      <section id="students" className="relative overflow-hidden bg-owl-night text-owl-night-text">
        {/* The round crop trims the picture's uneven edge. */}
        <div className="pointer-events-none absolute -right-14 -top-14 h-40 w-40 overflow-hidden rounded-full shadow-[0_0_90px_rgba(255,214,110,0.35)] md:h-52 md:w-52">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src="/quest/owl/moon.png" alt="" className="h-full w-full scale-[1.15] object-cover" />
        </div>
        <div className={`${container} relative grid items-center gap-12 py-20 md:py-28 lg:grid-cols-2 lg:gap-20`}>
          <div>
            <h2 className={`${heading} max-w-[75%] sm:max-w-none`}>For the student still up at 10 pm</h2>
            <dl className="mt-9 space-y-6">
              {STUDENT_POINTS.map((point) => (
                <div key={point.title}>
                  <dt className="font-fredoka text-[21px] font-semibold leading-snug">{point.title}</dt>
                  <dd className="mt-1 max-w-[32rem] text-pretty text-owl-night-muted">{point.body}</dd>
                </div>
              ))}
            </dl>
          </div>
          <SampleQuestion />
        </div>
      </section>

      <section className={`${container} py-20 md:py-28`}>
        <h2 className={`${heading} max-w-2xl`}>Bring your institute to Quest</h2>
        <ol className="mt-9 grid gap-8 md:grid-cols-3">
          {JOIN_STEPS.map((step, i) => (
            <li key={step.title} className="flex gap-4 md:block">
              <StepNumber n={i + 1} />
              <div className="md:mt-4">
                <h3 className="font-fredoka text-[21px] font-semibold leading-snug">{step.title}</h3>
                <p className="mt-1 text-owl-muted">{step.body}</p>
              </div>
            </li>
          ))}
        </ol>
        <div className="mt-10 flex flex-wrap items-center gap-x-7 gap-y-4">
          <a href={CONTACT} className={primaryButton}>Get Quest for your institute</a>
          <p className="text-owl-muted">
            Already joined and stuck?{" "}
            <Link href="/support" className="font-bold text-owl-ink underline underline-offset-4">Visit support</Link>
          </p>
        </div>
      </section>
    </>
  );
}

function StepNumber({ n }: { n: number }) {
  return (
    <span
      aria-hidden
      className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-owl-gold font-fredoka text-xl font-semibold text-owl-gold-ink"
    >
      {n}
    </span>
  );
}

/** What a printed Quest paper looks like, drawn in HTML. */
function SamplePaper() {
  return (
    <figure className="relative mx-auto w-full max-w-md pt-28">
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img src="/quest/owl/reading.png" alt="" width={125} height={140} className="absolute right-8 top-0" />
      <div className="relative rounded-md border-[1.5px] border-owl-line bg-white px-6 py-7 text-[15px] leading-normal shadow-[0_14px_36px_rgba(122,74,42,0.13)] sm:px-8">
        <div className="flex items-center gap-3 border-b-2 border-owl-ink pb-4">
          <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full border-[1.5px] border-dashed border-owl-muted text-[11px] font-bold text-owl-muted">
            Logo
          </span>
          <div>
            <p className="text-lg font-extrabold leading-tight">Your institute’s name</p>
            <p className="text-sm text-owl-muted">Class 12 Physics</p>
          </div>
        </div>
        <ol className="mt-5 space-y-5">
          <PaperQuestion n={1} text="Resistors of 6 Ω and 3 Ω are joined in parallel. Their combined resistance is" options={["2 Ω", "4.5 Ω", "9 Ω", "18 Ω"]} />
          <PaperQuestion n={2} text="The SI unit of electric flux is" options={["V m", "V/m", "N/C", "C/m²"]} />
        </ol>
      </div>
      <figcaption className="mt-4 text-center text-[15px] text-owl-muted">A sample of a printed paper</figcaption>
    </figure>
  );
}

function PaperQuestion({ n, text, options }: { n: number; text: string; options: string[] }) {
  return (
    <li className="flex gap-2.5">
      <span className="font-bold">{n}.</span>
      <div className="flex-1">
        <p className="font-semibold">{text}</p>
        <ul className="mt-2 grid grid-cols-2 gap-1.5">
          {options.map((option, i) => (
            <li key={option}>({"ABCD"[i]}) {option}</li>
          ))}
        </ul>
      </div>
    </li>
  );
}
