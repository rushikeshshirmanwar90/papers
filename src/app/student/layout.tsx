import type { Metadata } from "next";
import localFont from "next/font/local";
import "./exam.css";

// The student web exam, in the app's owl look: Fredoka for headings, Nunito
// for everything else (self-hosted, as on the home page).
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

export const metadata: Metadata = {
  title: "Quest · Tests",
  robots: { index: false, follow: false },
};

export default function StudentLayout({ children }: { children: React.ReactNode }) {
  return <div className={`${fredoka.variable} ${nunito.variable} flex min-h-dvh flex-1 flex-col bg-owl-page font-nunito text-owl-ink`}>{children}</div>;
}
