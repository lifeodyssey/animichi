export type MockAuthMode = "signed-in" | "signed-out";

export function parseMockAuthMode(value: string | null): MockAuthMode | undefined {
  return value === "signed-in" || value === "signed-out" ? value : undefined;
}
