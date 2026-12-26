import localFont from "next/font/local";
import Link from "next/link";

// The Quest home page, in the app's owl look: Fredoka for headings, Nunito for
// everything else. Self-hosted, like the root layout's font.
const fredoka = localFont({
  src: "../../../node_modules/@fontsource-variable/fredoka/files/fredoka-latin-wght-normal.woff2",
  variable: "--font-fredoka",
  weight: "300 700",
});
const nunito = localFont({
  src: "../../../node_modules/@fontsource-variable/nunito/files/nunito-latin-wght-normal.woff2",
  variable: "--font-nunito",
  weight: "200 1000",
});

const focus = "rounded focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-owl-navy";

export default function MarketingLayout({ children }: { children: React.ReactNode }) {
  return (
    <div className={`${fredoka.variable} ${nunito.variable} flex flex-1 flex-col bg-owl-page font-nunito text-[17px] leading-relaxed text-owl-ink`}>
      <header className="bg-owl-sky">
        <div className="mx-auto flex min-h-[72px] w-full max-w-6xl items-center justify-between gap-4 px-5 sm:px-8">
          <Link href="/" className={`flex items-center gap-2.5 font-fredoka text-2xl font-semibold ${focus}`}>
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src="/quest/mark.png" alt="" width={27} height={32} />
            Quest
          </Link>
          <nav aria-label="Main" className="flex items-center gap-5 text-[15px] font-bold sm:gap-7">
            <a href="#teachers" className={`hidden hover:underline sm:block ${focus}`}>For teachers</a>
            <a href="#students" className={`hidden hover:underline sm:block ${focus}`}>For students</a>
            <Link href="/support" className={`hidden hover:underline min-[400px]:block ${focus}`}>Support</Link>
            <Link
              href="/tuition/login"
              className="whitespace-nowrap rounded-full border-[1.5px] border-owl-navy px-4 py-2 hover:bg-owl-navy hover:text-white focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-owl-navy"
            >
              Institute login
            </Link>
          </nav>
        </div>
      </header>
      <main className="flex-1">{children}</main>
      <footer className="border-t-[1.5px] border-owl-line">
        <div className="mx-auto flex w-full max-w-6xl flex-wrap justify-between gap-x-8 gap-y-3 px-5 py-8 text-[15px] text-owl-muted sm:px-8">
          <span>© {new Date().getFullYear()} Quest</span>
          <nav aria-label="Footer" className="flex flex-wrap gap-x-6 gap-y-2">
            <Link href="/about" className={`hover:text-owl-ink ${focus}`}>About</Link>
            <Link href="/support" className={`hover:text-owl-ink ${focus}`}>Support</Link>
            <Link href="/privacy" className={`hover:text-owl-ink ${focus}`}>Privacy Policy</Link>
            <Link href="/account/delete" className={`hover:text-owl-ink ${focus}`}>Delete Account</Link>
          </nav>
        </div>
      </footer>
    </div>
  );
}
