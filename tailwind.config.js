/** @type {import('tailwindcss').Config} */

// Palette scales backed by CSS variables so the light theme can remap them
// without touching component markup. Values live in index.css (:root = light,
// .dark = dark) as space-separated RGB triplets.
const variableScale = (name, steps) =>
  Object.fromEntries(steps.map((step) => [step, `rgb(var(--c-${name}-${step}) / <alpha-value>)`]));

export default {
  darkMode: ["class"],
  content: ["./index.html", "./src/**/*.{ts,tsx}"],
  theme: {
    extend: {
      colors: {
        zinc: variableScale("zinc", [100, 200, 300, 400, 500, 600, 700, 800, 900, 950]),
        emerald: variableScale("emerald", [100, 200, 300, 400, 500]),
        amber: variableScale("amber", [100, 200, 300, 400, 500]),
        red: variableScale("red", [200, 300, 500]),
        sky: variableScale("sky", [100, 300, 400]),
        border: "hsl(var(--border))", input: "hsl(var(--input))", ring: "hsl(var(--ring))",
        background: "hsl(var(--background))", foreground: "hsl(var(--foreground))",
        primary: { DEFAULT: "hsl(var(--primary))", foreground: "hsl(var(--primary-foreground))" },
        secondary: { DEFAULT: "hsl(var(--secondary))", foreground: "hsl(var(--secondary-foreground))" },
        destructive: { DEFAULT: "hsl(var(--destructive))", foreground: "hsl(var(--destructive-foreground))" },
        muted: { DEFAULT: "hsl(var(--muted))", foreground: "hsl(var(--muted-foreground))" },
        accent: { DEFAULT: "hsl(var(--accent))", foreground: "hsl(var(--accent-foreground))" },
        card: { DEFAULT: "hsl(var(--card))", foreground: "hsl(var(--card-foreground))" },
      },
      borderRadius: { lg: "var(--radius)", md: "calc(var(--radius) - 2px)", sm: "calc(var(--radius) - 4px)" },
      fontFamily: { sans: ["Segoe UI", "Inter", "system-ui", "sans-serif"] },
      boxShadow: { glow: "0 0 42px var(--shadow-glow-color)", panel: "0 18px 70px var(--shadow-panel-color)" },
    },
  },
  plugins: [],
};
