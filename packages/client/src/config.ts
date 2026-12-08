import type { PublicConfig } from "@vanbot/shared";

export const DEFAULT_CONFIG: PublicConfig = {
  canvasWidth: 1024,
  canvasHeight: 1024,
  backgroundColor: "#ffffff",
  maxStrokesPerStep: 150,
  maxStepsPerInstruction: 5,
  gridOverlay: true,
  animationMsPerStroke: 25,
  model: "",
  passwordRequired: false,
  defaultStyle: "classic",
};

/** Fetch the server's public config. */
export async function fetchConfig(): Promise<PublicConfig> {
  const res = await fetch("/api/config");
  if (!res.ok) throw new Error(`GET /api/config failed: ${res.status}`);
  return { ...DEFAULT_CONFIG, ...((await res.json()) as Partial<PublicConfig>) };
}
