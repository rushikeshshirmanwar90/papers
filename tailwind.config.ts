import type { Config } from "tailwindcss";

const config: Config = {
  content: [
    "./src/pages/**/*.{js,ts,jsx,tsx,mdx}",
    "./src/components/**/*.{js,ts,jsx,tsx,mdx}",
    "./src/app/**/*.{js,ts,jsx,tsx,mdx}",
  ],
  theme: {
    extend: {
      colors: {
        background: "var(--background)",
        foreground: "var(--foreground)",
        // Admin console: an OMR answer sheet. Pencil graphite on cool paper,
        // with the sheet's pink ink as the one accent.
        omr: {
          paper: "#F6F7F9",
          sheet: "#FFFFFF",
          ink: "#23262D",
          lead: "#6B7280",
          pink: "#C8326B",
          "pink-dark": "#A5265A",
          "pink-soft": "#FBEAF1",
          rule: "#E3E6EC",
          pass: "#1F7A55",
          "pass-soft": "#E7F4EE",
          fail: "#B42318",
          "fail-soft": "#FDECEA",
        },
        // Quest marketing page: the app's owl theme (pcmb-paper
        // src/design/owl-tokens.ts), its light colours and the dark "night" ones.
        owl: {
          page: "#FFF8EE",
          sky: "#FFF0D6",
          ink: "#1B2340",
          muted: "#655D4E",
          line: "#EEDDC2",
          navy: "#16213E",
          gold: "#F5B82E",
          "gold-ink": "#2A1C05",
          night: "#0A1128",
          "night-card": "#121C3A",
          "night-line": "#33467A",
          "night-text": "#FBF3E4",
          "night-muted": "#B4BCD3",
          // The rest of the app's light owl tokens, for the student web exam.
          surface: "#FFFFFF",
          surface2: "#FBEFDC",
          "gold-soft": "#FFF0C9",
          "gold-text": "#7A4A2A",
          orange: "#E8711E",
          "orange-soft": "#FDE3CE",
          "orange-ink": "#A3440A",
          green: "#2E8B57",
          "green-soft": "#DDF1E5",
          "green-ink": "#22693F",
          "slate-soft": "#E6E9F5",
          "slate-ink": "#3F4C7E",
          tile: "#F7E6CC",
          track: "#F1E3CC",
        },
      },
      boxShadow: {
        // The owl look's soft warm card shadow (owl-tokens.ts softShadow).
        owl: "0px 6px 18px 0px rgba(122,74,42,0.10)",
      },
      fontFamily: {
        admin: ["var(--font-admin)", "system-ui", "sans-serif"],
        fredoka: ["var(--font-fredoka)", "system-ui", "sans-serif"],
        nunito: ["var(--font-nunito)", "system-ui", "sans-serif"],
      },
    },
  },
  plugins: [],
};

export default config;
