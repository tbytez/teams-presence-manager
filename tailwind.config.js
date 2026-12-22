/** @type {import('tailwindcss').Config} */

// Every colour is a semantic token backed by an RGB triplet in index.css
// (:root = day theme, .dark = night theme), so markup never names a raw hue.
const token = (name) => `rgb(var(--${name}) / <alpha-value>)`;

export default {
  darkMode: ["class"],
  content: ["./index.html", "./src/**/*.{ts,tsx}"],
  theme: {
    extend: {
      colors: {
        canvas: token("canvas"),
        rail: token("rail"),
        surface: token("surface"),
        sunken: token("sunken"),
        night: token("night"),
        line: token("line"),
        ink: { DEFAULT: token("ink"), soft: token("ink-soft"), faint: token("ink-faint"), inverse: token("ink-inverse") },
        accent: { DEFAULT: token("accent"), ink: token("accent-ink") },
        // Presence colours are the only saturated hues in the interface.
        available: { DEFAULT: token("available"), ink: token("available-ink") },
        busy: { DEFAULT: token("busy"), ink: token("busy-ink") },
        away: { DEFAULT: token("away"), ink: token("away-ink") },
        offline: { DEFAULT: token("offline"), ink: token("offline-ink") },
      },
      fontFamily: { sans: ["Archivo Variable", "Segoe UI Variable", "Segoe UI", "system-ui", "sans-serif"] },
      fontSize: {
        "2xs": ["0.6875rem", { lineHeight: "1rem" }],
        xs: ["0.75rem", { lineHeight: "1.05rem" }],
        sm: ["0.8438rem", { lineHeight: "1.25rem" }],
        base: ["0.9375rem", { lineHeight: "1.4rem" }],
        lg: ["1.125rem", { lineHeight: "1.5rem" }],
        xl: ["1.5rem", { lineHeight: "1.8rem", letterSpacing: "-0.012em" }],
      },
      borderRadius: { sm: "5px", md: "8px", lg: "12px", xl: "18px" },
      transitionTimingFunction: { spring: "cubic-bezier(.34,1.56,.64,1)", out: "cubic-bezier(.2,.7,.2,1)" },
      // `wide` opens the sidebar; `broad` is a maximized window, where pages go side by side.
      screens: { wide: "1080px", broad: "1600px" },
    },
  },
  plugins: [],
};
