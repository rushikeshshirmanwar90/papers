"use client";

import type { ReactNode } from "react";
import { Explanation } from "@/components/Explanation";
import { MathText } from "@/components/MathText";
import { MISSING_OPTION_NOTE, optionSlots, sameNumber } from "@/lib/exam-client/format";
import type { TestQuestion } from "@/lib/exam-client/api";
import { Icon } from "./Icon";

// A question in the app's owl look (pcmb-paper question-view.tsx,
// OwlQuestionView): the question in a card (radius 22, 1.5 warm border, soft
// shadow, Nunito 600 17/26), then each option as a full-width row (radius 18,
// 2px border, the 34 px letter bubble). Chosen: navy border on soft gold with a
// navy letter that pops. Checked (results): right green, wrong orange (calm,
// never red), each also said in words. Two answer types: single-answer MCQ
// (A–D, or just A–B for True/False) and Numerical (a typed number).

export function QuestionView({
  question,
  selected,
  onSelect,
  reveal = false,
  answerCorrect,
  cardTop,
  popLetter,
  solutionOpen = false,
}: {
  question: TestQuestion;
  selected: string | null;
  /** Leave out to show the question read-only. */
  onSelect?: (value: string | null) => void;
  reveal?: boolean;
  /** With `reveal`: the server's verdict on the answer. */
  answerCorrect?: boolean | null;
  /** Drawn at the top of the question card (its chips). */
  cardTop?: ReactNode;
  /** The letter just picked by a click or key press: it pops (never on load or in results). */
  popLetter?: string | null;
  solutionOpen?: boolean;
}) {
  const numerical = question.answerType === "Numerical";
  const key = (question.correctAnswer ?? "").trim().toUpperCase();
  const interactive = !!onSelect && !reveal;

  return (
    <div className="flex min-w-0 flex-col gap-3">
      <div className="flex flex-col gap-3.5 rounded-[22px] border-[1.5px] border-owl-line bg-owl-surface p-4 shadow-owl sm:p-5">
        {cardTop}
        <div className="font-nunito text-[17px] font-semibold leading-[26px] text-owl-ink [overflow-wrap:anywhere]">
          <MathText text={question.questionText} />
        </div>
        <Figures urls={question.diagramUrls} />
      </div>

      {numerical ? (
        <NumericalAnswer question={question} selected={selected} onSelect={interactive ? onSelect : undefined} reveal={reveal} verdict={answerCorrect} />
      ) : (
        <div role={interactive ? "radiogroup" : undefined} aria-label={interactive ? "Options" : undefined} className="flex flex-col gap-2.5">
          {optionSlots(question, reveal ? question.correctAnswer : null).map(({ key: k, text, figures, missing }) => {
            const isSelected = selected === k;
            const isRight = reveal && key === k;
            const isWrong = reveal && isSelected && key !== k;
            const row = isRight
              ? "border-owl-green bg-owl-green-soft"
              : isWrong
              ? "border-owl-orange bg-owl-orange-soft"
              : isSelected
              ? "border-owl-navy bg-owl-gold-soft"
              : "border-owl-line bg-owl-surface";
            const letter = isRight
              ? "border-owl-green-ink bg-owl-green-ink text-white"
              : isWrong
              ? "border-owl-orange-ink bg-owl-orange-ink text-white"
              : isSelected
              ? "border-owl-navy bg-owl-navy text-white"
              : "border-owl-line bg-owl-surface2 text-owl-ink";
            const tag = isRight ? (isSelected ? "Your answer · correct" : "Correct answer") : isWrong ? "Your answer" : null;
            const body = (
              <>
                <span
                  key={isSelected && popLetter === k ? "pop" : "still"}
                  className={`flex h-[34px] w-[34px] shrink-0 items-center justify-center rounded-full border-[1.5px] font-nunito text-[15px] font-extrabold ${letter} ${interactive && isSelected && popLetter === k ? "owl-pick-pop" : ""}`}
                >
                  {k}
                </span>
                <span className="flex min-w-0 flex-1 flex-col gap-1.5">
                  {missing ? (
                    <span className="text-sm italic leading-5 text-owl-muted">{MISSING_OPTION_NOTE}</span>
                  ) : (
                    <span className="font-nunito text-base font-bold leading-[22px] text-owl-ink [overflow-wrap:anywhere]">
                      <MathText text={text} />
                    </span>
                  )}
                  <Figures urls={figures} maxHeight={160} />
                  {tag ? <span className={`font-nunito text-xs font-extrabold ${isRight ? "text-owl-green-ink" : "text-owl-orange-ink"}`}>{tag}</span> : null}
                </span>
                {isRight ? <Icon name="checkCircle" size={22} className="text-owl-green-ink" /> : isWrong ? <Icon name="xCircle" size={22} className="text-owl-orange-ink" /> : null}
              </>
            );
            const style = `flex min-h-[62px] w-full items-center gap-3.5 rounded-[18px] border-2 px-4 py-3.5 text-left transition-colors ${row}`;
            return interactive ? (
              <button
                key={k}
                type="button"
                role="radio"
                aria-checked={isSelected}
                aria-label={missing ? `Option ${k}. ${MISSING_OPTION_NOTE}` : `Option ${k}`}
                title={isSelected ? "Click again to clear your answer" : undefined}
                onClick={() => onSelect(isSelected ? null : k)}
                className={`${style} ${isSelected ? "" : "hover:border-owl-gold hover:bg-owl-page"} focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-owl-navy active:scale-[0.995]`}
              >
                {body}
              </button>
            ) : (
              <div key={k} aria-label={`Option ${k}${tag ? `, ${tag}` : ""}`} className={style}>
                {body}
              </div>
            );
          })}
        </div>
      )}

      {reveal && question.explanation ? (
        <div className="rounded-[18px] bg-owl-surface">
          <Explanation text={question.explanation} diagramUrls={question.explanationDiagramUrls} defaultOpen={solutionOpen} />
        </div>
      ) : null}
    </div>
  );
}

