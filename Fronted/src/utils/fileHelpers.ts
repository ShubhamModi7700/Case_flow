export function formatFileSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";

  const units = ["B", "KB", "MB", "GB"];
  const unitIndex = Math.min(
    Math.floor(Math.log(bytes) / Math.log(1024)),
    units.length - 1,
  );
  const value = bytes / 1024 ** unitIndex;

  // German decimal comma, as on the Dokumente tab: "71,3 KB".
  const formatted = value.toFixed(unitIndex === 0 ? 0 : 1).replace(".", ",");
  return `${formatted} ${units[unitIndex]}`;
}
