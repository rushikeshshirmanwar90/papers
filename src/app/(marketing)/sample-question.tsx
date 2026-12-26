"use client";

import { useState } from "react";

// One question to try on the home page. Like the app, a wrong answer gets the
// reason that option is wrong, not only the right one.
const OPTIONS = [
  { text: "1 s", note: "It loses 10 m/s every second, so after 1 s it is still going up at 10 m/s." },
  { text: "2 s", note: "That is only the way up. It needs the same time again to come back down." },
  { text: "4 s", note: "It rises for 20 ÷ 10 = 2 s, then takes the same 2 s to fall back.", correct: true },
  { text: "8 s", note: "That is twice too long. It rises for 2 s and falls for 2 s." },
];

export default function SampleQuestion() {
  const [picked, setPicked] = useState<number | null>(null);
  const answer = picked === null ? null : OPTIONS[picked];
  const owl = !answer ? "hello" : answer.correct ? "cheer" : "confused";

  return (
    <div className="rounded-[22px] border-[1.5px] border-owl-night-line bg-owl-night-card p-5 sm:p-7">
      <p className="text-[15px] font-bold text-owl-gold">Try one: Physics, Motion in a Straight Line</p>
      <p id="sample-question" className="mt-2 text-lg font-semibold leading-relaxed">
        A ball is thrown straight up at 20 m/s. How long does it take to return to the thrower’s hand?
        <span className="whitespace-nowrap">(Take g = 10 m/s².)</span>
      </p>

      <div role="group" aria-labelledby="sample-question" className="mt-5 grid grid-cols-2 gap-3">
        {OPTIONS.map((option, i) => {
          const chosen = picked === i;
          const look = !chosen
            ? "border-owl-night-line hover:border-owl-gold"
            : option.correct
              ? "border-[#5FD08F] bg-[#5FD08F]/15"
              : "border-[#FF9A57] bg-[#FF9A57]/15";
          return (
            <button
              key={option.text}
              type="button"
              aria-pressed={chosen}
              onClick={() => setPicked(i)}
              className={`min-h-[52px] rounded-2xl border-[1.5px] px-4 text-left font-bold transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-owl-gold ${look}`}
            >
              <span className="mr-2.5 text-owl-night-muted" aria-hidden>{"ABCD"[i]}</span>
              {option.text}
            </button>
          );
        })}
      </div>

      <div className="mt-5 flex min-h-[112px] items-center gap-4">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src={`/quest/owl/${owl}.png`} alt="" className="h-24 w-24 shrink-0 rounded-full bg-owl-sky object-contain p-2.5" />
        <p aria-live="polite" className="text-owl-night-muted">
          {answer ? (
            <>
              <strong className="block text-owl-night-text">{answer.correct ? "Correct" : "Not quite. Try again."}</strong>
              {answer.note}
            </>
          ) : (
            "Pick an answer. If it’s wrong, I’ll tell you why."
          )}
        </p>
      </div>
    </div>
  );
}