function Figures({ urls, maxHeight = 320 }: { urls?: string[]; maxHeight?: number }) {
  if (!urls?.length) return null;
  return (
    <span className="flex flex-wrap gap-2">
      {urls.map((url) => (
        // eslint-disable-next-line @next/next/no-img-element
        <img key={url} src={url} alt="Figure" draggable={false} style={{ maxHeight }} className="h-auto max-w-full rounded-xl border border-owl-line bg-white object-contain p-1" />
      ))}
    </span>
  );
}

/** The numerical answer box: radius 16, 1.5 warm border; in results green or orange, said in words too. */
function NumericalAnswer({ question, selected, onSelect, reveal, verdict }: { question: TestQuestion; selected: string | null; onSelect?: (value: string | null) => void; reveal: boolean; verdict?: boolean | null }) {
  const answer = (question.correctAnswer ?? "").trim();
  const right = reveal && selected !== null && (typeof verdict === "boolean" ? verdict : sameNumber(selected, answer));
  const wrong = reveal && selected !== null && !right;
  return (
    <div className="flex flex-col gap-2">
      <label htmlFor={`numerical-${question.index}`} className="text-[13px] font-semibold text-owl-muted">
        Your answer
      </label>
      <input
        id={`numerical-${question.index}`}
        value={selected ?? ""}
        onChange={(e) => onSelect?.(e.target.value.trim() ? e.target.value.slice(0, 20) : null)}
        readOnly={!onSelect}
        placeholder={onSelect ? "Type a number" : "Not answered"}
        inputMode="decimal"
        autoComplete="off"
        spellCheck={false}
        maxLength={20}
        className={`min-h-[52px] w-full max-w-xs rounded-2xl border-[1.5px] px-3.5 py-3 font-nunito text-[17px] font-bold text-owl-ink outline-none placeholder:font-semibold placeholder:text-owl-muted focus:border-owl-navy ${
          right ? "border-owl-green bg-owl-green-soft" : wrong ? "border-owl-orange bg-owl-orange-soft" : "border-owl-line bg-owl-surface"
        }`}
      />
      {onSelect ? <p className="text-xs text-owl-muted">Numbers only, e.g. 12, -3.5 or 0.25. The answer saves as you type.</p> : null}
      {reveal && answer ? (
        <p className={`flex items-center gap-1.5 text-[13px] font-semibold ${right ? "text-owl-green-ink" : "text-owl-ink"}`}>
          <Icon name={right ? "checkCircle" : "alert"} size={16} />
          {right ? "Correct" : `Correct answer: ${question.correctAnswer}`}
        </p>
      ) : null}
    </div>
  );
}
