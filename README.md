# Quest — API and web (papers)

Next.js 14 (App Router) app for uploading JEE/NEET PDF question papers,
auto-extracting questions, and reviewing/editing them. Also serves the REST
API used by the `/mobile` Expo app.

## Setup

1. Have a MongoDB instance available (local `mongod`, Docker, or Atlas).
2. Copy `.env.example` to `.env.local` and fill it in. It lists every setting,
   with what each one is for; ask the team for the secrets (never commit
   `.env.local`). At least set the database:

   ```
   MONGODB_URI=mongodb://127.0.0.1:27017/pcmb_exam_reader
   ```

   The app uses the database named in that URI. If the URI names none, it uses
   `MONGODB_DB`, else `pcmb` — the database the Vedclass extractor
   (`../extractor`, "Load into database") fills with the question bank.

   **After every pull:** `npm run dev` lists any setting in `.env.example` that
   your `.env.local` doesn't have yet (or run `npm run env:check`). Add those
   names to `.env.local` (an empty value keeps the default), fill them in when
   you have the values, and restart. The live server's settings are in
   `infra.env.example`.

3. Install dependencies and run the dev server:

   ```bash
   npm install
   npm run dev
   ```

4. Open http://localhost:3000/dashboard — go to **Upload Paper** to upload a PDF.
   (http://localhost:3000 is the public Quest marketing page.)

## PDF format expected by the extractor

- Subject headers on their own line: `Physics`, `Chemistry`, `Mathematics`,
  `Biology`, `Botany`, `Zoology`.
- Section headers: `SECTION - A` / `SECTION - B`.
- Questions: `1. Question text` (wraps onto following lines until the next
  marker).
- Options: `(A) option text` through `(D)`.
- Answers: `Ans. [A]`, `Ans. [42]`, or `Ans. [Bonus]` — determines whether the
  question is stored as `MCQ`, `Numerical`, or `Bonus`. (Questions loaded by the
  Vedclass extractor can also be `Descriptive`: no options, the worked answer
  as the explanation.)

See `src/lib/pdfText.ts` (pdf.js line extraction) and
`src/lib/questionParser.ts` (the actual parsing state machine).

## API routes

| Route | Method | Purpose |
| --- | --- | --- |
| `/api/papers/upload` | POST | Upload a PDF (`multipart/form-data`: `pdf`, `title`, `examType`, `year`), extract & store questions |
| `/api/papers` | GET | List papers with subject breakdown |
| `/api/papers/:id` | GET / DELETE | Paper + its questions / delete paper |
| `/api/papers/:id/attempt-questions` | GET | Questions with `correctAnswer` withheld (used by mobile during an attempt); descriptive questions left out |
| `/api/questions` | GET | Search questions by `examCategory`, `standard`, `subject`, `chapter`, `topic`, `level`, `search`, `year`, `paperId`. Paged: `limit` (default 1000, max 5000) and `page`; the response carries `total`. Descriptive questions only with `answerType=Descriptive` (or `answerType=all`) |
| `/api/questions/:id` | PATCH / DELETE | Edit or delete a single question |
| `/api/dashboard` | GET | Aggregate stats for the dashboard |

## Notes

- Uploaded PDFs are stored under `public/uploads/` (gitignored).
- `@shared/*` resolves to `./src/shared` — a local copy of the types/parsing
  logic also used by `/mobile` (which keeps its own copy at `/shared`, kept in
  sync manually). This makes `/web` deployable on its own, without needing the
  rest of the monorepo checked out.
