import { startTransition } from "react";
import { createRoot } from "react-dom/client";
import { moveIn } from "./shelf.ts";
import { App } from "./ui/App.tsx";
import "./style.css";

moveIn();
const root = createRoot(document.getElementById("root")!);
// As a transition it is drawn in small pieces, so that a slow phone answers meanwhile.
startTransition(() => root.render(<App />));
