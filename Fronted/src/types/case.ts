export function formatCaseNumber(id: number): string {
  return `CF-${String(id).padStart(4, "0")}`;
}
