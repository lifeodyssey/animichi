import { StartClient } from "@tanstack/react-start/client";
import { StrictMode, startTransition } from "react";
import { hydrateRoot } from "react-dom/client";

async function startMock(): Promise<void> {
  if (!__ANIMICHI_DEV_MOCK__) return;
  const { startDevMock } = await import("./mocks/bootstrap");
  await startDevMock();
}

function hydrate(): void {
  startTransition(() => {
    hydrateRoot(document, <StrictMode><StartClient /></StrictMode>);
  });
}

async function boot(): Promise<void> {
  await startMock();
  hydrate();
}

void boot();
