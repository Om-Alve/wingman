// The demo console on its own: /sandbox/demo.html mounts it inside the real DemoProvider. Not built.

import { createRoot } from "react-dom/client";
import { DemoConsole } from "../demo/DemoConsole";
import { DemoProvider } from "../sim/react";
import "../styles.css";

createRoot(document.getElementById("root") as HTMLElement).render(
  <DemoProvider>
    <DemoConsole />
  </DemoProvider>,
);
