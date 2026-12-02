import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import App from "./App";
import FullscreenController from "./components/FullscreenController";
import { initializeTheme } from "./components/ThemeSwitcher";
import "./index.css";

initializeTheme();

// Mount the React application into the #root element.
createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
    <FullscreenController />
  </StrictMode>
);
