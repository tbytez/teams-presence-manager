import React from "react";
import ReactDOM from "react-dom/client";
import App from "./App";
import UpdateCountdown from "./UpdateCountdown";
import "./index.css";

// Apply the theme before first render: an explicit saved choice wins, otherwise follow the OS.
// (Kept out of index.html because the production CSP only allows scripts from 'self'.)
try {
  const stored = localStorage.getItem("theme");
  const dark = stored ? stored === "dark" : !window.matchMedia || window.matchMedia("(prefers-color-scheme: dark)").matches;
  document.documentElement.classList.toggle("dark", dark);
} catch {
  // storage unavailable — the html element's default dark class stays
}

ReactDOM.createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    {window.location.hash === "#update-countdown" ? <UpdateCountdown /> : <App />}
  </React.StrictMode>,
);
