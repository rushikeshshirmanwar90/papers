// Line icons for the student web exam (24×24, stroked with the text colour).
// Drawn inline: the site has no icon package, and the exam needs only these.

const PATHS = {
  clock: "M12 7v5l3 2M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0Z",
  check: "M5 12.5l4.5 4.5L19 7.5",
  checkCircle: "M8 12.5l3 3 5-6M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0Z",
  xCircle: "M9 9l6 6M15 9l-6 6M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0Z",
  grid: "M4 4h6v6H4zM14 4h6v6h-6zM4 14h6v6H4zM14 14h6v6h-6z",
  bookmark: "M6 4h12v16l-6-4-6 4V4Z",
  x: "M6 6l12 12M18 6L6 18",
  left: "M15 18l-6-6 6-6",
  right: "M9 6l6 6-6 6",
  send: "M4 12l16-8-6 16-2.5-6.5L4 12ZM11.5 13.5 20 4",
  lock: "M7 11V8a5 5 0 0 1 10 0v3M5 11h14v10H5z",
  shield: "M12 3l8 3v6c0 5-3.5 8-8 9-4.5-1-8-4-8-9V6l8-3ZM12 8v5M12 16.5v.5",
  maximize: "M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5",
  cloudOff: "M3 3l18 18M8 8a5 5 0 0 0-1 10h10M13 6a5 5 0 0 1 6 5 4 4 0 0 1 1 6.5",
  sync: "M20 11a8 8 0 0 0-14-4.5L4 9M4 4v5h5M4 13a8 8 0 0 0 14 4.5l2-2.5M20 20v-5h-5",
  alert: "M12 4l9 16H3l9-16ZM12 10v4M12 17v.5",
  eraser: "M4 20h16M7 16l-3-3 9-9 7 7-6 6H9l-2-1ZM10 7l7 7",
  play: "M7 4l13 8-13 8V4Z",
  logout: "M15 4h4v16h-4M10 8l-4 4 4 4M6 12h11",
  timer: "M10 2h4M12 9v4M12 22a8 8 0 1 0 0-16 8 8 0 0 0 0 16Z",
  cloud: "M7 18a5 5 0 1 1 1-9.9A6 6 0 0 1 19 10a4 4 0 0 1-1 8H7ZM9 13l2 2 4-4",
  monitor: "M3 4h18v12H3zM8 20h8M12 16v4M8 8l8 4M16 8l-8 4",
  split: "M3 4h18v16H3zM12 4v16",
  keyboard: "M3 6h18v12H3zM7 10h.01M11 10h.01M15 10h.01M7 14h10",
  copy: "M8 8h12v12H8zM4 16V4h12",
  wifi: "M2 8.5a15 15 0 0 1 20 0M5 12a10 10 0 0 1 14 0M8.5 15.5a5 5 0 0 1 7 0M12 19h.01",
  chart: "M4 20V10M10 20V4M16 20v-7M22 20H2",
} as const;

export type IconName = keyof typeof PATHS;

export function Icon({ name, size = 18, className = "", strokeWidth = 2, fill = false }: { name: IconName; size?: number; className?: string; strokeWidth?: number; fill?: boolean }) {
  return (
    <svg
      viewBox="0 0 24 24"
      width={size}
      height={size}
      aria-hidden="true"
      focusable="false"
      fill={fill ? "currentColor" : "none"}
      stroke="currentColor"
      strokeWidth={strokeWidth}
      strokeLinecap="round"
      strokeLinejoin="round"
      className={`shrink-0 ${className}`}
    >
      <path d={PATHS[name]} />
    </svg>
  );
}

export type OwlMood = "reading" | "confused" | "cheer" | "sad" | "hello" | "moon";

/** The app's still owls (public/quest/owl). The test module uses stills only, as the app does. */
export function OwlImage({ mood, width, className = "", onClick }: { mood: OwlMood; width: number; className?: string; onClick?: () => void }) {
  // eslint-disable-next-line @next/next/no-img-element
  return <img src={`/quest/owl/${mood}.png`} alt="" width={width} draggable={false} onClick={onClick} className={`h-auto select-none ${className}`} />;
}
